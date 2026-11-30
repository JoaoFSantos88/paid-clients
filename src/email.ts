import type { Env } from "./env";

export interface Outgoing {
  to: string[];
  subject: string;
  body: string;
}

export type SendResult =
  | { status: "sent"; providerId: string | null }
  | { status: "dry_run" }
  | { status: "failed"; error: string };

export async function sendEmail(env: Env, mail: Outgoing): Promise<SendResult> {
  if (env.EMAIL_DRY_RUN === "1") {
    console.log("EMAIL_DRY_RUN", JSON.stringify(mail));
    return { status: "dry_run" };
  }
  if (!env.RESEND_API_KEY) return { status: "failed", error: "RESEND_API_KEY is not set" };
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.MAIL_FROM,
        to: mail.to,
        reply_to: env.OWNER_EMAIL,
        subject: mail.subject,
        text: mail.body,
      }),
    });
    const text = await res.text();
    if (!res.ok) return { status: "failed", error: `Resend ${res.status}: ${text.slice(0, 300)}` };
    let id: string | null = null;
    try {
      const parsed = JSON.parse(text) as { id?: unknown };
      id = typeof parsed.id === "string" ? parsed.id : null;
    } catch {
      id = null;
    }
    return { status: "sent", providerId: id };
  } catch (err) {
    return { status: "failed", error: err instanceof Error ? err.message : String(err) };
  }
}

export async function logReminder(
  db: D1Database,
  clientId: number | null,
  kind: "auto" | "manual",
  mail: Outgoing,
  result: SendResult,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO reminders (client_id, kind, recipients, subject, body, status, provider_id, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      clientId,
      kind,
      mail.to.join(", "),
      mail.subject,
      mail.body,
      result.status,
      result.status === "sent" ? result.providerId : null,
      result.status === "failed" ? result.error : null,
    )
    .run();
}
