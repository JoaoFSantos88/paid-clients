import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { Client } from "./clients.ts";
import { CONTRACT_TYPES } from "./schedule.ts";

export const Proposal = z.object({
  match_client_id: z.number().int().nullable(),
  company: z.string().nullable(),
  contact_name: z.string().nullable(),
  contact_email: z.string().nullable(),
  contract_type: z.enum(CONTRACT_TYPES).nullable(),
  amount: z.number().nullable(),
  currency: z.string().nullable(),
  start_date: z.string().nullable(),
  end_date: z.string().nullable(),
  reminder_emails: z.string().nullable(),
  notes: z.string().nullable(),
  summary: z.string(),
});

export type ProposalT = z.infer<typeof Proposal>;

const SYSTEM = `You turn a short note about a paying client into fields for a client record in a small CRM.

Fill a field only when the note states it or clearly implies it; otherwise return null. Never guess an amount, a date or an email address.

Fields:
- company: the client's company name.
- contact_name, contact_email: the person at the client.
- contract_type: "monthly", "quarterly", "annual" (payment every month, every 3 months, every year) or "one_off" (a single payment).
- amount: the amount of one payment, as a number in major units (1500 for 1,500.00). If the note gives only a yearly total for a monthly contract, divide it and say so in summary.
- currency: a 3-letter ISO code, only when the note names or clearly implies one.
- start_date, end_date: YYYY-MM-DD. Resolve relative dates ("next Monday", "12 months from start") against today's date, which the user message gives. A contract "for 12 months" from 2027-01-01 ends on 2028-01-01.
- reminder_emails: extra addresses that should get the renewal reminder, comma separated, only if the note asks for that.
- notes: anything else worth keeping, short.
- match_client_id: when the note is about one of the existing clients listed in the user message, that client's id; otherwise null.
- summary: one or two plain sentences saying what you understood and anything that was unclear.`;

export class ExtractError extends Error {
  override name = "ExtractError";
}

export async function extractProposal(apiKey: string, note: string, clients: Client[], today: string): Promise<ProposalT> {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const existing = clients.map((c) => `${c.id}: ${c.company}${c.contact_email ? ` <${c.contact_email}>` : ""}`).join("\n") || "(none yet)";
  let response;
  try {
    response = await client.messages.parse({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: "low", format: zodOutputFormat(Proposal) },
      system: SYSTEM,
      messages: [
        {
          role: "user",
          content: `Today is ${today}.\n\nExisting clients:\n${existing}\n\nNote:\n<note>\n${note}\n</note>`,
        },
      ],
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new ExtractError("The Anthropic API key was refused. Change it under Settings.");
    if (err instanceof Anthropic.RateLimitError) throw new ExtractError("The Anthropic API is rate limiting requests. Try again in a minute.");
    if (err instanceof Anthropic.APIConnectionError) throw new ExtractError("Can't reach the Anthropic API. Check the connection.");
    if (err instanceof Anthropic.APIError) throw new ExtractError(`The Anthropic API returned an error (${err.status ?? "no status"}).`);
    throw err;
  }
  if (response.stop_reason === "refusal") throw new ExtractError("The model declined to read this note. Fill the form by hand.");
  if (response.parsed_output == null) throw new ExtractError("The model's answer could not be read. Try rephrasing the note.");
  const p = response.parsed_output;
  if (p.match_client_id !== null && !clients.some((c) => c.id === p.match_client_id)) p.match_client_id = null;
  return p;
}
