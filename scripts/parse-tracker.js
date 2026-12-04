/*
 * Step 1 of the historical import. Reads RoomUseTracker.xlsx and turns the
 * monthly grids into a flat booking list; scripts/import-tracker.js then
 * loads that list into the database.
 *
 * Needs exceljs, which is NOT a project dependency - it is only used for this
 * one-off migration and has no place in the production image. Install it into
 * a scratch folder and run from there:
 *
 *   mkdir tmp-import && cd tmp-import && npm init -y && npm install exceljs
 *   node ../scripts/parse-tracker.js <xlsx> bookings.json
 *
 *   node parse-tracker.js <xlsx> <out.json>
 *
 * Layout of each month sheet:
 *   row 2        room codes across columns 4..21 (col 21 = "External")
 *   row 3        room display names
 *   rows 4..     one row per day; col 2 holds the date
 *   cell         "HHMM-HHMM [BU]\n[Purpose]" - a booking in that room that day
 *
 * A booking spanning several days is a VERTICALLY MERGED cell, so merges have
 * to be read or multi-day events collapse to their first day.
 */
const ExcelJS = require("exceljs");
const fs = require("fs");

const [, , FILE, OUT] = process.argv;

const MONTH_RE =
  /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|january|february|march|april|june|july|august|augest|september|october|november|december)\w*\s*(\d{4})(\s*\(\d\))?$/i;

function cellText(cell) {
  const v = cell.value;
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return "";
  if (typeof v === "object") {
    if (v.richText) return v.richText.map((r) => r.text).join("");
    if (v.text !== undefined) return String(v.text);
    if (v.result !== undefined) return String(v.result);
    return "";
  }
  return String(v);
}

function cellDate(cell) {
  const v = cell.value;
  // An "Invalid Date" is still `instanceof Date`, and the sheet has a few.
  const ok = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d : null);
  if (v instanceof Date) return ok(v);
  if (v && typeof v === "object" && v.result instanceof Date) return ok(v.result);
  return null;
}

/** "0900-1700" / "730-1730" / "0800 - 1700" -> { start: "09:00", end: "17:00" } */
function parseTimeRange(line) {
  const m = line.match(/(\d{3,4})\s*[-–—]\s*(\d{3,4})/);
  if (!m) return null;
  const norm = (raw) => {
    const s = raw.padStart(4, "0");
    const hh = Number(s.slice(0, 2));
    const mm = Number(s.slice(2));
    if (hh > 23 || mm > 59) return null;
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  };
  const start = norm(m[1]);
  const end = norm(m[2]);
  if (!start || !end) return null;
  return { start, end, matched: m[0], index: m.index };
}

function parseCell(text) {
  const raw = text.replace(/\r/g, "").trim();
  if (!raw) return null;

  const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  const time = parseTimeRange(lines[0]);

  let businessUnit = "";
  let purposeLines = [];

  if (time) {
    // Whatever trails the time on line 1 is the business unit.
    businessUnit = lines[0].slice(time.index + time.matched.length).trim().replace(/^[-–—:,]\s*/, "");
    purposeLines = lines.slice(1);
  } else {
    purposeLines = lines;
  }

  const purpose = purposeLines.join(" ").replace(/\s+/g, " ").trim();

  // A cell with neither a time nor any text is not a booking.
  if (!time && !purpose) return null;

  return {
    start: time ? time.start : null,
    end: time ? time.end : null,
    businessUnit: businessUnit || null,
    purpose: purpose || businessUnit || "(no description)",
    raw
  };
}

