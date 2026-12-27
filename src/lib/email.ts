// Email: configurable providers, outbox with idempotency, queue sending.
// Providers: ZeptoMail API, ZeptoMail SMTP preset, custom SMTP,
// Google Workspace SMTP (app password). Gmail API OAuth is Phase 2.

import { connect } from "cloudflare:sockets";
import { Env, esc, getSettings } from "./core";
import { isHtmlContent, richTextPlain, sanitizeRichHtml } from "./richtext";
import { unsubscribeUrl } from "./compliance";

export const EMAIL_SETTING_KEYS = [
  "email_provider", // zeptomail_api | zeptomail_smtp | custom_smtp | gws_smtp
  "email_from_name",
  "email_from_address",
  "email_reply_to",
  "zeptomail_region", // in | com | eu
  "zeptomail_api_key",
  "zeptomail_webhook_secret",
  "smtp_host",
  "smtp_port",
  "smtp_username",
  "smtp_password",
  "smtp_encryption", // starttls | ssl
  "email_template_subject",
  "email_template_body",
];

export const DEFAULT_TEMPLATE_SUBJECT = "Your download is ready — {{store_name}}";
export const DEFAULT_TEMPLATE_BODY = `Hi {{customer_name}},

Thank you for your order {{order_number}} at {{store_name}}.

Your download links (valid for 72 hours, up to 5 downloads each):
{{download_links}}

If a link expires, reply to this email and we will resend it.

— {{store_name}}`;

export function renderTemplate(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "");
}

// Rich-text delivery template (Milestone E): when the owner edits
// the body in the WYSIWYG editor it is stored as sanitised HTML.
// Variables are substituted AFTER sanitisation with escaped values,
// so order data can never inject markup; {{download_links}} becomes
// real anchors. Plain-text templates keep the exact old behaviour
// (html = null, caller derives HTML from text as before).
export function renderEmailTemplate(
  template: string,
  vars: Record<string, string>,
  links: Array<{ filename: string; url: string }>,
): { text: string; html: string | null } {
  if (!isHtmlContent(template)) {
    return { text: renderTemplate(template, vars), html: null };
  }
  const withPlaceholders = template.replace(
    /\{\{(\w+)\}\}/g,
    (_, k) => `SSVAR_${k}`,
  );
  let html = sanitizeRichHtml(withPlaceholders);
  const linksHtml = links
    .map((l) => `<a href="${esc(l.url)}">${esc(l.filename)}</a>`)
    .join("<br>");
  html = html.replace(/SSVAR_(\w+)/g, (_, k: string) =>
    k === "download_links" ? linksHtml : esc(vars[k] ?? ""),
  );
  const text = renderTemplate(richTextPlain(template), vars);
  return {
    text,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.6;color:#1c1917;max-width:560px;margin:0 auto;padding:24px">${html}</div>`,
  };
}

function textToHtml(text: string): string {
  const escaped = text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const linked = escaped.replace(
    /(https?:\/\/[^\s<]+)/g,
    '<a href="$1">$1</a>',
  );
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.6;color:#1c1917;max-width:560px;margin:0 auto;padding:24px">${linked.replaceAll("\n", "<br>")}</div>`;
}

