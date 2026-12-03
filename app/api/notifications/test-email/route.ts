import { NextResponse } from "next/server";
import { requireApiRole } from "@/lib/server-auth";
import { getSmtpSummary, sendEmail, verifyEmailTransport } from "@/lib/email";

export const dynamic = "force-dynamic";

/**
 * Admin-only mail diagnostics.
 *
 *   GET  - report the current SMTP settings and any misconfiguration, without
 *          contacting the mail server.
 *   POST - connect, authenticate, and send one test message.
 *
 * The test message always goes to the requesting admin's own address. There is
 * deliberately no recipient parameter: an authenticated endpoint that mails an
 * arbitrary address is a spam relay waiting to be abused.
 */

/** Turn a nodemailer failure into something an operator can act on. */
function describeMailError(error: unknown) {
  const err = error as { message?: string; code?: string; responseCode?: number; command?: string };
  const message = err?.message ?? "Unknown mail error.";
  const code = err?.code;
  const responseCode = err?.responseCode;

  let hint: string | null = null;

  if (responseCode === 535 || code === "EAUTH") {
    hint =
      "The mail server rejected the username or password. Gmail does not accept a normal account password here: SMTP_PASS must be a 16-character App Password, which requires 2-Step Verification to be enabled on the account.";
  } else if (code === "ETIMEDOUT" || code === "ESOCKET" || code === "ECONNECTION") {
    hint =
      "Could not reach the mail server. Check SMTP_HOST and SMTP_PORT, and that SMTP_SECURE matches the port (false for 587, true for 465).";
  } else if (code === "EENVELOPE") {
    hint = "The server rejected the sender or recipient address. Check that SMTP_FROM matches the authenticated account.";
  } else if (responseCode === 550 || responseCode === 553) {
    hint = "The server refused the sender address. SMTP_FROM usually has to be the same mailbox as SMTP_USER.";
  }

  return { message, code: code ?? null, responseCode: responseCode ?? null, command: err?.command ?? null, hint };
}

export async function GET() {
  const auth = await requireApiRole("ADMIN");
  if (auth.response) {
    return auth.response;
  }

  return NextResponse.json(getSmtpSummary());
}

export async function POST() {
  const auth = await requireApiRole("ADMIN");
  if (auth.response || !auth.user) {
    return auth.response;
  }

  const summary = getSmtpSummary();

  if (!summary.configured) {
    return NextResponse.json(
      {
        ok: false,
        stage: "config",
        error: `SMTP is not configured. Missing: ${summary.missing.join(", ")}.`,
        summary
      },
      { status: 400 }
    );
  }

  const recipient = auth.user.email;

  // Stage 1 - connect and authenticate.
  try {
    await verifyEmailTransport();
  } catch (error) {
    console.error("Test email: SMTP verification failed.", error);
    return NextResponse.json(
      { ok: false, stage: "connection", ...describeMailError(error), summary },
      { status: 502 }
    );
  }

  // Stage 2 - actually deliver a message.
  const sentAt = new Date();

  try {
    await sendEmail({
      to: [recipient],
      subject: "Test email from the Room Reservation Platform",
      text: [
        "This is a test message from the Room Reservation Platform.",
        "",
        "If you are reading it, outgoing email is working correctly and",
        "booking notifications and meeting reminders will be delivered.",
        "",
        `Sent: ${sentAt.toISOString()}`,
        `Server: ${summary.host}:${summary.port}`
      ].join("\n"),
      html: `
        <div style="font-family: Arial, sans-serif; color: #0f172a; line-height: 1.6;">
          <h2 style="margin-bottom: 12px;">Email is working</h2>
          <p>This is a test message from the Room Reservation Platform.</p>
          <p>If you are reading it, outgoing email is configured correctly and
             booking notifications and meeting reminders will be delivered.</p>
          <p style="color: #64748b; font-size: 12px; margin-top: 20px;">
            Sent: ${sentAt.toISOString()}<br />
            Server: ${summary.host}:${summary.port}
          </p>
        </div>
      `
    });
  } catch (error) {
    console.error("Test email: delivery failed.", error);
    return NextResponse.json(
      { ok: false, stage: "send", ...describeMailError(error), summary },
      { status: 502 }
    );
  }

  return NextResponse.json({ ok: true, recipient, sentAt: sentAt.toISOString(), summary });
}
