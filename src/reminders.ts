import { formatAmount, parseEmailList, type AutoFile, type Client, type Settings } from "./clients.ts";
import { autoReminderDue } from "./schedule.ts";

const LABELS: Record<Client["contract_type"], string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  annual: "Annual",
  one_off: "One-off",
};

export interface DueReminder {
  client: Client;
  lastPayment: string;
  emailTo: string[];
  subject: string;
  body: string;
}

export function dueReminders(clients: Client[], auto: AutoFile, settings: Settings, today: string): DueReminder[] {
  const out: DueReminder[] = [];
  for (const c of clients) {
    const last = autoReminderDue(c, auto.sent_for[String(c.id)] ?? null, today, settings.reminder_days);
    if (last === null) continue;
    const days = Math.round((Date.parse(last) - Date.parse(today)) / 86_400_000);
    const when = days === 0 ? "today" : `in ${days} day${days === 1 ? "" : "s"}`;
    const extra = parseEmailList(c.reminder_emails);
    const emailTo = extra.length > 0 ? extra : settings.owner_email ? [settings.owner_email] : [];
    const contact = [c.contact_name, c.contact_email].filter(Boolean).join(" ");
    out.push({
      client: c,
      lastPayment: last,
      emailTo,
      subject: `${c.company}: last scheduled payment ${when} (${last})`,
      body: [
        `${c.company}'s last scheduled payment is on ${last}, ${when}.`,
        "",
        `Contract: ${LABELS[c.contract_type]}, ${formatAmount(c.amount_cents, c.currency)} per payment`,
        `Started: ${c.start_date}`,
        `Ends: ${c.end_date ?? "no end date"}`,
        ...(contact ? [`Contact: ${contact}`] : []),
        "",
        "Now is a good time to talk about renewal.",
      ].join("\n"),
    });
  }
  return out;
}
