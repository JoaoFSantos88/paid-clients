import { ClientInput, DEFAULT_SETTINGS, isEmail, parseEmailList, view } from "../src/clients.ts";
import { isIsoDate, lastPayment, todayIn } from "../src/schedule.ts";
import { GitHubStore, StoreError } from "../src/store.ts";

const $ = (sel, root = document) => root.querySelector(sel);

const REPO = document.querySelector('meta[name="data-repo"]').content;
const TOKEN_KEY = "paid-clients.github-token";
const ANTHROPIC_KEY = "paid-clients.anthropic-key";

const TYPE_LABEL = { monthly: "Monthly", quarterly: "Quarterly", annual: "Annual", one_off: "One-off" };
const PER = { monthly: "/ mo", quarterly: "/ qtr", annual: "/ yr", one_off: "once" };
const PER_MONTH = { monthly: 1, quarterly: 1 / 3, annual: 1 / 12, one_off: 0 };
const STATUS_LABEL = {
  upcoming: "Starts soon",
  active: "Active",
  rolling: "Rolling",
  last_payment_soon: "Renewal due",
  ended: "Ended",
};
const STATUS_ORDER = { last_payment_soon: 0, active: 1, rolling: 2, upcoming: 3, ended: 4 };

const ICONS = {
  plus: ["M12 5v14", "M5 12h14"],
  settings: ["M20 7h-9", "M14 17H5", "M17 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z", "M7 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"],
  search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z", "m21 21-4.3-4.3"],
  mail: ["M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z", "m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"],
  mic: ["M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z", "M19 10v2a7 7 0 0 1-14 0v-2", "M12 19v3"],
  stop: ["M7 7h10v10H7z"],
  x: ["M18 6 6 18", "m6 6 12 12"],
  sparkle: ["M12 3v4", "M12 17v4", "M3 12h4", "M17 12h4", "m6.3 6.3 2.1 2.1", "m15.6 15.6 2.1 2.1", "m6.3 17.7 2.1-2.1", "m15.6 8.4 2.1-2.1"],
  arrow: ["M5 12h14", "m12 5 7 7-7 7"],
  spinner: ["M21 12a9 9 0 1 1-6.2-8.6"],
};

function icon(name, size = 16) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ICONS[name]) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  if (name === "spinner") svg.classList.add("spin");
  return svg;
}

const state = {
  store: null,
  today: "",
  settings: { data: { ...DEFAULT_SETTINGS }, sha: null },
  clients: { data: { next_id: 1, clients: [] }, sha: null },
  auto: { sent_for: {}, log: [] },
  sent: { data: { log: [] }, sha: null },
  views: [],
  filter: "current",
  sort: { key: "next_payment", asc: true },
  editingId: null,
  remindClient: null,
  loadedAt: 0,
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
    el("button", { type: "button", class: "x", title: "Dismiss", "aria-label": "Dismiss", onclick: () => row.remove() }, icon("x", 14)),
  );
  container.prepend(row);
  return row;
}

function clearAlerts(container) {
  container.replaceChildren();
}

function money(cents, currency, compact = false) {
  if (cents === null || cents === undefined) return "—";
  const opts = { style: "currency", currency };
  if (compact || cents % 100 === 0) opts.maximumFractionDigits = 0;
  try {
    return new Intl.NumberFormat(undefined, opts).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

function prettyDate(iso, withYear = true) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  const opts = { day: "numeric", month: "short", timeZone: "UTC" };
  if (withYear) opts.year = "numeric";
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, opts);
}

function daysFrom(today, iso) {
  return Math.round((Date.parse(iso) - Date.parse(today)) / 86400000);
}

function relative(today, iso) {
  if (!iso) return "";
  const n = daysFrom(today, iso);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n > 0) return `In ${n} days`;
  return `${-n} days ago`;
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

function hasAnthropicKey() {
  return Boolean(localStorage.getItem(ANTHROPIC_KEY));
}

function computeViews() {
  const s = state.settings.data;
  state.today = todayIn(s.timezone || DEFAULT_SETTINGS.timezone);
  state.views = state.clients.data.clients.map((c) => view(c, state.today, s.reminder_days));
}

function sumByCurrency(items, value) {
  const sums = {};
  for (const c of items) {
    if (c.amount_cents === null) continue;
    sums[c.currency] = (sums[c.currency] || 0) + value(c);
  }
  const parts = Object.entries(sums).map(([cur, v]) => money(Math.round(v), cur, true));
  return parts.length ? parts.join(" + ") : money(0, state.settings.data.default_currency, true);
}

