/* ================================================================
   CUSTOMER APP v3 backend (Nissan first; ArcBest / CFMoto next)
   Sits beside the v2 cust_app_* functions; Franklin / Trane untouched.
   - admin role (LWH rights + user management)
   - every WMS field a customer uses (Unique3-8, Dealer Code, bay area)
   - Nissan Chassis from nissan_part_map, Category from per-customer rules
   ================================================================ */

alter table public.cust_app_users drop constraint if exists cust_app_users_role_chk;
alter table public.cust_app_users add constraint cust_app_users_role_chk
  check (role = any (array['customer','lwh','admin']));

/* ---------- best Chassis per normalized item number (old sheet query's pick order) ---------- */
create or replace function public.nissan_chassis_map()
returns table(item_norm text, chassis text) language sql stable set search_path = public as $$
  select distinct on (v) v, chassis_number from (
      select pn_norm v, case when pnd_norm = pn_norm then 1 else 2 end pr, id, chassis_number
        from public.nissan_part_map where pn_norm <> ''
      union all
      select pnd_norm, 3, id, chassis_number
        from public.nissan_part_map where pnd_norm <> '' and pnd_norm <> pn_norm
  ) x
  order by v, pr, id
$$;

/* ---------- Category from features.category {default, rules:[{label, item_prefix[], vendor[]}]} ---------- */
create or replace function public.cust3_category(p_rules jsonb, p_item text, p_vendor text)
returns text language sql immutable as $$
  select coalesce(
    (select r->>'label'
       from jsonb_array_elements(coalesce(p_rules->'rules', '[]'::jsonb)) with ordinality e(r, ord)
      where exists (select 1 from jsonb_array_elements_text(coalesce(r->'item_prefix', '[]'::jsonb)) p
                     where upper(coalesce(p_item, '')) like upper(p) || '%')
         or exists (select 1 from jsonb_array_elements_text(coalesce(r->'vendor', '[]'::jsonb)) v
                     where upper(trim(coalesce(p_vendor, ''))) = upper(v))
      order by ord limit 1),
    p_rules->>'default', '')
$$;

/* ---------- inventory rows for one customer ---------- */
drop function if exists public.cust3_inventory(text);
create or replace function public.cust3_inventory(p_customer text)
returns table(location_code text, location text, location_sort integer, bay text, bay_area text,
              item_number text, item_description text, category text, chassis text,
              lwh_id bigint, customer_id text, inv_receipt bigint, bill_to_ref text,
              lot_number text, lot_additional text, vendor text, origin text,
              unique2 text, unique3 text, unique5 text, unique6 text, unique7 text, unique8 text,
              qty numeric, date_received date, age_days integer, synced_at timestamptz)
language sql stable set search_path = public as $$
  with cu as (select code, exclude_warehouses, v3 from public.cust_app_customers
               where code = upper(trim(p_customer)) and active),
  inv as (
    select c.* from public.current_inventory c, cu
     where upper(trim(c.customer)) = cu.code
       and coalesce(c.is_active_inventory, true)
       and coalesce(trim(c.warehouse), '') <> all (cu.exclude_warehouses)
  ),
  btr as (   -- bill-to ref per receipt, looked up once
    select distinct on (ld.pro_number) ld.pro_number, ld.bill_to_reference
      from public.load_details ld
     where coalesce(ld.bill_to_reference, '') <> ''
       and ld.pro_number in (select inventory_receipt::text from inv where coalesce(trim(bill_to_ref), '') = '')
     order by ld.pro_number
  ),
  cat as (   -- category worked out once per item/vendor pair, not per unit
    select d.item_number, d.vendor, public.cust3_category((select v3->'category' from cu), d.item_number, d.vendor) category
      from (select distinct item_number, vendor from inv) d
  ),
  chm as (select * from public.nissan_chassis_map()
           where (select v3->>'chassis_map' from cu) = 'nissan')
  select trim(i.warehouse),
         coalesce(l.name || ' (' || trim(i.warehouse) || ')', trim(i.warehouse)),
         coalesce(l.sort_order, 1000),
         coalesce(nullif(trim(i.bay_name), ''), 'Not Assigned'),
         coalesce(trim(i.bay_area), ''),
         trim(i.item_number), trim(i.item_description),
         coalesce(cat.category, ''),
         coalesce(chm.chassis, ''),
         i.pallet_id, coalesce(trim(i.customer_id), ''), i.inventory_receipt,
         coalesce(nullif(trim(i.bill_to_ref), ''), btr.bill_to_reference, ''),
         coalesce(trim(i.lot_number), ''), coalesce(trim(i.lot_additional), ''), coalesce(trim(i.vendor), ''),
         coalesce(case when (select v3->>'origin' from cu) = 'shipper' then nullif(trim(i.inbound_shipper), '') end, trim(i.vendor), ''),
         coalesce(trim(i.unique2), ''), coalesce(trim(i.unique3), ''), coalesce(trim(i.unique5), ''),
         coalesce(trim(i.unique6), ''), coalesce(trim(i.unique7), ''), coalesce(trim(i.unique8), ''),
         i.quantity, i.received_on::date, i.inventory_age_days, i.synced_at
    from inv i
    left join public.cust_app_locations l on l.code = trim(i.warehouse)
    left join btr on btr.pro_number = i.inventory_receipt::text
    left join cat on coalesce(cat.item_number, '') = coalesce(i.item_number, '') and coalesce(cat.vendor, '') = coalesce(i.vendor, '')
    left join chm on chm.item_norm = upper(regexp_replace(coalesce(trim(i.item_number), ''), '[-. ]', '', 'g'))
