import { describe, expect, it } from "vitest";
import { ClientInput } from "../src/clients";
import { addMonths, autoReminderDue, lastPayment, nextPayment, schedule, todayIn, type Contract } from "../src/schedule";

const c = (contract_type: Contract["contract_type"], start_date: string, end_date: string | null): Contract => ({
  contract_type,
  start_date,
  end_date,
});

describe("addMonths", () => {
  it("clamps to the end of shorter months without drifting", () => {
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2027-01-31", 2)).toBe("2027-03-31");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2027-11-15", 3)).toBe("2028-02-15");
  });
});

describe("lastPayment", () => {
  it("is the last payment date before the end date", () => {
    expect(lastPayment(c("monthly", "2027-01-01", "2028-01-01"))).toBe("2027-12-01");
    expect(lastPayment(c("quarterly", "2027-01-01", "2028-01-01"))).toBe("2027-10-01");
    expect(lastPayment(c("annual", "2027-01-01", "2030-01-01"))).toBe("2029-01-01");
    expect(lastPayment(c("monthly", "2027-01-15", "2027-03-20"))).toBe("2027-03-15");
  });
  it("is the start date for one-off contracts and for annual contracts shorter than a year", () => {
    expect(lastPayment(c("one_off", "2027-05-01", null))).toBe("2027-05-01");
    expect(lastPayment(c("annual", "2027-01-01", "2027-06-01"))).toBe("2027-01-01");
  });
  it("is null for a rolling contract with no end date", () => {
    expect(lastPayment(c("monthly", "2027-01-01", null))).toBeNull();
  });
});

describe("nextPayment", () => {
  const m = c("monthly", "2027-01-31", "2027-06-01");
  it("is today when a payment falls today, else the next date", () => {
    expect(nextPayment(m, "2027-02-28")).toBe("2027-02-28");
    expect(nextPayment(m, "2027-03-01")).toBe("2027-03-31");
  });
  it("is null after the last payment", () => {
    expect(nextPayment(m, "2027-06-01")).toBeNull();
    expect(nextPayment(m, "2027-05-30")).toBe("2027-05-31");
  });
  it("is the start date before the contract begins", () => {
    expect(nextPayment(m, "2026-12-01")).toBe("2027-01-31");
  });
});

describe("schedule status", () => {
  const q = c("quarterly", "2027-01-01", "2028-01-01");
  it("moves from upcoming to active to last_payment_soon to ended", () => {
    expect(schedule(q, "2026-12-31", 30).status).toBe("upcoming");
    expect(schedule(q, "2027-08-31", 30).status).toBe("active");
    expect(schedule(q, "2027-09-01", 30).status).toBe("last_payment_soon");
    expect(schedule(q, "2027-10-01", 30).status).toBe("last_payment_soon");
    expect(schedule(q, "2027-10-02", 30).status).toBe("ended");
    expect(schedule(q, "2028-01-01", 30).status).toBe("ended");
  });
  it("counts the payments left including the next one", () => {
    expect(schedule(q, "2027-01-01", 30).payments_left).toBe(4);
    expect(schedule(q, "2027-04-02", 30).payments_left).toBe(2);
    expect(schedule(q, "2027-10-02", 30).payments_left).toBe(0);
  });
  it("calls an open-ended contract rolling", () => {
    const s = schedule(c("monthly", "2027-01-01", null), "2027-05-10", 30);
    expect(s.status).toBe("rolling");
    expect(s.last_payment).toBeNull();
    expect(s.payments_left).toBeNull();
    expect(s.next_payment).toBe("2027-06-01");
  });
});

describe("autoReminderDue", () => {
  const a = { ...c("annual", "2027-01-01", "2029-01-01"), reminder_sent_for: null };
  it("fires from 30 days before the last payment until that day", () => {
    expect(autoReminderDue(a, "2027-12-01", 30)).toBeNull();
    expect(autoReminderDue(a, "2027-12-02", 30)).toBe("2028-01-01");
    expect(autoReminderDue(a, "2028-01-01", 30)).toBe("2028-01-01");
    expect(autoReminderDue(a, "2028-01-02", 30)).toBeNull();
  });
  it("does not fire twice for the same last payment", () => {
    expect(autoReminderDue({ ...a, reminder_sent_for: "2028-01-01" }, "2027-12-15", 30)).toBeNull();
  });
  it("fires again when the contract is extended", () => {
    const extended = { ...a, end_date: "2031-01-01", reminder_sent_for: "2028-01-01" };
    expect(autoReminderDue(extended, "2029-12-15", 30)).toBe("2030-01-01");
  });
  it("never fires for a rolling contract", () => {
    expect(autoReminderDue({ ...c("monthly", "2027-01-01", null), reminder_sent_for: null }, "2027-06-01", 30)).toBeNull();
  });
});

describe("todayIn", () => {
  it("uses the configured time zone", () => {
    const now = new Date("2027-03-01T23:30:00Z");
    expect(todayIn("UTC", now)).toBe("2027-03-01");
    expect(todayIn("Europe/Berlin", now)).toBe("2027-03-02");
  });
});

describe("ClientInput", () => {
  const ok = { company: "Acme", contract_type: "monthly", currency: "eur", start_date: "2027-01-01" };
  it("accepts a minimal client and normalises the currency", () => {
    const r = ClientInput.safeParse(ok);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.currency).toBe("EUR");
  });
  it("rejects impossible dates, an end before the start, and bad reminder emails", () => {
    expect(ClientInput.safeParse({ ...ok, start_date: "2027-02-30" }).success).toBe(false);
    expect(ClientInput.safeParse({ ...ok, end_date: "2026-12-31" }).success).toBe(false);
    expect(ClientInput.safeParse({ ...ok, reminder_emails: "a@b.co, nope" }).success).toBe(false);
    expect(ClientInput.safeParse({ ...ok, reminder_emails: "a@b.co, c@d.co" }).success).toBe(true);
  });
});
