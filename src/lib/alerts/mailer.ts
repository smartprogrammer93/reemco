/**
 * Email delivery for price alerts (plan §5.4): an SMTP provider configured by
 * environment, and nothing else.
 *
 * `Mailer` is the seam the tests use — no network in a test. `smtpMailer`
 * returns null when the host has no SMTP configuration, and every caller then
 * skips sending instead of failing: an unconfigured box still ingests, reads
 * and serves the catalog.
 *
 * Env (either form):
 *   SMTP_URL=smtps://user:pass@smtp.example.com:465
 *   SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS
 *   REEMCO_ALERT_FROM=Reemco <alerts@example.com>   (required to send)
 */
import nodemailer from "nodemailer";

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  send(message: OutboundEmail): Promise<void>;
}

export interface SmtpConfig {
  url?: string;
  host?: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : fallback;
}

/** Read SMTP settings from the environment; null when they are incomplete. */
export function smtpConfigFromEnv(env: Record<string, string | undefined> = process.env): SmtpConfig | null {
  const from = (env.REEMCO_ALERT_FROM ?? "").trim();
  if (from === "") return null;
  const url = (env.SMTP_URL ?? "").trim();
  if (url !== "") return { url, port: 587, secure: false, from };
  const host = (env.SMTP_HOST ?? "").trim();
  if (host === "") return null;
  const secure = (env.SMTP_SECURE ?? "").trim().toLowerCase() === "true";
  const port = positiveInt(env.SMTP_PORT, secure ? 465 : 587);
  const user = (env.SMTP_USER ?? "").trim() || undefined;
  const pass = (env.SMTP_PASS ?? "").trim() || undefined;
  return { host, port, secure, user, pass, from };
}

export function createSmtpMailer(config: SmtpConfig): Mailer {
  const transport = config.url
    ? nodemailer.createTransport(config.url)
    : nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth: config.user ? { user: config.user, pass: config.pass } : undefined,
      });
  return {
    async send(message) {
      await transport.sendMail({
        from: config.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
    },
  };
}

/** The configured SMTP mailer, or null when this host cannot send email. */
export function smtpMailer(env: Record<string, string | undefined> = process.env): Mailer | null {
  const config = smtpConfigFromEnv(env);
  return config ? createSmtpMailer(config) : null;
}
