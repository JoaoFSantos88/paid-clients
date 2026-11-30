import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type Client } from "../src/clients.ts";
import { dueReminders } from "../src/reminders.ts";

const base: Client = {
  id: 1,
  company: "Northwind Ltd",
  contact_name: "Jane Roe",
  contact_email: "jane@northwind.example",
  contract_type: "annual",
  amount_cents: 1200000,
  currency: "EUR",
  start_date: "2025-12-20",
  end_date: "2027-12-20",
  reminder_emails: "",
  notes: "",
  created_at: "",
  updated_at: "",
};

describe("dueReminders", () => {
  const settings = { ...DEFAULT_SETTINGS, owner_email: "me@example.org" };
  it("picks only clients inside the window that were not reminded for this last payment", () => {
    const clients: Client[] = [
      base,
      { ...base, id: 2, company: "Rolling Co", contract_type: "monthly", end_date: null },
      { ...base, id: 3, company: "Done Co", reminder_emails: "ops@done.example, cfo@done.example" },
      { ...base, id: 4, company: "Later Co", end_date: "2029-12-20" },
    ];
    const due = dueReminders(clients, { sent_for: { "3": "2026-12-20" }, log: [] }, settings, "2026-11-30");
    expect(due.map((d) => d.client.company)).toEqual(["Northwind Ltd"]);
    expect(due[0].lastPayment).toBe("2026-12-20");
    expect(due[0].emailTo).toEqual(["me@example.org"]);
    expect(due[0].subject).toBe("Northwind Ltd: last scheduled payment in 20 days (2026-12-20)");
  });
  it("emails the client's reminder addresses when set, and nobody when no address is known", () => {
    const withExtra = dueReminders([{ ...base, reminder_emails: "a@x.example; b@x.example" }], { sent_for: {}, log: [] }, settings, "2026-12-20");
    expect(withExtra[0].emailTo).toEqual(["a@x.example", "b@x.example"]);
    expect(withExtra[0].subject).toContain("today");
    const none = dueReminders([base], { sent_for: {}, log: [] }, DEFAULT_SETTINGS, "2026-12-01");
    expect(none[0].emailTo).toEqual([]);
  });
});
