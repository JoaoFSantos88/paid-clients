import { ClientInput, DEFAULT_SETTINGS, isEmail, parseEmailList, view } from "../src/clients.ts";
import { todayIn } from "../src/schedule.ts";
import { GitHubStore, StoreError } from "../src/store.ts";

const $ = (sel, root = document) => root.querySelector(sel);

const REPO = document.querySelector('meta[name="data-repo"]').content;
const TOKEN_KEY = "paid-clients.github-token";
const ANTHROPIC_KEY = "paid-clients.anthropic-key";

const TYPE_LABEL = { monthly: "Monthly", quarterly: "Quarterly", annual: "Annual", one_off: "One-off" };
const PER_MONTH = { monthly: 1, quarterly: 1 / 3, annual: 1 / 12, one_off: 0 };
const STATUS_LABEL = {
  upcoming: "Starts soon",
  active: "Active",
  rolling: "Rolling",
  last_payment_soon: "Last payment soon",
  ended: "Ended",
};
const STATUS_ORDER = { last_payment_soon: 0, active: 1, rolling: 2, upcoming: 3, ended: 4 };

const state = {
  store: null,
  today: "",
  settings: { data: { ...DEFAULT_SETTINGS }, sha: null },
  clients: { data: { next_id: 1, clients: [] }, sha: null },
  auto: { sent_for: {}, log: [] },
  sent: { data: { log: [] }, sha: null },
  views: [],
  sort: { key: "next_payment", asc: true },
  editingId: null,
  remindClient: null,
};

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function showAlert(container, kind, text, key) {
  if (key) container.querySelector(`[data-key="${key}"]`)?.remove();
  const row = el(
    "div",
    { class: `alert ${kind}`, role: kind === "error" ? "alert" : "status", "data-key": key },
    el("span", { class: "text" }, text),
    el("button", { type: "button", class: "x", title: "Close", "aria-label": "Close", onclick: () => row.remove() }, "×"),
  );
  container.prepend(row);
  return row;
}

function clearAlerts(container) {
  container.replaceChildren();
}

