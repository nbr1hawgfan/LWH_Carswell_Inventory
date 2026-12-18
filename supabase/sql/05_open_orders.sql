/* 05 - Open orders + allocation (ArcBest "Orders Submitted Rolling - FS" sheet)
   The WMS has no allocation: a unit is on hand, or scanned to a load and gone. ArcBest sends a growing
   Excel list of open dealer orders (Arcbest Ref 801xxxxxx, Load ID LDxxxxxxx, OrderNo, dealer, Product Short Code, Qty).
   LWH uploads it in the app; the app nets it against inventory:

     Available = On hand - Allocated
     Allocated = ordered qty still open, per Arcbest Ref + item

   An order stops counting as allocated when it ships against its ref in the WMS:
     - outbound units whose Bill-To Ref is the Arcbest Ref (801326991, 801326991-1, -2 ...) or the Load ID (LD9278183)
       come off that ref + item (transaction_history fast sync, plus cust_unit_events for older ones), and
     - once the outbound load for that ref is Completed (load_details), the whole order is closed, even if an item
       number was keyed differently on the load.
   Units scanned to a load leave current_inventory at the same time their outbound transaction appears, so a
   pre-staged load is never counted twice.

   - cust_order_uploads: one row per upload (who, when, file, counts)
   - cust_open_orders: one row per Arcbest Ref + OrderNo + item (latest file wins)
   - cust3_orders_upload(customer, user, file, mode, rows): replace (default, the file is the full rolling list) or add
   - cust3_orders(customer): lines with shipped / open qty and status, availability by item, uploads
   Tables + functions applied 2026-12-05 (Supabase migration cust_open_orders). */

create table if not exists public.cust_order_uploads (
  id bigint generated always as identity primary key,
  customer text not null,
  file_name text not null default '',
  mode text not null default 'replace',
  uploaded_by text not null default '',
  uploaded_at timestamptz not null default now(),
  lines int not null default 0,
  units numeric not null default 0,
  added int not null default 0,
  changed int not null default 0,
  removed int not null default 0
);
create index if not exists cust_order_uploads_cust on public.cust_order_uploads (customer, uploaded_at desc);

create table if not exists public.cust_open_orders (
  customer text not null,
  arcbest_ref text not null,
  order_no text not null default '',
  item_number text not null,
  load_id text not null default '',
  qty numeric not null default 0,
  dealer text not null default '',
  address text not null default '',
  city text not null default '',
  state text not null default '',
  zip text not null default '',
  phone text not null default '',
  email text not null default '',
  comments text not null default '',
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  upload_id bigint references public.cust_order_uploads(id) on delete set null,
  primary key (customer, arcbest_ref, order_no, item_number)
);
create index if not exists cust_open_orders_load on public.cust_open_orders (customer, load_id);

alter table public.cust_order_uploads enable row level security;
alter table public.cust_open_orders enable row level security;
revoke all on public.cust_order_uploads, public.cust_open_orders from anon, authenticated;

/* "801326991-1" -> "801326991", " ld9278183 " -> "LD9278183" */
create or replace function public.cust3_ref_norm(p text) returns text
language sql immutable as $$ select nullif(regexp_replace(upper(trim(coalesce(p, ''))), '-\d{1,3}$', ''), '') $$;