export async function enqueueEmail(
  env: Env,
  mail: {
    idempotencyKey: string;
    to: string;
    subject: string;
    textBody: string;
    htmlBody?: string | null;
    kind?: string;
    orderId?: string | null;
    origin?: string; // required for marketing mail (unsubscribe link)
  },
): Promise<string> {
  const suppressed = await env.DB.prepare(
    "SELECT email FROM suppressions WHERE email = ?",
  )
    .bind(mail.to.toLowerCase())
    .first();
  const id = crypto.randomUUID();
  const status = suppressed ? "suppressed" : "queued";
  // Marketing mail always carries a signed one-click unsubscribe link.
  // Suppressed addresses (unsubscribed, bounced, complained) are never sent
  // to, whatever the kind; transactional delivery to a suppressed address
  // is recorded as suppressed so the seller can see and fix it.
  let textBody = mail.textBody;
  if ((mail.kind ?? "transactional") === "marketing") {
    const link = mail.origin
      ? await unsubscribeUrl(env, mail.origin, mail.to)
      : "/unsubscribe (set origin when enqueueing marketing mail)";
    if (!textBody.includes("/unsubscribe")) {
      textBody += `\n\n---\nYou are receiving this because you bought from or subscribed to this store. Unsubscribe: ${link}`;
    }
  }
  await env.DB.prepare(
    `INSERT OR IGNORE INTO email_outbox
       (id, idempotency_key, to_email, subject, html_body, text_body, kind, status, order_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      mail.idempotencyKey,
      mail.to.toLowerCase(),
      mail.subject,
      mail.htmlBody ?? textToHtml(textBody),
      textBody,
      mail.kind ?? "transactional",
      status,
      mail.orderId ?? null,
    )
    .run();
  const row = await env.DB.prepare(
    "SELECT id, status FROM email_outbox WHERE idempotency_key = ?",
  )
    .bind(mail.idempotencyKey)
    .first<{ id: string; status: string }>();
  if (row && row.status === "queued") {
    await env.EMAIL_QUEUE.send({ outboxId: row.id });
  }
  return row?.id ?? id;
}

interface SmtpConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  encryption: "starttls" | "ssl";
}

function smtpConfigFromSettings(s: Record<string, string>): SmtpConfig {
  const provider = s.email_provider || "zeptomail_api";
  if (provider === "zeptomail_smtp") {
    const region = s.zeptomail_region || "in";
    return {
      host: s.smtp_host || `smtp.zeptomail.${region}`,
      port: Number(s.smtp_port || 587),
      username: s.smtp_username || "emailapikey",
      password: s.zeptomail_api_key || s.smtp_password,
      encryption: (s.smtp_encryption as "starttls" | "ssl") || "starttls",
    };
  }
  if (provider === "gws_smtp") {
    return {
      host: s.smtp_host || "smtp.gmail.com",
      port: Number(s.smtp_port || 587),
      username: s.smtp_username,
      password: s.smtp_password,
      encryption: (s.smtp_encryption as "starttls" | "ssl") || "starttls",
    };
  }
  return {
    host: s.smtp_host,
    port: Number(s.smtp_port || 587),
    username: s.smtp_username,
    password: s.smtp_password,
    encryption: (s.smtp_encryption as "starttls" | "ssl") || "starttls",
  };
}

function b64(input: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(input)));
}

// Minimal SMTP client over Workers TCP sockets. Port 25 is blocked by
// Cloudflare; submission ports 465 (implicit TLS) and 587 (STARTTLS) work.
class SmtpClient {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private buffer = "";
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();

  constructor(private socket: Socket) {
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
  }

  async readReply(): Promise<{ code: number; text: string }> {
    for (;;) {
      const lines = this.buffer.split("\r\n");
      // Complete reply: a line like "250 text" (space after code), and
      // it is not a continuation "250-text".
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i])) {
          const text = lines.slice(0, i + 1).join("\n");
          this.buffer = lines.slice(i + 1).join("\r\n");
          return { code: Number(lines[i].slice(0, 3)), text };
        }
      }
      const { value, done } = await this.reader.read();
      if (done) throw new Error("SMTP connection closed unexpectedly");
      this.buffer += this.decoder.decode(value, { stream: true });
    }
  }

  async command(cmd: string, expect: number[]): Promise<string> {
    await this.writer.write(this.encoder.encode(cmd + "\r\n"));
    const reply = await this.readReply();
    if (!expect.includes(reply.code)) {
      throw new Error(`SMTP ${cmd.split(" ")[0]} failed: ${reply.text}`);
    }
    return reply.text;
  }

  upgradeTls(): SmtpClient {
    const tlsSocket = this.socket.startTls();
    return new SmtpClient(tlsSocket);
  }

  async close(): Promise<void> {
    try {
      await this.writer.write(this.encoder.encode("QUIT\r\n"));
    } catch {
      // ignore
    }
    try {
      await this.socket.close();
    } catch {
      // ignore
    }
  }
}

async function smtpSend(
  cfg: SmtpConfig,
  mail: { from: string; fromName: string; replyTo: string; to: string; subject: string; html: string; text: string },
): Promise<string> {
  if (!cfg.host || !cfg.username || !cfg.password) {
    throw new Error("SMTP settings incomplete (host, username, password required)");
  }
  if (cfg.port === 25) {
    throw new Error("Port 25 is blocked on Cloudflare Workers. Use 587 (STARTTLS) or 465 (SSL).");
  }
  let socket: Socket;
  if (cfg.encryption === "ssl") {
    socket = connect(
      { hostname: cfg.host, port: cfg.port },
      { secureTransport: "on", allowHalfOpen: false },
    );
  } else {
    socket = connect(
      { hostname: cfg.host, port: cfg.port },
      { secureTransport: "starttls", allowHalfOpen: false },
    );
  }
  let client = new SmtpClient(socket);
  try {
    const greeting = await client.readReply();
    if (greeting.code !== 220) throw new Error(`SMTP greeting: ${greeting.text}`);
    await client.command("EHLO shelfstack", [250]);
    if (cfg.encryption === "starttls") {
      await client.command("STARTTLS", [220]);
      client = client.upgradeTls();
      await client.command("EHLO shelfstack", [250]);
    }
    await client.command("AUTH LOGIN", [334]);
    await client.command(b64(cfg.username), [334]);
    await client.command(b64(cfg.password), [235]);
    await client.command(`MAIL FROM:<${mail.from}>`, [250]);
    await client.command(`RCPT TO:<${mail.to}>`, [250, 251]);
    await client.command("DATA", [354]);
    const boundary = `----shelfstack-${crypto.randomUUID()}`;
    const headers = [
      `From: ${mail.fromName ? `${mail.fromName} <${mail.from}>` : mail.from}`,
      `To: <${mail.to}>`,
      mail.replyTo ? `Reply-To: <${mail.replyTo}>` : "",
      `Subject: ${mail.subject}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@shelfstack>`,
      "MIME-Version: 1.0",
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ]
      .filter(Boolean)
      .join("\r\n");
    const body = [
      headers,
      "",
      `--${boundary}`,
      'Content-Type: text/plain; charset="utf-8"',
      "",
      mail.text,
      `--${boundary}`,
      'Content-Type: text/html; charset="utf-8"',
      "",
      mail.html,
      `--${boundary}--`,
      ".",
    ].join("\r\n");
    const reply = await client.command(body, [250]);
    const idMatch = reply.match(/id[=:\s]+([A-Za-z0-9._-]+)/i);
    return idMatch?.[1] ?? "";
  } finally {
    await client.close();
  }
}

async function zeptomailApiSend(
  s: Record<string, string>,
  mail: { from: string; fromName: string; replyTo: string; to: string; subject: string; html: string; text: string },
): Promise<string> {
  const region = s.zeptomail_region || "in";
  if (!s.zeptomail_api_key) throw new Error("ZeptoMail API key not configured");
  const res = await fetch(`https://api.zeptomail.${region}/v1.1/email`, {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: `Zoho-enczapikey ${s.zeptomail_api_key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: { address: mail.from, name: mail.fromName || undefined },
      to: [{ email_address: { address: mail.to } }],
      reply_to: mail.replyTo ? [{ address: mail.replyTo }] : undefined,
      subject: mail.subject,
      htmlbody: mail.html,
      textbody: mail.text,
      track_clicks: true,
      track_opens: true,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    data?: Array<{ message_id?: string }>;
    message?: string;
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(
      `ZeptoMail API ${res.status}: ${data.error?.message ?? data.message ?? "send failed"}`,
    );
  }
  return data.data?.[0]?.message_id ?? "";
}

