/* Customer Inventory PWA v3 - shared app code. Customer-specific values live in config.js and in the
   customer's v3 config in Supabase (column labels, tag layout, and the word for one tag: unit or pallet).
   Dashboard, smart search, items, transactions. Cycle counts: counts.js. 4x6 tags: tags.js. Users: users.js. */
(function () {
  "use strict";
  const C = window.APP_CONFIG;
  const KEY = "custapp_" + C.customer;
  const $ = (id) => document.getElementById(id);
  const S = { token: null, name: "", role: "customer", features: {}, config: {}, dash: null, page: 1, pages: 1, query: "", loc: "ALL",
              lastSearch: null, itemSort: { key: "pallets", asc: false }, tx: null, txView: "loads", party: null, tab: "dashboard" };

  /* ---------- helpers ---------- */
  const store = {
    get() { try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch { return null; } },
    set(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private mode */ } },
    clear() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } },
  };
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => (v === null || v === undefined || v === "") ? "" : Number(v).toLocaleString("en-US");
  const plural = (n, w) => `${num(n)} ${w}${Number(n) === 1 ? "" : "s"}`;
  /* "pallet" for most customers, "unit" for Nissan (one engine / transmission per tag) */
  const unit = () => (S.config && S.config.terms && S.config.terms.unit) || "pallet";
  const units = () => (S.config && S.config.terms && S.config.terms.units) || "pallets";
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  const isLwh = () => S.role === "lwh" || S.role === "admin";
  function applyLabels() {
    if (!S.dash) return;
    document.querySelectorAll("[data-label]").forEach((el) => { el.textContent = labelOf(el.dataset.label, el.textContent) + "s"; });
  }
  function applyTerms() {
    document.querySelectorAll("[data-term]").forEach((el) => {
      const t = el.dataset.term;
      el.textContent = t === "Units" ? cap(units()) : t === "units" ? units() : t === "Unit" ? cap(unit()) : unit();
    });
  }
  function fmtDate(v) {                     // 'YYYY-MM-DD' -> MM/DD/YYYY without timezone shifts
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v || ""); return m ? `${m[2]}/${m[3]}/${m[1]}` : "";
  }
  function fmtStamp(v) {                    // timestamp -> "Oct 19, 2:05 PM"
    if (!v) return ""; const d = new Date(v);
    return isNaN(d) ? "" : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function xlDate(v) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : ""; }
  function isoLocal(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
  function busy(on, text) { $("busyText").textContent = text || "Loading"; $("busy").hidden = !on; }
  let toastTimer = null;
  function toast(msg, ms = 3200) {
    $("toast").textContent = msg; $("toast").hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => ($("toast").hidden = true), ms);
  }
  const fail = (e) => { if (e && e.message !== "SESSION_EXPIRED") alert(e.message); };

  const NUM_KEYS = new Set(["qty", "age_days", "pallets", "bays", "max_age", "loads", "expected_qty", "counted_qty", "diff",
                            "in_loads", "in_units", "in_qty", "out_loads", "out_units", "out_qty", "net"]);
  const DATE_KEYS = new Set(["date_received", "date", "oldest", "first", "last"]);

  async function api(action, payload = {}) {
    let res;
    try {
      res = await fetch(C.api, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, token: S.token, ...payload }) });
    } catch {
      throw new Error("Can't reach the inventory server. Check your connection and try again.");
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.error === "SESSION_EXPIRED") { signOut(true); throw new Error("SESSION_EXPIRED"); }
    if (!res.ok) throw new Error(data.error || "Something went wrong. Please try again.");
    return data;
  }

  /* ---------- dialog ---------- */
  let modalOnClose = null;
  function openModal(title, bodyHtml, buttons, onClose) {
    $("modalTitle").textContent = title;
    $("modalBody").innerHTML = bodyHtml;
    $("modalFoot").innerHTML = "";
    buttons.forEach((b) => {
      const el = document.createElement("button");
      el.className = "btn " + (b.cls || ""); el.textContent = b.label;
      el.onclick = b.onClick || closeModal;
      $("modalFoot").appendChild(el);
    });
    modalOnClose = onClose || null;
    $("modal").hidden = false;
    const first = $("modalBody").querySelector("input,select,textarea");
    if (first) setTimeout(() => first.focus(), 30);
  }
  function closeModal() { $("modal").hidden = true; $("modal").classList.remove("wide"); if (modalOnClose) { const f = modalOnClose; modalOnClose = null; f(); } }
  function confirmBox(title, html, okLabel, okCls) {
    return new Promise((resolve) => {
      let answered = false;
      openModal(title, html, [
        { label: "Go back", onClick: () => { answered = true; closeModal(); resolve(false); } },
        { label: okLabel, cls: okCls || "primary", onClick: () => { answered = true; closeModal(); resolve(true); } },
      ], () => { if (!answered) resolve(false); });
    });
  }
  $("modalClose").onclick = closeModal;
  $("modal").addEventListener("click", (e) => { if (e.target === $("modal")) closeModal(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("modal").hidden) closeModal(); });

  /* ---------- sign in / out ---------- */
  async function signIn() {
    const pin = $("pin").value.trim();
    $("loginMsg").textContent = "";
    if (!/^\d{6,8}$/.test(pin)) { $("loginMsg").textContent = "Your PIN is 6 digits."; return; }
    $("loginBtn").disabled = true; $("loginBtn").textContent = "Signing in";
    try {
      const r = await api("login", { customer: C.customer, pin });
      Object.assign(S, { token: r.token, name: r.name, role: r.role || "customer", features: r.features || {}, config: r.config || {} });
      store.set({ token: r.token, name: r.name, role: S.role, features: S.features, config: S.config });
      $("pin").value = "";
      await openApp();
    } catch (e) {
      $("loginMsg").textContent = e.message;
    } finally {
      $("loginBtn").disabled = false; $("loginBtn").textContent = "Sign in";
    }
  }

  function signOut(expired) {
    if (S.token && !expired) api("logout").catch(() => {});
    S.token = null; store.clear();
    window.dispatchEvent(new Event("lwh:signout"));   // alerts.js: this phone stops getting alerts
    $("app").hidden = true; $("login").hidden = false; closeModal();
    $("loginMsg").textContent = expired ? "Your session ended. Sign in again to continue." : "";
    $("pin").focus();
  }

  async function openApp() {
    $("login").hidden = true; $("app").hidden = false;
    $("userName").textContent = S.name;
    $("roleTag").hidden = !isLwh();
    $("roleTag").textContent = S.role === "admin" ? "ADMIN" : "LWH";
    $("countsTab").hidden = !S.features.cycle_counts;
    $("tagsTab").hidden = !S.features.tags;
    $("toolsTab").hidden = !S.features.tools;
    $("historyTab").hidden = !S.features.unit_history;
    $("ordersTab").hidden = !S.features.open_orders;
    $("usersTab").hidden = S.role !== "admin";
    $("transfersTab").hidden = !S.features.transfers;
    applyTerms();
    busy(true, "Loading inventory");
    try {
      await loadDashboard();
      if (S.features.cycle_counts && window.Counts) window.Counts.summary();
      S.features.transfers = !!feat().transfers;            // dashboard copy is fresh: no sign-out needed
      $("transfersTab").hidden = !S.features.transfers;
      if (S.features.transfers && window.Transfers) window.Transfers.summary();
      const hashTab = (location.hash || "").replace("#", "");
      showTab(["inventory", "items", "transactions", "transfers", "orders", "counts", "history", "tags", "tools", "users"].includes(hashTab) ? hashTab : "dashboard");
    } catch (e) { fail(e); }
    finally { busy(false); }
  }

  /* ---------- weather + clock ---------- */
  const WX = { 0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Cloudy", 45: "Fog", 48: "Fog", 51: "Light drizzle", 53: "Drizzle",
    55: "Heavy drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle", 61: "Light rain", 63: "Rain", 65: "Heavy rain",
    66: "Freezing rain", 67: "Freezing rain", 71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow", 80: "Showers",
    81: "Showers", 82: "Heavy showers", 85: "Snow showers", 86: "Snow showers", 95: "Thunderstorms", 96: "Thunderstorms", 99: "Thunderstorms" };
  function tick() {
    $("wxTime").textContent = new Date().toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
  }
  async function weather() {
    if (!C.weather) return;
    try {
      const u = `https://api.open-meteo.com/v1/forecast?latitude=${C.weather.lat}&longitude=${C.weather.lon}` +
        "&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max" +
        "&temperature_unit=fahrenheit&timezone=America%2FChicago&forecast_days=1";
      const w = await (await fetch(u)).json();
      $("wxNow").textContent = `${Math.round(w.current.temperature_2m)}°F ${WX[w.current.weather_code] || ""} · ${C.weather.place}`;
      const d = w.daily, rain = d.precipitation_probability_max && d.precipitation_probability_max[0];
      $("wxDay").textContent = `Today ${WX[d.weather_code[0]] || ""}, high ${Math.round(d.temperature_2m_max[0])}° / low ${Math.round(d.temperature_2m_min[0])}°` +
        (rain ? `, ${rain}% rain` : "");
    } catch { /* weather is a nice-to-have */ }
  }
  tick(); setInterval(tick, 30000);
  weather(); setInterval(weather, 30 * 60000);

  /* ---------- dashboard ---------- */
  async function loadDashboard() {
    S.dash = await api("dashboard"); syncChecked = Date.now(); syncOk = true;
    renderDashboard();
  }

  /* ---------- last sync (header) ----------
     The WMS sync runs every 3 minutes around the clock. The header shows when it last ran and re-checks every
     2 minutes while the app is on screen. LWH users also get a warning when the sync is late; customers don't. */
  // Inventory syncs every 15 minutes (Dec 2026), so it's only "late" once a run has been missed: 30 min by default.
  // config.js can set syncLateMin for an app on a faster feed (the CFMoto app uses 10 with its fast sync).
  const SYNC_CHECK_MS = 2 * 60000, SYNC_LATE_MIN = Number(C.syncLateMin) > 0 ? Number(C.syncLateMin) : 30;
  let syncBusy = false, syncChecked = 0, syncOk = true;
  function showSync() {
    const el = $("asOf"), v = S.dash && S.dash.as_of, t = v ? new Date(v).getTime() : NaN;
    if (isNaN(t)) return;
    const min = Math.max(0, Math.floor((Date.now() - t) / 60000));
    const ago = min < 1 ? "just now" : min < 60 ? `${min} min ago` : min < 1440 ? `${Math.floor(min / 60)} hr ${min % 60} min ago` : plural(Math.floor(min / 1440), "day") + " ago";
    // only call it late when the server was just reached, so a lost connection or a sleeping laptop isn't blamed on the sync
    const late = isLwh() && syncOk && min >= SYNC_LATE_MIN && Date.now() - syncChecked < SYNC_CHECK_MS * 2;
    el.textContent = `Last sync: ${fmtStamp(v)} (${ago})${late ? " - sync is late" : syncOk ? "" : " - can't reach the server"}`;
    el.classList.toggle("late", late);
    el.title = `Inventory updates about every 15 minutes. LWH users see "sync is late" after ${SYNC_LATE_MIN} minutes without an update.`;
  }
  async function checkSync() {
    if (!S.token || !S.dash || syncBusy || document.visibilityState !== "visible" || Date.now() - syncChecked < SYNC_CHECK_MS - 5000) return;
    syncBusy = true; syncChecked = Date.now();
    const token = S.token;
    try {
      const d = await api("dashboard");
      if (S.token !== token) return;           // signed out (or someone else signed in) meanwhile
      const loc = $("loc").value;
      S.dash = d; syncOk = true; renderDashboard();           // keep the dashboard numbers in step with the time shown
      if ([...$("loc").options].some((o) => o.value === loc)) $("loc").value = loc;
    } catch { syncOk = false; showSync(); /* offline: the time shown just keeps aging */ }
    finally { syncBusy = false; }
  }
  setInterval(() => { showSync(); checkSync(); }, 30000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { showSync(); checkSync(); } });

  function renderDashboard() {
    const d = S.dash;
    $("tPallets").textContent = num(d.total_pallets);
    $("tQty").textContent = num(d.total_qty);
    $("tItems").textContent = num(d.total_items);
    // one unit per tag (Nissan): quantity just repeats the count, so show the latest day's in / out instead
    const qtyIsCount = Number(d.total_qty) === Number(d.total_pallets);
    $("tQtyBox").hidden = qtyIsCount;
    $("tTodayBox").hidden = !qtyIsCount || !d.today;
    if (d.today) {
      $("tToday").textContent = `${num(d.today.in)} / ${num(d.today.out)}`;
      const last = (d.activity[0] || {}).date;
      $("tTodayLbl").textContent = `In / out ${last ? (last === isoLocal(new Date()) ? "today" : "on " + fmtDate(last)) : "latest day"}`;
    }
    const barCard = (id, rows, card) => {
      $(card).hidden = !rows || !rows.length || (rows.length === 1 && /^(Not recorded|Other)$/.test(rows[0].label));
      if ($(card).hidden) return;
      const max = Math.max(1, ...rows.map((r) => r.pallets));
      $(id).innerHTML = rows.map((r) => `<button type="button" class="hbar clickable" data-find="${esc(r.find || "")}" title="Show these ${esc(units())}">
          <span>${esc(r.label)}</span><div class="track"><div class="fill" style="width:${(r.pallets / max * 100).toFixed(1)}%"></div></div>
          <span class="val">${plural(r.pallets, unit())}</span></button>`).join("");
    };
    const q = (p, v) => (/^(Not recorded|Other)$/.test(v) ? "" : p + ":" + quoteIfNeeded(v));
    barCard("dashCats", (d.categories || []).map((r) => ({ ...r, find: q("cat", r.label) })), "cardCats");
    barCard("dashOrigins", (d.origins || []).map((r) => ({ ...r, find: q("vendor", r.label) })), "cardOrigins");
    // Area only helps when it splits a warehouse (e.g. 6th North / South); hide it when it just repeats the warehouse code
    const locCodes = new Set(d.locations.map((l) => l.code));
    const areas = (d.areas || []).filter((r) => !locCodes.has(r.label) && r.label !== "Not recorded");
    barCard("dashAreas", areas.length ? (d.areas || []).map((r) => ({ ...r, find: q("area", r.label) })) : [], "cardAreas");
    $("cardAging").hidden = !!S.features.hide_aging;
    applyLabels();
    $("tBays").textContent = num(d.total_bays);
    showSync();
    if (d.has_customer_ids === false) {   // no customer tags yet: don't advertise searching by them
      $("dq").placeholder = "Item #, description, LWH ID, bay, receipt...";
      $("txQ").placeholder = "Find in these transactions: item #, bill-to ref, INV receipt, LWH ID, shipper";
    }

    const maxAge = Math.max(1, ...d.aging.map((a) => a.pallets));
    $("dashAging").innerHTML = d.aging.map((a, i) => `<div class="hbar${i >= 3 ? " old" : ""}" title="${num(a.qty)} qty">
        <span>${esc(a.bucket)}</span><div class="track"><div class="fill" style="width:${(a.pallets / maxAge * 100).toFixed(1)}%"></div></div>
        <span class="val">${plural(a.pallets, unit())}</span></div>`).join("");

    // last 14 days, oldest on the left
    const days = [];
    for (let i = 13; i >= 0; i--) { const t = new Date(); t.setDate(t.getDate() - i); days.push(isoLocal(t)); }
    const by = {}; d.activity.forEach((a) => { (by[a.date] = by[a.date] || {})[a.direction] = a; });
    const maxP = Math.max(1, ...d.activity.map((a) => a.pallets));
    let tin = 0, tout = 0;
    const bars = days.map((day) => {
      const i = (by[day] || {}).Inbound, o = (by[day] || {}).Outbound;
      tin += i ? i.pallets : 0; tout += o ? o.pallets : 0;
      return `<div class="act-day" title="${fmtDate(day)}: in ${num(i ? i.pallets : 0)}, out ${num(o ? o.pallets : 0)} ${units()}">
        <span class="act-in" style="height:${((i ? i.pallets : 0) / maxP * 100).toFixed(1)}%"></span>
        <span class="act-out" style="height:${((o ? o.pallets : 0) / maxP * 100).toFixed(1)}%"></span></div>`;
    }).join("");
    $("dashActivity").innerHTML = `<div class="act-legend"><span><i class="act-in"></i>Inbound</span><span><i class="act-out"></i>Outbound</span></div>
      <div class="act-chart">${bars}</div>
      <div class="act-axis"><span>${fmtDate(days[0])}</span><span>Today</span></div>
      <p class="act-sum"><strong>${num(tin)}</strong> ${units()} in, <strong>${num(tout)}</strong> out.
        <button class="btn link" data-goto="transactions">See transactions</button></p>`;

    $("dashTopVendorTh").hidden = !brandsOn();
    $("dashTop").querySelector("tbody").innerHTML = d.items.slice(0, 10).map((i) => `<tr class="clickable" data-item="${esc(i.item_number)}" tabindex="0">
        <td>${esc(i.item_number)}</td><td class="wrap">${esc(i.description)}</td>${brandsOn() ? `<td>${vchip(i.vendor)}</td>` : ""}<td class="r">${num(i.pallets)}</td>
        <td class="r">${num(i.qty)}</td><td class="r">${num(i.bays)}</td><td class="r">${num(i.max_age)}</td></tr>`).join("")
      || `<tr><td class="empty" colspan="7">No inventory on hand.</td></tr>`;
    renderBrands(d);

    renderItemColors();

    $("cardLocs").hidden = d.locations.length < 2;
    const maxL = Math.max(1, ...d.locations.map((l) => l.pallets));
    $("dashLocs").innerHTML = d.locations.map((l) => `<div class="hbar"><span>${esc(l.label)}</span>
        <div class="track"><div class="fill" style="width:${(l.pallets / maxL * 100).toFixed(1)}%"></div></div>
        <span class="val">${plural(l.pallets, unit())}</span></div>`).join("");

    const sel = $("loc");
    sel.innerHTML = '<option value="ALL">All warehouses</option>' +
      d.locations.map((l) => `<option value="${esc(l.code)}">${esc(l.label)} (${num(l.pallets)})</option>`).join("");
    sel.hidden = d.locations.length < 2;
    $("cardCounts").hidden = !S.features.cycle_counts;
    renderItems();
    window.dispatchEvent(new Event("lwh:dash"));   // alerts.js: new loads since this person last looked
  }

  /* brand cards: one per vendor on hand, with its share of the fleet and the last 14 days in / out */
  function renderBrands(d) {
    const rows = (d.vendors || []).filter((v) => v.vendor !== "Not recorded" || (d.vendors || []).length === 1);
    $("brandCards").hidden = !brandsOn() || !rows.length;
    $("cardOrigins").hidden = $("cardOrigins").hidden || brandsOn();   // brand cards replace "On hand by origin"
    if ($("brandCards").hidden) return;
    const total = Math.max(1, Number(d.total_pallets) || 0);
    $("brandSplit").innerHTML = rows.map((v) => `<span style="--v:${vcolor(v.vendor)};flex:${v.pallets}" title="${esc(vname(v.vendor))}: ${esc(plural(v.pallets, unit()))}"></span>`).join("");
    $("brandList").innerHTML = rows.map((v) => {
      const pct = Math.round(v.pallets / total * 100);
      return `<button type="button" class="brand-card" data-find="${esc("vendor:" + quoteIfNeeded(v.vendor))}" style="--v:${vcolor(v.vendor)}" title="Show ${esc(vname(v.vendor))} ${esc(units())}">
        <span class="brand-top"><span class="brand-name">${esc(vname(v.vendor))}</span><span class="brand-pct">${pct}%</span></span>
        <span class="brand-num">${num(v.pallets)}</span><span class="brand-lbl">${esc(units())} on hand</span>
        <span class="brand-meta"><span><b>${num(v.items)}</b> ${v.items === 1 ? "model" : "models"}</span><span><b>${num(v.in_14)}</b> in / <b>${num(v.out_14)}</b> out, 14 days</span><span>Oldest <b>${num(v.max_age)}</b> days</span></span>
      </button>`;
    }).join("");
  }
  $("brandList").addEventListener("click", (e) => { const b = e.target.closest("[data-find]"); if (b) runSearch(b.dataset.find); });

  /* ---------- type-ahead ---------- */
  /* On hand by item x color: one row per item, one column per color (largest first), totals both ways. */
  function renderItemColors() {
    const all = (S.dash && S.dash.item_colors) || null;
    $("cardItemColors").hidden = !all;
    if (!all) return;
    const colorWord = labelOf("unique2", "Color");
    $("icColorTerm").textContent = colorWord.toLowerCase();
    const f = ($("icFilter").value || "").trim().toUpperCase();
    const rows = f ? all.filter((r) => [r.item_number, r.description, r.color].some((v) => String(v || "").toUpperCase().includes(f))) : all;
    const colorTot = new Map(), items = new Map();
    rows.forEach((r) => {
      colorTot.set(r.color, (colorTot.get(r.color) || 0) + Number(r.units));
      const it = items.get(r.item_number) || { item: r.item_number, desc: r.description, by: {}, total: 0 };
      it.by[r.color] = (it.by[r.color] || 0) + Number(r.units); it.total += Number(r.units);
      items.set(r.item_number, it);
    });
    const colors = [...colorTot.keys()].sort((a, b) => colorTot.get(b) - colorTot.get(a) || a.localeCompare(b));
    const list = [...items.values()].sort((a, b) => b.total - a.total || a.item.localeCompare(b.item));
    const t = $("dashItemColors");
    t.querySelector("thead").innerHTML = `<tr><th>Item #</th><th>Description</th>${colors.map((c) => `<th class="r">${esc(c)}</th>`).join("")}<th class="r">Total</th></tr>`;
    t.querySelector("tbody").innerHTML = list.length ? list.map((it) => `<tr>
        <td><button class="btn link" data-ic-item="${esc(it.item)}">${esc(it.item)}</button></td><td class="wrap">${esc(it.desc)}</td>
        ${colors.map((c) => it.by[c] ? `<td class="r"><button class="btn link ic-n" data-ic-item="${esc(it.item)}" data-ic-color="${esc(c)}">${num(it.by[c])}</button></td>` : `<td class="r ic-zero">&ndash;</td>`).join("")}
        <td class="r"><strong>${num(it.total)}</strong></td></tr>`).join("")
      : `<tr><td class="empty" colspan="${colors.length + 3}">${f ? "Nothing matches that filter." : "No units on hand yet."}</td></tr>`;
    const grand = list.reduce((a, it) => a + it.total, 0);
    t.querySelector("tfoot").innerHTML = list.length > 1 ? `<tr><td colspan="2"><strong>Total</strong></td>${colors.map((c) =>
        `<td class="r"><button class="btn link ic-n" data-ic-color="${esc(c)}"><strong>${num(colorTot.get(c))}</strong></button></td>`).join("")}
        <td class="r"><strong>${num(grand)}</strong></td></tr>` : "";
  }

  function quoteIfNeeded(v) { return /\s/.test(v) ? `"${v}"` : v; }
  function attachSuggest(input, box, onPick) {
    let timer = null, seq = 0, opts = [], on = -1;
    const close = () => { box.hidden = true; opts = []; on = -1; };
    const paint = () => {
      box.innerHTML = opts.map((o, i) => `<button type="button" data-i="${i}" class="${i === on ? "on" : ""}">
          <span>${esc(o.label)}${o.sub ? ` <span class="sub">${esc(o.sub)}</span>` : ""}</span><span class="kind">${esc(o.kind)}</span></button>`).join("");
      box.hidden = !opts.length;
    };
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const v = input.value.trim();
      if (v.length < 2 || /[\n,]/.test(input.value) || v.includes(":")) return close();
      timer = setTimeout(async () => {
        const my = ++seq;
        try {
          const r = await api("suggest", { text: v });
          if (my !== seq) return;
          opts = r.items.map((i) => ({ kind: "Item", label: i.item_number, sub: (i.description !== i.item_number ? i.description + " · " : "") + plural(i.pallets, unit()),
                                       value: "item:" + quoteIfNeeded(i.item_number) }))
            .concat(r.bays.map((b) => ({ kind: "Bay", label: b.bay, sub: plural(b.pallets, unit()), value: "bay:" + b.bay })));
          on = -1; paint();
        } catch { close(); }
      }, 220);
    });
    input.addEventListener("keydown", (e) => {
      if (box.hidden) return;
      if (e.key === "ArrowDown") { on = Math.min(opts.length - 1, on + 1); paint(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { on = Math.max(-1, on - 1); paint(); e.preventDefault(); }
      else if (e.key === "Enter" && on >= 0) { e.preventDefault(); e.stopImmediatePropagation(); const o = opts[on]; close(); onPick(o.value); }
      else if (e.key === "Escape") close();
    });
    box.addEventListener("mousedown", (e) => {
      const b = e.target.closest("button[data-i]"); if (!b) return;
      e.preventDefault(); const o = opts[+b.dataset.i]; close(); onPick(o.value);
    });
    input.addEventListener("blur", () => setTimeout(close, 150));
  }

  /* ---------- inventory (smart search) ---------- */
  /* Customer ID only shows once this customer's own tags are in the WMS (Trane from January). */
  function allColumns() {
    const hasCust = S.dash.has_customer_ids !== false;
    // the dashboard's copy is fresh on every load, so column changes in Supabase show without signing in again
    const cols = (S.dash.customer && S.dash.customer.columns) || (S.config && S.config.columns) || [];
    // Customer ID hides until a customer's own tags are in the WMS (Trane), unless the column says always (CFMoto serials)
    return cols.filter((c) => c.key !== "customer_id" || hasCust || c.always);
  }
  /* columns marked "detail" only show in the unit's detail view and the Excel export */
  const columns = () => allColumns().filter((c) => !c.detail);
  const labelOf = (key, fallback) => (allColumns().find((c) => c.key === key) || {}).label || fallback;

  function cell(key, row) {
    const v = row[key];
    if (DATE_KEYS.has(key)) return `<td>${fmtDate(v)}</td>`;
    if (NUM_KEYS.has(key)) return `<td class="r">${num(v)}</td>`;
    if (key === "item_description") return `<td class="wrap">${esc(v)}</td>`;
    return `<td>${esc(v)}</td>`;
  }

  async function search(page) {
    S.query = $("q").value.trim(); S.loc = $("loc").value || "ALL";
    busy(true, "Searching");
    try {
      const r = await api("search", { query: S.query, location: S.loc, page });
      S.page = r.page; S.pages = r.pages; S.lastSearch = r;
      const cols = columns(), showMatch = !!S.query;
      $("invTable").querySelector("thead").innerHTML = "<tr>" +
        cols.map((c) => `<th${NUM_KEYS.has(c.key) ? ' class="r"' : ""}>${esc(c.label)}</th>`).join("") +
        (showMatch ? "<th>Matched on</th>" : "") + "</tr>";
      $("invTable").querySelector("tbody").innerHTML = r.rows.length
        ? r.rows.map((row, i) => `<tr class="clickable" data-row="${i}" tabindex="0" title="Show every field">` + cols.map((c) => cell(c.key, row)).join("") +
            (showMatch ? `<td><span class="match">${esc(row.matched_on)}</span></td>` : "") + "</tr>").join("")
        : `<tr><td class="empty" colspan="${cols.length + 1}">${S.query ? `Nothing matches "${esc(S.query)}". Try fewer words, part of a number, or the search tips above.` : `No ${esc(units())} on hand yet.`}</td></tr>`;
      const nf = r.not_found || [];
      $("notFound").hidden = !nf.length;
      if (nf.length) $("notFound").innerHTML = `<span><strong>${nf.length === 1 ? "1 entry" : num(nf.length) + " entries"} not found</strong> in current inventory: ${esc(nf.slice(0, 40).join(", "))}${nf.length > 40 ? " ..." : ""}</span>`;
      const extra = r.mode === "bulk" ? " from your list" : "";
      $("invInfo").textContent = S.query
        ? `${plural(r.total, unit())} found${extra} (qty ${num(r.qty)})`
        : `${plural(r.total, unit())} on hand (qty ${num(r.qty)})`;
      $("pageInfo").textContent = `Page ${S.page} of ${S.pages}`;
      $("prevBtn").disabled = S.page <= 1; $("nextBtn").disabled = S.page >= S.pages;
      $("countTheseBtn").hidden = !(S.features.cycle_counts && S.query && r.total > 0);
      $("tagTheseBtn").hidden = !(S.features.tags && r.total > 0);
    } catch (e) { fail(e); }
    finally { busy(false); }
  }

  /* ---------- one unit: every field ---------- */
  function showRow(row) {
    const cols = allColumns();
    const body = `<dl class="detail">${cols.map((c) => {
      let v = row[c.key];
      if (DATE_KEYS.has(c.key)) v = fmtDate(v);
      else if (NUM_KEYS.has(c.key)) v = num(v);
      return `<dt>${esc(c.label)}</dt><dd>${v === "" || v === null || v === undefined ? '<span class="muted">-</span>' : esc(v)}</dd>`;
    }).join("")}</dl>`;
    const btns = [{ label: "Close" }];
    if (S.features.tags && window.Tags) btns.unshift({ label: "Print 4x6 tag", cls: "primary", onClick: () => { closeModal(); window.Tags.print([row], "1 " + unit()); } });
    if (S.features.unit_history && window.UnitHistory) btns.unshift({ label: "History", onClick: () => { closeModal(); window.UnitHistory.forUnit(row); } });
    if (window.DockPhotos && window.DockPhotos.on() && (row.bill_to_ref || row.customer_id))
      btns.unshift({ label: "Dock photos", onClick: () => { closeModal(); window.DockPhotos.show(row.bill_to_ref || row.customer_id, "Dock photos · " + (row.customer_id || row.bill_to_ref)); } });
    openModal(`${labelOf("lwh_id", "LWH ID")} ${row.lwh_id}`, body, btns);
  }

  function runSearch(q) {
    $("q").value = q; autosize($("q")); showTab("inventory"); search(1);
  }
  function autosize(t) { t.style.height = "auto"; t.style.height = Math.min(240, Math.max(52, t.scrollHeight + 4)) + "px"; }

  /* ---------- items ---------- */
  // Item master (CFMoto's master list): model name, category and where each item may ship. Items on hand that are not
  // on the list show "Not on item list" (usually a mistyped item # at receiving).
  const master = () => S.dash.item_master || [];
  const shipPill = (s) => !s ? "" : `<span class="pill ship ${s === "Everywhere" ? "ev" : s === "Not on item list" ? "no" : "ca"}">${esc(s === "Everywhere" || s === "Not on item list" ? s : s + " only")}</span>`;
  function itemRowsAll() {
    const m = master(), byNum = {};
    m.forEach((x) => (byNum[x.item_number] = x));
    const rows = S.dash.items.map((i) => {
      const x = byNum[(i.item_number || "").toUpperCase()];
      return { ...i, ship_to: m.length ? (x ? x.ship_to : "Not on item list") : "", model: x ? x.model : "", wms_description: i.description,
               description: x ? x.model : i.description };
    });
    if (m.length && $("itemAll").checked) {
      const have = new Set(rows.map((r) => (r.item_number || "").toUpperCase()));
      m.filter((x) => !have.has(x.item_number)).forEach((x) => rows.push({ item_number: x.item_number, description: x.model, model: x.model, wms_description: "",
        category: x.model_group, ship_to: x.ship_to, pallets: 0, qty: 0, bays: 0, oldest: null, max_age: null, none: true }));
    }
    return rows;
  }
  function renderItems() {
    const f = $("itemFilter").value.trim().toUpperCase(), sf = $("itemShip").value, hasM = master().length > 0;
    const catTh = $("itemTable").querySelector('th[data-sort="category"], th[data-sort="vendor"]');
    if (catTh && brandsOn()) { catTh.dataset.sort = "vendor"; catTh.textContent = "Vendor"; }
    const { key, asc } = S.itemSort;
    $("itemShip").hidden = $("itemAllWrap").hidden = !hasM;
    $("itemTable").querySelectorAll(".ship-col").forEach((th) => (th.hidden = !hasM));
    const all = itemRowsAll();
    if (hasM) {
      const sum = {}; all.forEach((r) => { if (!r.none) sum[r.ship_to] = (sum[r.ship_to] || 0) + (r.pallets || 0); });
      $("itemShipSum").innerHTML = ["Everywhere", "California", "Not on item list"].concat(Object.keys(sum).filter((k) => !["Everywhere", "California", "Not on item list"].includes(k)))
        .filter((k) => sum[k]).map((k) => `<button class="chip" data-ship="${esc(k.toUpperCase())}">${shipPill(k)} <b>${num(sum[k])}</b> ${units()}</button>`).join("");
      $("itemShipSum").hidden = false;
    } else $("itemShipSum").hidden = true;
    let rows = all.filter((i) => (!f || (i.item_number || "").toUpperCase().includes(f) || (i.description || "").toUpperCase().includes(f) ||
                                         (i.wms_description || "").toUpperCase().includes(f) || (i.category || "").toUpperCase().includes(f) || (i.vendor || "").toUpperCase().includes(f)) &&
                                 (!sf || (i.ship_to || "").toUpperCase() === sf));
    rows = rows.slice().sort((a, b) => {
      const x = a[key] ?? "", y = b[key] ?? "";
      const c = typeof x === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true });
      return asc ? c : -c;
    });
    $("itemTable").querySelectorAll("th[data-sort]").forEach((th) => {
      th.classList.toggle("sorted", th.dataset.sort === key);
      th.classList.toggle("asc", th.dataset.sort === key && asc);
    });
    const cc = S.features.cycle_counts;
    $("itemTable").querySelector("tbody").innerHTML = rows.length ? rows.slice(0, 1000).map((i) => `<tr>
        <td>${esc(i.item_number)}</td><td class="wrap">${esc(i.description)}${i.model && i.wms_description && i.wms_description !== i.model ? `<div class="sub">WMS: ${esc(i.wms_description)}</div>` : ""}</td><td>${brandsOn() ? vchip(i.vendor) : esc(i.category || "")}</td>
        ${hasM ? `<td>${shipPill(i.ship_to)}</td>` : ""}<td class="r">${num(i.pallets)}</td><td class="r">${num(i.qty)}</td><td class="r">${num(i.bays)}</td>
        <td>${fmtDate(i.oldest)}</td><td class="r">${num(i.max_age)}</td>
        <td>${i.none ? `<span class="sub">None on hand</span>` : `<button class="btn link" data-item="${esc(i.item_number)}">View ${units()}</button>`}${cc && !i.none
          ? ` <button class="btn link" data-count-item="${esc(i.item_number)}">Count</button>` : ""}</td></tr>`).join("")
      : `<tr><td class="empty" colspan="${hasM ? 10 : 9}">No items match.</td></tr>`;
    $("itemInfo").textContent = `${num(rows.length)} of ${num(all.length)} item numbers`;
    S.itemRows = rows;
  }

  /* ---------- transactions ---------- */
  function setRange(days) {
    const to = new Date(), from = new Date();
    if (days === 1) { to.setDate(to.getDate() - 1); from.setDate(from.getDate() - 1); }
    else if (days > 1) from.setDate(from.getDate() - (days - 1));
    $("txFrom").value = isoLocal(from); $("txTo").value = isoLocal(to);
  }

  async function loadTx(log) {
    busy(true, "Loading transactions");
    try {
      S.party = null; S.vendor = null;
      S.tx = await api("transactions", { from: $("txFrom").value, to: $("txTo").value, direction: $("txDir").value, log: !!log });
      // Per-load item lines (item · description · color · units) for customers with tx_color on.
      (S.tx.loads || []).forEach((l) => {
        l.items_full = (l.lines || []).map((x) => [x.item_number, x.item_description !== x.item_number ? x.item_description : "", x.unique2]
          .filter(Boolean).join(" · ") + ` (${num(x.units)})`).join("\n") || l.items || "";
      });
      if (S.tx.from !== $("txFrom").value) $("txFrom").value = S.tx.from;
      renderTx();
      return S.tx;
    } catch (e) { fail(e); return null; }
    finally { busy(false); }
  }

  const LOAD_COLS = [["date", "Date"], ["direction", "Direction"], ["inv_receipt", "INV Receipt"], ["bill_to_ref", "Bill-To Ref"],
    ["pallets", "Pallets"], ["qty", "Qty"], ["items", "Item #s"], ["carrier", "Carrier"], ["trailer", "Trailer"],
    ["seal", "Seal"], ["shipper", "Shipper"], ["consignee", "Consignee"], ["location", "Warehouse"], ["status", "Status"]];
  const PALLET_COLS = [["date", "Date"], ["direction", "Direction"], ["inv_receipt", "INV Receipt"], ["bill_to_ref", "Bill-To Ref"],
    ["lwh_id", "LWH ID"], ["made_from", "From LWH ID"], ["customer_id", "Customer ID"], ["item_number", "Item #"], ["item_description", "Item Description"],
    ["qty", "Qty"], ["location", "Warehouse"]];

  const feat = () => Object.assign({}, S.features, (S.dash && S.dash.customer && S.dash.customer.features) || {});
  /* ---------- vendors / brands (features.brands) ---------- */
  const brandsOn = () => !!feat().brands;
  const VCOLORS = ["#0054A5", "#C8102E", "#1F7A3D", "#B4530A", "#5B3FA0", "#00758F"];
  const vkey = (v) => String(v || "").trim().toUpperCase();
  function vcolor(v) {
    const known = ((S.dash && S.dash.vendors) || []).map((x) => vkey(x.vendor));
    let i = known.indexOf(vkey(v));
    if (i < 0) { i = 0; for (const ch of vkey(v)) i = (i * 31 + ch.charCodeAt(0)) >>> 0; }
    return VCOLORS[i % VCOLORS.length];
  }
  const vname = (v) => String(v || "").trim().toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) || "Not recorded";
  const vchip = (v) => v ? String(v).split(/,\s*/).map((x) => `<span class="vchip" style="--v:${vcolor(x)}">${esc(vname(x))}</span>`).join(" ") : "";
  window.Brand = { vchip, vcolor, vname };
  const txColor = () => !!feat().tx_color;
  const withColor = (cols) => !txColor() ? cols
    : cols.flatMap((c) => (c[0] === "item_description" ? [c, ["unique2", labelOf("unique2", "Color")]] : [c]));
  const palletCols = () => withVendor(withColor(S.dash && S.dash.has_customer_ids === false ? PALLET_COLS.filter(([k]) => k !== "customer_id") : PALLET_COLS)
    .map(([k, l]) => [k, k === "lwh_id" ? labelOf("lwh_id", l) : k === "made_from" ? "From " + labelOf("lwh_id", "LWH ID") : k === "customer_id" ? labelOf("customer_id", l) : l]), "item_description");
  const loadColsBase = () => LOAD_COLS.map(([k, l]) => (k === "items" && txColor() ? ["items_full", "Items (Item # · Description · " + labelOf("unique2", "Color") + ")"]
                                                   : [k, k === "pallets" ? cap(units()) : l]));
  const withVendor = (cols, after) => !brandsOn() ? cols : cols.flatMap((c) => (c[0] === after ? [c, ["vendor", "Vendor"]] : [c]));
  const loadCols = () => withVendor(loadColsBase(), "items");
  const photoCol = () => !!(window.DockPhotos && window.DockPhotos.on());

  const OPEN_LABEL = "Not closed out yet";
  const partyOf = (l) => (l.direction === "Inbound" ? l.shipper : l.consignee) || (l.status === "Open" ? OPEN_LABEL : "Not recorded");
  const PARTY_COLS = [["party", "Shipper / Consignee"], ["direction", "Direction"], ["loads", "Loads"], ["pallets", "Pallets"],
    ["qty", "Qty"], ["first", "First Load"], ["last", "Last Load"]];

  function searched() {
    const t = S.tx, q = ($("txQ").value || "").trim().toUpperCase();
    if (!q) return { loads: t.loads, pallets: t.pallets };
    const has = (v) => String(v ?? "").toUpperCase().includes(q);
    const loadHit = new Set(t.loads.filter((l) => [l.inv_receipt, l.bill_to_ref, l.items, l.items_full, l.shipper, l.consignee, l.carrier, l.trailer, l.vendor].some(has))
                                    .map((l) => l.inv_receipt));
    let pallets = t.pallets.filter((p) => loadHit.has(p.inv_receipt) ||
      [p.item_number, p.item_description, p.bill_to_ref, p.inv_receipt, p.lwh_id, p.made_from, p.customer_id, p.lot_number, p.unique2, p.vendor].some(has));
    // An outbound record gets a new LWH ID and keeps the original in made_from: pull in the other half of each
    // matched unit, so searching the inbound number also shows its outbound (and the other way round).
    const linked = new Set();
    pallets.forEach((p) => { if (p.lwh_id) linked.add(String(p.lwh_id)); if (p.made_from) linked.add(String(p.made_from)); });
    if (linked.size && linked.size <= 5000) {
      const seen = new Set(pallets);
      t.pallets.forEach((p) => { if (!seen.has(p) && (linked.has(String(p.lwh_id)) || (p.made_from && linked.has(String(p.made_from))))) pallets.push(p); });
      pallets = pallets.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (a.direction === "Inbound" ? -1 : 1)));
    }
    const ids = new Set([...loadHit, ...pallets.map((p) => p.inv_receipt)]);
    return { loads: t.loads.filter((l) => ids.has(l.inv_receipt)), pallets };
  }

  function partners() {
    const m = new Map();
    searched().loads.forEach((l) => {
      const k = l.direction + "|" + partyOf(l);
      const p = m.get(k) || { party: partyOf(l), direction: l.direction, loads: 0, pallets: 0, qty: 0, first: l.date, last: l.date };
      p.loads++; p.pallets += Number(l.pallets) || 0; p.qty += Number(l.qty) || 0;
      if (l.date < p.first) p.first = l.date; if (l.date > p.last) p.last = l.date;
      m.set(k, p);
    });
    return [...m.values()].sort((a, b) => (a.direction === b.direction ? b.loads - a.loads || a.party.localeCompare(b.party)
                                            : a.direction === "Inbound" ? -1 : 1));
  }

  function filtered() {
    let base = searched();
    if (S.vendor) {   // one vendor: its units, and the loads that carried them
      const pallets = base.pallets.filter((p) => vkey(p.vendor || "Not recorded") === vkey(S.vendor));
      const ids = new Set(pallets.map((p) => p.inv_receipt));
      base = { loads: base.loads.filter((l) => ids.has(l.inv_receipt)), pallets };
    }
    const f = S.party;
    if (!f) return base;
    const loads = base.loads.filter((l) => l.direction === f.direction && partyOf(l) === f.party);
    const ids = new Set(loads.map((l) => l.inv_receipt));
    return { loads, pallets: base.pallets.filter((p) => ids.has(p.inv_receipt)) };
  }

  function vendorRows() {
    const m = new Map();
    filtered().pallets.forEach((p) => {
      const v = p.vendor || "Not recorded", r = m.get(v) || { vendor: v, in_loads: new Set(), in_units: 0, in_qty: 0, out_loads: new Set(), out_units: 0, out_qty: 0, first: p.date, last: p.date };
      if (p.direction === "Inbound") { r.in_loads.add(p.inv_receipt); r.in_units++; r.in_qty += Number(p.qty) || 0; }
      else { r.out_loads.add(p.inv_receipt); r.out_units++; r.out_qty += Number(p.qty) || 0; }
      if (p.date < r.first) r.first = p.date; if (p.date > r.last) r.last = p.date;
      m.set(v, r);
    });
    return [...m.values()].map((r) => ({ ...r, in_loads: r.in_loads.size, out_loads: r.out_loads.size, net: r.in_units - r.out_units }))
      .sort((a, b) => (b.in_units + b.out_units) - (a.in_units + a.out_units) || a.vendor.localeCompare(b.vendor));
  }
  const VENDOR_COLS = () => [["vendor", "Vendor"], ["in_loads", "Loads In"], ["in_units", cap(units()) + " In"], ["in_qty", "Qty In"],
    ["out_loads", "Loads Out"], ["out_units", cap(units()) + " Out"], ["out_qty", "Qty Out"], ["net", "Net"], ["first", "First"], ["last", "Last"]];
  function renderVendorChips() {
    const box = $("txVendors"); if (!box) return;
    $("txVendorsBtn").hidden = !brandsOn();
    const rows = (S.tx && S.tx.by_vendor) || [];
    box.hidden = !brandsOn() || !rows.length;
    if (box.hidden) return;
    box.innerHTML = `<button type="button" class="vpick${S.vendor ? "" : " on"}" data-vendor="">All vendors</button>` + rows.map((r) =>
      `<button type="button" class="vpick${vkey(S.vendor) === vkey(r.vendor) ? " on" : ""}" data-vendor="${esc(r.vendor)}" style="--v:${vcolor(r.vendor)}">
        <i></i><b>${esc(vname(r.vendor))}</b><span>${num(r.inbound_units)} in &middot; ${num(r.outbound_units)} out</span></button>`).join("");
  }

  function setView(v) {
    S.txView = v;
    document.querySelectorAll("#txSeg .seg-btn").forEach((x) => x.classList.toggle("active", x.dataset.view === v));
    renderTx();
  }

  function renderTx() {
    const t = S.tx; if (!t) return;
    const T = t.totals;
    $("txTotals").innerHTML = `
      <div class="tx-box"><h3>Inbound</h3><p><strong>${num(T.inbound_loads)}</strong> loads &middot; <strong>${num(T.inbound_pallets)}</strong> ${units()} &middot; qty <strong>${num(T.inbound_qty)}</strong></p></div>
      <div class="tx-box out"><h3>Outbound</h3><p><strong>${num(T.outbound_loads)}</strong> loads &middot; <strong>${num(T.outbound_pallets)}</strong> ${units()} &middot; qty <strong>${num(T.outbound_qty)}</strong></p></div>`;

    const f = S.party, data = filtered();
    $("txFilter").hidden = !f || S.txView === "partners" || S.txView === "vendors";
    if (f) $("txFilterText").textContent = `Showing ${f.direction.toLowerCase()} loads for ${f.party}: ${plural(data.loads.length, "load")}, ${plural(data.pallets.length, unit())}`;
    const q = $("txQ").value.trim();
    $("txQClear").hidden = !q;
    const range = `${fmtDate(t.from)} to ${fmtDate(t.to)}` + (q ? ` matching "${q}"` : "");

    renderVendorChips();
    if (S.txView === "vendors") {
      const rows = vendorRows(), cols = VENDOR_COLS();
      $("txTable").querySelector("thead").innerHTML = "<tr>" + cols.map(([k, l]) => `<th${k === "vendor" || k === "first" || k === "last" ? "" : ' class="r"'}>${l}</th>`).join("") + "</tr>";
      $("txTable").querySelector("tbody").innerHTML = rows.length ? rows.map((r) => `<tr class="clickable" data-vendor-row="${esc(r.vendor)}" tabindex="0" title="Show this vendor's ${esc(units())}">
          <td>${vchip(r.vendor)}</td><td class="r">${num(r.in_loads)}</td><td class="r"><strong>${num(r.in_units)}</strong></td><td class="r">${num(r.in_qty)}</td>
          <td class="r">${num(r.out_loads)}</td><td class="r"><strong>${num(r.out_units)}</strong></td><td class="r">${num(r.out_qty)}</td>
          <td class="r">${r.net > 0 ? "+" : ""}${num(r.net)}</td><td>${fmtDate(r.first)}</td><td>${fmtDate(r.last)}</td></tr>`).join("")
        : `<tr><td class="empty" colspan="${cols.length}">No transactions in this date range.</td></tr>`;
      $("txInfo").textContent = rows.length ? `${range}: ${plural(rows.length, "vendor")}. Select one to see its ${units()}.` : `${range}: nothing found.`;
      return;
    }
    if (S.txView === "partners") {
      const rows = partners(), max = Math.max(1, ...rows.map((r) => r.loads));
      $("txTable").querySelector("thead").innerHTML = "<tr>" + PARTY_COLS.map(([k, l]) => [k, k === "pallets" ? cap(units()) : l]).map(([k, l]) => `<th${NUM_KEYS.has(k) ? ' class="r"' : ""}>${l}</th>`).join("") + "<th></th></tr>";
      $("txTable").querySelector("tbody").innerHTML = rows.length ? rows.map((r, i) => `<tr class="clickable" data-i="${i}" tabindex="0" title="Show these loads">
          <td>${esc(r.party)}</td><td><span class="dir ${r.direction}">${r.direction}</span></td>
          <td class="r"><strong>${num(r.loads)}</strong></td><td class="r">${num(r.pallets)}</td><td class="r">${num(r.qty)}</td>
          <td>${fmtDate(r.first)}</td><td>${fmtDate(r.last)}</td>
          <td class="bar-cell"><div class="bar ${r.direction === "Inbound" ? "in" : ""}" style="width:${Math.round(r.loads / max * 100)}%"></div></td></tr>`).join("")
        : `<tr><td class="empty" colspan="8">No loads in this date range.</td></tr>`;
      S.partnerRows = rows;
      const nIn = rows.filter((r) => r.direction === "Inbound").length;
      $("txInfo").textContent = rows.length
        ? `${range}: ${plural(nIn, "shipper")} sent inbound loads. Select a row to see those loads.`
        : `${range}: nothing found. Try part of the number, or widen the dates.`;
      return;
    }

    const loads = S.txView === "loads", cols = loads ? loadCols() : palletCols(), rows = loads ? data.loads : data.pallets;
    const ph = loads && photoCol();
    $("txTable").querySelector("thead").innerHTML = "<tr>" + (ph ? "<th>Photos</th>" : "") + cols.map(([k, l]) => `<th${NUM_KEYS.has(k) ? ' class="r"' : ""}>${l}</th>`).join("") + "</tr>";
    $("txTable").querySelector("tbody").innerHTML = rows.length ? rows.map((r) => "<tr>" + (ph ? `<td>${r.bill_to_ref
        ? `<button class="btn small" data-photos="${esc(r.bill_to_ref)}" data-rcpt="${esc(r.inv_receipt)}" title="${r.direction === "Outbound" ? "Seal and loading" : "Seal and unloading"} photos from the dock">View</button>` : ""}</td>` : "") + cols.map(([k]) => {
      if (k === "direction") return `<td><span class="dir ${esc(r[k])}">${esc(r[k])}</span></td>`;
      if (k === "status") return `<td class="${r[k] === "Open" ? "status-open" : ""}">${esc(r[k] === "Open" ? "Open (not closed out)" : r[k])}</td>`;
      if (k === "items") return `<td class="wrap">${esc(r[k])}</td>`;
      if (k === "vendor") return `<td>${vchip(r[k])}</td>`;
      if (k === "items_full") return `<td class="wrap items-full">${String(r[k] || "").split("\n").map(esc).join("<br>")}</td>`;
      return cell(k, r);
    }).join("") + "</tr>").join("")
      : `<tr><td class="empty" colspan="${cols.length + (ph ? 1 : 0)}">No ${loads ? "loads" : units()} ${q ? "match this search" : "in this date range"}.</td></tr>`;
    $("txInfo").textContent = rows.length || !q
      ? `${range}: ${plural(rows.length, loads ? "load" : unit())}`
      : `${range}: nothing found. Try part of the number, or widen the dates.`;
  }

  /* ---------- Excel ---------- */
  function sheet(cols, rows) {
    const aoa = [cols.map((c) => c[1])].concat(rows.map((r) => cols.map(([k]) => {
      const v = r[k];
      if (DATE_KEYS.has(k)) return xlDate(v);
      if (NUM_KEYS.has(k)) return v === null || v === undefined || v === "" ? "" : Number(v);
      return v === null || v === undefined ? "" : String(v);   // IDs stay text
    })));
    const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true, dateNF: "mm/dd/yyyy" });
    ws["!cols"] = cols.map(([k, l]) => ({ wch: Math.min(48, Math.max(l.length + 2,
      ...rows.slice(0, 300).map((r) => String(r[k] ?? "").length + 2))) }));
    if (aoa.length > 1) ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: aoa.length - 1, c: cols.length - 1 } }) };
    return ws;
  }
  const safeTab = (s) => String(s).replace(/[\\/?*[\]:]/g, " ").slice(0, 31);
  const stamp = () => isoLocal(new Date());
  function xlsxReady() { if (!window.XLSX) { alert("The Excel tool didn't load. Refresh the page and try again."); return false; } return true; }

  async function exportInventory() {
    if (!xlsxReady()) return;
    busy(true, "Building Excel file");
    try {
      const r = await api("export", { query: $("q").value.trim(), location: $("loc").value || "ALL" });
      const cols = allColumns().map((c) => [c.key, c.label]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, sheet(cols, r.rows), "Inventory");
      if ((r.not_found || []).length) XLSX.utils.book_append_sheet(wb, sheet([["id", "Not found"]], r.not_found.map((id) => ({ id }))), "Not Found");
      const byLoc = {};
      r.rows.forEach((row) => (byLoc[row.location_code] = byLoc[row.location_code] || []).push(row));
      if (Object.keys(byLoc).length > 1) {
        S.dash.locations.forEach((l) => { if (byLoc[l.code]) XLSX.utils.book_append_sheet(wb, sheet(cols, byLoc[l.code]), safeTab(l.label)); });
      }
      XLSX.writeFile(wb, `${C.fileBase} Inventory ${stamp()}.xlsx`);
    } catch (e) { fail(e); }
    finally { busy(false); }
  }

  function exportItems() {
    if (!xlsxReady()) return;
    const cols = master().length
      ? [["item_number", "Item #"], ["description", "Model"], ["wms_description", "WMS Description"], ["category", "Category"], ["ship_to", "Ships To"], ["pallets", cap(units())], ["qty", "Qty"],
         ["bays", "Bays"], ["oldest", "Oldest Received"]]
      : [["item_number", "Item #"], ["description", "Item Description"], ["category", "Category"], ["chassis", "Chassis"], ["pallets", cap(units())], ["qty", "Qty"],
         ["bays", "Bays"], ["oldest", "Oldest Received"], ["max_age", "Oldest Age (Days)"]];
    if (brandsOn()) cols.splice(2, 0, ["vendor", "Vendor"]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet(cols, S.itemRows || S.dash.items), "Item Summary");
    XLSX.writeFile(wb, `${C.fileBase} Item Summary ${stamp()}.xlsx`);
  }

  async function exportTx() {
    if (!xlsxReady()) return;
    const keep = S.party;
    const t = await loadTx(true); if (!t) return;
    if (keep) { S.party = keep; renderTx(); }
    const data = filtered(), wb = XLSX.utils.book_new();
    if (!keep) XLSX.utils.book_append_sheet(wb, sheet(PARTY_COLS, partners()), "By Shipper");
    if (brandsOn()) XLSX.utils.book_append_sheet(wb, sheet(VENDOR_COLS(), vendorRows()), "By Vendor");
    XLSX.utils.book_append_sheet(wb, sheet(loadCols(), data.loads), "Loads");
    XLSX.utils.book_append_sheet(wb, sheet(palletCols(), data.pallets), cap(units()));
    const tag = [keep ? keep.party : "", $("txQ").value.trim()].filter(Boolean).join(" ");
    const who = tag ? " " + tag.replace(/[^\w\- ]/g, "").slice(0, 40) : "";
    XLSX.writeFile(wb, `${C.fileBase} Transactions${who} ${t.from} to ${t.to}.xlsx`);
  }

  /* "Request a count of these": all matching pallets -> their item numbers (or the bays, for a bay search) */
  async function countThese() {
    busy(true, "Getting the pallets");
    try {
      const q = $("q").value.trim();
      const r = await api("export", { query: q, location: $("loc").value || "ALL", purpose: "count" });
      const bayOnly = /^bay:/i.test(q) && !/\s/.test(q.replace(/^bay:\S+/i, "").trim());
      const items = [...new Set(r.rows.map((x) => x.item_number))];
      const bays = [...new Set(r.rows.map((x) => x.bay))];
      busy(false);
      if (r.mode === "bulk" && r.rows.length <= 500) window.Counts.request({ type: "pallets", values: r.rows.map((x) => x.lwh_id) });
      else if (bayOnly || items.length > 500) window.Counts.request({ type: "bays", values: bays });
      else window.Counts.request({ type: "items", values: items });
    } catch (e) { busy(false); fail(e); }
  }

  /* ---------- tabs + wiring ---------- */
  function showTab(name) {
    if (name === "counts" && !S.features.cycle_counts) name = "dashboard";
    if (name === "tags" && !S.features.tags) name = "dashboard";
    if (name === "history" && !S.features.unit_history) name = "dashboard";
    if (name === "orders" && !S.features.open_orders) name = "dashboard";
    if (name === "users" && S.role !== "admin") name = "dashboard";
    if (name === "tools" && !S.features.tools) name = "dashboard";
    if (name === "transfers" && !S.features.transfers) name = "dashboard";
    S.tab = name;
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    ["dashboard", "inventory", "items", "transactions", "transfers", "orders", "counts", "history", "tags", "tools", "users"].forEach((t) => ($("tab-" + t).hidden = t !== name));
    try { history.replaceState(null, "", name === "dashboard" ? location.pathname : "#" + name); } catch { /* ignore */ }
    if (name === "inventory" && !S.lastSearch) search(1);
    if (name === "transactions" && !S.tx) loadTx(false);
    if (name === "counts" && window.Counts) window.Counts.show();
    if (name === "tags" && window.Tags) window.Tags.show();
    if (name === "history" && window.UnitHistory) window.UnitHistory.show();
    if (name === "orders" && window.Orders) window.Orders.show();
    if (name === "users" && window.Users) window.Users.show();
    if (name === "transfers" && window.Transfers) window.Transfers.show();
    window.scrollTo(0, 0);
  }

  document.title = C.title;
  $("loginTitle").textContent = C.title; $("appTitle").textContent = C.title;
  $("mastAcct").textContent = C.account || ""; $("mastAcct").hidden = !C.account;
  // per-app search hints (config.js): placeholder, dashboard tip line, field-filter list
  if (C.hints) {
    if (C.hints.find) $("dq").placeholder = C.hints.find;
    if (C.hints.tips) $("dashTips").innerHTML = C.hints.tips;
    if (C.hints.filters) $("filterTips").innerHTML = C.hints.filters;
  }
  $("loginAcct").textContent = C.account || "LWH";
  $("loginBtn").onclick = signIn;
  $("pin").addEventListener("keydown", (e) => { if (e.key === "Enter") signIn(); });
  $("logoutBtn").onclick = () => signOut(false);
  document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  document.addEventListener("click", (e) => {
    const g = e.target.closest("[data-goto]"); if (g) showTab(g.dataset.goto);
  });

  // dashboard search + top items
  attachSuggest($("dq"), $("dqSuggest"), (v) => runSearch(v));
  $("dqBtn").onclick = () => runSearch($("dq").value.trim());
  $("dq").addEventListener("keydown", (e) => { if (e.key === "Enter") runSearch($("dq").value.trim()); });
  document.querySelectorAll("#dashCats, #dashOrigins, #dashAreas").forEach((el) => el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-find]"); if (b && b.dataset.find) runSearch(b.dataset.find);
  }));
  $("icFilter").addEventListener("input", renderItemColors);
  $("txTable").addEventListener("click", (e) => {
    const b = e.target.closest("[data-photos]"); if (!b || !window.DockPhotos) return;
    window.DockPhotos.show(b.dataset.photos, `Dock photos · ${b.dataset.photos} (receipt ${b.dataset.rcpt})`);
  });
  $("dashItemColors").addEventListener("click", (e) => {
    const b = e.target.closest("[data-ic-item],[data-ic-color]"); if (!b) return;
    const q = [b.dataset.icItem ? "item:" + quoteIfNeeded(b.dataset.icItem) : "",
               b.dataset.icColor && b.dataset.icColor !== "Not recorded" ? "color:" + quoteIfNeeded(b.dataset.icColor) : ""].filter(Boolean).join(" ");
    if (q) runSearch(q);
  });
  $("dashTop").addEventListener("click", (e) => { const tr = e.target.closest("tr[data-item]"); if (tr) runSearch("item:" + quoteIfNeeded(tr.dataset.item)); });
  $("dashTop").addEventListener("keydown", (e) => { const tr = e.target.closest("tr[data-item]"); if (tr && e.key === "Enter") runSearch("item:" + quoteIfNeeded(tr.dataset.item)); });

  // inventory
  attachSuggest($("q"), $("qSuggest"), (v) => { $("q").value = v; search(1); });
  $("searchBtn").onclick = () => search(1);
  $("clearBtn").onclick = () => { $("q").value = ""; autosize($("q")); search(1); };
  $("q").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); search(1); } });
  $("q").addEventListener("input", () => autosize($("q")));
  $("q").addEventListener("paste", () => setTimeout(() => autosize($("q")), 0));
  $("loc").onchange = () => search(1);
  $("prevBtn").onclick = () => search(S.page - 1);
  $("nextBtn").onclick = () => search(S.page + 1);
  $("exportBtn").onclick = exportInventory;
  $("countTheseBtn").onclick = countThese;
  $("tagTheseBtn").onclick = () => window.Tags && window.Tags.fromSearch($("q").value.trim(), $("loc").value || "ALL");
  const rowAt = (tr) => S.lastSearch && S.lastSearch.rows[+tr.dataset.row];
  $("invTable").addEventListener("click", (e) => { const tr = e.target.closest("tr[data-row]"); if (tr && rowAt(tr)) showRow(rowAt(tr)); });
  $("invTable").addEventListener("keydown", (e) => { const tr = e.target.closest("tr[data-row]"); if (tr && e.key === "Enter" && rowAt(tr)) showRow(rowAt(tr)); });
  $("printPalletsBtn").onclick = () => window.Sheets.pallets($("q").value.trim(), $("loc").value || "ALL");
  $("itemPrintBtn").onclick = () => {
    const f = $("itemFilter").value.trim();
    window.Sheets.items(S.itemRows || S.dash.items, f ? `items matching "${f}"` : null);
  };

  // items
  $("itemFilter").addEventListener("input", renderItems);
  $("itemShip").addEventListener("change", renderItems);
  $("itemAll").addEventListener("change", renderItems);
  $("itemShipSum").addEventListener("click", (e) => { const b = e.target.closest("[data-ship]"); if (!b) return;
    $("itemShip").value = $("itemShip").value === b.dataset.ship ? "" : b.dataset.ship; renderItems(); });
  $("itemExportBtn").onclick = exportItems;
  $("itemTable").querySelectorAll("th[data-sort]").forEach((th) => (th.onclick = () => {
    const k = th.dataset.sort;
    S.itemSort = { key: k, asc: S.itemSort.key === k ? !S.itemSort.asc : ["item_number", "description", "oldest"].includes(k) };
    renderItems();
  }));
  $("itemTable").addEventListener("click", (e) => {
    const b = e.target.closest("[data-item]");
    if (b) return runSearch("item:" + quoteIfNeeded(b.dataset.item));
    const c = e.target.closest("[data-count-item]");
    if (c) window.Counts.request({ type: "items", values: [c.dataset.countItem] });
  });

  // transactions
  $("txBtn").onclick = () => loadTx(false);
  $("txExportBtn").onclick = exportTx;
  document.querySelectorAll(".chip[data-days]").forEach((c) => (c.onclick = () => { setRange(+c.dataset.days); loadTx(false); }));
  document.querySelectorAll("#txSeg .seg-btn").forEach((b) => (b.onclick = () => setView(b.dataset.view)));
  function pickParty(tr) {
    const r = S.partnerRows && S.partnerRows[+tr.dataset.i]; if (!r) return;
    S.party = { party: r.party, direction: r.direction }; setView("loads");
  }
  $("txTable").addEventListener("click", (e) => { const tr = e.target.closest("tr[data-i]"); if (tr) pickParty(tr); });
  $("txTable").addEventListener("keydown", (e) => { const tr = e.target.closest("tr[data-i]"); if (tr && e.key === "Enter") pickParty(tr); });
  $("txFilterClear").onclick = () => { S.party = null; renderTx(); };
  $("txVendors").addEventListener("click", (e) => { const b = e.target.closest("[data-vendor]"); if (!b) return; S.vendor = b.dataset.vendor || null; renderTx(); });
  $("txTable").addEventListener("click", (e) => { const tr = e.target.closest("tr[data-vendor-row]"); if (!tr) return; S.vendor = tr.dataset.vendorRow; setView("pallets"); });
  $("txTable").addEventListener("keydown", (e) => { const tr = e.target.closest("tr[data-vendor-row]"); if (tr && e.key === "Enter") { S.vendor = tr.dataset.vendorRow; setView("pallets"); } });
  let txTimer = null;
  $("txQClear").onclick = () => { $("txQ").value = ""; renderTx(); };
  // Browsers drop saved sign-in names into search boxes, which silently filters the lists.
  // They skip read-only boxes, so an empty search box stays read-only until someone goes to use it.
  document.querySelectorAll("input[data-nofill]").forEach((el) => {
    const lock = () => { if (!el.value) el.readOnly = true; }, unlock = () => { el.readOnly = false; };
    lock();
    el.addEventListener("pointerdown", unlock); el.addEventListener("focus", unlock); el.addEventListener("blur", lock);
  });
  $("txQ").addEventListener("input", () => { clearTimeout(txTimer); txTimer = setTimeout(renderTx, 200); });
  setRange(7);

  /* ---------- camera barcode scanning (assets/js/scanner.js) ----------
     Android: the phone's built-in reader. iPhone and the rest: ZXing (WebAssembly), the same engine as Offline Receiving.
     keep: stay open for the next barcode (lists, cycle counts). A label held in view is read once. */
  const SC = { cb: null, done: null, keep: false, last: "", lastAt: 0, n: 0, open: false };
  const canCam = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.LWHScanner);
  let audioCtx = null;
  function beep(ok = true) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = ok ? 1250 : 330; g.gain.value = 0.12; o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + (ok ? 0.09 : 0.25));
    } catch { /* no sound is fine */ }
  }
  function scanMsg(text, kind) { const m = $("scanMsg"); m.textContent = text; m.className = "scan-msg" + (kind ? " " + kind : ""); }
  async function scan({ title = "Scan a barcode", keep = false, onCode, onDone } = {}) {
    if (!canCam) return toast("This device can't use the camera here. Use a scanner or type it in.");
    if (SC.open) stopScan(false);
    Object.assign(SC, { cb: onCode, done: onDone, keep, last: "", lastAt: 0, n: 0, open: true });
    $("scanTitle").textContent = title;
    scanMsg(keep ? "Hold each barcode inside the box. Tap Done when finished." : "Hold the barcode inside the box.");
    $("scanSheet").hidden = false; document.body.classList.add("scanning");
    try { await window.LWHScanner.start($("scanBox"), gotCodes); }
    catch (e) {
      stopScan(false);
      toast(e && e.name === "NotAllowedError" ? "Camera permission is off. Allow the camera for this site, or type the barcode."
                                              : "The camera is not available. Use a scanner or type the barcode.", 5000);
    }
  }
  function gotCodes(codes) {
    const code = String((codes && codes[0]) || "").trim();
    if (!code || !SC.open) return;
    const now = Date.now(), held = code === SC.last && now - SC.lastAt < 2500;
    SC.lastAt = now;
    if (held) return;                       // same label still in the box
    SC.last = code; SC.n++;
    beep(); if (navigator.vibrate) navigator.vibrate(40);
    const cb = SC.cb;
    if (!SC.keep) stopScan(true); else scanMsg(`Read ${code}`, "ok");
    if (cb) Promise.resolve().then(() => cb(code)).catch((e) => fail(e));
  }
  function stopScan(runDone = true) {
    if (!SC.open) return;
    SC.open = false;
    if (window.LWHScanner) window.LWHScanner.stop();
    $("scanSheet").hidden = true; document.body.classList.remove("scanning");
    const done = SC.done, n = SC.n; SC.cb = SC.done = null;
    if (runDone && done) done(n);
  }
  $("scanDone").onclick = () => stopScan(true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && SC.open) stopScan(true); });
  document.querySelectorAll("[data-cam]").forEach((b) => { b.hidden = !canCam; });
  if (canCam) setTimeout(() => window.LWHScanner.warm(), 3000);

  // add a scanned code as a new line in a list box
  function addLine(el, code) {
    const lines = el.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (!lines.includes(code)) lines.push(code);
    el.value = lines.join("\n"); el.dispatchEvent(new Event("input"));
  }
  $("dqCam").onclick = () => scan({ title: "Find anything", onCode: (c) => { $("dq").value = c; runSearch(c); } });
  $("qCam").onclick = () => scan({ title: "Scan to search", keep: true,
    onCode: (c) => { addLine($("q"), c); autosize($("q")); scanMsg(`Read ${c} (${$("q").value.split("\n").length} in the list)`, "ok"); },
    onDone: (n) => { if (n) search(1); } });
  $("histCam").onclick = () => scan({ title: "Scan for unit history", keep: true, onCode: (c) => addLine($("histQ"), c) });
  $("tagCam").onclick = () => scan({ title: "Scan for 4x6 tags", keep: true, onCode: (c) => addLine($("tagQ"), c) });
  $("txCam").onclick = () => scan({ title: "Find in transactions", onCode: (c) => { $("txQ").value = c; $("txQ").dispatchEvent(new Event("input")); } });

  /* shared with counts.js */
  window.App = { S, $, esc, num, plural, fmtDate, fmtStamp, isoLocal, api, busy, toast, fail, openModal, closeModal,
                 confirmBox, sheet, xlsxReady, stamp, safeTab, showTab, runSearch, quoteIfNeeded, cfg: C,
                 isLwh, unit, units, cap, allColumns, labelOf, showRow, signOut,
                 scan, scanMsg, stopScan, canCam, beep };

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

  const saved = store.get();
  if (saved && saved.token) {
    Object.assign(S, { token: saved.token, name: saved.name, role: saved.role || "customer", features: saved.features || {}, config: saved.config || {} });
    openApp();
  } else { $("login").hidden = false; $("pin").focus(); }
})();