function money(cents, currency) {
  if (cents === null || cents === undefined) return "—";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

function prettyDate(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function daysFrom(today, iso) {
  return Math.round((Date.parse(iso) - Date.parse(today)) / 86400000);
}

function inDays(today, iso) {
  if (!iso) return "";
  const n = daysFrom(today, iso);
  if (n === 0) return "today";
  if (n > 0) return `in ${n} day${n === 1 ? "" : "s"}`;
  return `${-n} day${n === -1 ? "" : "s"} ago`;
}

function parseAmount(raw) {
  let s = String(raw || "").replace(/[\s ]/g, "").replace(/[^\d.,]/g, "");
  if (s === "") return null;
  if (/,\d{1,2}$/.test(s) && !s.includes(".")) s = s.replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return Math.round(n * 100);
}

function isLive(c) {
  return c.status === "active" || c.status === "rolling" || c.status === "last_payment_soon";
}

function errorText(err) {
  if (err instanceof StoreError || (err instanceof Error && err.name === "ExtractError")) return err.message;
  console.error(err);
  return `Something went wrong: ${err instanceof Error ? err.message : String(err)}`;
}

function computeViews() {
  const s = state.settings.data;
  state.today = todayIn(s.timezone || DEFAULT_SETTINGS.timezone);
  state.views = state.clients.data.clients.map((c) => view(c, state.today, s.reminder_days));
}

function renderStats() {
  const today = state.today;
  const live = state.views.filter(isLive);
  const mrr = {};
  for (const c of live) {
    if (c.amount_cents === null) continue;
    mrr[c.currency] = (mrr[c.currency] || 0) + c.amount_cents * PER_MONTH[c.contract_type];
  }
  const due = state.views.filter((c) => c.next_payment && daysFrom(today, c.next_payment) < 30);
  const dueSum = {};
  for (const c of due) if (c.amount_cents !== null) dueSum[c.currency] = (dueSum[c.currency] || 0) + c.amount_cents;
  const ending = state.views.filter((c) => c.status === "last_payment_soon");
  const fmtSums = (sums) => Object.entries(sums).map(([cur, v]) => money(Math.round(v), cur)).join(" + ") || money(0, state.settings.data.default_currency);
  const stat = (label, value, sub) => el("div", { class: "stat" }, el("div", { class: "label" }, label), el("div", { class: "value" }, value), sub ? el("div", { class: "sub" }, sub) : null);
  $("#stats").replaceChildren(
    stat("Active clients", String(live.length), `${state.views.length} in total`),
    stat("Recurring per month", fmtSums(mrr), "monthly + quarterly ÷ 3 + annual ÷ 12"),
    stat("Due in the next 30 days", fmtSums(dueSum), `${due.length} payment${due.length === 1 ? "" : "s"}`),
    stat(`Last payment within ${state.settings.data.reminder_days} days`, String(ending.length), ending.map((c) => c.company).join(", ") || "none"),
  );
}

function sortValue(c, key) {
  if (key === "status") return STATUS_ORDER[c.status];
  const v = c[key];
  return typeof v === "string" ? v.toLowerCase() : v;
}

function sortedViews() {
  const { key, asc } = state.sort;
  const q = $("#search").value.trim().toLowerCase();
  const showEnded = $("#show-ended").checked;
  return state.views
    .filter((c) => showEnded || c.status !== "ended")
    .filter((c) => !q || [c.company, c.contact_name, c.contact_email].some((s) => (s || "").toLowerCase().includes(q)))
    .sort((a, b) => {
      const va = sortValue(a, key);
      const vb = sortValue(b, key);
      if (va === vb) return a.company.localeCompare(b.company);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      return (va < vb ? -1 : 1) * (asc ? 1 : -1);
    });
}

function reminderNote(c) {
  if (!c.last_payment || c.status === "ended") return null;
  if (state.auto.sent_for[String(c.id)] === c.last_payment) return "reminder sent";
  return `reminder ${prettyDate(c.reminder_date)}`;
}

function renderRows() {
  const today = state.today;
  const rows = sortedViews().map((c) =>
    el(
      "tr",
      { class: c.status === "ended" ? "ended" : "", onclick: () => openClient(c) },
      el("td", {}, el("strong", {}, c.company), c.contact_email || c.contact_name ? el("span", { class: "sub" }, c.contact_name || c.contact_email) : null),
      el("td", {}, TYPE_LABEL[c.contract_type]),
      el("td", { class: "num" }, money(c.amount_cents, c.currency)),
      el("td", {}, prettyDate(c.start_date)),
      el("td", {}, c.end_date ? prettyDate(c.end_date) : "rolling"),
      el("td", {}, prettyDate(c.next_payment), c.next_payment ? el("span", { class: "sub" }, inDays(today, c.next_payment)) : null),
      el("td", {}, c.last_payment ? prettyDate(c.last_payment) : "—", reminderNote(c) ? el("span", { class: "sub" }, reminderNote(c)) : null),
      el("td", {}, el("span", { class: `chip ${c.status}` }, STATUS_LABEL[c.status])),
      el("td", { class: "actions" }, el("button", { type: "button", class: "btn ghost small", onclick: (e) => { e.stopPropagation(); openRemind(c); } }, "Remind")),
    ),
  );
  $("#rows").replaceChildren(...rows);
  $("#empty").hidden = rows.length > 0;
  $("#empty").textContent = state.views.length > 0 ? "No clients match. Clear the search or tick Show ended." : "No clients yet. Write a note above or add one by hand.";
  for (const th of document.querySelectorAll("th[data-sort]")) {
    th.classList.toggle("sorted", th.dataset.sort === state.sort.key);
    th.classList.toggle("asc", th.dataset.sort === state.sort.key && state.sort.asc);
  }
}

function render() {
  computeViews();
  $("#today").textContent = `Today ${prettyDate(state.today)}`;
  renderStats();
  renderRows();
  const hasKey = Boolean(localStorage.getItem(ANTHROPIC_KEY));
  $("#extract").disabled = !hasKey;
  $("#intake-hint").textContent = hasKey
    ? "Nothing is saved until you check the form and press Save."
    : "Reading notes needs an Anthropic API key (Settings). Until then, use New client by hand.";
}

async function loadAll() {
  const s = state.store;
  const [settings, clients, auto, sent] = await Promise.all([
    s.read("settings.json", {}),
    s.read("clients.json", { next_id: 1, clients: [] }),
    s.read("auto.json", { sent_for: {}, log: [] }),
    s.read("sent.json", { log: [] }),
  ]);
  state.settings = { data: { ...DEFAULT_SETTINGS, ...settings.data }, sha: settings.sha };
  state.clients = clients;
  state.auto = auto.data;
  state.sent = sent;
  render();
}

const clientForm = $("#client-form");
const clientDialog = $("#client-dialog");

function clearFieldErrors(form) {
  for (const n of form.querySelectorAll(".invalid")) n.classList.remove("invalid");
  for (const n of form.querySelectorAll(".field-error")) n.remove();
}

function showFieldErrors(form, fields) {
  for (const [name, msg] of Object.entries(fields)) {
    const input = form.elements.namedItem(name === "amount_cents" ? "amount" : name);
    if (!input) continue;
    input.classList.add("invalid");
    input.closest("label").append(el("span", { class: "field-error" }, msg));
  }
}

function zodFields(error) {
  const out = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}

function fillClientForm(v) {
  const f = clientForm.elements;
  f.company.value = v.company || "";
  f.contact_name.value = v.contact_name || "";
  f.contact_email.value = v.contact_email || "";
  f.contract_type.value = v.contract_type || "monthly";
  f.amount.value = v.amount_cents === null || v.amount_cents === undefined ? "" : (v.amount_cents / 100).toFixed(2);
  f.currency.value = v.currency || state.settings.data.default_currency;
  f.start_date.value = v.start_date || "";
  f.end_date.value = v.end_date || "";
  f.reminder_emails.value = v.reminder_emails || "";
  f.notes.value = v.notes || "";
}

function openClient(client, proposal) {
  state.editingId = client ? client.id : null;
  clearFieldErrors(clientForm);
  clearAlerts($("#client-alerts"));
  $("#client-title").textContent = client ? `Edit ${client.company}` : "New client";
  $("#delete-client").hidden = !client;
  const base = client ? { ...client } : { currency: state.settings.data.default_currency };
  if (proposal) {
    for (const k of ["company", "contact_name", "contact_email", "contract_type", "currency", "start_date", "end_date", "reminder_emails"]) {
      if (proposal[k] !== null && proposal[k] !== "") base[k] = proposal[k];
    }
    if (proposal.amount !== null) base.amount_cents = Math.round(proposal.amount * 100);
    if (proposal.notes) base.notes = base.notes ? `${base.notes}\n${proposal.notes}` : proposal.notes;
  }
  fillClientForm(base);
  const summary = $("#proposal-summary");
  summary.hidden = !proposal;
  summary.textContent = proposal ? `From your note${client ? ` (matched to ${client.company})` : ""}: ${proposal.summary} Check the fields, then Save.` : "";
  clientDialog.showModal();
}

async function saveClients(next, message) {
  const sha = await state.store.write("clients.json", next, state.clients.sha, message);
  state.clients = { data: next, sha };
  render();
}

clientForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearFieldErrors(clientForm);
  clearAlerts($("#client-alerts"));
  const f = clientForm.elements;
  const amount = parseAmount(f.amount.value);
  if (Number.isNaN(amount)) {
    showFieldErrors(clientForm, { amount: "must be a number" });
    showAlert($("#client-alerts"), "warn", "Some fields need fixing.");
    return;
  }
  const parsed = ClientInput.safeParse({
    company: f.company.value,
    contact_name: f.contact_name.value,
    contact_email: f.contact_email.value.trim(),
    contract_type: f.contract_type.value,
    amount_cents: amount,
    currency: f.currency.value,
    start_date: f.start_date.value,
    end_date: f.end_date.value || null,
    reminder_emails: f.reminder_emails.value,
    notes: f.notes.value,
  });
  if (!parsed.success) {
    showFieldErrors(clientForm, zodFields(parsed.error));
    showAlert($("#client-alerts"), "warn", "Some fields need fixing.");
    return;
  }
  const now = new Date().toISOString();
  const file = state.clients.data;
  let next;
  let message;
  if (state.editingId) {
    next = { ...file, clients: file.clients.map((c) => (c.id === state.editingId ? { ...c, ...parsed.data, updated_at: now } : c)) };
    message = `Update ${parsed.data.company}`;
  } else {
    next = { next_id: file.next_id + 1, clients: [...file.clients, { id: file.next_id, ...parsed.data, created_at: now, updated_at: now }] };
    message = `Add ${parsed.data.company}`;
  }
  const submit = clientForm.querySelector("button[type=submit]");
  submit.disabled = true;
  try {
    await saveClients(next, message);
    clientDialog.close();
    $("#note").value = "";
  } catch (err) {
    showAlert($("#client-alerts"), "error", errorText(err));
  } finally {
    submit.disabled = false;
  }
});