export async function sendViaProvider(
  env: Env,
  mail: { to: string; subject: string; html: string; text: string },
): Promise<{ provider: string; messageId: string }> {
  const s = await getSettings(env, EMAIL_SETTING_KEYS);
  const provider = s.email_provider || "zeptomail_api";
  const from = s.email_from_address;
  if (!from) throw new Error("From address not configured in email settings");
  const full = {
    ...mail,
    from,
    fromName: s.email_from_name || "",
    replyTo: s.email_reply_to || "",
  };
  if (provider === "zeptomail_api") {
    return { provider, messageId: await zeptomailApiSend(s, full) };
  }
  return { provider, messageId: await smtpSend(smtpConfigFromSettings(s), full) };
}

export async function processOutboxMessage(
  env: Env,
  outboxId: string,
): Promise<"sent" | "retry" | "failed" | "skip"> {
  const row = await env.DB.prepare("SELECT * FROM email_outbox WHERE id = ?")
    .bind(outboxId)
    .first<{
      id: string;
      to_email: string;
      subject: string;
      html_body: string;
      text_body: string;
      status: string;
      attempts: number;
    }>();
  if (!row || row.status === "sent" || row.status === "suppressed") return "skip";
  // Atomic claim: only one queue delivery sends a given outbox row.
  // A claim older than 10 minutes is reclaimable (crashed sender).
  const claim = await env.DB.prepare(
    `UPDATE email_outbox SET status = 'sending', claimed_at = datetime('now'),
       updated_at = datetime('now')
     WHERE id = ? AND (status = 'queued'
       OR (status = 'sending' AND (claimed_at IS NULL OR claimed_at < datetime('now', '-10 minutes'))))`,
  ).bind(row.id).run().catch(() => null);
  if (!claim || (claim.meta.changes ?? 0) === 0) return "skip";
  try {
    const { provider, messageId } = await sendViaProvider(env, {
      to: row.to_email,
      subject: row.subject,
      html: row.html_body,
      text: row.text_body,
    });
    await env.DB.prepare(
      `UPDATE email_outbox SET status = 'sent', provider = ?, provider_message_id = ?,
         attempts = attempts + 1, sent_at = datetime('now'), updated_at = datetime('now'), last_error = ''
       WHERE id = ?`,
    )
      .bind(provider, messageId, row.id)
      .run();
    return "sent";
  } catch (err) {
    const attempts = row.attempts + 1;
    const failed = attempts >= 5;
    await env.DB.prepare(
      `UPDATE email_outbox SET status = ?, attempts = ?, last_error = ?, updated_at = datetime('now') WHERE id = ?`,
    )
      .bind(failed ? "failed" : "queued", attempts, String(err).slice(0, 500), row.id)
      .run();
    return failed ? "failed" : "retry";
  }
}

