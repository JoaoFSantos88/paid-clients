const $ = (sel, root = document) => root.querySelector(sel);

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
  config: null,
  clients: [],
  sort: { key: "next_payment", asc: true },
  editingId: null,
  remindClient: null,
};

class ApiError extends Error {
  constructor(message, fields) {
    super(message);
    this.fields = fields || {};
  }
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) throw new ApiError((data && data.error) || `Request failed (${res.status}).`, data && data.fields);
  return data;
}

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
  let s = String(raw || "").replace(/[\s ]/g, "").replace(/[^\d.,-]/g, "");
  if (s === "") return null;
  if (/,\d{1,2}$/.test(s) && !s.includes(".")) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return Math.round(n * 100);
}

function isLive(c) {
  return c.status === "active" || c.status === "rolling" || c.status === "last_payment_soon";
}

function renderStats() {
  const today = state.config.today;
  const live = state.clients.filter(isLive);
  const mrr = {};
  for (const c of live) {
    if (c.amount_cents === null) continue;
    mrr[c.currency] = (mrr[c.currency] || 0) + c.amount_cents * PER_MONTH[c.contract_type];
  }
  const due = state.clients.filter((c) => c.next_payment && daysFrom(today, c.next_payment) < 30);
  const dueSum = {};
  for (const c of due) if (c.amount_cents !== null) dueSum[c.currency] = (dueSum[c.currency] || 0) + c.amount_cents;
  const ending = state.clients.filter((c) => c.status === "last_payment_soon");
  const fmtSums = (sums) => Object.entries(sums).map(([cur, v]) => money(Math.round(v), cur)).join(" + ") || money(0, state.config.default_currency);

  const stat = (label, value, sub) => el("div", { class: "stat" }, el("div", { class: "label" }, label), el("div", { class: "value" }, value), sub ? el("div", { class: "sub" }, sub) : null);
  $("#stats").replaceChildren(
    stat("Active clients", String(live.length), `${state.clients.length} in total`),
    stat("Recurring per month", fmtSums(mrr), "monthly + quarterly ÷ 3 + annual ÷ 12"),
    stat("Due in the next 30 days", fmtSums(dueSum), `${due.length} payment${due.length === 1 ? "" : "s"}`),
    stat("Last payment within " + state.config.reminder_days + " days", String(ending.length), ending.map((c) => c.company).join(", ") || "none"),
  );
}

function sortValue(c, key) {
  if (key === "status") return STATUS_ORDER[c.status];
  const v = c[key];
  if (typeof v === "string") return v.toLowerCase();
  return v;
}

function sortedClients() {
  const { key, asc } = state.sort;
  const q = $("#search").value.trim().toLowerCase();
  const showEnded = $("#show-ended").checked;
  return state.clients
    .filter((c) => showEnded || c.status !== "ended")
    .filter((c) => !q || [c.company, c.contact_name, c.contact_email].some((s) => s.toLowerCase().includes(q)))
    .sort((a, b) => {
      const va = sortValue(a, key);
      const vb = sortValue(b, key);
      if (va === vb) return a.company.localeCompare(b.company);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      return (va < vb ? -1 : 1) * (asc ? 1 : -1);
    });
}

function renderRows() {
  const today = state.config.today;
  const rows = sortedClients().map((c) =>
    el(
      "tr",
      { class: c.status === "ended" ? "ended" : "", onclick: () => openClient(c) },
      el("td", {}, el("strong", {}, c.company), c.contact_email || c.contact_name ? el("span", { class: "sub" }, c.contact_name || c.contact_email) : null),
      el("td", {}, TYPE_LABEL[c.contract_type]),
      el("td", { class: "num" }, money(c.amount_cents, c.currency)),
      el("td", {}, prettyDate(c.start_date)),
      el("td", {}, c.end_date ? prettyDate(c.end_date) : "rolling"),
      el("td", {}, prettyDate(c.next_payment), c.next_payment ? el("span", { class: "sub" }, inDays(today, c.next_payment)) : null),
      el("td", {}, c.last_payment ? prettyDate(c.last_payment) : "—", c.last_payment && c.status !== "ended" ? el("span", { class: "sub" }, `reminder ${prettyDate(c.reminder_date)}`) : null),
      el("td", {}, el("span", { class: `chip ${c.status}` }, STATUS_LABEL[c.status])),
      el(
        "td",
        { class: "actions" },
        el("button", { type: "button", class: "btn ghost small", onclick: (e) => { e.stopPropagation(); openRemind(c); } }, "Remind"),
      ),
    ),
  );
  $("#rows").replaceChildren(...rows);
  $("#empty").hidden = rows.length > 0;
  if (rows.length === 0 && state.clients.length > 0) $("#empty").textContent = "No clients match. Clear the search or tick Show ended.";
  else $("#empty").textContent = "No clients yet. Write a note above or add one by hand.";
  for (const th of document.querySelectorAll("th[data-sort]")) {
    th.classList.toggle("sorted", th.dataset.sort === state.sort.key);
    th.classList.toggle("asc", th.dataset.sort === state.sort.key && state.sort.asc);
  }
}