function renderKpis() {
  const live = state.views.filter(isLive);
  const due = state.views.filter((c) => c.next_payment && daysFrom(state.today, c.next_payment) < 30);
  const renewals = state.views.filter((c) => c.status === "last_payment_soon");
  const kpi = (label, value, sub, title) =>
    el("div", { class: "kpi", title }, el("div", { class: "k-label" }, label), el("div", { class: "k-value" }, value), el("div", { class: "k-sub" }, sub));
  $("#kpis").replaceChildren(
    kpi("Monthly recurring", sumByCurrency(live, (c) => c.amount_cents * PER_MONTH[c.contract_type]), `${live.length} active client${live.length === 1 ? "" : "s"}`, "Monthly, plus quarterly ÷ 3, plus annual ÷ 12"),
    kpi("Due in the next 30 days", sumByCurrency(due, (c) => c.amount_cents), `${due.length} payment${due.length === 1 ? "" : "s"}`),
    kpi("Renewals coming up", String(renewals.length), renewals.length ? renewals.map((c) => c.company).join(", ") : `None in the next ${state.settings.data.reminder_days} days`),
  );
}

function sortValue(c, key) {
  if (key === "status") return STATUS_ORDER[c.status];
  const v = c[key];
  return typeof v === "string" ? v.toLowerCase() : v;
}

function filteredViews() {
  const { key, asc } = state.sort;
  const q = $("#search").value.trim().toLowerCase();
  return state.views
    .filter((c) => (state.filter === "all" ? true : state.filter === "renewals" ? c.status === "last_payment_soon" : c.status !== "ended"))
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

function statusSub(c) {
  if (c.status === "ended" || !c.last_payment) return c.status === "rolling" ? "No end date" : null;
  if (state.auto.sent_for[String(c.id)] === c.last_payment) return `Last payment ${prettyDate(c.last_payment, false)} · reminded`;
  return `Last payment ${prettyDate(c.last_payment, false)}`;
}

function renderRows() {
  const rows = filteredViews().map((c) =>
    el(
      "tr",
      { class: c.status === "ended" ? "ended" : "", onclick: () => openClient(c), tabindex: "0", onkeydown: (e) => { if (e.key === "Enter") openClient(c); } },
      el("td", {}, el("span", { class: "primary-cell" }, c.company), c.contact_name || c.contact_email ? el("span", { class: "sub" }, c.contact_name || c.contact_email) : null),
      el("td", { class: "num" }, el("span", { class: "primary-cell" }, money(c.amount_cents, c.currency)), el("span", { class: "sub" }, `${TYPE_LABEL[c.contract_type]}`)),
      el("td", {}, prettyDate(c.start_date), el("span", { class: "sub" }, c.contract_type === "one_off" ? "One payment" : c.end_date ? `to ${prettyDate(c.end_date)}` : "Rolling")),
      el("td", {}, c.next_payment ? [prettyDate(c.next_payment), el("span", { class: "sub" }, relative(state.today, c.next_payment))] : el("span", { class: "sub" }, "None")),
      el("td", {}, el("span", { class: `status ${c.status}` }, STATUS_LABEL[c.status]), statusSub(c) ? el("span", { class: "sub" }, statusSub(c)) : null),
      el(
        "td",
        { class: "row-actions" },
        el("button", { type: "button", class: "icon-btn", title: "Email about this client", "aria-label": `Email about ${c.company}`, onclick: (e) => { e.stopPropagation(); openRemind(c); } }, icon("mail")),
      ),
    ),
  );
  $("#rows").replaceChildren(...rows);
  const empty = $("#empty");
  empty.hidden = rows.length > 0;
  if (state.views.length === 0) {
    empty.replaceChildren(
      el("strong", {}, "No clients yet"),
      el("span", {}, hasAnthropicKey() ? "Describe one in the box above, or add it by hand." : "Add your first paying client to start tracking payments."),
      el("button", { type: "button", class: "btn primary", onclick: () => openClient(null) }, icon("plus"), "New client"),
    );
  } else {
    empty.replaceChildren(el("span", {}, state.filter === "renewals" ? "No renewals coming up." : "No clients match."));
  }
  for (const th of document.querySelectorAll("th[data-sort]")) {
    th.classList.toggle("sorted", th.dataset.sort === state.sort.key);
    th.classList.toggle("asc", th.dataset.sort === state.sort.key && state.sort.asc);
  }
}

function render() {
  computeViews();
  renderKpis();
  renderRows();
  $("#intake").hidden = !hasAnthropicKey();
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
  state.loadedAt = Date.now();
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
    if (!input || !(input instanceof HTMLElement)) continue;
    input.classList.add("invalid");
    const text = name === "currency" ? "Use a 3-letter currency code, like EUR" : msg === "Is required" ? "Required" : msg;
    input.closest(".field").append(el("span", { class: "field-error" }, text));
    if (input.closest("details")) input.closest("details").open = true;
  }
}

