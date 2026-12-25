/* Transfer requests (features.transfers): pick a ship date like the dock scheduler, pick items (vendor and description
   fill in), see how much of a 53' trailer it takes, send. Logistics Warehouse confirms it or asks for another date
   (in the app with an LWH / admin PIN, or from the link in the LWH email). When the outbound load syncs, the request is
   marked shipped by itself. Emails come from the GAS project (cust_outbox); phone alerts from lwh-push.
   Server: customer-app-v3 tr_list / tr_save / tr_act / tr_spec_save -> cust_tr_* (supabase/sql/07_transfer_requests.sql). */
(function () {
  "use strict";
  const A = window.App;
  const { $, esc, num, fmtDate, fmtStamp, isoLocal, api, busy, toast, fail, openModal, closeModal, confirmBox } = A;
  const T = { items: [], list: [], today: "", month: null, edit: null, day: null, loaded: false };
  const vchip = (v) => (window.Brand ? window.Brand.vchip(v) : esc(v || ""));
  const lwh = () => A.isLwh();
  const U = () => A.units(), u1 = () => A.unit();
  const item = (n) => T.items.find((i) => i.item_number === String(n || "").toUpperCase());

  const STATUS = {
    requested: ["Requested", "Waiting on Logistics Warehouse to confirm"],
    proposed: ["New date asked", "Logistics Warehouse asked for another date"],
    confirmed: ["Confirmed", "On the schedule"],
    partial: ["Part shipped", "Some have shipped"],
    shipped: ["Shipped", "All shipped"],
    cancelled: ["Cancelled", ""],
  };
  const pill = (s) => `<span class="tr-pill tr-${esc(s)}">${esc((STATUS[s] || [s])[0])}</span>`;
  const OPEN = (s) => ["requested", "proposed", "confirmed", "partial"].includes(s);

  /* ---------- dates ---------- */
  const parse = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
  const dayName = (s) => { const d = parse(s); return d ? d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : ""; };
  const longDay = (s) => { const d = parse(s); return d ? d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }) : ""; };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return isoLocal(d); };

  /* ---------- how much of a trailer ---------- */
  function fit(lines) {
    const rows = lines.filter((l) => l.item_number && l.qty > 0).map((l) => {
      const it = item(l.item_number) || {};
      return { ...l, per: Number(it.per_trailer) || 0, stack: it.stack, note: it.note, vendor: it.vendor, it };
    });
    const missing = rows.filter((r) => !r.per);
    const share = rows.reduce((t, r) => t + (r.per ? r.qty / r.per : 0), 0);
    const units = rows.reduce((t, r) => t + r.qty, 0);
    const trucks = share > 0 ? Math.ceil(share - 1e-9) : 0;
    const room = trucks ? trucks - share : 0;
    return { rows, missing, share, units, trucks, room, pct: Math.round(share * 100) };
  }
  function fitHtml(lines, compact) {
    const f = fit(lines);
    if (!f.rows.length) return compact ? "" : `<p class="hint">Add items to see how much of a trailer it takes.</p>`;
    const pctOfLast = f.trucks ? Math.round((f.share - (f.trucks - 1)) * 100) : 0;
    const seg = f.rows.filter((r) => r.per).map((r) => {
      const w = Math.min(100, (r.qty / r.per) * 100 / Math.max(1, f.trucks));
      return `<span class="tr-seg" style="width:${w.toFixed(2)}%;--v:${window.Brand ? window.Brand.vcolor(r.vendor) : "#0054A5"}" title="${esc(r.item_number)}: ${r.qty} of ${r.per} per trailer"></span>`;
    }).join("");
    let txt = `<b>${f.pct}%</b> of a 53' trailer`;
    if (f.trucks > 1) txt = `<b>${f.trucks} trucks</b> (${f.pct}% of a trailer; the last one is ${pctOfLast}% full)`;
    if (f.share > 1 && f.trucks === 1) txt = `<b>${f.pct}%</b>: too much for one trailer`;
    let room = "";
    if (!compact && f.trucks && f.room > 0.02) {
      const opts = T.items.filter((i) => i.per_trailer).map((i) => [i, Math.floor(f.room * i.per_trailer + 1e-9)]).filter(([, n]) => n > 0);
      if (opts.length) room = `<p class="tr-room">Room left on ${f.trucks > 1 ? "the last truck" : "the truck"}: about ${opts.map(([i, n]) =>
        `<b>${n}</b> more ${esc(window.Brand ? window.Brand.vname(i.vendor) : i.vendor)} ${esc(i.item_number)}`).join(" or ")}.</p>`;
    }
    const notes = compact ? "" : f.rows.filter((r) => r.note).map((r) => `<p class="tr-loadnote"><b>${esc(r.item_number)}:</b> ${esc(r.note)}</p>`).join("");
    const miss = f.missing.length ? `<p class="hint">No load size on file for ${f.missing.map((r) => esc(r.item_number)).join(", ")}${lwh() ? ": set it in Load sizes." : "; Logistics Warehouse will work it out."}</p>` : "";
    return `<div class="tr-fit${compact ? " compact" : ""}"><div class="tr-bar"><span class="tr-fill">${seg}</span></div>
      <div class="tr-fit-txt">${txt}${compact ? "" : ` &middot; ${num(f.units)} ${f.units === 1 ? u1() : U()}`}</div>${room}${notes}${miss}</div>`;
  }

  /* ---------- calendar (like the dock scheduler) ---------- */
  function calendar(month, opts) {
    const y = month.getFullYear(), m = month.getMonth();
    const first = new Date(y, m, 1), start = new Date(y, m, 1 - first.getDay());
    const marks = {};
    T.list.filter((t) => t.status !== "cancelled").forEach((t) => {
      const k = t.status === "proposed" && t.proposed_date ? t.proposed_date : t.req_date;
      (marks[k] = marks[k] || []).push(t);
    });
    let cells = "";
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const k = isoLocal(d), out = d.getMonth() !== m, past = k < T.today, wk = d.getDay() === 0 || d.getDay() === 6;
      const mk = marks[k] || [];
      const units = mk.reduce((t, x) => t + (x.units || 0), 0);
      const cls = ["tr-day", out ? "out" : "", past ? "past" : "", wk ? "wkend" : "", k === T.today ? "today" : "",
        opts.selected === k ? "sel" : "", T.day === k && !opts.pick ? "sel" : "", mk.length ? "has" : ""].filter(Boolean).join(" ");
      const disabled = opts.pick && past;
      cells += `<button type="button" class="${cls}" data-day="${k}" ${disabled ? "disabled" : ""} aria-label="${esc(longDay(k))}${mk.length ? `, ${mk.length} request${mk.length === 1 ? "" : "s"}` : ""}">
        <span class="n">${d.getDate()}</span>${mk.length ? `<span class="tr-dot">${num(units)}</span>` : ""}</button>`;
      if (i === 34 && start.getMonth() !== m && new Date(start.getFullYear(), start.getMonth(), start.getDate() + 35).getMonth() !== m) break;
    }
    return `<div class="tr-cal" data-cal="${opts.id}">
      <div class="tr-cal-head"><button type="button" class="btn icon" data-mon="-1" aria-label="Previous month">&lsaquo;</button>
        <b>${month.toLocaleDateString("en-US", { month: "long", year: "numeric" })}</b>
        <button type="button" class="btn icon" data-mon="1" aria-label="Next month">&rsaquo;</button></div>
      <div class="tr-dow">${["S", "M", "T", "W", "T", "F", "S"].map((x) => `<span>${x}</span>`).join("")}</div>
      <div class="tr-grid">${cells}</div>
      <p class="hint tr-cal-key"><span class="tr-dot">#</span> ${U()} already asked for that day${opts.pick ? " &middot; weekends are shaded; Transportation confirms the date" : ""}</p></div>`;
  }

  /* ---------- the tab ---------- */
  async function load(quiet) {
    if (!quiet) busy(true, "Loading transfer requests");
    try {
      const r = await api("tr_list");
      T.items = r.items || []; T.list = r.transfers || []; T.today = r.today || isoLocal(new Date()); T.loaded = true;
      if (!T.month) { const d = parse(T.today); T.month = new Date(d.getFullYear(), d.getMonth(), 1); }
      badge();
    } finally { if (!quiet) busy(false); }
  }
  function badge() {
    const n = T.list.filter((t) => lwh() ? t.status === "requested" : t.status === "proposed").length;
    $("trBadge").hidden = !n; $("trBadge").textContent = n;
  }

  function render() {
    if (T.edit) return renderForm();
    $("trForm").hidden = true; $("trMain").hidden = false;
    $("trSpecsBtn").hidden = !lwh();
    $("trCal").innerHTML = calendar(T.month, { id: "main" });
    const open = T.list.filter((t) => OPEN(t.status));
    const next = open.slice().sort((a, b) => (a.req_date < b.req_date ? -1 : 1))[0];
    const waiting = T.list.filter((t) => t.status === "requested").length, asked = T.list.filter((t) => t.status === "proposed").length;
    $("trStats").innerHTML = `
      <div class="tr-stat"><span>Open requests</span><b>${num(open.length)}</b><small>${num(open.reduce((t, x) => t + x.units - (x.units_shipped || 0), 0))} ${U()} to ship</small></div>
      <div class="tr-stat"><span>Next ship date</span><b>${next ? esc(dayName(next.req_date)) : "-"}</b><small>${next ? `#${next.id} &middot; ${num(next.units)} ${U()}` : "Nothing scheduled"}</small></div>
      <div class="tr-stat${(lwh() ? waiting : asked) ? " hot" : ""}"><span>${lwh() ? "Waiting to confirm" : "New dates to answer"}</span><b>${num(lwh() ? waiting : asked)}</b>
        <small>${lwh() ? (asked ? `${asked} waiting on Carswell` : "All answered") : (waiting ? `${waiting} waiting on Logistics Warehouse` : "All answered")}</small></div>`;
    let rows = T.list;
    if (T.day) rows = rows.filter((t) => t.req_date === T.day || t.proposed_date === T.day);
    const showAll = $("trShowDone").checked;
    if (!showAll && !T.day) rows = rows.filter((t) => OPEN(t.status));
    $("trDayNote").hidden = !T.day;
    if (T.day) $("trDayNote").innerHTML = `Showing <b>${esc(longDay(T.day))}</b> <button class="btn link" id="trDayClear">Show all days</button>`;
    $("trList").innerHTML = rows.length ? rows.map(card).join("")
      : `<div class="tr-empty"><p>${T.day ? "Nothing asked for this day." : showAll ? "No transfer requests yet." : "No open transfer requests."}</p>
         <button class="btn primary" data-new="${T.day && T.day >= T.today ? T.day : ""}">Request a transfer${T.day && T.day >= T.today ? ` for ${esc(dayName(T.day))}` : ""}</button></div>`;
  }

  function card(t) {
    const lines = t.lines.map((l) => `<tr><td>${vchip(l.vendor)}</td><td><span class="tr-vmob">${vchip(l.vendor)}</span><b>${esc(l.item_number)}</b><div class="sub">${esc(l.description || "")}</div></td>
      <td class="r"><b>${num(l.qty)}</b></td>${t.units_shipped ? `<td class="r">${num(l.shipped)}</td>` : ""}</tr>`).join("");
    const open = OPEN(t.status), canEdit = ["requested", "proposed", "confirmed"].includes(t.status);
    const btns = [];
    if (t.status === "proposed" && !lwh()) btns.push(`<button class="btn primary" data-act="accept" data-id="${t.id}">Accept ${esc(dayName(t.proposed_date))}</button>`);
    if (lwh() && ["requested", "proposed"].includes(t.status)) btns.push(`<button class="btn primary" data-act="confirm" data-id="${t.id}">Confirm ${esc(dayName(t.req_date))}</button>`);
    if (lwh() && open) btns.push(`<button class="btn" data-act="propose" data-id="${t.id}">Ask for another date</button>`);
    if (canEdit) btns.push(`<button class="btn" data-edit="${t.id}">${lwh() ? "Change" : "Reschedule / change"}</button>`);
    if (lwh() && open) btns.push(`<button class="btn" data-act="shipped" data-id="${t.id}">Mark shipped</button>`);
    if (open) btns.push(`<button class="btn link danger" data-act="cancel" data-id="${t.id}">Cancel request</button>`);
    const ask = t.status === "proposed" ? `<div class="tr-ask"><b>Logistics Warehouse asked to ship on ${esc(longDay(t.proposed_date))}</b> instead of ${esc(dayName(t.req_date))}.
      ${t.lwh_note ? `<div>"${esc(t.lwh_note)}"</div>` : ""}${lwh() ? `<div class="sub">Waiting on Carswell to accept or pick another date.</div>` : ""}</div>` : "";
    const shipped = (t.shipped || []).length ? `<div class="tr-shipped"><b>Shipped:</b> ${[...new Map(t.shipped.map((s) => [s.receipt, s])).values()].map((s) =>
      `receipt ${esc(s.receipt)} on ${esc(fmtDate(s.date))}${s.carrier ? ` (${esc(s.carrier)}${s.trailer ? `, trailer ${esc(s.trailer)}` : ""})` : ""}`).join("; ")}</div>` : "";
    return `<article class="tr-card st-${esc(t.status)}" id="tr-${t.id}">
      <header><div class="tr-date"><span>${esc((parse(t.req_date) || new Date()).toLocaleDateString("en-US", { month: "short" }))}</span>
          <b>${esc(String((parse(t.req_date) || new Date()).getDate()))}</b><small>${esc((parse(t.req_date) || new Date()).toLocaleDateString("en-US", { weekday: "short" }))}</small></div>
        <div class="tr-h"><div class="tr-title">Transfer #${t.id} ${pill(t.status)}</div>
          <div class="sub">${num(t.units)} ${U()} to Carswell &middot; asked by ${esc(t.created_by || "")} ${esc(fmtStamp(t.created_at))}${t.status === "partial" ? ` &middot; <b>${num(t.units_shipped)} of ${num(t.units)} shipped</b>` : ""}</div></div></header>
      ${ask}
      <div class="table-wrap"><table class="tr-lines"><thead><tr><th>Vendor</th><th>Item</th><th class="r">${esc(A.cap(U()))}</th>${t.units_shipped ? `<th class="r">Shipped</th>` : ""}</tr></thead><tbody>${lines}</tbody></table></div>
      ${open ? fitHtml(t.lines, true) : ""}
      ${t.notes ? `<p class="tr-notes"><b>Notes:</b> ${esc(t.notes)}</p>` : ""}
      ${t.lwh_note && t.status !== "proposed" ? `<p class="tr-notes"><b>Logistics Warehouse:</b> ${esc(t.lwh_note)}</p>` : ""}
      ${shipped}
      <details class="tr-hist"><summary>History (${(t.history || []).length})</summary><ul>${(t.history || []).slice().reverse().map((h) =>
        `<li><span>${esc(fmtStamp(h.at))}</span> ${esc(h.what)} <i>${esc(h.by)}</i></li>`).join("")}</ul></details>
      ${btns.length ? `<div class="tr-actions">${btns.join("")}</div>` : ""}
    </article>`;
  }

  /* ---------- new / change form ---------- */
  function startEdit(t, day) {
    if (t) T.edit = { id: t.id, req_date: t.status === "proposed" ? "" : t.req_date, lines: t.lines.map((l) => ({ item_number: l.item_number, qty: l.qty })), notes: t.notes || "", orig: t };
    else T.edit = { id: null, req_date: day || "", lines: [{ item_number: "", qty: "" }], notes: "" };
    if (T.edit.req_date) { const d = parse(T.edit.req_date); T.editMonth = new Date(d.getFullYear(), d.getMonth(), 1); }
    else T.editMonth = new Date(T.month);
    render(); window.scrollTo(0, 0);
  }
  function itemOptions(sel) {
    const taken = new Set(T.edit.lines.map((l) => l.item_number).filter((x) => x && x !== sel));
    return `<option value="">Pick an item</option>` + T.items.filter((i) => !taken.has(i.item_number)).map((i) =>
      `<option value="${esc(i.item_number)}" ${i.item_number === sel ? "selected" : ""}>${esc(i.item_number)} - ${esc(window.Brand ? window.Brand.vname(i.vendor) : i.vendor)} - ${esc(i.description)}</option>`).join("");
  }
  function renderForm() {
    const e = T.edit;
    $("trMain").hidden = true; $("trForm").hidden = false;
    $("trFormTitle").textContent = e.id ? `Change transfer #${e.id}` : "Request a transfer";
    $("trFormCal").innerHTML = calendar(T.editMonth, { id: "pick", pick: true, selected: e.req_date });
    $("trPicked").innerHTML = e.req_date ? `Ship on <b>${esc(longDay(e.req_date))}</b>${[0, 6].includes(parse(e.req_date).getDay()) ? ` <span class="warn-txt">(weekend)</span>` : ""}`
      : `<span class="hint">Pick a day on the calendar</span>`;
    if (e.orig && e.orig.status === "proposed") $("trPicked").innerHTML += `<div class="tr-ask small">Logistics Warehouse asked for <b>${esc(dayName(e.orig.proposed_date))}</b>.
      <button type="button" class="btn link" data-pickday="${esc(e.orig.proposed_date)}">Use that date</button></div>`;
    $("trLines").innerHTML = e.lines.map((l, i) => {
      const it = item(l.item_number);
      return `<div class="tr-line" data-i="${i}">
        <div class="field grow"><label>Item</label><select data-li="${i}" class="tr-item">${itemOptions(l.item_number)}</select>
          ${it ? `<div class="tr-iteminfo">${vchip(it.vendor)} <span>${esc(it.description)}</span></div>
          <div class="sub">${num(it.on_hand)} on hand${it.requested ? ` &middot; ${num(it.requested)} already on open requests` : ""}${it.per_trailer ? ` &middot; ${num(it.per_trailer)} per trailer${it.stack ? `, ${it.stack} high` : ""}` : ""}</div>` : ""}</div>
        <div class="field qty"><label>${esc(A.cap(U()))}</label><input type="number" min="1" max="999" inputmode="numeric" data-lq="${i}" value="${esc(l.qty)}">
          ${it && it.per_trailer ? `<button type="button" class="btn link" data-full="${i}">Full trailer (${num(it.per_trailer)})</button>` : ""}</div>
        <button type="button" class="btn icon tr-del" data-ldel="${i}" aria-label="Remove this item" ${e.lines.length === 1 ? "hidden" : ""}>&times;</button>
        <div class="tr-warn" data-warn="${i}">${warnHtml(l)}</div>
      </div>`;
    }).join("");
    $("trAddLine").hidden = e.lines.length >= T.items.length;
    $("trNotes").value = e.notes;
    $("trFit").innerHTML = fitHtml(e.lines.map((l) => ({ item_number: l.item_number, qty: Number(l.qty) || 0 })));
    $("trSend").textContent = e.id ? "Save changes" : "Send request";
  }
  function warnHtml(l) {
    const it = item(l.item_number), q = Number(l.qty) || 0, e = T.edit;
    if (!it || !q) return "";
    const mine = e.orig ? (e.orig.lines.find((x) => x.item_number === it.item_number) || {}).qty || 0 : 0;
    const free = it.on_hand - (it.requested - mine);
    if (q > it.on_hand) return `<p class="warn-line">Only ${num(it.on_hand)} on hand right now.</p>`;
    if (q > free) return `<p class="hint">Heads up: other open requests already ask for ${num(it.requested - mine)} of these, so only ${num(Math.max(0, free))} are not spoken for.</p>`;
    return "";
  }
  function refreshFit() {
    $("trFit").innerHTML = fitHtml(T.edit.lines.map((l) => ({ item_number: l.item_number, qty: Number(l.qty) || 0 })));
  }

  async function send() {
    const e = T.edit;
    e.notes = $("trNotes").value;
    const lines = e.lines.filter((l) => l.item_number && Number(l.qty) > 0).map((l) => ({ item_number: l.item_number, qty: Math.floor(Number(l.qty)) }));
    if (!e.req_date) return toast("Pick a ship date on the calendar.");
    if (!lines.length) return toast("Pick at least one item and how many.");
    const f = fit(lines);
    const ok = await confirmBox(e.id ? `Save transfer #${e.id}?` : "Send this transfer request?",
      `<p>Ship on <b>${esc(longDay(e.req_date))}</b>:</p><ul>${lines.map((l) => { const it = item(l.item_number) || {};
        return `<li><b>${num(l.qty)}</b> ${esc(l.item_number)} (${esc(window.Brand ? window.Brand.vname(it.vendor) : it.vendor || "")} ${esc(it.description || "")})</li>`; }).join("")}</ul>
       <p>${num(f.units)} ${U()}${f.pct && !f.missing.length ? `, about ${f.pct}% of a 53' trailer${f.trucks > 1 ? ` (${f.trucks} trucks)` : ""}` : ""}.</p>
       <p class="hint">${e.id ? "Logistics Warehouse gets an email about the change and confirms the date again." : "Logistics Warehouse gets an email and confirms the date, or asks for another one."}</p>`,
      e.id ? "Save changes" : "Send request");
    if (!ok) return;
    busy(true, "Sending");
    try {
      const r = await api("tr_save", { id: e.id, req_date: e.req_date, lines, notes: e.notes });
      T.edit = null; T.day = null;
      await load(true);
      const d = parse(r.req_date); T.month = new Date(d.getFullYear(), d.getMonth(), 1);
      render();
      toast(e.id ? `Transfer #${r.id} saved.` : `Transfer #${r.id} sent. You'll get an email when it's confirmed.`, 5000);
      const c = $("tr-" + r.id); if (c) c.scrollIntoView({ block: "center" });
    } catch (err) { fail(err); } finally { busy(false); }
  }

  /* ---------- confirm / propose / accept / shipped / cancel ---------- */
  async function act(id, what) {
    const t = T.list.find((x) => x.id === id); if (!t) return;
    const go = async (payload, msg) => {
      busy(true, "Saving");
      try { await api("tr_act", { id, act: what, ...payload }); closeModal(); await load(true); render(); toast(msg, 4500); }
      catch (e) { fail(e); } finally { busy(false); }
    };
    if (what === "propose") {
      const first = addDays(t.req_date >= T.today ? t.req_date : T.today, 1);
      openModal(`Ask for another date: #${id}`, `<p>Carswell asked for <b>${esc(longDay(t.req_date))}</b>. Pick the day Transportation can do it.
          Carswell gets an email and accepts it or picks another day.</p>
        <div class="field"><label for="trPropDate">Ship on</label><input type="date" id="trPropDate" min="${esc(T.today)}" value="${esc(first)}"></div>
        <div class="field"><label for="trPropNote">Note to Carswell (optional)</label><textarea id="trPropNote" rows="2" maxlength="600" placeholder="e.g. Trucks are full on the 28th"></textarea></div>`,
        [{ label: "Go back" }, { label: "Send new date", cls: "primary", onClick: () => {
          const d = $("trPropDate").value; if (!d) return toast("Pick a date.");
          go({ date: d, note: $("trPropNote").value }, `Asked Carswell to move #${id} to ${dayName(d)}.`);
        } }]);
      return;
    }
    if (what === "confirm") {
      openModal(`Confirm transfer #${id}`, `<p>Ship <b>${num(t.units)} ${U()}</b> on <b>${esc(longDay(t.req_date))}</b>?</p>
        <div class="field"><label for="trConfNote">Note to Carswell (optional)</label><textarea id="trConfNote" rows="2" maxlength="600" placeholder="e.g. Driver picks up at 8 AM"></textarea></div>`,
        [{ label: "Go back" }, { label: "Confirm", cls: "primary", onClick: () => go({ note: $("trConfNote").value }, `Transfer #${id} confirmed.`) }]);
      return;
    }
    if (what === "cancel") {
      openModal(`Cancel transfer #${id}?`, `<p>This cancels the request for ${esc(longDay(t.req_date))}. Everyone on the email list is told.</p>
        <div class="field"><label for="trCanNote">Reason (optional)</label><input id="trCanNote" maxlength="200"></div>`,
        [{ label: "Go back" }, { label: "Cancel request", cls: "danger", onClick: () => go({ note: $("trCanNote").value }, `Transfer #${id} cancelled.`) }]);
      return;
    }
    if (what === "shipped") {
      if (!(await confirmBox(`Mark #${id} shipped?`, `<p>Use this only if the outbound load won't show up in the inventory sync. Normally the app marks it shipped by itself when the load syncs.</p>`, "Mark shipped"))) return;
      return go({}, `Transfer #${id} marked shipped.`);
    }
    if (what === "accept") return go({}, `Transfer #${id} set for ${dayName(t.proposed_date)}.`);
  }

  /* ---------- load sizes (LWH / admin) ---------- */
  function specs() {
    const rows = T.items.map((i) => `<tr data-it="${esc(i.item_number)}"><td>${vchip(i.vendor)}<div><b>${esc(i.item_number)}</b></div><div class="sub">${esc(i.description)}</div></td>
      <td><input type="number" min="1" max="999" data-k="per_trailer" value="${esc(i.per_trailer ?? "")}" aria-label="Per 53' trailer"></td>
      <td><input type="number" min="1" max="9" data-k="stack" value="${esc(i.stack ?? "")}" aria-label="Stack high"></td>
      <td><div class="dims">${["length_in", "width_in", "height_in"].map((k, n) => `<input type="number" min="1" step="0.5" data-k="${k}" value="${esc(i[k] ?? "")}" placeholder="${"LWH"[n]}" aria-label="${["Length", "Width", "Height"][n]} (in)">`).join("")}</div></td>
      <td><input type="number" min="1" data-k="weight_lb" value="${esc(i.weight_lb ?? "")}" aria-label="Weight (lb)"></td>
      <td><input data-k="note" maxlength="300" value="${esc(i.note ?? "")}" aria-label="Loading note"></td>
      <td><button class="btn link" data-calc="${esc(i.item_number)}" type="button">Figure from size</button><div class="sub" data-calcout></div></td></tr>`).join("");
    openModal("Load sizes: mowers per 53' trailer", `<p class="info">What Transportation knows works. The request form uses <b>per trailer</b> to show how full the truck is.
        Crate size (inches) and weight are optional; <b>Figure from size</b> works it out like the Load Planner, then you can adjust it.</p>
      <div class="table-wrap"><table class="tr-specs"><thead><tr><th>Item</th><th>Per trailer</th><th>Stack high</th><th>L x W x H (in)</th><th>Lb</th><th>Loading note</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>`,
      [{ label: "Close" }, { label: "Save", cls: "primary", onClick: saveSpecs }]);
    $("modal").classList.add("wide");
  }
  async function saveSpecs() {
    const trs = [...document.querySelectorAll(".tr-specs tbody tr")];
    busy(true, "Saving");
    try {
      for (const tr of trs) {
        const it = item(tr.dataset.it), p = { item_number: tr.dataset.it };
        tr.querySelectorAll("[data-k]").forEach((x) => (p[x.dataset.k] = x.value.trim()));
        const same = ["per_trailer", "stack", "length_in", "width_in", "height_in", "weight_lb", "note"].every((k) => String(it[k] ?? "") === String(p[k] ?? ""));
        if (same) continue;
        const r = await api("tr_spec_save", p);
        T.items = r.items || T.items;
      }
      closeModal(); toast("Load sizes saved."); render();
    } catch (e) { fail(e); } finally { busy(false); }
  }
  function calcFromSize(btn) {
    const tr = btn.closest("tr"), v = (k) => parseFloat(tr.querySelector(`[data-k="${k}"]`).value) || 0;
    const out = tr.querySelector("[data-calcout]");
    if (!window.LoadPlan) { out.textContent = "Load Planner isn't loaded."; return; }
    const r = window.LoadPlan.fit(v("length_in"), v("width_in"), v("height_in"), v("weight_lb"), v("stack") || 3);
    if (!r.fit) { out.textContent = v("length_in") ? "Won't fit as entered." : "Enter L, W and H first."; return; }
    tr.querySelector('[data-k="per_trailer"]').value = r.fit;
    if (!v("stack")) tr.querySelector('[data-k="stack"]').value = r.levels;
    out.textContent = `${r.spots} floor spots x ${r.levels} high = ${r.fit}${r.limit === "weight" ? " (weight limit)" : ""}`;
  }

  /* ---------- events ---------- */
  $("tab-transfers").addEventListener("click", (ev) => {
    const b = ev.target.closest("button, [data-day]"); if (!b) return;
    if (b.dataset.mon) {
      const cal = b.closest("[data-cal]").dataset.cal, key = cal === "pick" ? "editMonth" : "month";
      T[key] = new Date(T[key].getFullYear(), T[key].getMonth() + Number(b.dataset.mon), 1); render(); return;
    }
    if (b.dataset.day) {
      const cal = b.closest("[data-cal]").dataset.cal;
      if (cal === "pick") { T.edit.req_date = b.dataset.day; render(); }
      else { T.day = T.day === b.dataset.day ? null : b.dataset.day; render(); }
      return;
    }
    if (b.dataset.pickday) { T.edit.req_date = b.dataset.pickday; render(); return; }
    if (b.id === "trDayClear") { T.day = null; render(); return; }
    if (b.dataset.new !== undefined) { startEdit(null, b.dataset.new || T.day || ""); return; }
    if (b.dataset.edit) { startEdit(T.list.find((t) => t.id === Number(b.dataset.edit))); return; }
    if (b.dataset.act) { act(Number(b.dataset.id), b.dataset.act); return; }
    if (b.dataset.ldel) { T.edit.lines.splice(Number(b.dataset.ldel), 1); render(); return; }
    if (b.dataset.full) { const l = T.edit.lines[Number(b.dataset.full)]; l.qty = item(l.item_number).per_trailer; render(); return; }
  });
  $("tab-transfers").addEventListener("change", (ev) => {
    const x = ev.target;
    if (x.dataset.li !== undefined) {
      T.edit.lines[Number(x.dataset.li)].item_number = x.value;
      render();
      const q = document.querySelector(`[data-lq="${x.dataset.li}"]`); if (q) q.focus();
    }
    if (x.id === "trShowDone") render();
  });
  $("tab-transfers").addEventListener("input", (ev) => {
    const x = ev.target;
    if (x.dataset.lq !== undefined) {
      const i = Number(x.dataset.lq), l = T.edit.lines[i]; l.qty = x.value;
      const w = document.querySelector(`[data-warn="${i}"]`); if (w) w.innerHTML = warnHtml(l);
      refreshFit();
    }
    if (x.id === "trNotes") T.edit.notes = x.value;
  });
  $("trNewBtn").onclick = () => startEdit(null, T.day && T.day >= T.today ? T.day : "");
  $("trAddLine").onclick = () => { T.edit.lines.push({ item_number: "", qty: "" }); render(); };
  $("trCancelForm").onclick = () => { T.edit = null; render(); };
  $("trSend").onclick = send;
  $("trSpecsBtn").onclick = specs;
  $("trRefresh").onclick = async () => { try { await load(); render(); } catch (e) { fail(e); } };
  document.addEventListener("click", (ev) => { const b = ev.target.closest("[data-calc]"); if (b) calcFromSize(b); });

  async function show() {
    try { if (!T.loaded) await load(); else load(true).then(() => { if (A.S.tab === "transfers") render(); }).catch(() => {}); render(); }
    catch (e) { fail(e); }
  }
  window.Transfers = { show, summary: () => load(true).catch(() => {}), _T: T, _fit: fit };
})();