$("#delete-client").addEventListener("click", async () => {
  const client = state.clients.data.clients.find((c) => c.id === state.editingId);
  if (!client || !confirm(`Delete ${client.company}? Its reminder history is kept.`)) return;
  try {
    await saveClients({ ...state.clients.data, clients: state.clients.data.clients.filter((c) => c.id !== client.id) }, `Delete ${client.company}`);
    clientDialog.close();
  } catch (err) {
    showAlert($("#client-alerts"), "error", errorText(err));
  }
});

const remindForm = $("#remind-form");
const remindDialog = $("#remind-dialog");

function firstName(c) {
  return (c.contact_name || "").trim().split(/\s+/)[0] || "there";
}

function templates(c) {
  const blank = { id: "blank", label: "Blank", to: c ? c.contact_email : "", subject: "", body: "" };
  if (!c) return [blank];
  const amount = money(c.amount_cents, c.currency);
  const list = [];
  if (c.next_payment) {
    list.push({
      id: "upcoming",
      label: "Upcoming payment (to the client)",
      to: c.contact_email,
      subject: `Upcoming payment: ${c.company}`,
      body: `Hi ${firstName(c)},\n\nA quick reminder that the next payment of ${amount} under our ${TYPE_LABEL[c.contract_type].toLowerCase()} agreement is due on ${prettyDate(c.next_payment)}.\n\nThank you,\n`,
    });
  }
  if (c.end_date && c.status !== "ended") {
    list.push({
      id: "renewal",
      label: "Contract renewal (to the client)",
      to: c.contact_email,
      subject: `Renewing our agreement: ${c.company}`,
      body: `Hi ${firstName(c)},\n\nOur current agreement runs until ${prettyDate(c.end_date)}, with the last scheduled payment on ${prettyDate(c.last_payment)}.\n\nWould you like to talk about continuing? Happy to find a time that suits you.\n\nBest,\n`,
    });
  }
  list.push({
    id: "internal",
    label: "Internal note (to you)",
    to: c.reminder_emails || state.settings.data.owner_email,
    subject: `${c.company}: ${c.next_payment ? `next payment ${prettyDate(c.next_payment)}` : "contract status"}`,
    body: `${c.company}\nContract: ${TYPE_LABEL[c.contract_type]}, ${amount} per payment\nStart: ${prettyDate(c.start_date)}\nEnd: ${c.end_date ? prettyDate(c.end_date) : "rolling"}\nNext payment: ${prettyDate(c.next_payment)}\nLast payment: ${prettyDate(c.last_payment)}\n`,
  });
  list.push(blank);
  return list;
}