$$;

/* ---------- smart search (same modes as v2 plus every Nissan field) ---------- */
drop function if exists public.cust3_search(text, text, text, integer, integer);
create or replace function public.cust3_search(p_customer text, p_query text default '', p_location text default 'ALL',
                                               p_limit integer default 100, p_offset integer default 0)
returns json language plpgsql stable set search_path = public as $function$
declare
  v_q   text := upper(trim(coalesce(p_query, '')));
  v_loc text := upper(trim(coalesce(p_location, 'ALL')));
  v_tok text[];
  v_res json;
  c_fields constant text := '^(ITEM|BAY|AREA|ID|CTRL|CUST|RA|SN|RCV|REF|LOT|FCFS|COLOR|DEALER|DESC|SERIAL|VIN|CHASSIS|CAT|VENDOR|ORIGIN|MILES):.';
begin
  v_tok := array(select coalesce(m[1], '') || coalesce(m[2], m[3])
                 from regexp_matches(v_q, '([A-Z]+:)?"([^"]+)"|([^\s,;"]+)', 'g') m);

  /* Bulk ID mode: 2+ tokens, every one has a digit, no field prefix */
  if coalesce(array_length(v_tok, 1), 0) >= 2
     and not exists (select 1 from unnest(v_tok) t where t !~ '\d' or t ~ ':' or length(t) < 3 or t ~ '^AGE[<>]') then
    with _c3 as (select * from public.cust3_inventory(p_customer) r0
                  where v_loc = 'ALL' or upper(r0.location_code) = v_loc),
    hits as (
      select t.tok, r.*,
             case when r.lwh_id::text = t.tok then 'Control #'
                  when upper(r.customer_id) = t.tok then 'Customer ID'
                  when r.inv_receipt::text = t.tok then 'INV Receipt'
                  when upper(r.bill_to_ref) = t.tok then 'Bill-To Ref'
                  when upper(r.unique2) = t.tok or upper(r.unique8) = t.tok then 'Serial'
                  when upper(r.unique7) = t.tok then 'VIN'
                  when upper(r.item_number) = t.tok then 'Item'
                  else 'Bay' end matched_on
        from unnest(v_tok) t(tok)
        join _c3 r on r.lwh_id::text = t.tok or upper(r.customer_id) = t.tok or r.inv_receipt::text = t.tok
                   or upper(r.item_number) = t.tok or upper(r.bay) = t.tok
                   or (r.unique2 <> '' and upper(r.unique2) = t.tok) or (r.unique7 <> '' and upper(r.unique7) = t.tok)
                   or (r.unique8 <> '' and upper(r.unique8) = t.tok)
                   or (r.bill_to_ref <> '' and upper(r.bill_to_ref) = t.tok)
    ),
    f as (select distinct on (lwh_id) * from hits order by lwh_id),
    pg as (select * from f order by location_sort, location_code, bay, inv_receipt, lwh_id
           limit greatest(p_limit, 1) offset greatest(p_offset, 0))
    select json_build_object(
      'mode', 'bulk', 'total', (select count(*) from f), 'qty', (select coalesce(sum(qty), 0) from f),
      'items', (select count(distinct item_number) from f), 'bays', (select count(distinct bay) from f),
      'not_found', coalesce((select json_agg(t.tok order by t.ord) from unnest(v_tok) with ordinality t(tok, ord)
                             where not exists (select 1 from hits h where h.tok = t.tok)), '[]'::json),
      'rows', coalesce((select json_agg(row_to_json(z)) from (select location_code, location, bay, bay_area, item_number, item_description, category, chassis, lwh_id::text as lwh_id, customer_id, inv_receipt::text as inv_receipt, bill_to_ref, lot_number, lot_additional, vendor, origin, unique2, unique3, unique5, unique6, unique7, unique8, qty, date_received, age_days, matched_on from pg
                         order by pg.location_sort, pg.location_code, pg.bay, pg.inv_receipt, pg.lwh_id) z), '[]'::json))
    into v_res;
    return v_res;
  end if;

  /* Word / field-prefix mode */
  with _c3 as (select * from public.cust3_inventory(p_customer) r0
                where v_loc = 'ALL' or upper(r0.location_code) = v_loc),
  t as (
    select tok,
           case when tok ~ c_fields then split_part(tok, ':', 1)
                when tok ~ '^AGE[<>]\d+$' then 'AGE' else 'ANY' end fld,
           case when tok ~ c_fields then substr(tok, strpos(tok, ':') + 1) else tok end val
      from unnest(v_tok) tok
  ),
  t2 as (
    select fld, val,
           '%' || replace(replace(replace(val, '%', '\%'), '_', '\_'), '*', '%') || '%' pat,
           replace(replace(replace(val, '%', '\%'), '_', '\_'), '*', '%') xpat
      from t
  ),
  m as (
    select r.*,
      upper(concat_ws(' ', r.item_number, r.item_description, r.lwh_id::text, r.customer_id, r.inv_receipt::text,
                      r.bill_to_ref, r.lot_number, r.lot_additional, r.bay, r.bay_area, r.vendor, r.origin, r.category, r.chassis,
                      r.unique2, r.unique3, r.unique5, r.unique6, r.unique7, r.unique8)) hay
      from _c3 r
  ),
  f as (
    select m.*,
      case when v_q = '' then ''
           when exists (select 1 from t2 where t2.fld = 'ANY' and upper(m.item_number) like t2.pat) then 'Item'
           when exists (select 1 from t2 where t2.fld = 'ANY' and m.lwh_id::text like t2.pat) then 'Control #'
           when exists (select 1 from t2 where t2.fld = 'ANY' and upper(m.customer_id) like t2.pat) then 'Customer ID'
           when exists (select 1 from t2 where t2.fld = 'ANY' and m.inv_receipt::text like t2.pat) then 'INV Receipt'
           when exists (select 1 from t2 where t2.fld = 'ANY' and upper(m.bay) like t2.pat) then 'Bay'
           when exists (select 1 from t2 where t2.fld = 'ANY' and (upper(m.unique2) like t2.pat or upper(m.unique8) like t2.pat)) then 'Serial'
           when exists (select 1 from t2 where t2.fld = 'ANY' and upper(m.unique7) like t2.pat) then 'VIN'
           when exists (select 1 from t2 where t2.fld = 'ANY' and upper(m.chassis) like t2.pat) then 'Chassis'
           when exists (select 1 from t2 where t2.fld = 'ANY' and upper(m.lot_additional) like t2.pat) then 'Dealer Code'
           when exists (select 1 from t2 where t2.fld = 'ANY' and upper(m.vendor) like t2.pat) then 'Vendor'
           when exists (select 1 from t2 where t2.fld = 'ANY' and upper(m.bill_to_ref) like t2.pat) then 'Bill-To Ref'
           when exists (select 1 from t2 where t2.fld = 'ANY') then 'Other field'
           else (select string_agg(distinct fld, ', ') from t2) end matched_on,
      case when exists (select 1 from t2 where upper(m.item_number) = t2.val or m.lwh_id::text = t2.val
                        or upper(m.customer_id) = t2.val or upper(m.bay) = t2.val
                        or upper(m.unique2) = t2.val or upper(m.unique7) = t2.val) then 0 else 1 end rnk
      from m
     where not exists (
       select 1 from t2 where not (
         case t2.fld
           when 'ANY'     then m.hay like t2.pat
           when 'ITEM'    then upper(m.item_number) like t2.pat
           when 'BAY'     then upper(m.bay) like (case when t2.val like '%*%' then t2.xpat else t2.pat end)
           when 'AREA'    then upper(m.bay_area) like t2.pat
           when 'ID'      then m.lwh_id::text like t2.pat
           when 'CTRL'    then m.lwh_id::text like t2.pat
           when 'CUST'    then upper(m.customer_id) like t2.pat
           when 'RA'      then upper(m.customer_id) like t2.pat
           when 'SN'      then upper(m.customer_id) like t2.pat
           when 'RCV'     then coalesce(m.inv_receipt::text, '') like t2.pat
           when 'REF'     then upper(m.bill_to_ref) like t2.pat
           when 'LOT'     then upper(m.lot_number) like t2.pat
           when 'FCFS'    then upper(m.lot_number) like t2.pat
           when 'COLOR'   then upper(m.unique2) like t2.pat
           when 'DEALER'  then upper(m.lot_additional) like t2.pat
           when 'DESC'    then upper(coalesce(m.item_description, '')) like t2.pat
           when 'SERIAL'  then upper(m.unique2) like t2.pat or upper(m.unique8) like t2.pat
           when 'VIN'     then upper(m.unique7) like t2.pat
           when 'CHASSIS' then upper(m.chassis) like t2.pat
           when 'CAT'     then upper(m.category) like t2.pat
           when 'VENDOR'  then upper(m.vendor) like t2.pat
           when 'ORIGIN'  then upper(m.origin) like t2.pat
           when 'MILES'   then upper(m.unique3) like t2.pat
           when 'AGE'     then case when t2.val like 'AGE>%' then coalesce(m.age_days, 0) > substr(t2.val, 5)::int
                                    else coalesce(m.age_days, 0) < substr(t2.val, 5)::int end
         end))
  ),
  pg as (select * from f order by rnk, location_sort, location_code, bay, inv_receipt, lwh_id
         limit greatest(p_limit, 1) offset greatest(p_offset, 0))
  select json_build_object(
    'mode', case when v_q = '' then 'all' else 'words' end,
    'total', (select count(*) from f), 'qty', (select coalesce(sum(qty), 0) from f),
    'items', (select count(distinct item_number) from f), 'bays', (select count(distinct bay) from f),
    'not_found', '[]'::json,
    'rows', coalesce((select json_agg(row_to_json(z)) from (select location_code, location, bay, bay_area, item_number, item_description, category, chassis, lwh_id::text as lwh_id, customer_id, inv_receipt::text as inv_receipt, bill_to_ref, lot_number, lot_additional, vendor, origin, unique2, unique3, unique5, unique6, unique7, unique8, qty, date_received, age_days, matched_on from pg
                       order by pg.rnk, pg.location_sort, pg.location_code, pg.bay, pg.inv_receipt, pg.lwh_id) z), '[]'::json))
  into v_res;
  return v_res;