(async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(FILE);

  const bookings = [];
  const stats = {
    sheetsScanned: 0,
    sheetsSkipped: [],
    cellsWithContent: 0,
    parsed: 0,
    unparsedCells: [],
    noTime: 0,
    multiDay: 0,
    external: 0,
    byRoom: {},
    byYear: {},
    businessUnits: {}
  };

  for (const ws of wb.worksheets) {
    if (!MONTH_RE.test(ws.name.trim())) {
      stats.sheetsSkipped.push(ws.name);
      continue;
    }
    stats.sheetsScanned++;

    // column -> room code / name
    const codeRow = ws.getRow(2);
    const nameRow = ws.getRow(3);
    const columns = {};
    for (let c = 4; c <= 22; c++) {
      const code = cellText(codeRow.getCell(c)).trim();
      if (!code) continue;
      const name = cellText(nameRow.getCell(c)).replace(/\s*\n\s*/g, " ").trim();
      columns[c] = { code, name: name || code };
    }
    if (Object.keys(columns).length === 0) {
      stats.sheetsSkipped.push(`${ws.name} (no room header)`);
      stats.sheetsScanned--;
      continue;
    }

    // row -> date
    const rowDates = {};
    for (let r = 4; r <= ws.rowCount; r++) {
      const d = cellDate(ws.getRow(r).getCell(2));
      if (d) rowDates[r] = d;
    }

    // Merged ranges: map "r,c" -> { master: bool, rowStart, rowEnd }
    const merges = {};
    const mergeRanges = ws.model.merges || [];
    for (const range of mergeRanges) {
      const m = String(range).match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
      if (!m) continue;
      const colToNum = (s) => s.split("").reduce((a, ch) => a * 26 + (ch.charCodeAt(0) - 64), 0);
      const c1 = colToNum(m[1]);
      const r1 = Number(m[2]);
      const c2 = colToNum(m[3]);
      const r2 = Number(m[4]);
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) {
          merges[`${r},${c}`] = { master: r === r1 && c === c1, rowStart: r1, rowEnd: r2 };
        }
      }
    }

    for (const rStr of Object.keys(rowDates)) {
      const r = Number(rStr);
      for (const cStr of Object.keys(columns)) {
        const c = Number(cStr);
        const merge = merges[`${r},${c}`];
        if (merge && !merge.master) continue; // counted at the master cell

        const text = cellText(ws.getRow(r).getCell(c));
        if (!text.trim()) continue;
        stats.cellsWithContent++;

        const parsed = parseCell(text);
        if (!parsed) {
          if (stats.unparsedCells.length < 25) {
            stats.unparsedCells.push({ sheet: ws.name, cell: `r${r}c${c}`, text: text.slice(0, 60) });
          }
          continue;
        }

        const startDate = rowDates[r];
        const endRow = merge ? merge.rowEnd : r;
        const endDate = rowDates[endRow] || startDate;
        const spanDays = Math.round((endDate - startDate) / 86400000) + 1;
        if (spanDays > 1) stats.multiDay++;
        if (!parsed.start) stats.noTime++;

        const room = columns[c];
        const isExternal = /^external$/i.test(room.code);
        if (isExternal) stats.external++;

        const year = startDate.getFullYear();
        stats.byYear[year] = (stats.byYear[year] || 0) + 1;
        const roomKey = isExternal ? "External" : room.name;
        stats.byRoom[roomKey] = (stats.byRoom[roomKey] || 0) + 1;
        if (parsed.businessUnit) {
          stats.businessUnits[parsed.businessUnit] = (stats.businessUnits[parsed.businessUnit] || 0) + 1;
        }

        bookings.push({
          sheet: ws.name,
          roomCode: isExternal ? "EXTERNAL" : room.code,
          roomName: roomKey,
          startDate: startDate.toISOString().slice(0, 10),
          endDate: endDate.toISOString().slice(0, 10),
          spanDays,
          startTime: parsed.start,
          endTime: parsed.end,
          businessUnit: parsed.businessUnit,
          purpose: parsed.purpose,
          raw: parsed.raw
        });
        stats.parsed++;
      }
    }
  }

  bookings.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.roomCode.localeCompare(b.roomCode));
  fs.writeFileSync(OUT, JSON.stringify(bookings, null, 1));

  const years = Object.keys(stats.byYear).sort();
  console.log("=== SUMMARY ===");
  console.log("month sheets scanned :", stats.sheetsScanned);
  console.log("non-month sheets     :", stats.sheetsSkipped.join(", "));
  console.log("cells with content   :", stats.cellsWithContent);
  console.log("bookings parsed      :", stats.parsed);
  console.log("  multi-day          :", stats.multiDay);
  console.log("  without a time     :", stats.noTime);
  console.log("  external (no room) :", stats.external);
  console.log("date range           :", bookings.length ? `${bookings[0].startDate} .. ${bookings[bookings.length - 1].startDate}` : "-");

  console.log("\n=== PER YEAR ===");
  for (const y of years) console.log(`  ${y}  ${String(stats.byYear[y]).padStart(5)}`);

  console.log("\n=== PER ROOM ===");
  for (const [k, v] of Object.entries(stats.byRoom).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(v).padStart(5)}  ${k}`);
  }

  const bus = Object.entries(stats.businessUnits).sort((a, b) => b[1] - a[1]);
  console.log(`\n=== TOP BUSINESS UNITS (${bus.length} distinct) ===`);
  for (const [k, v] of bus.slice(0, 20)) console.log(`  ${String(v).padStart(5)}  ${k}`);

  if (stats.unparsedCells.length) {
    console.log("\n=== UNPARSED CELLS (sample) ===");
    for (const u of stats.unparsedCells) console.log(`  ${u.sheet} ${u.cell}: ${JSON.stringify(u.text)}`);
  }

  console.log("\n=== SAMPLE BOOKINGS ===");
  for (const b of bookings.slice(0, 6)) console.log(" ", JSON.stringify(b));
  console.log("  ...");
  for (const b of bookings.slice(-4)) console.log(" ", JSON.stringify(b));
})().catch((e) => {
  console.error("FAILED:", e.stack);
  process.exit(1);
});
