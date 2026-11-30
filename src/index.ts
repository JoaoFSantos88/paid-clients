import { z } from "zod";
import { authorise } from "./auth";
import {
  ClientInput,
  createClient,
  deleteClient,
  getClient,
  listClients,
  parseEmailList,
  updateClient,
  view,
} from "./clients";
import { logReminder, sendEmail } from "./email";
import { reminderDays, type Env } from "./env";
import { ExtractError, extractProposal } from "./extract";
import { runAutoReminders } from "./reminders";
import { todayIn } from "./schedule";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function problem(status: number, message: string, fields?: Record<string, string>): Response {
  return json({ error: message, fields }, status);
}

function zodFields(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.join(".") || "_";
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}

async function body(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

const ManualReminder = z.object({
  client_id: z.number().int().nullable().default(null),
  to: z.string().min(1, "is required"),
  subject: z.string().trim().min(1, "is required").max(300),
  body: z.string().trim().min(1, "is required").max(20000),
});

const ExtractInput = z.object({ note: z.string().trim().min(1, "is required").max(20000) });

async function api(request: Request, env: Env, path: string): Promise<Response> {
  const method = request.method;
  const today = todayIn(env.TIMEZONE);
  const days = reminderDays(env);

  if (path === "/api/config" && method === "GET") {
    return json({
      today,
      reminder_days: days,
      owner_email: env.OWNER_EMAIL,
      default_currency: env.DEFAULT_CURRENCY,
      extraction_enabled: Boolean(env.ANTHROPIC_API_KEY),
      email_mode: env.EMAIL_DRY_RUN === "1" ? "dry_run" : env.RESEND_API_KEY ? "live" : "not_configured",
    });
  }

  if (path === "/api/clients" && method === "GET") {
    const rows = await listClients(env.DB);
    return json(rows.map((r) => view(r, today, days)));
  }

  if (path === "/api/clients" && method === "POST") {
    const parsed = ClientInput.safeParse(await body(request));
    if (!parsed.success) return problem(400, "Some fields need fixing.", zodFields(parsed.error));
    return json(view(await createClient(env.DB, parsed.data), today, days), 201);
  }

  const one = /^\/api\/clients\/(\d+)$/.exec(path);
  if (one) {
    const id = Number(one[1]);
    if (method === "GET") {
      const row = await getClient(env.DB, id);
      return row ? json(view(row, today, days)) : problem(404, "Client not found.");
    }
    if (method === "PUT") {
      const parsed = ClientInput.safeParse(await body(request));
      if (!parsed.success) return problem(400, "Some fields need fixing.", zodFields(parsed.error));
      const row = await updateClient(env.DB, id, parsed.data);
      return row ? json(view(row, today, days)) : problem(404, "Client not found.");
    }
    if (method === "DELETE") {
      return (await deleteClient(env.DB, id)) ? json({ ok: true }) : problem(404, "Client not found.");
    }
  }

  if (path === "/api/reminders" && method === "GET") {
    const clientId = new URL(request.url).searchParams.get("client_id");
    const stmt = clientId
      ? env.DB.prepare("SELECT * FROM reminders WHERE client_id = ? ORDER BY id DESC LIMIT 50").bind(Number(clientId))
      : env.DB.prepare("SELECT * FROM reminders ORDER BY id DESC LIMIT 50");
    return json((await stmt.all()).results);
  }

  if (path === "/api/reminders" && method === "POST") {
    const parsed = ManualReminder.safeParse(await body(request));
    if (!parsed.success) return problem(400, "Some fields need fixing.", zodFields(parsed.error));
    const to = parseEmailList(parsed.data.to);
    const bad = to.filter((e) => !z.email().safeParse(e).success);
    if (to.length === 0 || bad.length > 0) {
      return problem(400, "Some fields need fixing.", { to: bad.length ? `not an email address: ${bad.join(", ")}` : "is required" });
    }
    if (parsed.data.client_id !== null && (await getClient(env.DB, parsed.data.client_id)) === null) {
      return problem(404, "Client not found.");
    }
    const mail = { to, subject: parsed.data.subject, body: parsed.data.body };
    const result = await sendEmail(env, mail);
    await logReminder(env.DB, parsed.data.client_id, "manual", mail, result);
    if (result.status === "failed") return problem(502, `The email was not sent: ${result.error}`);
    return json({ status: result.status });
  }

  if (path === "/api/extract" && method === "POST") {
    const parsed = ExtractInput.safeParse(await body(request));
    if (!parsed.success) return problem(400, "Write a note first.", zodFields(parsed.error));
    try {
      return json(await extractProposal(env, parsed.data.note, await listClients(env.DB), today));
    } catch (err) {
      if (err instanceof ExtractError) return problem(502, err.message);
      throw err;
    }
  }

  return problem(404, "Not found.");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);
    const user = await authorise(request, env);
    if (user === null) return problem(401, "Not signed in through Cloudflare Access.");
    try {
      return await api(request, env, path);
    } catch (err) {
      console.error(err);
      return problem(500, "Something went wrong on the server.");
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runAutoReminders(env).then((s) => console.log("auto reminders", JSON.stringify(s))),
    );
  },
} satisfies ExportedHandler<Env>;