end $function$;

/* ---------- dashboard: v2 shape + categories, origins, areas, today ---------- */
create or replace function public.cust3_dashboard(p_customer text)
returns jsonb language sql stable set search_path = public as $$
  with r as (select * from public.cust3_inventory(p_customer)),
  cu as (select code, display_name, coalesce(v3->'columns', columns) columns, features || coalesce(v3->'features', '{}'::jsonb) features, v3 from public.cust_app_customers where code = upper(trim(p_customer)) and active),
  loc as (select location_code, location, min(location_sort) so, count(*) pallets, coalesce(sum(qty), 0) qty,
                 count(distinct item_number) items, count(distinct bay) bays from r group by 1, 2),
  it as (select item_number, max(item_description) description, max(category) category, max(chassis) chassis,
                count(*) pallets, coalesce(sum(qty), 0) qty, count(distinct bay) bays,
                min(date_received) oldest, max(age_days) max_age from r group by item_number),
  bay as (select location_code, bay, count(*) pallets, coalesce(sum(qty), 0) qty, count(distinct item_number) items from r group by 1, 2),
  ag as (select case when age_days is null or age_days <= 30 then 1 when age_days <= 90 then 2 when age_days <= 180 then 3
                     when age_days <= 365 then 4 else 5 end b, count(*) pallets, coalesce(sum(qty), 0) qty from r group by 1),
  tx as (select th.transaction_date d, th.transaction_type t, count(*) pallets, coalesce(sum(th.quantity), 0) qty
           from public.transaction_history th, cu
          where upper(trim(th.customer)) = cu.code
            and th.transaction_date >= (now() at time zone 'America/Chicago')::date - 13
          group by 1, 2)
  select jsonb_build_object(
    'customer', (select jsonb_build_object('code', code, 'name', display_name, 'columns', columns, 'features', features, 'tag', v3->'tag', 'terms', v3->'terms') from cu),
    'as_of', (select max(synced_at) from r),
    'total_pallets', (select count(*) from r), 'total_qty', (select coalesce(sum(qty), 0) from r),
    'total_items', (select count(distinct item_number) from r), 'total_bays', (select count(*) from bay),
    'has_customer_ids', exists (select 1 from r where customer_id <> ''),
    'locations', coalesce((select jsonb_agg(jsonb_build_object('code', location_code, 'label', location, 'pallets', pallets,
                    'qty', qty, 'items', items, 'bays', bays) order by so, location_code) from loc), '[]'::jsonb),
    'aging', (select jsonb_agg(jsonb_build_object('bucket', x.label, 'pallets', coalesce(ag.pallets, 0), 'qty', coalesce(ag.qty, 0)) order by x.b)
                from (values (1, '0-30 days'), (2, '31-90 days'), (3, '91-180 days'), (4, '181-365 days'), (5, 'Over 1 year')) x(b, label)
                left join ag on ag.b = x.b),
    'items', coalesce((select jsonb_agg(jsonb_build_object('item_number', item_number, 'description', description, 'category', category,
                    'chassis', chassis, 'pallets', pallets, 'qty', qty, 'bays', bays, 'oldest', oldest, 'max_age', max_age)
                    order by pallets desc, item_number) from it), '[]'::jsonb),
    'bays', coalesce((select jsonb_agg(jsonb_build_object('location_code', location_code, 'bay', bay, 'pallets', pallets,
                    'qty', qty, 'items', items) order by location_code, bay) from bay), '[]'::jsonb),
    'activity', coalesce((select jsonb_agg(jsonb_build_object('date', d, 'direction', t, 'pallets', pallets, 'qty', qty) order by d desc, t) from tx), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(x order by x.pallets desc) from (
                    select coalesce(nullif(category, ''), 'Other') label, count(*) pallets from r group by 1) x), '[]'::jsonb),
    'origins', coalesce((select jsonb_agg(x order by x.pallets desc) from (
                    select coalesce(nullif(origin, ''), 'Not recorded') label, count(*) pallets from r group by 1 order by 2 desc limit 12) x), '[]'::jsonb),
    'areas', coalesce((select jsonb_agg(x order by x.pallets desc) from (
                    select coalesce(nullif(bay_area, ''), 'Not recorded') label, count(*) pallets from r group by 1) x), '[]'::jsonb),
    'today', (select jsonb_build_object('in', coalesce(sum(pallets) filter (where t = 'Inbound'), 0),
                                        'out', coalesce(sum(pallets) filter (where t = 'Outbound'), 0))
                from tx where d = (select max(d) from tx))
  )