function render() {
  renderStats();
  renderRows();
}

async function loadClients() {
  state.clients = await api("/api/clients");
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

function fillClientForm(values) {
  const f = clientForm.elements;
  f.company.value = values.company || "";
  f.contact_name.value = values.contact_name || "";
  f.contact_email.value = values.contact_email || "";
  f.contract_type.value = values.contract_type || "monthly";
  f.amount.value = values.amount_cents === null || values.amount_cents === undefined ? "" : (values.amount_cents / 100).toFixed(2);
  f.currency.value = values.currency || state.config.default_currency;
  f.start_date.value = values.start_date || "";
  f.end_date.value = values.end_date || "";
  f.reminder_emails.value = values.reminder_emails || "";
  f.notes.value = values.notes || "";
}

function openClient(client, proposal) {
  state.editingId = client ? client.id : null;
  clearFieldErrors(clientForm);
  clearAlerts($("#client-alerts"));
  $("#client-title").textContent = client ? `Edit ${client.company}` : "New client";
  $("#delete-client").hidden = !client;
  const base = client ? { ...client } : { currency: state.config.default_currency };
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

clientForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearFieldErrors(clientForm);
  clearAlerts($("#client-alerts"));
  const f = clientForm.elements;
  const amount = parseAmount(f.amount.value);
  if (Number.isNaN(amount)) {
    showFieldErrors(clientForm, { amount: "must be a number" });
    return;
  }
  const payload = {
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
  };
  const submit = clientForm.querySelector("button[type=submit]");
  submit.disabled = true;
  try {
    if (state.editingId) await api(`/api/clients/${state.editingId}`, { method: "PUT", body: payload });
    else await api("/api/clients", { method: "POST", body: payload });
    clientDialog.close();
    $("#note").value = "";
    await loadClients();
  } catch (err) {
    if (err instanceof ApiError && Object.keys(err.fields).length) showFieldErrors(clientForm, err.fields);
    showAlert($("#client-alerts"), err instanceof ApiError && err.fields && Object.keys(err.fields).length ? "warn" : "error", err.message);
  } finally {
    submit.disabled = false;
  }
});

