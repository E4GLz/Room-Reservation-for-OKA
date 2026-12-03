/**
 * Next.js calls register() once per runtime when the server starts.
 *
 * The only thing set up here is the reminder scheduler, which must run on the
 * Node.js runtime: it reaches the database and the mail server, neither of
 * which exists on the edge runtime that middleware compiles to.
 *
 * The import has to sit INSIDE the positive `=== "nodejs"` branch, not after an
 * early return. Next replaces process.env.NEXT_RUNTIME with a literal for each
 * runtime, so this whole block becomes dead code in the edge build and webpack
 * drops the import with it. After an early return the import is still reachable
 * code, so the edge build follows it into nodemailer and fails on `fs`.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startReminderScheduler } = await import("@/lib/reminder-scheduler");
    startReminderScheduler();
  }
}