$$;

/* ---------- type-ahead ---------- */
create or replace function public.cust3_suggest(p_customer text, p_text text)
returns jsonb language sql stable set search_path = public as $$
  with r as (select item_number, item_description, bay from public.cust3_inventory(p_customer)),
  q as (select upper(trim(coalesce(p_text, ''))) v)
  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(x) from (
        select item_number, max(item_description) description, count(*) pallets from r, q
         where q.v <> '' and (upper(item_number) like q.v || '%' or upper(item_description) like '%' || q.v || '%')
         group by item_number, q.v order by (upper(item_number) like q.v || '%') desc, count(*) desc limit 8) x), '[]'::jsonb),
    'bays', coalesce((select jsonb_agg(x) from (
        select bay, count(*) pallets from r, q where q.v <> '' and upper(bay) like q.v || '%' group by bay order by bay limit 8) x), '[]'::jsonb))
$$;

/* Only the edge function (service role) calls these */
revoke all on function public.nissan_chassis_map() from public, anon, authenticated;
revoke all on function public.cust3_category(jsonb, text, text) from public, anon, authenticated;
revoke all on function public.cust3_inventory(text) from public, anon, authenticated;
revoke all on function public.cust3_search(text, text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.cust3_dashboard(text) from public, anon, authenticated;
revoke all on function public.cust3_suggest(text, text) from public, anon, authenticated;
grant execute on function public.nissan_chassis_map(), public.cust3_category(jsonb, text, text), public.cust3_inventory(text),
  public.cust3_search(text, text, text, integer, integer), public.cust3_dashboard(text), public.cust3_suggest(text, text) to service_role;
