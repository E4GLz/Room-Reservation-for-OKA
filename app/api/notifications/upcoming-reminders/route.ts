import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { runUpcomingReminderDispatch } from "@/lib/reminders";

export const dynamic = "force-dynamic";

/**
 * Manual / external trigger for the reminder dispatch.
 *
 * The app also runs this on its own schedule (see lib/reminder-scheduler.ts),
 * so this route is not required for reminders to work. It stays because it is
 * useful for firing a run on demand, and so an external scheduler can take
 * over if the in-process one is ever turned off with REMINDER_SCHEDULER=off.
 *
 * Dispatch is idempotent, so an extra call here cannot double-send.
 */

// This route is reachable without a session (see PUBLIC paths in middleware.ts)
// because it is triggered by an external cron scheduler. It therefore has to do
// its own authorization, and must fail CLOSED: if CRON_SECRET is not set we
// refuse the request rather than dispatching email to every admin.
function authorizeCronRequest(request: Request) {
  const cronSecret = process.env.CRON_SECRET;

  if (!cronSecret) {
    return NextResponse.json(
      { error: "CRON_SECRET is not configured on the server." },
      { status: 503 }
    );
  }

  const provided = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${cronSecret}`);

  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return null;
}

export async function GET(request: Request) {
  const unauthorized = authorizeCronRequest(request);
  if (unauthorized) {
    return unauthorized;
  }

  const result = await runUpcomingReminderDispatch();
  return NextResponse.json(result.body, { status: result.status });
}

export async function POST(request: Request) {
  const unauthorized = authorizeCronRequest(request);
  if (unauthorized) {
    return unauthorized;
  }

  const result = await runUpcomingReminderDispatch();
  return NextResponse.json(result.body, { status: result.status });
}