function zodFields(error) {
  const out = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    if (!(key in out)) out[key] = issue.message.charAt(0).toUpperCase() + issue.message.slice(1);
  }
  return out;
}

function updateScheduleHint() {
  const f = clientForm.elements;
  const hint = $("#schedule-hint");
  const start = f.start_date.value;
  const end = f.end_date.value || null;
  const type = f.contract_type.value;
  if (!isIsoDate(start)) {
    hint.textContent = "";
    return;
  }
  if (end && end <= start) {
    hint.textContent = "The end date must be after the start date.";
    return;
  }
  const day = Number(start.slice(8));
  const every = { monthly: day > 28 ? `on day ${day} of each month, or the last day of shorter months` : `on day ${day} of each month`, quarterly: `every 3 months from ${prettyDate(start, false)}`, annual: `every year on ${prettyDate(start, false)}` }[type];
  if (type === "one_off") {
    hint.textContent = `One payment on ${prettyDate(start)}.`;
    return;
  }
  const last = lastPayment({ contract_type: type, start_date: start, end_date: end });
  if (!last) {
    hint.textContent = `Payments ${every}, with no end date. No renewal reminder.`;
    return;
  }
  const days = state.settings.data.reminder_days;
  const remind = new Date(Date.parse(last) - days * 86400000).toISOString().slice(0, 10);
  hint.textContent = `Payments ${every}. Last payment ${prettyDate(last)}, reminder on ${prettyDate(remind)}.`;
}

clientForm.addEventListener("input", updateScheduleHint);
clientForm.addEventListener("change", updateScheduleHint);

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
  $("#client-form details.more").open = Boolean(v.reminder_emails || v.notes);
  updateScheduleHint();
}

function openClient(client, proposal) {
  state.editingId = client ? client.id : null;
  clearFieldErrors(clientForm);
  clearAlerts($("#client-alerts"));
  $("#client-title").textContent = client ? client.company : "New client";
  $("#delete-client").hidden = !client;
  const base = client ? { ...client } : { currency: state.settings.data.default_currency, start_date: state.today };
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
  summary.textContent = proposal ? `${proposal.summary} Check the details, then save.` : "";
  clientDialog.showModal();
  clientForm.elements.company.focus();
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
    showFieldErrors(clientForm, { amount: "Must be a number" });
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
  submit.textContent = "Saving…";
  try {
    await saveClients(next, message);
    clientDialog.close();
    $("#note").value = "";
  } catch (err) {
    showAlert($("#client-alerts"), "error", errorText(err));
  } finally {
    submit.disabled = false;
    submit.textContent = "Save";
  }
});

$("#delete-client").addEventListener("click", async () => {
  const client = state.clients.data.clients.find((c) => c.id === state.editingId);
  if (!client || !confirm(`Delete ${client.company}? Its email history is kept.`)) return;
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
      label: "Upcoming payment",
      to: c.contact_email,
      subject: `Upcoming payment: ${c.company}`,
      body: `Hi ${firstName(c)},\n\nA quick reminder that the next payment of ${amount} under our ${TYPE_LABEL[c.contract_type].toLowerCase()} agreement is due on ${prettyDate(c.next_payment)}.\n\nThank you,\n`,
    });
  }
  if (c.end_date && c.status !== "ended") {
    list.push({
      id: "renewal",
      label: "Renewal",
      to: c.contact_email,
      subject: `Renewing our agreement: ${c.company}`,
      body: `Hi ${firstName(c)},\n\nOur current agreement runs until ${prettyDate(c.end_date)}, with the last scheduled payment on ${prettyDate(c.last_payment)}.\n\nWould you like to talk about continuing? Happy to find a time that suits you.\n\nBest,\n`,
    });
  }
  list.push({
    id: "internal",
    label: "Note to self",
    to: c.reminder_emails || state.settings.data.owner_email,
    subject: `${c.company}: ${c.next_payment ? `next payment ${prettyDate(c.next_payment)}` : "contract status"}`,
    body: `${c.company}\n${TYPE_LABEL[c.contract_type]}, ${amount} per payment\nTerm: ${prettyDate(c.start_date)} to ${c.end_date ? prettyDate(c.end_date) : "rolling"}\nNext payment: ${prettyDate(c.next_payment)}\nLast payment: ${prettyDate(c.last_payment)}\n`,
  });
  list.push(blank);
  return list;
}

