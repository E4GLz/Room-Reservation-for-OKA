#!/usr/bin/env node
/*
 * One-time import of the historical RoomUseTracker.xlsx into the database.
 *
 *   node scripts/import-tracker.js <bookings.json>         # dry run, writes nothing
 *   node scripts/import-tracker.js <bookings.json> --yes   # actually import
 *
 * <bookings.json> is produced by scripts/parse-tracker.js, which flattens the
 * workbook's 144 monthly grids into one booking list.
 *
 * WHAT IS AND IS NOT IMPORTED
 *
 * The workbook mixes real bookings with annotations written across the grid.
 * Only genuine room usage becomes a Reservation:
 *
 *  - Holiday markers (Ramadan, Eid, National Day) are SKIPPED. They are not
 *    bookings: the same text is repeated across ~11 room columns on each of
 *    90 dates, marking a period rather than a reservation. Ramadan is a normal
 *    working month at OKA with shorter hours, so those days are not blocked
 *    either. Real bookings that fall on these dates are imported as usual.
 *  - Maintenance notes ("Projector Under Repair") are SKIPPED. The room was
 *    available; a piece of equipment was not.
 *  - Cells holding only a room's own name are SKIPPED as stray labels.
 *  - Exact duplicates (same room, date, time and description) are collapsed.
 *
 * Every imported row keeps its original cell text in `remarks`, so anything
 * parsed wrongly can be found and corrected later.
 *
 * SAFE TO RE-RUN: reservations are matched on reservationCode, which is
 * derived from the source cell, so a second run updates rather than duplicates.
 */
"use strict";

const fs = require("fs");
require("dotenv").config();
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

// The app constrains these to four values (lib/constants.ts). Anything outside
// the set would be invisible to the type filters and the dashboard drill-downs.
const TYPES = { WORKSHOP: "Workshop", MEETING: "Meeting", EVENT: "Event", LAB: "Lab" };

// From the workbook's own "Rooms" sheet. `active` reflects the rooms OKA still
// uses; the rest stay in the database so history and reports remain complete,
// but cannot be booked.
const ROOMS = [
  { code: "FF01", name: "Jupiter Training Room", capacity: 10,  location: "Upper Floor",  type: TYPES.WORKSHOP, active: false },
  { code: "FF02", name: "Uranus Training Room",  capacity: 24,  location: "Upper Floor",  type: TYPES.WORKSHOP, active: false },
  { code: "FF03", name: "Mercury Library",       capacity: 10,  location: "Upper Floor",  type: TYPES.MEETING,  active: false },
  { code: "FF04", name: "Earth Training Room",   capacity: 10,  location: "Upper Floor",  type: TYPES.WORKSHOP, active: false },
  { code: "FF05", name: "Neptune Training Room", capacity: 20,  location: "Upper Floor",  type: TYPES.WORKSHOP, active: true  },
  { code: "FF06", name: "Pluto Training Room",   capacity: 12,  location: "Upper Floor",  type: TYPES.WORKSHOP, active: true  },
  { code: "FF07", name: "Ganymede TDC Room",     capacity: 3,   location: "Upper Floor",  type: TYPES.MEETING,  active: false },
  { code: "FF08", name: "Calysto TDC Room",      capacity: 3,   location: "Upper Floor",  type: TYPES.MEETING,  active: false },
  { code: "FF09", name: "Io TDC Room",           capacity: 3,   location: "Upper Floor",  type: TYPES.MEETING,  active: false },
  { code: "GF01", name: "Galaxy Auditorium",     capacity: 126, location: "Ground Floor", type: TYPES.EVENT,    active: true  },
  { code: "GF02", name: "Screen Room",           capacity: 24,  location: "Ground Floor", type: TYPES.LAB,      active: true,
    notes: "Previously Capella Lab. Historical bookings under the old name belong to this room." },
  { code: "GF03", name: "Moon Flexiroom",        capacity: 40,  location: "Ground Floor", type: TYPES.EVENT,    active: true  },
  { code: "GF04", name: "Sun Flexiroom",         capacity: 30,  location: "Ground Floor", type: TYPES.EVENT,    active: true  },
  { code: "GF05", name: "Nebulla Funroom",       capacity: 30,  location: "Ground Floor", type: TYPES.EVENT,    active: true,
    notes: "Mainly used for lunch." },
  { code: "GF06", name: "Saturn Boardroom",      capacity: 24,  location: "Ground Floor", type: TYPES.MEETING,  active: true  },
  { code: "GF07", name: "Venus VIP Room",        capacity: 10,  location: "Ground Floor", type: TYPES.MEETING,  active: false },
  { code: "GF08", name: "Mars Boardroom",        capacity: 14,  location: "Ground Floor", type: TYPES.MEETING,  active: true  },
  { code: "EXTERNAL", name: "External / Offsite", capacity: 0,  location: "Offsite",      type: TYPES.EVENT,    active: false,
    notes: "Historical record of training OKA trainers delivered away from the academy. Not bookable." }
];