function applyTemplate(t) {
  remindForm.elements.to.value = t.to || "";
  remindForm.elements.subject.value = t.subject;
  remindForm.elements.body.value = t.body;
}

function renderHistory(c) {
  const all = [...state.auto.log, ...state.sent.data.log]
    .filter((r) => !c || r.client_id === c.id)
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, 50);
  $("#history").replaceChildren(
    ...(all.length
      ? all.map((r) => el("li", {}, `${new Date(r.at).toLocaleString()} · ${r.kind === "auto" ? "automatic" : "by hand"} · to ${r.recipients} · ${r.subject}${r.detail ? ` (${r.detail})` : ""}`))
      : [el("li", {}, "None yet.")]),
  );
}

function openRemind(c) {
  state.remindClient = c || null;
  clearFieldErrors(remindForm);
  clearAlerts($("#remind-alerts"));
  $("#remind-title").textContent = c ? `Send a reminder about ${c.company}` : "Send a reminder";
  const list = templates(c);
  const select = $("#template");
  select.replaceChildren(...list.map((t) => el("option", { value: t.id }, t.label)));
  select.onchange = () => applyTemplate(list.find((t) => t.id === select.value));
  applyTemplate(list[0]);
  $("#history-wrap").open = false;
  renderHistory(c);
  remindDialog.showModal();
}

remindForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearFieldErrors(remindForm);
  clearAlerts($("#remind-alerts"));
  const f = remindForm.elements;
  const to = parseEmailList(f.to.value);
  const bad = to.filter((a) => !isEmail(a));
  const fields = {};
  if (to.length === 0) fields.to = "is required";
  else if (bad.length) fields.to = `not an email address: ${bad.join(", ")}`;
  if (!f.subject.value.trim()) fields.subject = "is required";
  if (Object.keys(fields).length) {
    showFieldErrors(remindForm, fields);
    showAlert($("#remind-alerts"), "warn", "Some fields need fixing.");
    return;
  }
  const href = `mailto:${to.map(encodeURIComponent).join(",")}?subject=${encodeURIComponent(f.subject.value.trim())}&body=${encodeURIComponent(f.body.value)}`;
  if (href.length > 8000) {
    showAlert($("#remind-alerts"), "warn", "The message is too long to hand to the mail app. Shorten it.");
    return;
  }
  el("a", { href }).click();
  const entry = {
    at: new Date().toISOString(),
    client_id: state.remindClient ? state.remindClient.id : null,
    kind: "manual",
    recipients: to.join(", "),
    subject: f.subject.value.trim(),
    status: "opened in mail app",
  };
  remindDialog.close();
  showAlert($("#alerts"), "ok", `Opened in your mail app, addressed to ${to.join(", ")}. Press Send there.`, "sent");
  try {
    const next = { log: [entry, ...state.sent.data.log].slice(0, 500) };
    const sha = await state.store.write("sent.json", next, state.sent.sha, `Log reminder: ${entry.subject}`);
    state.sent = { data: next, sha };
  } catch (err) {
    showAlert($("#alerts"), "warn", `The email opened, but it wasn't added to the history: ${errorText(err)}`, "sent-log");
  }
});

const settingsForm = $("#settings-form");
const settingsDialog = $("#settings-dialog");

$("#open-settings").addEventListener("click", () => {
  clearFieldErrors(settingsForm);
  clearAlerts($("#settings-alerts"));
  const s = state.settings.data;
  const f = settingsForm.elements;
  f.owner_email.value = s.owner_email;
  f.reminder_days.value = String(s.reminder_days);
  f.default_currency.value = s.default_currency;
  f.timezone.value = s.timezone;
  f.anthropic.value = localStorage.getItem(ANTHROPIC_KEY) || "";
  settingsDialog.showModal();
});

function validTimeZone(tz) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

settingsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearFieldErrors(settingsForm);
  clearAlerts($("#settings-alerts"));
  const f = settingsForm.elements;
  const next = {
    owner_email: f.owner_email.value.trim(),
    reminder_days: Number(f.reminder_days.value),
    default_currency: f.default_currency.value.trim().toUpperCase(),
    timezone: f.timezone.value.trim(),
  };
  const fields = {};
  if (next.owner_email && !isEmail(next.owner_email)) fields.owner_email = "must be an email address";
  if (!Number.isInteger(next.reminder_days) || next.reminder_days < 1 || next.reminder_days > 365) fields.reminder_days = "must be a whole number from 1 to 365";
  if (!/^[A-Z]{3}$/.test(next.default_currency)) fields.default_currency = "must be a 3-letter code";
  if (!validTimeZone(next.timezone)) fields.timezone = "isn't a known time zone (e.g. Europe/Lisbon)";
  if (Object.keys(fields).length) {
    showFieldErrors(settingsForm, fields);
    showAlert($("#settings-alerts"), "warn", "Some fields need fixing.");
    return;
  }
  const key = f.anthropic.value.trim();
  if (key) localStorage.setItem(ANTHROPIC_KEY, key);
  else localStorage.removeItem(ANTHROPIC_KEY);
  const unchanged = JSON.stringify(next) === JSON.stringify(state.settings.data);
  try {
    if (!unchanged) {
      const sha = await state.store.write("settings.json", next, state.settings.sha, "Update settings");
      state.settings = { data: next, sha };
    }
    settingsDialog.close();
    render();
  } catch (err) {
    showAlert($("#settings-alerts"), "error", errorText(err));
  }
});