function selectTemplate(list, id) {
  const t = list.find((x) => x.id === id);
  for (const chip of $("#templates").children) chip.setAttribute("aria-checked", String(chip.dataset.id === id));
  remindForm.elements.to.value = t.to || "";
  remindForm.elements.subject.value = t.subject;
  remindForm.elements.body.value = t.body;
}

function renderHistory(c) {
  const all = [...state.auto.log, ...state.sent.data.log]
    .filter((r) => !c || r.client_id === c.id)
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, 30);
  $("#history").replaceChildren(
    ...(all.length
      ? all.map((r) =>
          el("li", {}, el("b", {}, r.subject), el("br"), `${new Date(r.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · ${r.kind === "auto" ? "automatic" : "by hand"} · ${r.recipients}`),
        )
      : [el("li", {}, "Nothing sent yet.")]),
  );
}

function openRemind(c) {
  state.remindClient = c || null;
  clearFieldErrors(remindForm);
  clearAlerts($("#remind-alerts"));
  $("#remind-title").textContent = c ? `Email about ${c.company}` : "New email";
  const list = templates(c);
  const chips = $("#templates");
  chips.hidden = list.length < 2;
  chips.replaceChildren(
    ...list.map((t) => el("button", { type: "button", class: "chip", role: "radio", "data-id": t.id, "aria-checked": "false", onclick: () => selectTemplate(list, t.id) }, t.label)),
  );
  selectTemplate(list, list[0].id);
  $("#history-wrap").open = false;
  renderHistory(c);
  remindDialog.showModal();
  remindForm.elements.to.focus();
}

remindForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearFieldErrors(remindForm);
  clearAlerts($("#remind-alerts"));
  const f = remindForm.elements;
  const to = parseEmailList(f.to.value);
  const bad = to.filter((a) => !isEmail(a));
  const fields = {};
  if (to.length === 0) fields.to = "Add at least one address";
  else if (bad.length) fields.to = `Not an email address: ${bad.join(", ")}`;
  if (!f.subject.value.trim()) fields.subject = "Add a subject";
  if (Object.keys(fields).length) {
    showFieldErrors(remindForm, fields);
    return;
  }
  const href = `mailto:${to.map(encodeURIComponent).join(",")}?subject=${encodeURIComponent(f.subject.value.trim())}&body=${encodeURIComponent(f.body.value)}`;
  if (href.length > 8000) {
    showAlert($("#remind-alerts"), "warn", "This message is too long to hand to the mail app. Shorten it.");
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
  showAlert($("#alerts"), "ok", `Opened in your mail app, addressed to ${to.join(", ")}.`, "sent");
  try {
    const next = { log: [entry, ...state.sent.data.log].slice(0, 500) };
    const sha = await state.store.write("sent.json", next, state.sent.sha, `Log email: ${entry.subject}`);
    state.sent = { data: next, sha };
  } catch (err) {
    showAlert($("#alerts"), "warn", `The email opened, but it wasn't added to the history: ${errorText(err)}`, "sent-log");
  }
});

const settingsForm = $("#settings-form");
const settingsDialog = $("#settings-dialog");

function openSettings() {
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
  f.owner_email.focus();
}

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
  if (next.owner_email && !isEmail(next.owner_email)) fields.owner_email = "Must be an email address";
  if (!Number.isInteger(next.reminder_days) || next.reminder_days < 1 || next.reminder_days > 365) fields.reminder_days = "A whole number from 1 to 365";
  if (!/^[A-Z]{3}$/.test(next.default_currency)) fields.default_currency = "A 3-letter code, like EUR";
  if (!validTimeZone(next.timezone)) fields.timezone = "Not a known time zone. Try e.g. Europe/Lisbon";
  if (Object.keys(fields).length) {
    showFieldErrors(settingsForm, fields);
    return;
  }
  const key = f.anthropic.value.trim();
  if (key) localStorage.setItem(ANTHROPIC_KEY, key);
  else localStorage.removeItem(ANTHROPIC_KEY);
  try {
    if (JSON.stringify(next) !== JSON.stringify(state.settings.data)) {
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
  if (!confirm("Remove the GitHub token and Anthropic key from this browser? Your data stays on GitHub.")) return;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(ANTHROPIC_KEY);
  location.reload();
});

