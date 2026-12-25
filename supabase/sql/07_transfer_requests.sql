-- Transfer requests (Carswell first: v3.features.transfers). Applied 2026-12-25, migration cust_transfer_requests.
--   cust_item_load      per item: mowers per 53' trailer, stack height, crate size, loading note
--   cust_transfers      the requests (pick a ship date + items), history, link token for the LWH response page
--   cust_outbox         emails waiting for the GAS project (transfer events + every outbound load)
--   cust_tr_seen_out    outbound receipts already handled
-- Status: requested -> confirmed (LWH) | proposed (LWH asks for another date) -> confirmed (customer accepts)
--         -> partial / shipped (found automatically in outbound transactions) | cancelled
-- cust_tr_tick() runs on pg_cron 'cust-transfer-tick' every 5 minutes.

create table if not exists cust_item_load (
  customer text not null, item_number text not null,
  per_trailer int check (per_trailer between 1 and 999), stack int check (stack between 1 and 9),
  length_in numeric, width_in numeric, height_in numeric, weight_lb numeric,
  note text, updated_by text, updated_at timestamptz not null default now(),
  primary key (customer, item_number));

create table if not exists cust_transfers (
  id bigserial primary key,
  customer text not null,
  status text not null default 'requested'
    check (status in ('requested', 'proposed', 'confirmed', 'partial', 'shipped', 'cancelled')),
  req_date date not null,            -- the date being asked for (customer's, or LWH's once accepted)
  proposed_date date,                -- LWH's suggested date while status = proposed
  lines jsonb not null,              -- [{item_number, vendor, description, qty}]
  shipped jsonb not null default '[]'::jsonb,   -- [{receipt, date, item_number, qty, carrier, trailer, seal}]
  notes text, lwh_note text,
  created_by text, created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  history jsonb not null default '[]'::jsonb,
  link_token text not null default encode(extensions.gen_random_bytes(24), 'hex'));
create index if not exists cust_transfers_cust on cust_transfers (customer, status, req_date);

create table if not exists cust_outbox (
  id bigserial primary key, customer text not null, kind text not null, transfer_id bigint,
  data jsonb not null, created_at timestamptz not null default now(), sent_at timestamptz, tries int not null default 0);
create index if not exists cust_outbox_unsent on cust_outbox (customer) where sent_at is null;

create table if not exists cust_tr_seen_out (customer text not null, receipt text not null, seen_at timestamptz not null default now(),
  primary key (customer, receipt));

alter table cust_item_load enable row level security;
alter table cust_transfers enable row level security;
alter table cust_outbox enable row level security;
alter table cust_tr_seen_out enable row level security;

insert into cust_item_load (customer, item_number, per_trailer, stack, note, updated_by) values
  ('CARGR', '970797501', 36, 3, null, 'Tim Jennings'),
  ('CARGR', 'WYK60FX921V5S', 34, 3, 'Tall: the last two stacks at the door go 2 high so they come off at the dock.', 'Tim Jennings')
on conflict do nothing;

/* ---------- helpers ---------- */
create or replace function cust_tr_today() returns date language sql stable as $$ select (now() at time zone 'America/Chicago')::date $$;

-- one request as JSON: lines with vendor, per-trailer fit and shipped so far
create or replace function cust_tr_json(t cust_transfers, p_link boolean default false)
returns jsonb language sql stable security definer set search_path = public, extensions as $$
  with l as (
    select x.item_number, x.vendor, x.description, x.qty::int qty, s.per_trailer, s.stack, s.note,
           coalesce((select sum((y->>'qty')::numeric) from jsonb_array_elements(t.shipped) y where y->>'item_number' = x.item_number), 0)::int shipped
      from jsonb_to_recordset(t.lines) x(item_number text, vendor text, description text, qty numeric)
      left join cust_item_load s on s.customer = t.customer and s.item_number = x.item_number)
  select jsonb_build_object(
    'id', t.id, 'status', t.status, 'req_date', t.req_date, 'proposed_date', t.proposed_date,
    'notes', t.notes, 'lwh_note', t.lwh_note, 'created_by', t.created_by, 'created_at', t.created_at, 'updated_at', t.updated_at,
    'history', t.history, 'shipped', t.shipped,
    'lines', coalesce((select jsonb_agg(to_jsonb(l) order by l.vendor, l.item_number) from l), '[]'::jsonb),
    'units', (select coalesce(sum(qty), 0) from l),
    'units_shipped', (select coalesce(sum(shipped), 0) from l),
    'trailer_pct', (select case when bool_and(per_trailer is not null) then round(sum(qty::numeric / per_trailer) * 100) end from l),
    'link', case when p_link then t.link_token end)