$("#sign-out").addEventListener("click", () => {
  if (!confirm("Remove the GitHub token and Anthropic key from this browser? Your data stays in GitHub.")) return;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(ANTHROPIC_KEY);
  location.reload();
});

for (const btn of document.querySelectorAll("[data-close]")) btn.addEventListener("click", () => btn.closest("dialog").close());

$("#new-client").addEventListener("click", () => openClient(null));
$("#remind-any").addEventListener("click", () => openRemind(null));
$("#search").addEventListener("input", renderRows);
$("#show-ended").addEventListener("change", renderRows);
$("#reload").addEventListener("click", async () => {
  try {
    await loadAll();
    $("#alerts").querySelector('[data-key="load"]')?.remove();
  } catch (err) {
    showAlert($("#alerts"), "error", errorText(err), "load");
  }
});
for (const th of document.querySelectorAll("th[data-sort]")) {
  th.addEventListener("click", () => {
    const key = th.dataset.sort;
    state.sort = { key, asc: state.sort.key === key ? !state.sort.asc : true };
    renderRows();
  });
}

$("#extract").addEventListener("click", async () => {
  const note = $("#note").value.trim();
  $("#alerts").querySelector('[data-key="extract"]')?.remove();
  if (!note) {
    showAlert($("#alerts"), "warn", "Write or dictate a note first.", "extract");
    return;
  }
  const btn = $("#extract");
  btn.disabled = true;
  btn.textContent = "Reading…";
  try {
    const { extractProposal } = await import("../src/extract.ts");
    const p = await extractProposal(localStorage.getItem(ANTHROPIC_KEY) || "", note, state.clients.data.clients, state.today);
    const match = p.match_client_id ? state.views.find((c) => c.id === p.match_client_id) : null;
    openClient(match || null, p);
  } catch (err) {
    showAlert($("#alerts"), "error", errorText(err), "extract");
  } finally {
    btn.disabled = !localStorage.getItem(ANTHROPIC_KEY);
    btn.textContent = "Fill the form";
  }
});

function setupDictation() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = $("#mic");
  if (!Recognition) {
    mic.hidden = true;
    return;
  }
  let rec = null;
  mic.addEventListener("click", () => {
    if (rec) {
      rec.stop();
      return;
    }
    rec = new Recognition();
    rec.continuous = true;
    rec.interimResults = false;
    rec.lang = navigator.language || "en-GB";
    rec.onresult = (ev) => {
      const note = $("#note");
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        if (ev.results[i].isFinal) note.value = `${note.value.trimEnd()} ${ev.results[i][0].transcript.trim()}`.trim();
      }
    };
    rec.onerror = (ev) => {
      if (ev.error !== "aborted" && ev.error !== "no-speech") showAlert($("#alerts"), "warn", `Dictation stopped: ${ev.error}. Check the microphone permission.`, "mic");
    };
    rec.onend = () => {
      rec = null;
      mic.classList.remove("listening");
      mic.textContent = "🎙 Dictate";
    };
    rec.start();
    mic.classList.add("listening");
    mic.textContent = "■ Stop";
  });
}

async function connect(token) {
  state.store = new GitHubStore(REPO, token);
  await loadAll();
  $("#setup").hidden = true;
  $("#app").hidden = false;
  $("#open-settings").hidden = false;
}

$("#setup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlerts($("#alerts"));
  const f = e.target.elements;
  const token = f.token.value.trim();
  if (!token) {
    showAlert($("#alerts"), "warn", "Paste the GitHub token first.");
    return;
  }
  try {
    await connect(token);
    localStorage.setItem(TOKEN_KEY, token);
    if (f.anthropic.value.trim()) localStorage.setItem(ANTHROPIC_KEY, f.anthropic.value.trim());
    render();
  } catch (err) {
    state.store = null;
    showAlert($("#alerts"), "error", errorText(err));
  }
});

async function init() {
  for (const n of document.querySelectorAll("#repo-name, .repo-name")) n.textContent = REPO;
  setupDictation();
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) {
    $("#setup").hidden = false;
    return;
  }
  try {
    await connect(token);
  } catch (err) {
    $("#setup").hidden = false;
    showAlert($("#alerts"), "error", errorText(err));
  }
}

init();