for (const btn of document.querySelectorAll("[data-close]")) {
  if (btn.classList.contains("icon-btn")) btn.append(icon("x", 18));
  btn.addEventListener("click", () => btn.closest("dialog").close());
}
for (const d of document.querySelectorAll("dialog")) {
  d.addEventListener("click", (e) => {
    if (e.target === d) d.close();
  });
}

$("#new-client").append(icon("plus"), "New client");
$("#new-client").addEventListener("click", () => openClient(null));
$("#open-settings").append(icon("settings", 18));
$("#open-settings").addEventListener("click", openSettings);
$("#remind-any").append(icon("mail"), "Email");
$("#remind-any").addEventListener("click", () => openRemind(null));
$(".search-icon").append(icon("search", 15));
$(".intake-icon").append(icon("sparkle", 16));
$("#extract").append(icon("arrow", 16));
$("#search").addEventListener("input", renderRows);
for (const b of document.querySelectorAll("#filter button")) {
  b.addEventListener("click", () => {
    state.filter = b.dataset.filter;
    for (const o of document.querySelectorAll("#filter button")) o.setAttribute("aria-selected", String(o === b));
    renderRows();
  });
}
for (const th of document.querySelectorAll("th[data-sort]")) {
  th.addEventListener("click", () => {
    const key = th.dataset.sort;
    state.sort = { key, asc: state.sort.key === key ? !state.sort.asc : true };
    renderRows();
  });
}

window.addEventListener("focus", async () => {
  if (!state.store || Date.now() - state.loadedAt < 30000 || document.querySelector("dialog[open]")) return;
  try {
    await loadAll();
  } catch (err) {
    showAlert($("#alerts"), "error", errorText(err), "load");
  }
});

$("#intake").addEventListener("submit", async (e) => {
  e.preventDefault();
  const note = $("#note").value.trim();
  $("#alerts").querySelector('[data-key="extract"]')?.remove();
  if (!note) {
    $("#note").focus();
    return;
  }
  const btn = $("#extract");
  btn.disabled = true;
  btn.replaceChildren(icon("spinner", 16));
  try {
    const { extractProposal } = await import("../src/extract.ts");
    const p = await extractProposal(localStorage.getItem(ANTHROPIC_KEY) || "", note, state.clients.data.clients, state.today);
    const match = p.match_client_id ? state.views.find((c) => c.id === p.match_client_id) : null;
    openClient(match || null, p);
  } catch (err) {
    showAlert($("#alerts"), "error", errorText(err), "extract");
  } finally {
    btn.disabled = false;
    btn.replaceChildren(icon("arrow", 16));
  }
});

function setupDictation() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = $("#mic");
  if (!Recognition) {
    mic.hidden = true;
    return;
  }
  mic.append(icon("mic", 16));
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
      if (ev.error !== "aborted" && ev.error !== "no-speech") showAlert($("#alerts"), "warn", `Dictation stopped (${ev.error}). Check the microphone permission.`, "mic");
    };
    rec.onend = () => {
      rec = null;
      mic.classList.remove("listening");
      mic.replaceChildren(icon("mic", 16));
    };
    rec.start();
    mic.classList.add("listening");
    mic.replaceChildren(icon("stop", 16));
  });
}

async function connect(token) {
  state.store = new GitHubStore(REPO, token);
  await state.store.checkAccess();
  await loadAll();
  $("#setup").hidden = true;
  $("#app").hidden = false;
  $("#topbar-actions").hidden = false;
}

$("#setup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlerts($("#alerts"));
  const token = e.target.elements.token.value.trim();
  if (!token) {
    e.target.elements.token.focus();
    return;
  }
  const submit = e.target.querySelector("button[type=submit]");
  submit.disabled = true;
  submit.textContent = "Connecting…";
  try {
    await connect(token);
    localStorage.setItem(TOKEN_KEY, token);
  } catch (err) {
    state.store = null;
    showAlert($("#alerts"), "error", errorText(err));
  } finally {
    submit.disabled = false;
    submit.textContent = "Connect";
  }
});

async function init() {
  for (const n of document.querySelectorAll(".repo-name")) n.textContent = REPO;
  for (const n of document.querySelectorAll(".repo-short")) n.textContent = REPO.split("/")[1];
  setupDictation();
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) {
    $("#setup").hidden = false;
    return;
  }
  try {
    await connect(token);
  } catch (err) {
    state.store = null;
    $("#setup").hidden = false;
    showAlert($("#alerts"), "error", errorText(err));
  }
}

init();