$$;

create or replace function cust_tr_log(p_hist jsonb, p_by text, p_what text) returns jsonb language sql immutable as $$
  select coalesce(p_hist, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', now(), 'by', left(coalesce(p_by, ''), 60), 'what', left(p_what, 300)))
$$;

-- queue the emails (GAS) + a phone alert for one event
create or replace function cust_tr_event(t cust_transfers, p_kind text, p_by text, p_push_title text, p_push_body text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare c record;
begin
  select code, display_name, coalesce(v3->'terms'->>'units', 'units') units into c from cust_app_customers where code = t.customer;
  insert into cust_outbox (customer, kind, transfer_id, data)
  values (t.customer, p_kind, t.id, cust_tr_json(t, true) || jsonb_build_object('event', p_kind, 'by', p_by, 'customer_name', c.display_name, 'units_word', c.units));
  if p_push_title is not null then
    perform push_call(jsonb_build_object('kind', 'cust', 'customer', t.customer,
      'notes', jsonb_build_array(jsonb_build_object('dir', 'tr', 'tag', 'tr-' || t.id, 'title', p_push_title, 'body', p_push_body, 'path', '#transfers'))));
  end if;
end $$;

create or replace function cust_tr_day(d date) returns text language sql immutable as $$ select to_char(d, 'Dy MM/DD') $$;

/* ---------- items to pick from ---------- */
create or replace function cust_tr_items(p_customer text) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  with inv as (select upper(trim(item_number)) item_number, max(item_description) description, max(nullif(trim(vendor), '')) vendor, count(*)::int on_hand
                 from cust3_inventory(p_customer) group by 1),
  open as (select x->>'item_number' item_number, sum((x->>'qty')::int) qty
             from cust_transfers t, jsonb_array_elements(t.lines) x
            where t.customer = p_customer and t.status in ('requested', 'proposed', 'confirmed') group by 1),
  keys as (select item_number from inv union select item_number from cust_item_load where customer = p_customer)
  select coalesce(jsonb_agg(jsonb_build_object(
      'item_number', k.item_number,
      'description', coalesce(i.description, (select max(item_description) from transaction_history th where upper(trim(th.customer)) = p_customer and upper(trim(th.item_number)) = k.item_number), ''),
      'vendor', coalesce(i.vendor, (select vendor from cust_item_vendor v where v.customer = p_customer and v.item_number = k.item_number), ''),
      'on_hand', coalesce(i.on_hand, 0), 'requested', coalesce(o.qty, 0),
      'per_trailer', s.per_trailer, 'stack', s.stack, 'length_in', s.length_in, 'width_in', s.width_in,
      'height_in', s.height_in, 'weight_lb', s.weight_lb, 'note', s.note, 'spec_by', s.updated_by, 'spec_at', s.updated_at)
      order by coalesce(i.vendor, ''), k.item_number), '[]'::jsonb)
    from keys k left join inv i using (item_number) left join open o using (item_number)
    left join cust_item_load s on s.customer = p_customer and s.item_number = k.item_number
$$;

create or replace function cust_tr_list(p_customer text) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select jsonb_build_object('today', cust_tr_today(), 'items', cust_tr_items(p_customer),
    'transfers', coalesce((select jsonb_agg(cust_tr_json(t) order by (t.status in ('shipped', 'cancelled')), t.req_date, t.id)
       from cust_transfers t where t.customer = p_customer
        and (t.status in ('requested', 'proposed', 'confirmed', 'partial') or t.updated_at > now() - interval '60 days')), '[]'::jsonb))
$$;

/* ---------- create / change (anyone signed in) ---------- */
create or replace function cust_tr_save(p_customer text, p_user text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t cust_transfers; d date := (p->>'req_date')::date; v_lines jsonb; n int; old_d date; what text;
begin
  if d is null or d < cust_tr_today() then raise exception 'Pick a ship date of today or later.'; end if;
  if d > cust_tr_today() + 180 then raise exception 'Pick a date within the next 6 months.'; end if;
  with x as (
    select upper(trim(e->>'item_number')) item_number, sum(greatest(0, coalesce((e->>'qty')::int, 0))) qty
      from jsonb_array_elements(coalesce(p->'lines', '[]'::jsonb)) e group by 1),
  info as (select value i from jsonb_array_elements(cust_tr_items(p_customer)))
  select jsonb_agg(jsonb_build_object('item_number', x.item_number, 'qty', x.qty,
           'vendor', coalesce(info.i->>'vendor', ''), 'description', coalesce(info.i->>'description', '')) order by x.item_number),
         count(*) filter (where info.i is null)
    into v_lines, n
    from x left join info on info.i->>'item_number' = x.item_number where x.qty > 0 and x.item_number <> '';
  if v_lines is null then raise exception 'Add at least one item with a quantity.'; end if;
  if n > 0 then raise exception 'One of the items is not a Carswell item in our system. Pick items from the list.'; end if;
  if (select max((e->>'qty')::int) from jsonb_array_elements(v_lines) e) > 999 then raise exception 'That quantity is too big.'; end if;

  if p->>'id' is null then
    insert into cust_transfers (customer, req_date, lines, notes, created_by, history)
    values (p_customer, d, v_lines, nullif(left(trim(coalesce(p->>'notes', '')), 600), ''), p_user,
            cust_tr_log(null, p_user, 'Requested for ' || cust_tr_day(d)))
    returning * into t;
    perform cust_tr_event(t, 'new', p_user, 'New transfer request #' || t.id,
      (cust_tr_json(t)->>'units') || ' ' || coalesce((select v3->'terms'->>'units' from cust_app_customers where code = p_customer), 'units') || ' for ' || cust_tr_day(d) || ' (' || p_user || ')');
    return cust_tr_json(t);
  end if;

  select * into t from cust_transfers where id = (p->>'id')::bigint and customer = p_customer for update;
  if t.id is null then raise exception 'That request was not found.'; end if;
  if t.status not in ('requested', 'proposed', 'confirmed') then raise exception 'This request is % and can''t be changed now.', t.status; end if;
  old_d := t.req_date;
  what := case when d <> old_d then 'Moved from ' || cust_tr_day(old_d) || ' to ' || cust_tr_day(d) else 'Changed the items' end
          || case when d <> old_d and t.lines <> v_lines then ' and changed the items' else '' end;
  if d = old_d and t.lines = v_lines and coalesce(t.notes, '') = coalesce(nullif(trim(coalesce(p->>'notes', '')), ''), '') then return cust_tr_json(t); end if;
  if d = old_d and t.lines = v_lines then what := 'Changed the notes'; end if;
  update cust_transfers set req_date = d, lines = v_lines, notes = nullif(left(trim(coalesce(p->>'notes', '')), 600), ''),
         status = case when what = 'Changed the notes' then status else 'requested' end,
         proposed_date = case when what = 'Changed the notes' then proposed_date end, updated_at = now(), history = cust_tr_log(history, p_user, what)
   where id = t.id returning * into t;
  perform cust_tr_event(t, 'changed', p_user, 'Transfer #' || t.id || ' changed', what || ' (' || p_user || ')');
  return cust_tr_json(t);
end $$;

/* ---------- actions: cancel / accept (customer) - confirm / propose / shipped (LWH) ---------- */
create or replace function cust_tr_act(p_customer text, p_user text, p_lwh boolean, p_id bigint, p_act text, p_date date, p_note text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare t cust_transfers; note text := nullif(left(trim(coalesce(p_note, '')), 600), ''); what text; title text;
begin
  select * into t from cust_transfers where id = p_id and customer = p_customer for update;
  if t.id is null then raise exception 'That request was not found.'; end if;
  if t.status in ('shipped', 'cancelled') then raise exception 'This request is already %.', t.status; end if;

  if p_act = 'cancel' then
    what := 'Cancelled' || coalesce(': ' || note, ''); title := 'Transfer #' || t.id || ' cancelled';
    update cust_transfers set status = 'cancelled', updated_at = now(), history = cust_tr_log(history, p_user, what) where id = t.id returning * into t;
  elsif p_act = 'accept' then
    if t.status <> 'proposed' then raise exception 'There is no new date to accept.'; end if;
    what := 'Accepted ' || cust_tr_day(t.proposed_date); title := 'Transfer #' || t.id || ' set for ' || cust_tr_day(t.proposed_date);
    update cust_transfers set status = 'confirmed', req_date = proposed_date, proposed_date = null, updated_at = now(),
           history = cust_tr_log(history, p_user, what) where id = t.id returning * into t;
  elsif p_act in ('confirm', 'propose', 'shipped') then
    if not p_lwh then raise exception 'Only the Logistics Warehouse team can do that.'; end if;
    if p_act = 'confirm' then
      if t.status = 'partial' then raise exception 'This request is already shipping.'; end if;
      what := 'Confirmed for ' || cust_tr_day(t.req_date) || coalesce(': ' || note, ''); title := 'Transfer #' || t.id || ' confirmed';
      update cust_transfers set status = 'confirmed', proposed_date = null, lwh_note = coalesce(note, lwh_note), updated_at = now(),
             history = cust_tr_log(history, p_user, what) where id = t.id returning * into t;
    elsif p_act = 'propose' then
      if p_date is null or p_date < cust_tr_today() then raise exception 'Pick a date of today or later.'; end if;
      if p_date = t.req_date then raise exception 'That is the date they asked for. Use Confirm instead.'; end if;
      what := 'Asked to move it to ' || cust_tr_day(p_date) || coalesce(': ' || note, ''); title := 'Transfer #' || t.id || ': new date asked';
      update cust_transfers set status = 'proposed', proposed_date = p_date, lwh_note = coalesce(note, lwh_note), updated_at = now(),
             history = cust_tr_log(history, p_user, what) where id = t.id returning * into t;
    else
      what := 'Marked shipped by hand' || coalesce(': ' || note, ''); title := 'Transfer #' || t.id || ' shipped';
      update cust_transfers set status = 'shipped', updated_at = now(), history = cust_tr_log(history, p_user, what) where id = t.id returning * into t;
    end if;
  else
    raise exception 'Unknown action.';
  end if;
  perform cust_tr_event(t, p_act, p_user, title, what || ' (' || p_user || ')');
  return cust_tr_json(t);
end $$;

/* ---------- LWH response page (link in the LWH email; no PIN) ---------- */
create or replace function cust_tr_by_link(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare t cust_transfers;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{48}$' then return null; end if;
  select * into t from cust_transfers where link_token = p_token;
  if t.id is null then return null; end if;
  return cust_tr_json(t) || jsonb_build_object('today', cust_tr_today(),
    'customer_name', (select display_name from cust_app_customers where code = t.customer),
    'items', (select jsonb_agg(i) from jsonb_array_elements(cust_tr_items(t.customer)) i
               where i->>'item_number' in (select x->>'item_number' from jsonb_array_elements(t.lines) x)));
end $$;

create or replace function cust_tr_link_act(p_token text, p_user text, p_act text, p_date date, p_note text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t cust_transfers;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{48}$' then raise exception 'This link is not valid.'; end if;
  select * into t from cust_transfers where link_token = p_token;
  if t.id is null then raise exception 'This link is not valid.'; end if;
  if length(trim(coalesce(p_user, ''))) < 2 then raise exception 'Enter your name.'; end if;
  if p_act not in ('confirm', 'propose', 'shipped', 'cancel') then raise exception 'Unknown action.'; end if;
  return cust_tr_act(t.customer, left(trim(p_user), 50) || ' (LWH)', true, t.id, p_act, p_date, p_note);
end $$;

/* ---------- item load specs (admin / LWH) ---------- */
create or replace function cust_tr_spec_save(p_customer text, p_user text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare it text := upper(trim(coalesce(p->>'item_number', '')));
  num numeric[] := array[nullif(p->>'length_in','')::numeric, nullif(p->>'width_in','')::numeric, nullif(p->>'height_in','')::numeric, nullif(p->>'weight_lb','')::numeric];
begin
  if it = '' then raise exception 'Pick an item.'; end if;
  if exists (select 1 from unnest(num) v where v is not null and (v <= 0 or v > 20000)) then raise exception 'Check the sizes: they must be above zero.'; end if;
  insert into cust_item_load (customer, item_number, per_trailer, stack, length_in, width_in, height_in, weight_lb, note, updated_by, updated_at)
  values (p_customer, it, nullif(p->>'per_trailer','')::int, nullif(p->>'stack','')::int, num[1], num[2], num[3], num[4],
          nullif(left(trim(coalesce(p->>'note','')), 300), ''), p_user, now())
  on conflict (customer, item_number) do update set per_trailer = excluded.per_trailer, stack = excluded.stack,
    length_in = excluded.length_in, width_in = excluded.width_in, height_in = excluded.height_in, weight_lb = excluded.weight_lb,
    note = excluded.note, updated_by = excluded.updated_by, updated_at = now();
  return cust_tr_items(p_customer);
end $$;

/* ---------- every 5 min: find outbound loads, match them to requests, queue the emails ---------- */
create or replace function cust_tr_tick() returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c record; o record; t cust_transfers; v_first boolean; res jsonb := '{}'::jsonb; ship jsonb; units int; tot int; v_done int; n int := 0;
begin
  for c in select code, display_name, coalesce(v3->'terms'->>'units', 'units') units from cust_app_customers
            where active and coalesce((v3->'features'->>'transfers')::boolean, false) loop
    v_first := not exists (select 1 from cust_tr_seen_out where customer = c.code);
    for o in
      select th.inv_receipt::text receipt, min(th.transaction_date) d,
             jsonb_agg(jsonb_build_object('item_number', upper(trim(th.item_number)), 'description', trim(th.item_description),
                       'serial', trim(coalesce(th.customer_id, '')), 'qty', th.quantity)) xrows
        from transaction_history th
       where upper(trim(th.customer)) = c.code and th.transaction_type = 'Outbound' and th.inv_receipt is not null
         and th.transaction_date >= cust_tr_today() - 10
         and not exists (select 1 from cust_tr_seen_out s where s.customer = c.code and s.receipt = th.inv_receipt::text)
       group by th.inv_receipt order by 2, 1
    loop
      insert into cust_tr_seen_out (customer, receipt) values (c.code, o.receipt) on conflict do nothing;
      if v_first then continue; end if;
      n := n + 1;
      -- the load as items + carrier / trailer / seal
      select jsonb_agg(jsonb_build_object('item_number', x.item_number, 'description', x.description,
               'vendor', coalesce((select vendor from cust_item_vendor v where v.customer = c.code and v.item_number = x.item_number), ''),
               'qty', x.qty, 'serials', x.serials) order by x.item_number), sum(x.qty)
        into ship, units
        from (select r->>'item_number' item_number, max(r->>'description') description, sum((r->>'qty')::numeric)::int qty,
                     string_agg(nullif(r->>'serial', ''), ', ' order by r->>'serial') serials
                from jsonb_array_elements(o.xrows) r group by 1) x;
      -- match: the open request with these items whose date is closest (within a week either way)
      select * into t from cust_transfers tr
       where tr.customer = c.code and tr.status in ('requested', 'proposed', 'confirmed', 'partial')
         and tr.req_date between o.d - 7 and o.d + 7
         and exists (select 1 from jsonb_array_elements(tr.lines) l, jsonb_array_elements(ship) s where l->>'item_number' = s->>'item_number')
       order by abs(tr.req_date - o.d), tr.id limit 1 for update;
      if t.id is not null then
        update cust_transfers set
          shipped = shipped || (select jsonb_agg(jsonb_build_object('receipt', o.receipt, 'date', o.d, 'item_number', s->>'item_number', 'qty', (s->>'qty')::int,
                     'carrier', ld.carrier, 'trailer', ld.trailer, 'seal', ld.seal)) from jsonb_array_elements(ship) s
                     left join lateral (select max(carrier) carrier, max(trailer) trailer, max(seal) seal from load_details
                                         where pro_number = o.receipt) ld on true),
          updated_at = now()
         where id = t.id returning * into t;
        select (cust_tr_json(t)->>'units')::int, (cust_tr_json(t)->>'units_shipped')::int into tot, v_done;
        update cust_transfers set status = case when v_done >= tot then 'shipped' else 'partial' end,
               history = cust_tr_log(history, 'System', units || ' ' || c.units || ' shipped on receipt ' || o.receipt || ' (' || cust_tr_day(o.d) || ')')
         where id = t.id returning * into t;
      end if;
      insert into cust_outbox (customer, kind, transfer_id, data)
      values (c.code, 'outbound', t.id, jsonb_build_object('receipt', o.receipt, 'date', o.d, 'lines', ship, 'units', units,
        'customer_name', c.display_name, 'units_word', c.units,
        'load', (select jsonb_build_object('carrier', max(carrier), 'trailer', max(trailer), 'seal', max(seal), 'consignee', max(consignee),
                   'bill_to_ref', max(bill_to_reference)) from load_details where pro_number = o.receipt),
        'transfer', case when t.id is not null then cust_tr_json(t) end));
      if t.id is not null then
        perform push_call(jsonb_build_object('kind', 'cust', 'customer', c.code, 'notes', jsonb_build_array(jsonb_build_object(
          'dir', 'tr', 'tag', 'tr-' || t.id, 'path', '#transfers',
          'title', 'Transfer #' || t.id || case when t.status = 'shipped' then ' shipped' else ': part shipped' end,
          'body', units || ' ' || c.units || ' left on receipt ' || o.receipt || case when t.status = 'partial'
                    then ' (' || (cust_tr_json(t)->>'units_shipped') || ' of ' || (cust_tr_json(t)->>'units') || ' so far)' else '' end))));
      end if;
      t := null;
    end loop;
    if v_first then insert into cust_tr_seen_out (customer, receipt) values (c.code, '_seeded') on conflict do nothing; end if;
    res := res || jsonb_build_object(c.code, case when v_first then 'seeded' else n::text end);
  end loop;
  return res;
end $$;

/* ---------- GAS: pull the waiting emails, then mark them sent (report key) ---------- */
create or replace function cust_outbox_pull(p_customer text, p_key text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c text := upper(trim(p_customer)); r jsonb;
begin
  if not exists (select 1 from cust_email_keys k where k.customer = c and k.key_hash = encode(digest(coalesce(p_key, ''), 'sha256'), 'hex')) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update cust_outbox set tries = tries + 1 where customer = c and sent_at is null and tries < 6;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'transfer_id', transfer_id, 'created_at', created_at, 'data', data) order by id), '[]'::jsonb)
    into r from (select * from cust_outbox where customer = c and sent_at is null and tries between 1 and 6 order by id limit 40) x;
  return r;
end $$;

create or replace function cust_outbox_ack(p_customer text, p_key text, p_ids bigint[]) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare c text := upper(trim(p_customer)); n int;
begin
  if not exists (select 1 from cust_email_keys k where k.customer = c and k.key_hash = encode(digest(coalesce(p_key, ''), 'sha256'), 'hex')) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update cust_outbox set sent_at = now() where customer = c and id = any(p_ids) and sent_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function cust_tr_json(cust_transfers, boolean), cust_tr_event(cust_transfers, text, text, text, text), cust_tr_items(text),
  cust_tr_list(text), cust_tr_save(text, text, jsonb), cust_tr_act(text, text, boolean, bigint, text, date, text),
  cust_tr_by_link(text), cust_tr_link_act(text, text, text, date, text), cust_tr_spec_save(text, text, jsonb), cust_tr_tick()
  from public, anon, authenticated;
revoke all on function cust_outbox_pull(text, text), cust_outbox_ack(text, text, bigint[]) from public;
grant execute on function cust_outbox_pull(text, text), cust_outbox_ack(text, text, bigint[]) to anon, authenticated;

-- phone alerts: 'tr' preference (on unless turned off)
create or replace function cust_push_subscribe(p_token text, p_sub jsonb, p_prefs jsonb default '{}'::jsonb, p_ua text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare s cust_app_sessions; u cust_app_users;
begin
  if coalesce(p_sub->>'endpoint','') !~ '^https://' or p_sub->'keys'->>'p256dh' is null then
    return json_build_object('ok', false, 'error', 'bad_subscription');
  end if;
  select * into s from cust_app_sessions where token_hash = encode(digest(coalesce(p_token,''), 'sha256'), 'hex') and expires_at > now();
  if s.user_id is null then return json_build_object('ok', false, 'error', 'signed_out'); end if;
  select * into u from cust_app_users where id = s.user_id and active;
  if u.id is null then return json_build_object('ok', false, 'error', 'signed_out'); end if;
  insert into push_subs(endpoint, sub, app, driver_id, is_manager, ua, customer, prefs)
  values (p_sub->>'endpoint', p_sub, 'cust', u.id::text, false, left(p_ua, 200), s.customer_code,
          jsonb_build_object('in', coalesce((p_prefs->>'in')::boolean, true), 'out', coalesce((p_prefs->>'out')::boolean, true),
                             'tr', coalesce((p_prefs->>'tr')::boolean, true)))
  on conflict (endpoint) do update set sub = excluded.sub, app = excluded.app, driver_id = excluded.driver_id, is_manager = false,
    ua = excluded.ua, customer = excluded.customer, prefs = excluded.prefs, updated_at = now(), fails = 0;
  return json_build_object('ok', true);
end $$;

update cust_app_customers set v3 = jsonb_set(v3, '{features,transfers}', 'true') where code = 'CARGR';
select cron.schedule('cust-transfer-tick', '*/5 * * * *', 'select public.cust_tr_tick()');