create or replace function public.cust3_orders_upload(p_customer text, p_user text, p_file text, p_mode text, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id bigint; v_mode text := case when p_mode = 'add' then 'add' else 'replace' end;
  v_added int; v_changed int; v_removed int := 0; v_lines int; v_units numeric;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'The file has no order lines.'; end if;
  if jsonb_array_length(p_rows) > 20000 then raise exception 'That file has too many lines (over 20,000).'; end if;

  create temp table _in on commit drop as
  select upper(trim(r->>'arcbest_ref')) arcbest_ref, upper(trim(coalesce(r->>'order_no', ''))) order_no,
         upper(trim(r->>'item_number')) item_number, upper(trim(coalesce(r->>'load_id', ''))) load_id,
         sum(coalesce(nullif(r->>'qty', '')::numeric, 0)) qty,
         max(left(trim(coalesce(r->>'dealer', '')), 120)) dealer, max(left(trim(coalesce(r->>'address', '')), 160)) address,
         max(left(trim(coalesce(r->>'city', '')), 80)) city, max(left(upper(trim(coalesce(r->>'state', ''))), 20)) state,
         max(left(trim(coalesce(r->>'zip', '')), 20)) zip, max(left(trim(coalesce(r->>'phone', '')), 40)) phone,
         max(left(trim(coalesce(r->>'email', '')), 120)) email, max(left(trim(coalesce(r->>'comments', '')), 600)) comments
    from jsonb_array_elements(p_rows) r
   where nullif(trim(r->>'arcbest_ref'), '') is not null and nullif(trim(r->>'item_number'), '') is not null
   group by 1, 2, 3, 4;
  -- a ref + order + item listed under two Load IDs keeps the last one
  delete from _in a using _in b where a.arcbest_ref = b.arcbest_ref and a.order_no = b.order_no and a.item_number = b.item_number and a.load_id < b.load_id;

  select count(*), coalesce(sum(qty), 0) into v_lines, v_units from _in;
  if v_lines = 0 then raise exception 'No lines had an Arcbest Ref and a Product Short Code.'; end if;

  insert into cust_order_uploads (customer, file_name, mode, uploaded_by, lines, units)
  values (p_customer, left(coalesce(p_file, ''), 200), v_mode, left(coalesce(p_user, ''), 60), v_lines, v_units) returning id into v_id;

  select count(*) filter (where o.customer is null),
         count(*) filter (where o.customer is not null and (o.qty, o.load_id, o.dealer) is distinct from (i.qty, i.load_id, i.dealer))
    into v_added, v_changed
    from _in i left join cust_open_orders o on o.customer = p_customer and o.arcbest_ref = i.arcbest_ref and o.order_no = i.order_no and o.item_number = i.item_number;

  if v_mode = 'replace' then
    delete from cust_open_orders o where o.customer = p_customer
       and not exists (select 1 from _in i where i.arcbest_ref = o.arcbest_ref and i.order_no = o.order_no and i.item_number = o.item_number);
    get diagnostics v_removed = row_count;
  end if;

  insert into cust_open_orders as o (customer, arcbest_ref, order_no, item_number, load_id, qty, dealer, address, city, state, zip, phone, email, comments, upload_id)
  select p_customer, arcbest_ref, order_no, item_number, load_id, qty, dealer, address, city, state, zip, phone, email, comments, v_id from _in
  on conflict (customer, arcbest_ref, order_no, item_number) do update set
    load_id = excluded.load_id, qty = excluded.qty, dealer = excluded.dealer, address = excluded.address, city = excluded.city,
    state = excluded.state, zip = excluded.zip, phone = excluded.phone, email = excluded.email, comments = excluded.comments,
    last_seen = now(), upload_id = excluded.upload_id;

  update cust_order_uploads set added = v_added, changed = v_changed, removed = v_removed where id = v_id;
  return jsonb_build_object('id', v_id, 'lines', v_lines, 'units', v_units, 'added', v_added, 'changed', v_changed, 'removed', v_removed, 'mode', v_mode);
end $$;

create or replace function public.cust3_orders(p_customer text)
returns jsonb language sql stable security definer set search_path = public as $$
with o as (
  select * from cust_open_orders where customer = p_customer
),
refs as (   -- every ref an order can ship under: its Arcbest Ref and its Load ID
  select distinct arcbest_ref r from o union select distinct load_id from o where load_id <> ''
),
outb as (   -- outbound units, one row per Control # (fast-synced transactions first, then the kept history)
  select distinct on (lwh_id) lwh_id, ref, item_number, qty, d from (
    select t.lwh_id, cust3_ref_norm(t.bill_to_ref) ref, upper(trim(t.item_number)) item_number, t.quantity qty, t.transaction_date::date d, 1 src
      from transaction_history t where t.customer = p_customer and t.transaction_type = 'Outbound' and cust3_ref_norm(t.bill_to_ref) in (select r from refs)
    union all
    select e.lwh_id, cust3_ref_norm(e.bill_to_ref), upper(trim(e.item_number)), e.qty, e.event_date, 2
      from cust_unit_events e where e.customer = p_customer and e.event_type = 'Outbound' and cust3_ref_norm(e.bill_to_ref) in (select r from refs)
  ) x order by lwh_id, src
),
done as (   -- outbound loads the WMS shows as Completed
  select distinct cust3_ref_norm(bill_to_reference) ref
    from load_details where customer = p_customer and direction = 'Outbound' and load_status = 'Completed'
     and cust3_ref_norm(bill_to_reference) in (select r from refs)
),
ri as (     -- ordered vs shipped per Arcbest Ref + item
  select o.arcbest_ref, o.item_number, sum(o.qty) ordered,
         coalesce((select sum(b.qty) from outb b where b.item_number = o.item_number
                    and b.ref in (select o.arcbest_ref union select x.load_id from o x where x.arcbest_ref = o.arcbest_ref and x.load_id <> '')), 0) shipped,
         (select max(b.d) from outb b where b.ref in (select o.arcbest_ref union select x.load_id from o x where x.arcbest_ref = o.arcbest_ref and x.load_id <> '')) ship_date,
         exists (select 1 from done dd where dd.ref = o.arcbest_ref or dd.ref in (select x.load_id from o x where x.arcbest_ref = o.arcbest_ref and x.load_id <> '')) completed
    from o group by o.arcbest_ref, o.item_number
),
lines as (  -- shipped qty handed out to the order lines of each ref + item in OrderNo order
  select o.*, ri.completed, ri.ship_date,
         least(o.qty, greatest(0, ri.shipped - coalesce(sum(o.qty) over (partition by o.arcbest_ref, o.item_number order by o.order_no rows between unbounded preceding and 1 preceding), 0))) shipped
    from o join ri using (arcbest_ref, item_number)
),
l2 as (
  select l.*, case when l.completed then 0 else l.qty - l.shipped end open_qty,
         case when l.completed then 'Shipped' when l.shipped >= l.qty then 'Loaded' when l.shipped > 0 then 'Loading' else 'Open' end status,
         im.model_description, im.ship_to, im.model_group
    from lines l left join cust_item_master im on im.customer = p_customer and im.item_number = l.item_number
),
inv as (
  select upper(trim(item_number)) item_number, sum(quantity) on_hand, max(nullif(unique2, '')) color
    from current_inventory where customer = p_customer and is_active_inventory group by 1
),
alloc as (select item_number, sum(open_qty) allocated, count(distinct arcbest_ref) filter (where open_qty > 0) loads from l2 group by 1),
items as (
  select coalesce(im.item_number, i.item_number, a.item_number) item_number,
         im.model_description, im.model_group, coalesce(im.ship_to, 'Not on item list') ship_to, im.sort_order,
         coalesce(i.on_hand, 0) on_hand, coalesce(a.allocated, 0) allocated, coalesce(a.loads, 0) loads, i.color
    from (select * from cust_item_master where customer = p_customer) im
    full join inv i on i.item_number = im.item_number
    full join alloc a on a.item_number = coalesce(im.item_number, i.item_number)
)
select jsonb_build_object(
  'as_of', (select max(t) from (select inv_synced_at t from cust_fast_sync where customer = p_customer
                                union all select txn_synced_at from cust_fast_sync where customer = p_customer) z),
  'uploads', coalesce((select jsonb_agg(u order by u.uploaded_at desc) from (
      select id, file_name, mode, uploaded_by, uploaded_at, lines, units, added, changed, removed
        from cust_order_uploads where customer = p_customer order by uploaded_at desc limit 15) u), '[]'::jsonb),
  'lines', coalesce((select jsonb_agg(jsonb_build_object(
      'arcbest_ref', arcbest_ref, 'load_id', load_id, 'order_no', order_no, 'item_number', item_number,
      'model', model_description, 'ship_to', coalesce(ship_to, 'Not on item list'), 'qty', qty, 'shipped', case when completed then qty else shipped end,
      'open_qty', open_qty, 'status', status, 'ship_date', ship_date, 'dealer', dealer, 'address', address, 'city', city, 'state', state,
      'zip', zip, 'phone', phone, 'email', email, 'comments', comments, 'first_seen', first_seen, 'last_seen', last_seen)
      order by (status = 'Shipped'), arcbest_ref, order_no, item_number) from l2), '[]'::jsonb),
  'items', coalesce((select jsonb_agg(jsonb_build_object(
      'item_number', item_number, 'model', model_description, 'model_group', model_group, 'ship_to', ship_to, 'color', color,
      'on_hand', on_hand, 'allocated', allocated, 'available', on_hand - allocated, 'loads', loads)
      order by sort_order nulls last, item_number) from items where on_hand <> 0 or allocated <> 0 or sort_order is not null), '[]'::jsonb)
) $$;

revoke all on function public.cust3_orders_upload(text, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.cust3_orders(text) from public, anon, authenticated;
revoke all on function public.cust3_ref_norm(text) from anon, authenticated;

-- Turn the Open Orders tab on (after customer-app-v3 with the orders actions is deployed):
-- update public.cust_app_customers set v3 = jsonb_set(v3, '{features,open_orders}', 'true'::jsonb) where code = 'CFMOTO';
