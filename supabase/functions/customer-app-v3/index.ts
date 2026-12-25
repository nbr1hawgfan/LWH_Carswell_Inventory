/*===========================================================
  CUSTOMER APP v3 - shared Edge Function (PIN gate)
  First used by the Nissan inventory app; ArcBest / CFMoto next.
  Franklin and Trane stay on customer-app (v2) until moved.

  Same sign-in and sessions as v2 (cust_app_users / cust_app_sessions),
  plus:
    - admin role: everything LWH can do + manage this app's users
    - every WMS field the customer uses (cust3_* functions)
    - per-customer config in cust_app_customers.v3 (columns, tag, category)

  The PWA sends its customer code only at sign-in. After that the
  session decides whose data comes back and with what role, so a
  CFMoto PIN can never read Nissan data (or the other way round).

  POST JSON { action, token, ... }
    login        { customer, pin }  -> { token, name, customer, role, features, config }
    logout
    dashboard
    search       { query, location, page }
    export       { query, location, purpose? }
    suggest      { text }
    transactions { from, to, direction, log }
    tag_log      { count, what }
    history      { query }  -> a unit's whole life (in + Bill-To Ref + shipper, out + Bill-To Ref + consignee)
    photos       { query }  -> dock photos (appointment app) for those units/loads, as 1-hour signed URLs
    orders       open orders with shipped / open qty + on hand, allocated and available by item
    orders_upload LWH / admin: { file, mode: replace|add, rows } from ArcBest's open-orders sheet
    cc_*         same as v2 (admin acts as LWH)
    users        admin: list users + recent activity
    user_add     admin: { name, pin, role }
    user_update  admin: { id, name?, role?, active? }
    user_pin     admin: { id, pin }
    tr_list      transfer requests (features.transfers): items to pick (on hand, already asked for, mowers per trailer) + requests
    tr_save      { id?, req_date, lines:[{item_number, qty}], notes }  new request, or change date / items / notes
    tr_act       { id, act: cancel|accept|confirm|propose|shipped, date?, note? }  confirm / propose / shipped = LWH or admin
    tr_spec_save LWH / admin: { item_number, per_trailer, stack, length_in, width_in, height_in, weight_lb, note }
  No sign-in (the link in the LWH transfer email; 48-hex token per request):
    tr_link_get  { link }
    tr_link_act  { link, name, act: confirm|propose|shipped|cancel, date?, note? }
  verify_jwt = false: it does its own PIN auth.
===========================================================*/
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = [
  "https://nbr1hawgfan.github.io",
  "https://nissan.logisticswarehouse.net",
  "https://cfmoto.logisticswarehouse.net",
  "https://carswell.logisticswarehouse.net",
  "http://localhost:8080",
  "http://127.0.0.1:5500",
];
const SESSION_HOURS = 10;
const LOCKOUT_FAILS = 10;
const LOCKOUT_MINUTES = 15;
const PAGE_SIZE = 100;
const ROLES = ["customer", "lwh", "admin"];

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

class UserError extends Error {
  status: number;
  constructor(msg: string, status = 400) { super(msg); this.status = status; }
}

function cors(origin: string | null): Record<string, string> {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Vary": "Origin",
  };
}

function json(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(origin), "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function randomHex(bytes: number): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function log(customer: string, userName: string, action: string) {
  await db.from("cust_app_access_log").insert({ customer_code: customer, user_name: userName, action: action.slice(0, 300) });
}

// deno-lint-ignore no-explicit-any
async function rpc(fn: string, args: Record<string, unknown>): Promise<any> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    if (error.code === "P0001") throw new UserError(error.message);
    throw error;
  }
  return data;
}

