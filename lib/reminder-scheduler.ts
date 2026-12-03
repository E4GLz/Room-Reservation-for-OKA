import { runUpcomingReminderDispatch } from "@/lib/reminders";

/**
 * In-process scheduler for upcoming-meeting reminders.
 *
 * Started once from instrumentation.ts when the server boots. It exists so the
 * deployment needs no external cron service: the web service runs continuously
 * on a paid Render instance, so a timer here is enough.
 *
 * Two assumptions are worth writing down, because breaking either one needs a
 * rethink rather than a tweak:
 *
 *  1. ONE INSTANCE. If the web service is ever scaled past a single instance,
 *     every instance runs this timer. Dispatch is idempotent (it skips any
 *     reservation that already has a REMINDER_SENT audit entry), so the result
 *     is wasted queries rather than duplicate mail — but two instances can
 *     still both pass the check before either writes. Move to a single external
 *     trigger at that point: set REMINDER_SCHEDULER=off and point a cron job at
 *     /api/notifications/upcoming-reminders instead.
 *
 *  2. THE SERVICE STAYS AWAKE. On Render's free tier the service sleeps after
 *     15 minutes idle and the timer stops with it, so reminders only fire while
 *     someone happens to be using the site. A paid instance is required for
 *     this to be dependable.
 *
 * Controls:
 *   REMINDER_SCHEDULER=off         disable entirely
 *   REMINDER_SCHEDULER=on          enable in development too
 *   REMINDER_INTERVAL_MINUTES=15   how often to check (default 15, minimum 1)
 */

const DEFAULT_INTERVAL_MINUTES = 15;

// Migrations and seeding finish before the server starts, so the database is
// ready by now. This delay just keeps the first run clear of boot and the
// initial health check.
const STARTUP_DELAY_MS = 60_000;

const globalForScheduler = globalThis as typeof globalThis & {
  __okaReminderSchedulerStarted?: boolean;
};

let running = false;

function resolveIntervalMs() {
  const raw = Number(process.env.REMINDER_INTERVAL_MINUTES);
  const minutes = Number.isFinite(raw) && raw >= 1 ? raw : DEFAULT_INTERVAL_MINUTES;
  return minutes * 60_000;
}

async function tick() {
  // A slow run must not overlap the next one: two concurrent dispatches can
  // both read "no reminder sent yet" for the same reservation.
  if (running) {
    return;
  }

  running = true;

  try {
    const { body } = await runUpcomingReminderDispatch();

    // Narrowed with `in` rather than the `ok` flag on purpose: tsconfig has
    // strict mode off, and without strictNullChecks TypeScript will not narrow
    // a union by a boolean discriminant. `in` works either way.
    if ("error" in body) {
      // Expected while the system is new: no admin accounts yet, or SMTP not
      // configured. Not a failure worth alarming anyone about.
      console.warn(`[reminders] skipped: ${body.error}`);
      return;
    }

    if (body.sentCount > 0) {
      console.log(
        `[reminders] sent ${body.sentCount} reminder(s) to ${body.recipientCount} admin(s); ` +
          `${body.skippedCount} already sent.`
      );
    }
  } catch (error) {
    // Must never escape: an unhandled rejection in a timer takes the process
    // down, which would take the whole site with it.
    console.error("[reminders] dispatch failed.", error);
  } finally {
    running = false;
  }
}

export function startReminderScheduler() {
  if (globalForScheduler.__okaReminderSchedulerStarted) {
    return;
  }

  const mode = process.env.REMINDER_SCHEDULER?.trim().toLowerCase();

  if (mode === "off") {
    console.log("[reminders] scheduler disabled (REMINDER_SCHEDULER=off).");
    return;
  }

  if (process.env.NODE_ENV !== "production" && mode !== "on") {
    console.log("[reminders] scheduler idle in development. Set REMINDER_SCHEDULER=on to run it here.");
    return;
  }

  globalForScheduler.__okaReminderSchedulerStarted = true;

  const intervalMs = resolveIntervalMs();

  console.log(
    `[reminders] scheduler active: checking every ${intervalMs / 60_000} minute(s), ` +
      `first run in ${STARTUP_DELAY_MS / 1000}s.`
  );

  const startupTimer = setTimeout(() => {
    void tick();
    const repeatTimer = setInterval(() => void tick(), intervalMs);
    // Do not hold the process open during shutdown; the HTTP server keeps it
    // alive for as long as it should be.
    repeatTimer.unref?.();
  }, STARTUP_DELAY_MS);

  startupTimer.unref?.();
}
