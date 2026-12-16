// The backup channel: a plain email through the SMTP account named in the environment (ALERT_SMTP_HOST,
// ALERT_SMTP_PORT, ALERT_SMTP_USER, ALERT_SMTP_PASSWORD, ALERT_FROM, ALERT_TO). Nothing is stored in the repo.
import nodemailer, { type Transporter } from 'nodemailer';
import type { EmailMessage, EmailSender } from './types';

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
  to: string;
}

/** All six values or nothing: a half-filled setup counts as "email not configured". */
export function smtpFromEnv(env: NodeJS.ProcessEnv): SmtpConfig | null {
  const host = env.ALERT_SMTP_HOST?.trim();
  const user = env.ALERT_SMTP_USER?.trim();
  const password = env.ALERT_SMTP_PASSWORD;
  const to = env.ALERT_TO?.trim();
  if (!host || !user || !password || !to) return null;
  return { host, port: Number(env.ALERT_SMTP_PORT || 587), user, password, from: env.ALERT_FROM?.trim() || user, to };
}

/** Gmail-style SMTP: STARTTLS on 587, TLS from the start on 465. */
export function smtpTransport(cfg: SmtpConfig) {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.port === 465,
    requireTLS: cfg.port !== 465,
    auth: { user: cfg.user, pass: cfg.password },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
}

/** `transport` is for tests (nodemailer's JSON transport); the server always uses the real SMTP one. */
export function createSmtpEmailSender(cfg: SmtpConfig, transport: Pick<Transporter, 'sendMail'> = smtpTransport(cfg)): EmailSender {
  return {
    to: cfg.to,
    async send(m: EmailMessage) {
      await transport.sendMail({ from: cfg.from, to: cfg.to, subject: m.subject, text: m.text, html: m.html });
    },
  };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The reminder mail: white card, Inter (system fallback), one plain button. Inline CSS only (mail clients drop the rest). */
export function reminderEmail(o: { title: string; when: string; place: string | null; link: string | null }): EmailMessage {
  const text = [o.title, o.when + (o.place ? ` · ${o.place}` : ''), o.link ?? ''].filter(Boolean).join('\n');
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f2f2f7;font-family:Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1c1e">
<div style="max-width:440px;margin:0 auto;background:#ffffff;border-radius:18px;padding:22px 24px;border:1px solid #e5e5ea">
<div style="font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#8e8e93;margin-bottom:8px">Atlas reminder</div>
<div style="font-size:20px;font-weight:600;line-height:1.3;margin-bottom:6px">${esc(o.title)}</div>
<div style="font-size:15px;color:#3a3a3c">${esc(o.when)}${o.place ? ` &middot; ${esc(o.place)}` : ''}</div>
${o.link ? `<div style="margin-top:18px"><a href="${esc(o.link)}" style="display:inline-block;background:#0a84ff;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:10px 18px;border-radius:12px">Open in Atlas</a></div>` : ''}
</div>
<div style="max-width:440px;margin:12px auto 0;font-size:12px;color:#8e8e93;text-align:center">Sent because no device got the notification.</div>
</body></html>`;
  return { subject: `Reminder: ${o.title}`, text, html };
}