/* ---------- PINs ---------- */
function checkNewPin(pin: string) {
  if (!/^\d{6}$/.test(pin)) throw new UserError("A PIN is exactly 6 digits.");
  if (/^(\d)\1{5}$/.test(pin) || "0123456789".includes(pin) || "9876543210".includes(pin)) {
    throw new UserError("That PIN is too easy to guess. Pick 6 digits that aren't all the same or in a row.");
  }
}
/** Two active users with the same PIN would sign in as each other, so PINs must be unique per app. */
async function pinInUse(customer: string, pin: string, exceptId: number | null): Promise<boolean> {
  const { data, error } = await db.from("cust_app_users")
    .select("id, pin_salt, pin_hash").eq("customer_code", customer).eq("active", true);
  if (error) throw error;
  for (const u of data ?? []) {
    if (u.id === exceptId) continue;
    if (await sha256Hex(u.pin_salt + ":" + pin) === u.pin_hash) return true;
  }
  return false;
}

/* ---------- sign in ---------- */
async function login(customerRaw: string, pinRaw: string) {
  const customer = String(customerRaw ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,20}$/.test(customer)) return { status: 400, body: { error: "This app is not set up correctly." } };

  const { data: cu } = await db.from("cust_app_customers")
    .select("code, display_name, features, v3").eq("code", customer).eq("active", true).maybeSingle();
  if (!cu) return { status: 400, body: { error: "This app is not set up correctly." } };

  const since = new Date(Date.now() - LOCKOUT_MINUTES * 60000).toISOString();
  const { count } = await db.from("cust_app_login_failures")
    .select("id", { count: "exact", head: true }).eq("customer_code", customer).gte("at", since);
  if ((count ?? 0) >= LOCKOUT_FAILS) {
    return { status: 429, body: { error: "Too many incorrect PINs. Sign-in is paused for 15 minutes." } };
  }

  const pin = String(pinRaw ?? "").trim();
  let user: { id: number; name: string; role: string } | null = null;
  if (/^\d{6,8}$/.test(pin)) {   // older PINs may be 7-8 digits; new ones are 6
    const { data, error } = await db.from("cust_app_users")
      .select("id, name, role, pin_salt, pin_hash").eq("customer_code", customer).eq("active", true);
    if (error) throw error;
    for (const u of data ?? []) {
      if (await sha256Hex(u.pin_salt + ":" + pin) === u.pin_hash) { user = { id: u.id, name: u.name, role: u.role }; break; }
    }
  }

  if (!user) {
    await db.from("cust_app_login_failures").insert({ customer_code: customer });
    await new Promise((r) => setTimeout(r, 1200));
    return { status: 401, body: { error: "That PIN is not recognized. Check it and try again." } };
  }

  const token = randomHex(32);
  const expires = new Date(Date.now() + SESSION_HOURS * 3600000).toISOString();
  await db.from("cust_app_sessions").insert({
    token_hash: await sha256Hex(token), user_id: user.id, customer_code: customer, expires_at: expires,
  });
  await db.from("cust_app_users").update({ last_login: new Date().toISOString() }).eq("id", user.id);
  await log(customer, user.name, "Signed in");
  const v3 = cu.v3 ?? {};
  return {
    status: 200,
    body: {
      token, name: user.name, customer: cu.display_name, role: ROLES.includes(user.role) ? user.role : "customer",
      features: { ...(cu.features ?? {}), ...(v3.features ?? {}) },
      config: { columns: v3.columns ?? null, tag: v3.tag ?? null, terms: v3.terms ?? null },
    },
  };
}

type Session = { userId: number; name: string; customer: string; role: string };

async function session(token: string): Promise<Session | null> {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const { data } = await db.from("cust_app_sessions")
    .select("expires_at, customer_code, user_id, cust_app_users!inner(name, role, active, customer_code)")
    .eq("token_hash", await sha256Hex(token))
    .maybeSingle();
  // deno-lint-ignore no-explicit-any
  const u = (data as any)?.cust_app_users;
  if (!data || !u?.active || u.customer_code !== data.customer_code || new Date(data.expires_at) < new Date()) return null;
  return {
    userId: data.user_id as number, name: u.name as string, customer: data.customer_code as string,
    role: ROLES.includes(u.role) ? u.role : "customer",
  };
}

