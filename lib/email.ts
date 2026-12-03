import nodemailer from "nodemailer";

type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  auth: { user: string; pass: string };
  from: string;
};

const REQUIRED_KEYS = ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"] as const;

function readSmtpConfig(): SmtpConfig | null {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT ?? 587);
  const secureSetting = process.env.SMTP_SECURE?.trim().toLowerCase();
  const secure =
    secureSetting === "true"
      ? true
      : secureSetting === "false"
        ? false
        : port === 465;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM;

  if (!host || !user || !pass || !from || Number.isNaN(port)) {
    return null;
  }

  return {
    host,
    port,
    secure,
    auth: {
      user,
      pass
    },
    from
  };
}

function createTransporter(config: SmtpConfig) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.auth
  });
}

export function isEmailConfigured() {
  return Boolean(readSmtpConfig());
}

/**
 * A non-secret view of the current SMTP settings, for the admin diagnostics
 * screen. The password is never included, and never should be: this is
 * rendered in the browser.
 */
export function getSmtpSummary() {
  const config = readSmtpConfig();

  if (!config) {
    return {
      configured: false as const,
      missing: REQUIRED_KEYS.filter((key) => !process.env[key]?.trim()),
      warnings: [] as string[]
    };
  }

  // Misconfigurations that connect but then hang or get rejected, rather than
  // failing loudly. Worth surfacing before someone waits on a timeout.
  const warnings: string[] = [];

  if (config.port === 587 && config.secure) {
    warnings.push(
      "Port 587 expects STARTTLS, so SMTP_SECURE should be false. With true, the connection usually hangs until it times out."
    );
  }

  if (config.port === 465 && !config.secure) {
    warnings.push("Port 465 expects implicit TLS, so SMTP_SECURE should be true.");
  }

  if (!/<[^>]+@[^>]+>/.test(config.from) && !/^[^@\s]+@[^@\s]+$/.test(config.from.trim())) {
    warnings.push(
      'SMTP_FROM should be either a bare address or the form: Display Name <address@example.com>.'
    );
  }

  return {
    configured: true as const,
    host: config.host,
    port: config.port,
    secure: config.secure,
    user: config.auth.user,
    from: config.from,
    warnings
  };
}

/**
 * Opens a connection and authenticates without sending anything. This splits a
 * credential problem (which fails here) from a delivery problem (which fails
 * at send), so the error message points at the real cause.
 */
export async function verifyEmailTransport() {
  const config = readSmtpConfig();

  if (!config) {
    throw new Error("SMTP is not configured. Please set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and SMTP_FROM.");
  }

  await createTransporter(config).verify();
}

export async function sendEmail(params: {
  to: string[];
  subject: string;
  text: string;
  html: string;
}) {
  const config = readSmtpConfig();

  if (!config) {
    throw new Error("SMTP is not configured. Please set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and SMTP_FROM.");
  }

  return createTransporter(config).sendMail({
    from: config.from,
    to: params.to.join(", "),
    subject: params.subject,
    text: params.text,
    html: params.html
  });
}
