import { formatAmount, listClients, parseEmailList, type ClientRow } from "./clients";
import { logReminder, sendEmail, type Outgoing } from "./email";
import { reminderDays, type Env } from "./env";
import { autoReminderDue, todayIn } from "./schedule";

const LABELS: Record<ClientRow["contract_type"], string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  annual: "Annual",
  one_off: "One-off",
};

export function autoReminderMail(env: Env, c: ClientRow, lastPayment: string, today: string): Outgoing {
  const recipients = parseEmailList(c.reminder_emails);
  const days = Math.round((Date.parse(lastPayment) - Date.parse(today)) / 86_400_000);
  const when = days === 0 ? "today" : `in ${days} day${days === 1 ? "" : "s"}`;
  return {
    to: recipients.length > 0 ? recipients : [env.OWNER_EMAIL],
    subject: `${c.company}: last scheduled payment ${when} (${lastPayment})`,
    body: [
      `${c.company}'s last scheduled payment is on ${lastPayment}, ${when}.`,
      "",
      `Contract: ${LABELS[c.contract_type]}, ${formatAmount(c.amount_cents, c.currency)} per payment`,
      `Started: ${c.start_date}`,
      `Ends: ${c.end_date ?? "no end date"}`,
      c.contact_name || c.contact_email ? `Contact: ${[c.contact_name, c.contact_email].filter(Boolean).join(" ")}` : "",
      "",
      "Now is a good time to talk about renewal.",
    ]
      .filter((line, i, all) => !(line === "" && all[i - 1] === ""))
      .join("\n"),
  };
}

export interface RunSummary {
  today: string;
  checked: number;
  sent: number;
  failed: number;
}

export async function runAutoReminders(env: Env, now: Date = new Date()): Promise<RunSummary> {
  const today = todayIn(env.TIMEZONE, now);
  const days = reminderDays(env);
  const clients = await listClients(env.DB);
  const summary: RunSummary = { today, checked: clients.length, sent: 0, failed: 0 };
  for (const c of clients) {
    const last = autoReminderDue(c, today, days);
    if (last === null) continue;
    const claim = await env.DB.prepare(
      "UPDATE clients SET reminder_sent_for = ? WHERE id = ? AND reminder_sent_for IS ?",
    )
      .bind(last, c.id, c.reminder_sent_for)
      .run();
    if (claim.meta.changes !== 1) continue;
    const mail = autoReminderMail(env, c, last, today);
    const result = await sendEmail(env, mail);
    await logReminder(env.DB, c.id, "auto", mail, result);
    if (result.status === "failed") {
      summary.failed++;
      await env.DB.prepare("UPDATE clients SET reminder_sent_for = ? WHERE id = ? AND reminder_sent_for = ?")
        .bind(c.reminder_sent_for, c.id, last)
        .run();
    } else {
      summary.sent++;
    }
  }
  return summary;
}
