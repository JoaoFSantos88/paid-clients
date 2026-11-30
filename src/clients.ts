import { z } from "zod";
import { CONTRACT_TYPES, isIsoDate, schedule, type Schedule } from "./schedule.ts";

const isoDate = z.string().refine(isIsoDate, "must be a date as YYYY-MM-DD");

export function parseEmailList(raw: string): string[] {
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function isEmail(s: string): boolean {
  return z.email().safeParse(s).success;
}

const emailList = z
  .string()
  .max(1000)
  .refine((s) => parseEmailList(s).every(isEmail), "must be email addresses separated by commas");

export const ClientInput = z
  .object({
    company: z.string().trim().min(1, "is required").max(200),
    contact_name: z.string().trim().max(200).default(""),
    contact_email: z.union([z.literal(""), z.email()]).default(""),
    contract_type: z.enum(CONTRACT_TYPES),
    amount_cents: z.number().int().min(0).nullable().default(null),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "must be a 3-letter code"),
    start_date: isoDate,
    end_date: isoDate.nullable().default(null),
    reminder_emails: emailList.default(""),
    notes: z.string().max(5000).default(""),
  })
  .refine((c) => c.end_date === null || c.end_date > c.start_date, {
    message: "must be after the start date",
    path: ["end_date"],
  });

export type ClientInputT = z.infer<typeof ClientInput>;

export type Client = ClientInputT & { id: number; created_at: string; updated_at: string };

export type ClientView = Client & Schedule;

export function view(c: Client, today: string, days: number): ClientView {
  return { ...c, ...schedule(c, today, days) };
}

export interface ClientsFile {
  next_id: number;
  clients: Client[];
}

export interface Settings {
  owner_email: string;
  reminder_days: number;
  default_currency: string;
  timezone: string;
}

export const DEFAULT_SETTINGS: Settings = {
  owner_email: "",
  reminder_days: 30,
  default_currency: "EUR",
  timezone: "Europe/London",
};

export interface LogEntry {
  at: string;
  client_id: number | null;
  kind: "auto" | "manual";
  recipients: string;
  subject: string;
  status: string;
  detail?: string;
}

export interface AutoFile {
  sent_for: Record<string, string>;
  log: LogEntry[];
}

export interface SentFile {
  log: LogEntry[];
}

export function formatAmount(cents: number | null, currency: string): string {
  if (cents === null) return "amount not set";
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}