$("#delete-client").addEventListener("click", async () => {
  const client = state.clients.find((c) => c.id === state.editingId);
  if (!client || !confirm(`Delete ${client.company}? Its reminder history is kept.`)) return;
  try {
    await api(`/api/clients/${client.id}`, { method: "DELETE" });
    clientDialog.close();
    await loadClients();
  } catch (err) {
    showAlert($("#client-alerts"), "error", err.message);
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
    label: "Internal heads-up (to you)",
    to: c.reminder_emails || state.config.owner_email,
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

async function loadHistory(c) {
  const list = $("#history");
  list.replaceChildren(el("li", {}, "Loading…"));
  try {
    const items = await api(c ? `/api/reminders?client_id=${c.id}` : "/api/reminders");
    list.replaceChildren(
      ...(items.length
        ? items.map((r) => el("li", {}, `${r.created_at.slice(0, 16).replace("T", " ")} UTC · ${r.kind === "auto" ? "automatic" : "manual"} · ${r.status.replace("_", " ")} · to ${r.recipients} · ${r.subject}${r.error ? ` (${r.error})` : ""}`))
        : [el("li", {}, "None yet.")]),
    );
  } catch (err) {
    list.replaceChildren(el("li", {}, err.message));
  }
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
  if (state.config.email_mode !== "live") {
    showAlert(
      $("#remind-alerts"),
      "warn",
      state.config.email_mode === "dry_run" ? "Email is in dry-run mode: the reminder is logged but not sent." : "Email isn't set up (RESEND_API_KEY is missing), so sending will fail.",
    );
  }
  $("#history-wrap").open = false;
  loadHistory(c);
  remindDialog.showModal();
}

remindForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearFieldErrors(remindForm);
  for (const n of $("#remind-alerts").querySelectorAll(".alert.error, .alert[data-key=send]")) n.remove();
  const f = remindForm.elements;
  const submit = remindForm.querySelector("button[type=submit]");
  submit.disabled = true;
  try {
    const res = await api("/api/reminders", {
      method: "POST",
      body: { client_id: state.remindClient ? state.remindClient.id : null, to: f.to.value, subject: f.subject.value, body: f.body.value },
    });
    remindDialog.close();
    showAlert($("#alerts"), "warn", res.status === "dry_run" ? "Reminder logged (dry run, not sent)." : `Reminder sent to ${f.to.value}.`, "sent").classList.replace("warn", "ok");
  } catch (err) {
    if (err instanceof ApiError && Object.keys(err.fields).length) {
      showFieldErrors(remindForm, err.fields);
      showAlert($("#remind-alerts"), "warn", err.message, "send");
    } else {
      showAlert($("#remind-alerts"), "error", err.message, "send");
    }
    loadHistory(state.remindClient);
  } finally {
    submit.disabled = false;
  }
});

for (const btn of document.querySelectorAll("[data-close]")) btn.addEventListener("click", () => btn.closest("dialog").close());

$("#new-client").addEventListener("click", () => openClient(null));
$("#remind-any").addEventListener("click", () => openRemind(null));
$("#search").addEventListener("input", renderRows);
$("#show-ended").addEventListener("change", renderRows);
for (const th of document.querySelectorAll("th[data-sort]")) {
  th.addEventListener("click", () => {
    const key = th.dataset.sort;
    state.sort = { key, asc: state.sort.key === key ? !state.sort.asc : true };
    renderRows();
  });
}

$("#extract").addEventListener("click", async () => {
  const note = $("#note").value.trim();
  for (const n of $("#alerts").querySelectorAll("[data-key=extract]")) n.remove();
  if (!note) {
    showAlert($("#alerts"), "warn", "Write or dictate a note first.", "extract");
    return;
  }
  const btn = $("#extract");
  btn.disabled = true;
  btn.textContent = "Reading…";
  try {
    const p = await api("/api/extract", { method: "POST", body: { note } });
    const match = p.match_client_id ? state.clients.find((c) => c.id === p.match_client_id) : null;
    openClient(match || null, p);
  } catch (err) {
    showAlert($("#alerts"), "error", err.message, "extract");
  } finally {
    btn.disabled = !state.config.extraction_enabled;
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

async function init() {
  try {
    state.config = await api("/api/config");
  } catch (err) {
    showAlert($("#alerts"), "error", `Can't reach the server: ${err.message}`);
    return;
  }
  $("#today").textContent = `Today ${prettyDate(state.config.today)}`;
  const badge = $("#email-mode");
  badge.textContent = { live: "Email on", dry_run: "Email dry run", not_configured: "Email not set up" }[state.config.email_mode];
  badge.classList.add(state.config.email_mode);
  if (state.config.email_mode === "not_configured") {
    showAlert($("#alerts"), "warn", "Email isn't set up: add the RESEND_API_KEY secret, or the 30-day renewal reminders can't be sent.", "email");
  }
  if (!state.config.extraction_enabled) {
    $("#extract").disabled = true;
    $("#intake-hint").textContent = "Reading notes needs the ANTHROPIC_API_KEY secret. Until then, use New client by hand.";
  }
  setupDictation();
  try {
    await loadClients();
  } catch (err) {
    showAlert($("#alerts"), "error", err.message);
  }
}

init();