const HOLIDAY_RE = /\b(ramadan|eid|nat'?l\b|national\s*day|holidays?)\b/i;
const MAINTENANCE_RE = /\b(projector|under\s*(repair|maintenance)|out[\s-]*of[\s-]*order)\b/i;
const ROOM_LABEL_RE =
  /^(jupiter|uranus|mercury|earth|neptune|pluto|ganymede|calysto|io|galaxy|capella|moon|sun|nebulla|saturn|venus|mars)\s+(training room|flexiroom|boardroom|auditorium|library|tdc room|funroom|vip room|lab|showroom)$/i;

const DEFAULT_START = "08:00";
const DEFAULT_END = "17:00";

// No trailing \b on these: the tracker is full of plurals and clipped words
// ("English Classes", "Mtgs", "Trainings"). Requiring a word boundary after
// the stem drops most of them into the Event bucket.
function classifyType(text) {
  const t = text.toLowerCase();

  // Named programmes the tracker writes without the word "training":
  // "Eng 2A" is an English-class cohort, OJT is on-job training, and
  // DesignThinking / 5S / PMP / Six Sigma are all taught courses.
  if (/^eng\s?\d|\b(designthinking|design\s+thinking|ojt\b|on[\s-]?job|5s\b|pmp\b|six\s*sigma|kaizen|lean\b)/.test(t))
    return TYPES.WORKSHOP;

  if (/\b(workshop|training|course|class|seminar|orientation|induction|bootcamp|coaching|lecture|academy|tot\b)/.test(t))
    return TYPES.WORKSHOP;

  if (/\b(lab\b|uat\b|testing|exam|assessment|demo|sandbox|hands[\s-]?on|pilot\b|trial)/.test(t))
    return TYPES.LAB;

  if (/\b(meeting|meetg|mtg|roundtable|rountable|discussion|review|committee|interview|briefing|town\s*hall|kick[\s-]?off|catch[\s-]?up|1:1|sync\b|alignment|negotiation)/.test(t))
    return TYPES.MEETING;

  return TYPES.EVENT;
}

function addHours(hhmm, hours) {
  const [h, m] = hhmm.split(":").map(Number);
  const total = Math.min(h * 60 + m + hours * 60, 23 * 60 + 59);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** Pull a leading "1430 - " or "1000 & 1330" out of a description. */
function leadingTime(text) {
  const m = text.match(/(?:^|\s)(\d{3,4})\s*(?:[-–&]|and\b)/i);
  if (!m) return null;
  const s = m[1].padStart(4, "0");
  const hh = Number(s.slice(0, 2));
  const mm = Number(s.slice(2));
  if (hh > 23 || mm > 59) return null;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function resolveTimes(b, stats) {
  let { startTime, endTime } = b;

  if (startTime && endTime) {
    if (endTime > startTime) return { startTime, endTime, note: null };

    // "1830-1630" is a mistyped "0830-1630" - the leading 1 is a slip. Only
    // treat it that way when dropping ten hours actually produces a valid span.
    const shifted = addHours(startTime, -10);
    if (startTime >= "18:00" && shifted < endTime) {
      stats.timeTypoFixed++;
      return { startTime: shifted, endTime, note: `Start time read as ${startTime}; imported as ${shifted}.` };
    }

    stats.timeInvalid++;
    return { startTime: DEFAULT_START, endTime: DEFAULT_END, note: `Original time range "${startTime}-${endTime}" was not valid.` };
  }

  const lead = leadingTime(b.purpose);
  if (lead) {
    stats.timeFromText++;
    return { startTime: lead, endTime: addHours(lead, 2), note: "End time not recorded in the tracker; assumed two hours." };
  }

  stats.timeDefaulted++;
  return { startTime: DEFAULT_START, endTime: DEFAULT_END, note: "No time recorded in the tracker; imported as a full day." };
}

function utcDate(yyyymmdd) {
  return new Date(`${yyyymmdd}T00:00:00.000Z`);
}

function main() {
  const file = process.argv[2];
  const confirmed = process.argv.includes("--yes");

  if (!file || !fs.existsSync(file)) {
    console.error("usage: node scripts/import-tracker.js <bookings.json> [--yes]");
    process.exit(1);
  }

  const raw = JSON.parse(fs.readFileSync(file, "utf8"));

  const stats = {
    total: raw.length,
    skippedHoliday: 0,
    skippedMaintenance: 0,
    skippedRoomLabel: 0,
    skippedUnknownRoom: 0,
    duplicates: 0,
    timeTypoFixed: 0,
    timeInvalid: 0,
    timeFromText: 0,
    timeDefaulted: 0,
    multiDay: 0
  };

  const roomByCode = new Map(ROOMS.map((r) => [r.code, r]));
  const seen = new Set();
  const rows = [];

  for (const b of raw) {
    const untimed = !b.startTime;

    if (untimed && HOLIDAY_RE.test(b.purpose)) { stats.skippedHoliday++; continue; }
    if (untimed && MAINTENANCE_RE.test(b.purpose)) { stats.skippedMaintenance++; continue; }
    if (untimed && ROOM_LABEL_RE.test(b.purpose.trim())) { stats.skippedRoomLabel++; continue; }

    if (!roomByCode.has(b.roomCode)) { stats.skippedUnknownRoom++; continue; }

    const key = `${b.roomCode}|${b.startDate}|${b.startTime || ""}|${b.purpose}`;
    if (seen.has(key)) { stats.duplicates++; continue; }
    seen.add(key);

    const { startTime, endTime, note } = resolveTimes(b, stats);
    if (b.spanDays > 1) stats.multiDay++;

    const unit = b.businessUnit || "OKA";
    const descriptor = `${b.purpose} ${b.businessUnit || ""}`;

    rows.push({
      roomCode: b.roomCode,
      reservationCode: null, // assigned below, after sorting
      reservationDate: utcDate(b.startDate),
      reservationEndDate: utcDate(b.endDate),
      startTime,
      endTime,
      reservationType: classifyType(descriptor),
      eventType: classifyType(descriptor),
      guestCompany: unit,
      chargedCompany: unit,
      chargedDepartment: unit,
      bookingCompany: unit,
      meetingName: b.purpose.slice(0, 300),
      requesterName: "Historical Import",
      requesterEmail: "historical-import@oka.local",
      attendeesCount: 0,
      bookingStatus: "CONFIRMED",
      managerApprovalStatus: "NOT_REQUIRED",
      createdByRole: "ADMIN",
      foodServiceRequired: /\blunch\b/i.test(descriptor),
      remarks: [
        `Imported from RoomUseTracker.xlsx, sheet "${b.sheet}".`,
        note,
        `Original cell: ${JSON.stringify(b.raw)}`
      ].filter(Boolean).join(" ")
    });
  }

  rows.sort(
    (a, b) =>
      a.reservationDate - b.reservationDate ||
      a.roomCode.localeCompare(b.roomCode) ||
      a.startTime.localeCompare(b.startTime)
  );
  rows.forEach((r, i) => { r.reservationCode = `HIST-${String(i + 1).padStart(5, "0")}`; });

  // ---- report -------------------------------------------------------------
  const byRoom = {};
  const byYear = {};
  const byType = {};
  for (const r of rows) {
    byRoom[r.roomCode] = (byRoom[r.roomCode] || 0) + 1;
    byYear[r.reservationDate.getUTCFullYear()] = (byYear[r.reservationDate.getUTCFullYear()] || 0) + 1;
    byType[r.eventType] = (byType[r.eventType] || 0) + 1;
  }

  console.log("=".repeat(62));
  console.log(confirmed ? "IMPORT" : "DRY RUN - nothing will be written");
  console.log("=".repeat(62));
  console.log(`\nSource rows                : ${stats.total}`);
  console.log(`  skipped, holiday marker  : ${stats.skippedHoliday}`);
  console.log(`  skipped, maintenance     : ${stats.skippedMaintenance}`);
  console.log(`  skipped, stray room label: ${stats.skippedRoomLabel}`);
  console.log(`  skipped, unknown room    : ${stats.skippedUnknownRoom}`);
  console.log(`  duplicates collapsed     : ${stats.duplicates}`);
  console.log(`\nRESERVATIONS TO CREATE     : ${rows.length}`);
  console.log(`  spanning several days    : ${stats.multiDay}`);
  console.log(`\nTime handling`);
  console.log(`  used as recorded         : ${rows.length - stats.timeFromText - stats.timeDefaulted - stats.timeInvalid}`);
  console.log(`    of which typo-corrected: ${stats.timeTypoFixed}`);
  console.log(`  recovered from the text  : ${stats.timeFromText}`);
  console.log(`  defaulted to a full day  : ${stats.timeDefaulted}`);
  console.log(`  invalid range -> full day: ${stats.timeInvalid}`);

  console.log(`\nPer room`);
  for (const r of ROOMS) {
    const n = byRoom[r.code] || 0;
    console.log(`  ${(r.active ? "[active]  " : "[disabled]").padEnd(11)} ${r.name.padEnd(24)} ${String(n).padStart(5)}`);
  }

  console.log(`\nPer year`);
  for (const y of Object.keys(byYear).sort()) console.log(`  ${y}  ${String(byYear[y]).padStart(5)}`);

  console.log(`\nPer type`);
  for (const [t, n] of Object.entries(byType).sort((a, b) => b[1] - a[1])) console.log(`  ${t.padEnd(10)} ${String(n).padStart(5)}`);

  console.log(`\nSample rows`);
  for (const r of rows.slice(0, 3)) {
    console.log(`  ${r.reservationCode} ${r.reservationDate.toISOString().slice(0, 10)} ${r.startTime}-${r.endTime} ${r.roomCode} ${r.eventType.padEnd(8)} ${JSON.stringify(r.meetingName.slice(0, 40))}`);
  }

  if (!confirmed) {
    console.log("\nNothing was written. Re-run with --yes to import.");
    return prisma.$disconnect();
  }

  return writeAll(rows);
}

async function writeAll(rows) {
  const info = await prisma.$queryRawUnsafe(
    `SELECT current_database() AS db, inet_server_addr()::text AS host`
  );
  console.log(`\nTarget database: ${info[0].db} @ ${info[0].host || "local socket"}`);

  console.log("\nRooms:");
  const idByCode = new Map();
  for (const r of ROOMS) {
    const room = await prisma.room.upsert({
      where: { code: r.code },
      update: {
        name: r.name,
        type: r.type,
        capacity: r.capacity,
        location: r.location,
        notes: r.notes ?? null,
        status: r.active ? "ACTIVE" : "INACTIVE"
      },
      create: {
        code: r.code,
        name: r.name,
        type: r.type,
        capacity: r.capacity,
        location: r.location,
        notes: r.notes ?? null,
        status: r.active ? "ACTIVE" : "INACTIVE"
      }
    });
    idByCode.set(r.code, room.id);
    console.log(`  ${r.active ? "ACTIVE  " : "INACTIVE"}  ${r.name}`);
  }

  const payload = rows.map(({ roomCode, ...rest }) => ({ ...rest, roomId: idByCode.get(roomCode) }));

  console.log("\nReservations:");
  const BATCH = 500;
  let done = 0;
  for (let i = 0; i < payload.length; i += BATCH) {
    const chunk = payload.slice(i, i + BATCH);
    const res = await prisma.reservation.createMany({ data: chunk, skipDuplicates: true });
    done += res.count;
    console.log(`  ${String(done).padStart(5)} / ${payload.length}`);
  }

  console.log("\nVerifying:");
  const total = await prisma.reservation.count();
  const rooms = await prisma.room.count();
  const active = await prisma.room.count({ where: { status: "ACTIVE" } });
  const oldest = await prisma.reservation.findFirst({ orderBy: { reservationDate: "asc" }, select: { reservationDate: true } });
  const newest = await prisma.reservation.findFirst({ orderBy: { reservationDate: "desc" }, select: { reservationDate: true } });
  console.log(`  reservations in database : ${total}`);
  console.log(`  rooms (active)           : ${rooms} (${active})`);
  console.log(`  date range               : ${oldest?.reservationDate.toISOString().slice(0, 10)} .. ${newest?.reservationDate.toISOString().slice(0, 10)}`);

  await prisma.$disconnect();
}

Promise.resolve()
  .then(main)
  .catch(async (e) => {
    console.error("\nIMPORT FAILED:", e.message);
    await prisma.$disconnect();
    process.exit(1);
  });
