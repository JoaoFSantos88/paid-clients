export const CONTRACT_TYPES = ["monthly", "quarterly", "annual", "one_off"] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

const STEP_MONTHS: Record<ContractType, number> = { monthly: 1, quarterly: 3, annual: 12, one_off: 0 };
const MAX_PAYMENTS = 2400;

export interface Contract {
  contract_type: ContractType;
  start_date: string;
  end_date: string | null;
}

export type Status = "upcoming" | "active" | "rolling" | "last_payment_soon" | "ended";

export interface Schedule {
  next_payment: string | null;
  last_payment: string | null;
  reminder_date: string | null;
  payments_left: number | null;
  status: Status;
}

export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function toIso(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return toIso(new Date(Date.UTC(y, m - 1, d + days)));
}

export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const total = m - 1 + months;
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return toIso(new Date(Date.UTC(year, month, Math.min(d, lastDay))));
}

export function paymentDate(c: Contract, k: number): string {
  return addMonths(c.start_date, k * STEP_MONTHS[c.contract_type]);
}

function inContract(c: Contract, date: string): boolean {
  return c.end_date === null || date < c.end_date;
}

export function lastPayment(c: Contract): string | null {
  if (c.contract_type === "one_off") return c.start_date;
  if (c.end_date === null) return null;
  let last = c.start_date;
  for (let k = 1; k < MAX_PAYMENTS; k++) {
    const next = paymentDate(c, k);
    if (!inContract(c, next)) break;
    last = next;
  }
  return last;
}

export function nextPayment(c: Contract, today: string): string | null {
  if (c.contract_type === "one_off") return c.start_date >= today ? c.start_date : null;
  for (let k = 0; k < MAX_PAYMENTS; k++) {
    const date = paymentDate(c, k);
    if (!inContract(c, date) && k > 0) return null;
    if (date >= today) return date;
  }
  return null;
}

function paymentsFrom(c: Contract, from: string | null): number | null {
  if (from === null) return 0;
  if (c.end_date === null && c.contract_type !== "one_off") return null;
  if (c.contract_type === "one_off") return 1;
  let count = 0;
  for (let k = 0; k < MAX_PAYMENTS; k++) {
    const date = paymentDate(c, k);
    if (k > 0 && !inContract(c, date)) break;
    if (date >= from) count++;
  }
  return count;
}

export function reminderDate(c: Contract, daysBefore: number): string | null {
  const last = lastPayment(c);
  return last === null ? null : addDays(last, -daysBefore);
}

export function schedule(c: Contract, today: string, daysBefore: number): Schedule {
  const last = lastPayment(c);
  const next = nextPayment(c, today);
  const remind = last === null ? null : addDays(last, -daysBefore);
  let status: Status;
  if (c.start_date > today) status = "upcoming";
  else if ((c.end_date !== null && c.end_date <= today) || next === null) status = "ended";
  else if (remind !== null && today >= remind) status = "last_payment_soon";
  else if (c.end_date === null) status = "rolling";
  else status = "active";
  return {
    next_payment: next,
    last_payment: last,
    reminder_date: remind,
    payments_left: paymentsFrom(c, next),
    status,
  };
}

export function autoReminderDue(
  c: Contract & { reminder_sent_for: string | null },
  today: string,
  daysBefore: number,
): string | null {
  const last = lastPayment(c);
  if (last === null || c.reminder_sent_for === last) return null;
  if (today < addDays(last, -daysBefore) || today > last) return null;
  return last;
}

export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
