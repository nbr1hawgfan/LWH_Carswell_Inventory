/* Inventory alerts (features.alerts).
   1) In the app: every dashboard refresh (every 2 min while open) is compared with what this person last looked at.
      New loads in / out show as a banner under the tabs and a count on the Transactions tab, until they look.
   2) Phone alerts: "Alerts" in the header signs this phone up (Supabase cust_push_subscribe). The server checks for
      new loads every 5 minutes (cust_push_tick) and lwh-push sends "18 mowers received" / "6 mowers shipped".
      Android: Chrome. iPhone / iPad: only after Add to Home Screen (iOS 16.4+), Apple's rule.
      Signing out removes this phone, so a shared device never gets someone else's alerts. */
(function () {
  "use strict";
  const A = () => window.App;
  const $ = (id) => document.getElementById(id);
  const C = window.APP_CONFIG || {};
  const SB = String(C.api || "").split("/functions/")[0];
  const KEY = "sb_publishable_PYlWSW6-Gi-QZl91IXUq0Q_W5mO3sDT";   // public key (same as every LWH app)
  const PUB = "BMZQ9ilXZzI_VIOrnMtjCjP_Ls2szBmQa5EYMWUoUrRkwTBV-6ddbLXaXhjG_Fa2Wmov7zefaFHJYqtUhucahbg";
  const PFX = "custapp_" + C.customer + "_";
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(PFX + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { v == null ? localStorage.removeItem(PFX + k) : localStorage.setItem(PFX + k, JSON.stringify(v)); } catch { /* private mode */ } }
  };
  const on = () => !!(A() && A().S && A().S.features && A().S.features.alerts);

  /* ---------------- 1) new since you last looked ---------------- */
  const who = () => String((A() && A().S && A().S.name) || "").toLowerCase();
  function snapshot() {
    const m = {}; let min = null;
    ((A().S.dash && A().S.dash.activity) || []).forEach((r) => {
      m[r.date + "|" + r.direction] = Number(r.pallets) || 0;
      if (!min || r.date < min) min = r.date;
    });
    return { m, min: min || new Date().toISOString().slice(0, 10) };
  }
  function diff() {
    const base = LS.get("seen_" + who(), null), now = snapshot(), out = { in: 0, out: 0 };
    if (!base) { LS.set("seen_" + who(), now); return out; }
    Object.keys(now.m).forEach((k) => {
      const [date, dir] = k.split("|");
      if (date < base.min) return;                       // older than what they had already seen
      const d = now.m[k] - (base.m[k] || 0);
      if (d > 0) out[dir === "Outbound" ? "out" : "in"] += d;
    });
    return out;
  }
  function markSeen() { if (!on()) return; LS.set("seen_" + who(), snapshot()); show({ in: 0, out: 0 }); }
  let lastShown = -1;   // -1 = first look after opening: show the banner, no pop-up
  function show(n) {
    const total = n.in + n.out, U = (k) => A().plural(k, A().unit());
    const parts = [];
    if (n.in) parts.push(`<b>${U(n.in)} received</b>`);
    if (n.out) parts.push(`<b>${U(n.out)} shipped</b>`);
    $("newBanner").hidden = !total;
    $("newBannerText").innerHTML = total ? "New since you last looked: " + parts.join(" &middot; ") : "";
    $("txBadge").hidden = !total; $("txBadge").textContent = total > 99 ? "99+" : String(total);
    if (lastShown >= 0 && total > lastShown && document.visibilityState === "visible")
      A().toast("New: " + parts.join(", ").replace(/<\/?b>/g, ""), 5000);   // arrived while the app was open
    lastShown = total;
  }
  function onDash() {
    if (!on()) { $("newBanner").hidden = true; $("txBadge").hidden = true; $("alertsBtn").hidden = true; return; }
    $("alertsBtn").hidden = false;
    const tab = document.querySelector(".tab.active");
    if (tab && tab.dataset.tab === "transactions") markSeen();   // already looking at them
    else show(diff());
    if (!synced) { synced = true; resync(); }
  }
  window.addEventListener("lwh:dash", onDash);
  $("newBannerGo").onclick = () => { markSeen(); A().showTab("transactions"); };
  $("newBannerOk").onclick = markSeen;
  document.querySelector('.tab[data-tab="transactions"]').addEventListener("click", markSeen);

  /* ---------------- 2) phone alerts ---------------- */
  const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const keyBytes = () => { const s = PUB.replace(/-/g, "+").replace(/_/g, "/"); const b = atob(s + "=".repeat((4 - s.length % 4) % 4)); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
  function state() {
    if (isIOS() && !standalone()) return "ios_home";
    if (!supported()) return "unsupported";
    if (Notification.permission === "denied") return "blocked";
    return Notification.permission === "granted" && LS.get("push_on", false) ? "on" : "off";
  }
  async function rpc(fn, args) {
    const r = await fetch(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: KEY, Authorization: "Bearer " + KEY, "Content-Type": "application/json" }, body: JSON.stringify(args) });
    if (!r.ok) throw new Error("The server didn't answer (" + r.status + ").");
    return r.json();
  }
  const reg = () => navigator.serviceWorker.ready;
  async function subscription(create) {
    const r = await reg();
    let sub = await r.pushManager.getSubscription();
    if (!sub && create) sub = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes() });
    return sub;
  }
  const prefs = () => Object.assign({ in: true, out: true, tr: true }, LS.get("push_prefs", {}));
  async function register(sub) {
    const res = await rpc("cust_push_subscribe", { p_token: A().S.token, p_sub: sub.toJSON(), p_prefs: prefs(), p_ua: navigator.userAgent.slice(0, 200) });
    if (!res.ok) throw new Error(res.error === "signed_out" ? "Please sign in again first." : "Alerts could not be turned on.");
    LS.set("push_on", true);
  }
  async function turnOn() {
    if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications were not allowed for this app.");
    await register(await subscription(true));
  }
  async function turnOff() {
    const sub = await subscription(false).catch(() => null);
    if (sub) { try { await rpc("push_unsubscribe", { p_endpoint: sub.endpoint }); } catch { /* already gone */ } try { await sub.unsubscribe(); } catch { /* fine */ } }
    LS.set("push_on", false);
  }
  async function test() {
    const sub = await subscription(false);
    if (!sub) throw new Error("This device is not signed up yet.");
    const r = await fetch(`${SB}/functions/v1/lwh-push`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "test", endpoint: sub.endpoint }) });
    const d = await r.json().catch(() => ({}));
    if (!d.ok) throw new Error(d.error || "The test did not go through.");
  }
  // keep this phone tied to whoever is signed in now (new PIN / new session)
  let synced = false;
  async function resync() {
    if (state() !== "on" || !A().S.token) return;
    try { const sub = await subscription(false); if (sub) await register(sub); else LS.set("push_on", false); } catch { /* try again next time */ }
  }

  function dialog() {
    const st = state(), p = prefs(), U = A().cap(A().unit());
    const box = (k, label) => `<label class="alert-opt"><input type="checkbox" data-pref="${k}" ${p[k] !== false ? "checked" : ""}> ${label}</label>`;
    let html = `<p class="info">Get a notification on this phone when ${A().units()} come in or ship, even when the app is closed. The app checks about every 15 minutes, as inventory updates.</p>
      ${box("in", `When ${A().units()} are received`)}${box("out", `When ${A().units()} ship`)}${A().S.features.transfers ? box("tr", "Transfer requests: new, confirmed, new date asked, shipped") : ""}`;
    const btns = [{ label: "Close" }];
    if (st === "ios_home") html += `<p class="warn-line"><b>iPhone / iPad:</b> Apple only allows alerts from apps on the Home Screen. Tap the Share button, then <b>Add to Home Screen</b>. Open ${esc(C.shortTitle || "the app")} from the Home Screen icon, sign in, and come back to Alerts.</p>`;
    else if (st === "unsupported") html += `<p class="warn-line">This browser can't show notifications. Use Chrome on Android or a computer, or Safari on an iPhone with the app on the Home Screen.</p>`;
    else if (st === "blocked") html += `<p class="warn-line">Notifications are blocked for this app. Allow them in the phone's or browser's site settings, then come back here.</p>`;
    else if (st === "on") {
      html += `<p class="ok-line">Alerts are <b>on</b> for this phone.</p>`;
      btns.unshift({ label: "Turn off", onClick: () => run(turnOff, "Alerts are off for this phone.") },
                   { label: "Send a test", onClick: () => run(test, "Test sent. It should show up in a few seconds.", true) },
                   { label: "Save", cls: "primary", onClick: () => run(async () => register(await subscription(true)), "Saved.") });
    } else btns.unshift({ label: "Turn on alerts", cls: "primary", onClick: () => run(turnOn, `Alerts are on. You'll hear about new ${A().units()} on this phone.`) });
    A().openModal(U + " alerts", html, btns);
    document.querySelectorAll("[data-pref]").forEach((c) => c.addEventListener("change", () => {
      const q = prefs(); q[c.dataset.pref] = c.checked; LS.set("push_prefs", q);
    }));
  }
  function esc(s) { return A().esc(s); }
  async function run(fn, okMsg, keepOpen) {
    try { A().busy(true); await fn(); A().toast(okMsg, 4000); if (!keepOpen) A().closeModal(); else dialog(); }
    catch (e) { A().toast(e.message || "Something went wrong.", 5000); }
    finally { A().busy(false); }
  }
  $("alertsBtn").onclick = dialog;

  // a tapped notification opens Transactions (the service worker passes it here when the app is already open)
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", (e) => {
    const d = e.data || {};
    if (d.type === "openUrl" && /#transactions/.test(d.url || "") && A() && A().S.token) { markSeen(); A().showTab("transactions"); }
    if (d.type === "openUrl" && /#transfers/.test(d.url || "") && A() && A().S.token) A().showTab("transfers");
    if (d.type === "resubscribe") resync();
  });
  // sign out: this phone stops getting alerts (shared devices)
  window.addEventListener("lwh:signout", () => { if (LS.get("push_on", false)) turnOff().catch(() => {}); synced = false; lastShown = -1; $("newBanner").hidden = true; $("txBadge").hidden = true; });
})();