// Test connection without sending: SMTP does a real connect + EHLO + AUTH.
// ZeptoMail API has no ping endpoint, so we verify the key is set and the
// regional host is reachable; a test email is the full proof.
export async function testEmailConnection(
  env: Env,
): Promise<{ ok: boolean; detail: string }> {
  const s = await getSettings(env, EMAIL_SETTING_KEYS);
  const provider = s.email_provider || "zeptomail_api";
  try {
    if (provider === "zeptomail_api") {
      if (!s.zeptomail_api_key) return { ok: false, detail: "ZeptoMail API key is not set." };
      if (!s.email_from_address) return { ok: false, detail: "From address is not set." };
      const region = s.zeptomail_region || "in";
      const res = await fetch(`https://api.zeptomail.${region}/v1.1/email`, {
        method: "GET",
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Zoho-enczapikey ${s.zeptomail_api_key}` },
      });
      return {
        ok: res.status !== 401 && res.status !== 403,
        detail:
          res.status === 401 || res.status === 403
            ? `ZeptoMail rejected the API key (HTTP ${res.status}). Check the key and region (.${region}).`
            : `ZeptoMail host reachable and key accepted at the door (HTTP ${res.status} on a probe request). Send a test email for full proof.`,
      };
    }
    const cfg = smtpConfigFromSettings(s);
    if (!cfg.host || !cfg.username || !cfg.password) {
      return { ok: false, detail: "SMTP host, username and password are required." };
    }
    if (cfg.port === 25) {
      return { ok: false, detail: "Port 25 is blocked on Cloudflare Workers. Use 587 or 465." };
    }
    let socket: Socket;
    if (cfg.encryption === "ssl") {
      socket = connect({ hostname: cfg.host, port: cfg.port }, { secureTransport: "on", allowHalfOpen: false });
    } else {
      socket = connect({ hostname: cfg.host, port: cfg.port }, { secureTransport: "starttls", allowHalfOpen: false });
    }
    let client = new SmtpClient(socket);
    try {
      const greeting = await client.readReply();
      if (greeting.code !== 220) return { ok: false, detail: `SMTP greeting: ${greeting.text}` };
      await client.command("EHLO shelfstack", [250]);
      if (cfg.encryption === "starttls") {
        await client.command("STARTTLS", [220]);
        client = client.upgradeTls();
        await client.command("EHLO shelfstack", [250]);
      }
      await client.command("AUTH LOGIN", [334]);
      await client.command(b64(cfg.username), [334]);
      await client.command(b64(cfg.password), [235]);
      return { ok: true, detail: `Connected to ${cfg.host}:${cfg.port} and authenticated as ${cfg.username}.` };
    } finally {
      await client.close();
    }
  } catch (err) {
    return { ok: false, detail: String(err).slice(0, 400) };
  }
}

async function dnsTxt(name: string): Promise<string[]> {
  const res = await fetch(
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`,
    { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(5000) },
  );
  if (!res.ok) return [];
  const data = (await res.json()) as { Answer?: Array<{ data: string }> };
  return (data.Answer ?? []).map((a) => a.data.replaceAll('"', ""));
}

export async function checkEmailDns(
  domain: string,
  dkimSelector: string,
): Promise<Array<{ check: string; ok: boolean; detail: string }>> {
  const results: Array<{ check: string; ok: boolean; detail: string }> = [];
  try {
    const spf = await dnsTxt(domain);
    const spfRecord = spf.find((r) => r.startsWith("v=spf1"));
    results.push({
      check: "SPF",
      ok: Boolean(spfRecord),
      detail: spfRecord ?? `No v=spf1 TXT record on ${domain}. Add your provider's SPF include.`,
    });
  } catch {
    results.push({ check: "SPF", ok: false, detail: "DNS lookup failed." });
  }
  try {
    const dkim = await dnsTxt(`${dkimSelector}._domainkey.${domain}`);
    const dkimRecord = dkim.find((r) => r.includes("v=DKIM1") || r.includes("p="));
    results.push({
      check: `DKIM (${dkimSelector})`,
      ok: Boolean(dkimRecord),
      detail: dkimRecord
        ? "DKIM public key found."
        : `No DKIM record at ${dkimSelector}._domainkey.${domain}. Check the selector your provider gave you.`,
    });
  } catch {
    results.push({ check: "DKIM", ok: false, detail: "DNS lookup failed." });
  }
  try {
    const dmarc = await dnsTxt(`_dmarc.${domain}`);
    const dmarcRecord = dmarc.find((r) => r.startsWith("v=DMARC1"));
    results.push({
      check: "DMARC",
      ok: Boolean(dmarcRecord),
      detail: dmarcRecord ?? `No DMARC record at _dmarc.${domain}. Add v=DMARC1; p=none; to start monitoring.`,
    });
  } catch {
    results.push({ check: "DMARC", ok: false, detail: "DNS lookup failed." });
  }
  return results;
}
