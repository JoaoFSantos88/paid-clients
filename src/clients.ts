import { z } from "zod";
import { CONTRACT_TYPES, isIsoDate, schedule, type Contract, type Schedule } from "./schedule";

export interface ClientRow extends Contract {
  id: number;
  company: string;
  contact_name: string;
  contact_email: string;
  amount_cents: number | null;
  currency: string;
  reminder_emails: string;
  notes: string;
  reminder_sent_for: string | null;
  created_at: string;
  updated_at: string;
}

export type ClientView = ClientRow & Schedule;

const isoDate = z.string().refine(isIsoDate, "must be a date as YYYY-MM-DD");

export function parseEmailList(raw: string): string[] {
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const emailList = z
  .string()
  .max(1000)
  .refine((s) => parseEmailList(s).every((e) => z.email().safeParse(e).success), "must be email addresses separated by commas");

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

export function view(row: ClientRow, today: string, days: number): ClientView {
  return { ...row, ...schedule(row, today, days) };
}

export async function listClients(db: D1Database): Promise<ClientRow[]> {
  const { results } = await db.prepare("SELECT * FROM clients ORDER BY company COLLATE NOCASE").all<ClientRow>();
  return results;
}

export async function getClient(db: D1Database, id: number): Promise<ClientRow | null> {
  return db.prepare("SELECT * FROM clients WHERE id = ?").bind(id).first<ClientRow>();
}

export async function createClient(db: D1Database, c: ClientInputT): Promise<ClientRow> {
  const row = await db
    .prepare(
      `INSERT INTO clients (company, contact_name, contact_email, contract_type, amount_cents, currency, start_date, end_date, reminder_emails, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    )
    .bind(c.company, c.contact_name, c.contact_email, c.contract_type, c.amount_cents, c.currency, c.start_date, c.end_date, c.reminder_emails, c.notes)
    .first<ClientRow>();
  if (row === null) throw new Error("insert returned no row");
  return row;
}

export async function updateClient(db: D1Database, id: number, c: ClientInputT): Promise<ClientRow | null> {
  return db
    .prepare(
      `UPDATE clients SET company = ?, contact_name = ?, contact_email = ?, contract_type = ?, amount_cents = ?, currency = ?,
         start_date = ?, end_date = ?, reminder_emails = ?, notes = ?, updated_at = datetime('now')
       WHERE id = ? RETURNING *`,
    )
    .bind(c.company, c.contact_name, c.contact_email, c.contract_type, c.amount_cents, c.currency, c.start_date, c.end_date, c.reminder_emails, c.notes, id)
    .first<ClientRow>();
}

export async function deleteClient(db: D1Database, id: number): Promise<boolean> {
  const res = await db.prepare("DELETE FROM clients WHERE id = ?").bind(id).run();
  return res.meta.changes > 0;
}

export function formatAmount(cents: number | null, currency: string): string {
  if (cents === null) return "amount not set";
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}