const id = (v: unknown, what = "That count") => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new UserError(`${what} was not found.`);
  return n;
};
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const list = (v: unknown, max = 500): string[] => {
  const raw = Array.isArray(v) ? v : String(v ?? "").split(/[\n,;]+/);
  return raw.map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, max);
};
const isoDate = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) ? String(v) : null);

/* ---------- user management (admin only) ---------- */
async function activeAdmins(customer: string): Promise<number[]> {
  const { data, error } = await db.from("cust_app_users").select("id")
    .eq("customer_code", customer).eq("active", true).eq("role", "admin");
  if (error) throw error;
  return (data ?? []).map((r) => r.id as number);
}

// deno-lint-ignore no-explicit-any
async function users(action: string, body: any, s: Session) {
  if (s.role !== "admin") throw new UserError("Only an admin can manage users.", 403);
  const C = s.customer;

  if (action === "users") {
    const { data, error } = await db.from("cust_app_users")
      .select("id, name, role, active, created_at, last_login").eq("customer_code", C)
      .order("active", { ascending: false }).order("name");
    if (error) throw error;
    const { data: act } = await db.from("cust_app_access_log")
      .select("user_name, action, at").eq("customer_code", C).order("at", { ascending: false }).limit(150);
    return { users: data ?? [], activity: act ?? [], me: s.userId };
  }

  if (action === "user_add") {
    const name = text(body.name, 60);
    const pin = text(body.pin, 8);
    const role = String(body.role ?? "customer");
    if (name.length < 2) throw new UserError("Enter the person's name.");
    if (!ROLES.includes(role)) throw new UserError("Pick a role.");
    checkNewPin(pin);
    if (await pinInUse(C, pin, null)) throw new UserError("Someone already uses that PIN in this app. Pick a different one.");
    const { data: existing } = await db.from("cust_app_users").select("id, active")
      .eq("customer_code", C).eq("name", name).maybeSingle();
    if (existing?.active) throw new UserError(`${name} already has a PIN. Use Change PIN instead.`);
    const salt = randomHex(16);
    const row = { customer_code: C, name, role, active: true, pin_salt: salt, pin_hash: await sha256Hex(salt + ":" + pin) };
    if (existing) {   // bring back a removed user with a new PIN
      const { error } = await db.from("cust_app_users").update(row).eq("id", existing.id);
      if (error) throw error;
    } else {
      const { error } = await db.from("cust_app_users").insert(row);
      if (error) throw error;
    }
    await log(C, s.name, `Added user ${name} (${role})`);
    return { ok: true };
  }

  const uid = id(body.id, "That user");
  const { data: target } = await db.from("cust_app_users").select("id, name, role, active")
    .eq("customer_code", C).eq("id", uid).maybeSingle();
  if (!target) throw new UserError("That user was not found.");

  if (action === "user_pin") {
    const pin = text(body.pin, 8);
    checkNewPin(pin);
    if (await pinInUse(C, pin, uid)) throw new UserError("Someone already uses that PIN in this app. Pick a different one.");
    const salt = randomHex(16);
    const { error } = await db.from("cust_app_users")
      .update({ pin_salt: salt, pin_hash: await sha256Hex(salt + ":" + pin) }).eq("id", uid);
    if (error) throw error;
    if (uid !== s.userId) await db.from("cust_app_sessions").delete().eq("user_id", uid);   // old PIN's sessions end
    await log(C, s.name, `Changed the PIN for ${target.name}`);
    return { ok: true };
  }

  if (action === "user_update") {
    // deno-lint-ignore no-explicit-any
    const patch: any = {};
    if (body.name !== undefined) {
      const name = text(body.name, 60);
      if (name.length < 2) throw new UserError("Enter the person's name.");
      patch.name = name;
    }
    if (body.role !== undefined) {
      if (!ROLES.includes(String(body.role))) throw new UserError("Pick a role.");
      patch.role = String(body.role);
    }
    if (body.active !== undefined) patch.active = !!body.active;
    if (!Object.keys(patch).length) return { ok: true };

    const losesAdmin = target.role === "admin" && target.active &&
      ((patch.role && patch.role !== "admin") || patch.active === false);
    if (losesAdmin) {
      const admins = await activeAdmins(C);
      if (admins.length <= 1) throw new UserError("This app needs at least one admin. Make someone else an admin first.");
    }
    if (patch.active === true && !target.active) throw new UserError("Set a new PIN to bring this user back (Add user with the same name).");

    const { error } = await db.from("cust_app_users").update(patch).eq("id", uid);
    if (error) {
      if (String(error.message).includes("customer_code_name")) throw new UserError("Someone in this app already has that name.");
      throw error;
    }
    if (patch.active === false || patch.role) await db.from("cust_app_sessions").delete().eq("user_id", uid);
    const what = patch.active === false ? `Removed ${target.name}`
      : [patch.name ? `renamed to ${patch.name}` : "", patch.role ? `role ${patch.role}` : ""].filter(Boolean).join(", ");
    await log(C, s.name, patch.active === false ? what : `Updated ${target.name}: ${what}`);
    return { ok: true, signed_out: uid === s.userId && (patch.active === false || !!patch.role) };
  }

  throw new UserError("Unknown action");
}

