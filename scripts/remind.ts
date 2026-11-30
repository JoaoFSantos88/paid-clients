import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_SETTINGS, type AutoFile, type ClientsFile, type Settings } from "../src/clients.ts";
import { dueReminders, type DueReminder } from "../src/reminders.ts";
import { todayIn } from "../src/schedule.ts";

const dataDir = process.argv[2] ?? ".";
const dryRun = process.argv.includes("--dry-run");
const todayArg = process.argv.find((a) => a.startsWith("--today="))?.slice(8);

async function readJson<T>(name: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(join(dataDir, name), "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw err;
  }
}

async function sendEmail(r: DueReminder): Promise<string> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!key || !from) return "email not set up, so only this issue was created";
  if (r.emailTo.length === 0) return "no email address to send to (set your email under Settings)";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: r.emailTo, subject: r.subject, text: r.body }),
  });
  if (!res.ok) return `email to ${r.emailTo.join(", ")} failed: Resend ${res.status} ${(await res.text()).slice(0, 200)}`;
  return `emailed to ${r.emailTo.join(", ")}`;
}

async function openIssue(r: DueReminder, emailNote: string): Promise<void> {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  const owner = process.env.GITHUB_REPOSITORY_OWNER;
  if (!repo || !token) throw new Error("GITHUB_REPOSITORY and GITHUB_TOKEN must be set");
  const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      title: r.subject,
      body: `${r.body}\n\n---\n${owner ? `@${owner} ` : ""}renewal reminder (${emailNote}). Close this issue when it's handled.`,
    }),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} creating the issue: ${(await res.text()).slice(0, 200)}`);
}

const settings: Settings = { ...DEFAULT_SETTINGS, ...(await readJson<Partial<Settings>>("settings.json", {})) };
const clients = await readJson<ClientsFile>("clients.json", { next_id: 1, clients: [] });
const auto = await readJson<AutoFile>("auto.json", { sent_for: {}, log: [] });
const today = todayArg ?? todayIn(settings.timezone);
const due = dueReminders(clients.clients, auto, settings, today);

console.log(`today ${today}: ${clients.clients.length} clients, ${due.length} reminder(s) due`);
let failed = 0;
for (const r of due) {
  if (dryRun) {
    console.log(`DRY RUN would remind: ${r.subject} -> ${r.emailTo.join(", ") || "(issue only)"}`);
    continue;
  }
  try {
    const emailNote = await sendEmail(r);
    await openIssue(r, emailNote);
    auto.sent_for[String(r.client.id)] = r.lastPayment;
    auto.log.unshift({
      at: new Date().toISOString(),
      client_id: r.client.id,
      kind: "auto",
      recipients: r.emailTo.join(", ") || "GitHub notification",
      subject: r.subject,
      status: "sent",
      detail: emailNote,
    });
    console.log(`reminded: ${r.subject} (${emailNote})`);
  } catch (err) {
    failed++;
    console.error(`failed: ${r.subject}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
auto.log = auto.log.slice(0, 500);
if (!dryRun) await writeFile(join(dataDir, "auto.json"), `${JSON.stringify(auto, null, 2)}\n`);
if (failed > 0) process.exit(1);