/* ---------- transfer requests ---------- */
async function feature(customer: string, key: string): Promise<boolean> {
  const { data } = await db.from("cust_app_customers").select("features, v3").eq("code", customer).maybeSingle();
  // deno-lint-ignore no-explicit-any
  const f: any = { ...(data?.features ?? {}), ...((data?.v3 as any)?.features ?? {}) };
  return f[key] === true;
}
const ACTS = ["cancel", "accept", "confirm", "propose", "shipped"];

/* ---------- everything after sign-in ---------- */
// deno-lint-ignore no-explicit-any
async function handle(action: string, body: any, s: Session) {
  const C = s.customer, U = s.name;
  const R = s.role === "customer" ? "customer" : "lwh";   // cycle counts know two roles; admin acts as LWH
  if (["users", "user_add", "user_update", "user_pin"].includes(action)) return await users(action, body, s);

  switch (action) {
    case "dashboard":
      return await rpc("cust3_dashboard", { p_customer: C });

    case "search":
    case "export": {
      const query = text(body.query, 4000);
      const location = text(body.location || "ALL", 20);
      const isExport = action === "export";
      const page = Math.max(1, Number(body.page) || 1);
      const data = await rpc("cust3_search", {
        p_customer: C, p_query: query, p_location: location,
        p_limit: isExport ? 1000000 : PAGE_SIZE, p_offset: isExport ? 0 : (page - 1) * PAGE_SIZE,
      });
      if (isExport) {
        if (body.purpose !== "count" && body.purpose !== "tags") {
          await log(C, U, `Exported ${data.total} units` + (query ? ` matching "${query.slice(0, 80)}"` : ""));
        }
        return data;
      }
      const total = Number(data.total) || 0;
      return { ...data, page, pageSize: PAGE_SIZE, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
    }

    case "suggest":
      return await rpc("cust3_suggest", { p_customer: C, p_text: text(body.text, 40) });

    case "transactions": {
      const from = isoDate(body.from), to = isoDate(body.to);
      if (!from || !to) throw new UserError("Choose a valid date range.");
      const d = String(body.direction ?? "ALL").toUpperCase();
      const data = await rpc("cust_app_transactions", {
        p_customer: C, p_from: from, p_to: to,
        p_direction: d === "INBOUND" ? "Inbound" : d === "OUTBOUND" ? "Outbound" : "ALL",
      });
      if (body.log) await log(C, U, `Exported transactions ${data.from} to ${data.to}`);
      return data;
    }

    case "history": {
      const q = text(body.query, 8000);
      if (q.length < 3) throw new UserError("Enter a Serial Number, Control #, Bill-To Ref or INV receipt.");
      const data = await rpc("cust3_unit_history", { p_customer: C, p_query: q });
      if (body.log) await log(C, U, `Looked up history for "${q.slice(0, 80)}"`);
      return data;
    }

    case "photos": {
      const q = text(body.query, 4000);
      if (q.length < 3) throw new UserError("Enter a Serial Number, Bill-To Ref, Control # or INV receipt.");
      const data = await rpc("cust3_photos", { p_customer: C, p_query: q });
      // deno-lint-ignore no-explicit-any
      const loads: any[] = data.loads ?? [];
      const paths = loads.flatMap((l) => (l.photos ?? []).map((p: { path: string }) => p.path));
      if (paths.length) {
        const { data: signed, error } = await db.storage.from("dock-photos").createSignedUrls(paths, 3600);
        if (error) throw error;
        const url = new Map((signed ?? []).map((x) => [x.path, x.signedUrl]));
        // deno-lint-ignore no-explicit-any
        loads.forEach((l) => (l.photos ?? []).forEach((p: any) => { p.url = url.get(p.path) ?? null; delete p.path; }));
      }
      if (body.log) await log(C, U, `Viewed dock photos for "${q.slice(0, 80)}"`);
      return { loads };
    }

    case "tr_list":
    case "tr_save":
    case "tr_act":
    case "tr_spec_save": {
      if (!(await feature(C, "transfers"))) throw new UserError("Transfer requests are not turned on for this app.", 403);
      if (action === "tr_list") return await rpc("cust_tr_list", { p_customer: C });
      if (action === "tr_save") {
        const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 60)
          // deno-lint-ignore no-explicit-any
          .map((l: any) => ({ item_number: text(l?.item_number, 40), qty: Math.max(0, Math.min(999, Math.floor(Number(l?.qty) || 0))) }));
        const r = await rpc("cust_tr_save", {
          p_customer: C, p_user: U,
          p: { id: body.id ? id(body.id, "That request") : null, req_date: isoDate(body.req_date), lines, notes: text(body.notes, 600) },
        });
        await log(C, U, body.id ? `Changed transfer request #${r.id}` : `Requested transfer #${r.id} for ${r.req_date} (${r.units} units)`);
        return r;
      }
      if (action === "tr_act") {
        const act = String(body.act ?? "");
        if (!ACTS.includes(act)) throw new UserError("Unknown action.");
        const r = await rpc("cust_tr_act", {
          p_customer: C, p_user: U, p_lwh: s.role !== "customer", p_id: id(body.id, "That request"), p_act: act,
          p_date: isoDate(body.date), p_note: text(body.note, 600),
        });
        await log(C, U, `Transfer #${r.id}: ${act}`);
        return r;
      }
      if (s.role === "customer") throw new UserError("Only LWH or an admin can change the load sizes.", 403);
      const n = (v: unknown) => (v === "" || v === null || v === undefined ? "" : String(Number(v) || ""));
      const r = await rpc("cust_tr_spec_save", {
        p_customer: C, p_user: U,
        p: { item_number: text(body.item_number, 40), per_trailer: n(body.per_trailer), stack: n(body.stack), length_in: n(body.length_in),
             width_in: n(body.width_in), height_in: n(body.height_in), weight_lb: n(body.weight_lb), note: text(body.note, 300) },
      });
      await log(C, U, `Saved load size for ${text(body.item_number, 40)}`);
      return { items: r };
    }

    case "tag_log": {
      const n = Math.max(0, Math.min(100000, Number(body.count) || 0));
      await log(C, U, `Printed ${n} 4x6 tag${n === 1 ? "" : "s"}` + (body.what ? ` (${text(body.what, 80)})` : ""));
      return { ok: true };
    }

    /* ---------- open orders / allocation (features.open_orders) ---------- */
    case "orders":
      return await rpc("cust3_orders", { p_customer: C });

    case "orders_upload": {
      if (s.role === "customer") throw new UserError("Only LWH users can upload open orders.", 403);
      const rows = Array.isArray(body.rows) ? body.rows.slice(0, 20001) : [];
      if (!rows.length) throw new UserError("The file has no order lines.");
      const keys = ["arcbest_ref", "load_id", "order_no", "item_number", "qty", "dealer", "address", "city", "state", "zip", "phone", "email", "comments", "unit_desc", "ship_zip", "delivery_no", "order_status"];
      // deno-lint-ignore no-explicit-any
      const clean = rows.map((r: any) => Object.fromEntries(keys.map((k) => [k, text(r?.[k], k === "comments" ? 600 : 160)])));
      const r = await rpc("cust3_orders_upload", {
        p_customer: C, p_user: U, p_file: text(body.file, 200), p_mode: body.mode === "add" ? "add" : "replace", p_rows: clean,
      });
      await log(C, U, `Uploaded open orders ${text(body.file, 80)}: ${r.lines} lines, ${r.units} units (${r.added} new, ${r.removed} removed)`);
      return r;
    }

    /* ---------- cycle counts (unchanged v2 functions) ---------- */
    case "cc_list": {
      let made = 0;
      if (body.which !== "closed") made = await rpc("cc_run_due", { p_customer: C });
      const counts = await rpc("cc_list", { p_customer: C, p_role: R, p_which: body.which === "closed" ? "closed" : "open" });
      return { counts, made };
    }
    case "cc_get":
      return await rpc("cc_get", { p_customer: C, p_id: id(body.id), p_role: R });
    case "cc_request": {
      const type = String(body.scope_type ?? "");
      const scope: Record<string, unknown> = {};
      if (type === "items") scope.items = list(body.items);
      else if (type === "bays") scope.bays = list(body.bays);
      else if (type === "pallets") scope.pallets = list(body.pallets);
      else if (type !== "all") throw new UserError("Choose what to count.");
      scope.count_qty = body.count_qty === true;
      const r = await rpc("cc_create", {
        p_customer: C, p_user: U, p_role: R, p_scope_type: type, p_scope: scope,
        p_performer: body.performer === "customer" ? "customer" : "lwh",
        p_due: isoDate(body.due_date), p_notes: text(body.notes, 500) || null,
        p_title: text(body.title, 80) || null, p_source: "request", p_schedule_id: null, p_blind: true,
      });
      await log(C, U, `Requested cycle count #${r.id} (${r.pallets} units)`);
      return r;
    }
    case "cc_start": {
      const r = await rpc("cc_start", { p_customer: C, p_id: id(body.id), p_user: U, p_role: R });
      await log(C, U, `Started cycle count #${body.id}`);
      return r;
    }
    case "cc_scan":
      return await rpc("cc_scan", {
        p_customer: C, p_id: id(body.id), p_user: U, p_role: R, p_bay: text(body.bay, 30),
        p_tag: text(body.tag, 60), p_qty: body.qty === "" || body.qty === null || body.qty === undefined ? null : Number(body.qty),
        p_note: text(body.note, 300) || null,
      });
    case "cc_undo":
      return await rpc("cc_undo", { p_customer: C, p_id: id(body.id), p_line: id(body.line_id), p_user: U, p_role: R });
    case "cc_bay_done":
      return await rpc("cc_bay_done", { p_customer: C, p_id: id(body.id), p_bay: text(body.bay, 30), p_user: U, p_role: R });
    case "cc_submit": {
      const r = await rpc("cc_submit", { p_customer: C, p_id: id(body.id), p_user: U, p_role: R });
      await log(C, U, `Submitted cycle count #${body.id} for review`);
      return r;
    }
    case "cc_cancel": {
      const r = await rpc("cc_cancel", { p_customer: C, p_id: id(body.id), p_user: U, p_role: R });
      await log(C, U, `Cancelled cycle count #${body.id}`);
      return r;
    }
    case "cc_recount": {
      const ids = (Array.isArray(body.line_ids) ? body.line_ids : []).map((v: unknown) => id(v)).slice(0, 2000);
      if (!ids.length) throw new UserError("Pick the lines to recount.");
      return await rpc("cc_recount", { p_customer: C, p_id: id(body.id), p_lines: ids, p_user: U, p_role: R });
    }
    case "cc_resolve":
      return await rpc("cc_resolve", {
        p_customer: C, p_id: id(body.id), p_line: id(body.line_id), p_resolution: text(body.resolution, 300),
        p_wms_adjusted: !!body.wms_adjusted, p_user: U, p_role: R,
      });
    case "cc_close": {
      const r = await rpc("cc_close", { p_customer: C, p_id: id(body.id), p_note: text(body.note, 500), p_user: U, p_role: R });
      await log(C, U, `Closed cycle count #${body.id}`);
      return r;
    }
    case "cc_schedules":
      return await rpc("cc_schedule_list", { p_customer: C });
    case "cc_schedule_save": {
      // deno-lint-ignore no-explicit-any
      const p: any = body.schedule ?? {};
      const type = String(p.scope_type ?? "");
      const scope: Record<string, unknown> = {};
      if (type === "items") scope.items = list(p.items);
      if (type === "bays") scope.bays = list(p.bays);
      if (type === "rotation") scope.cycle_runs = Number(p.cycle_runs) || 0;
      if (type === "top_items") scope.top = Number(p.top) || 0;
      scope.count_qty = p.count_qty === true;
      const r = await rpc("cc_schedule_save", {
        p_customer: C, p_user: U, p_role: R,
        p: {
          id: p.id ?? null, name: text(p.name, 60), frequency: p.frequency, weekday: p.weekday ?? null,
          month_day: p.month_day ?? null, scope_type: type, scope, lead_days: p.lead_days ?? null,
          start_date: isoDate(p.start_date), active: p.active !== false,
        },
      });
      await log(C, U, `Saved count schedule "${text(p.name, 60)}"`);
      return r;
    }
    case "cc_schedule_remove": {
      const r = await rpc("cc_schedule_remove", { p_customer: C, p_id: id(body.schedule_id), p_user: U, p_role: R });
      await log(C, U, `Removed count schedule #${body.schedule_id}`);
      return r;
    }
  }
  throw new UserError("Unknown action");
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);

  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? "");

    if (action === "login") {
      const r = await login(body.customer, body.pin);
      return json(r.body, r.status, origin);
    }
    if (action === "logout") {
      if (body.token) {
        await db.from("cust_app_sessions").update({ expires_at: new Date().toISOString() })
          .eq("token_hash", await sha256Hex(String(body.token)));
      }
      return json({ ok: true }, 200, origin);
    }

    if (action === "tr_link_get" || action === "tr_link_act") {
      const link = String(body.link ?? "");
      if (!/^[0-9a-f]{48}$/.test(link)) return json({ error: "This link is not valid." }, 400, origin);
      if (action === "tr_link_get") {
        const r = await rpc("cust_tr_by_link", { p_token: link });
        if (!r) return json({ error: "This link is not valid." }, 404, origin);
        return json(r, 200, origin);
      }
      const act = String(body.act ?? "");
      if (!["confirm", "propose", "shipped", "cancel"].includes(act)) return json({ error: "Unknown action." }, 400, origin);
      const r = await rpc("cust_tr_link_act", {
        p_token: link, p_user: text(body.name, 50), p_act: act, p_date: isoDate(body.date), p_note: text(body.note, 600),
      });
      await log(String((await db.from("cust_transfers").select("customer").eq("link_token", link).maybeSingle()).data?.customer ?? ""),
        text(body.name, 50) + " (LWH link)", `Transfer #${r.id}: ${act}`);
      return json(r, 200, origin);
    }

    const s = await session(String(body.token ?? ""));
    if (!s) return json({ error: "SESSION_EXPIRED" }, 401, origin);
    return json(await handle(action, body, s), 200, origin);
  } catch (err) {
    if (err instanceof UserError) return json({ error: err.message }, err.status, origin);
    console.error(err);
    return json({ error: "Something went wrong. Please try again." }, 500, origin);
  }
});

