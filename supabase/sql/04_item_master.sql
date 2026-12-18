/* 04 - Customer item master (CFMoto "Master List - Fort Smith")
   - cust_item_master: per-customer item list (model group, where it can ship, model name, crate size / weight)
   - cust3_inventory: Category = item master model group when the item is on the list (else the v3 category rules);
     the `chassis` output carries Nissan chassis for Nissan, and for customers with an item master the item's Ships To
     ("Everywhere", "California", or "Not on item list")
   - cust3_dashboard: new 'item_master' array (every listed item, with units on hand) for the Items tab
   Applied 2026-12-04 (Supabase migration cust_item_master). */
create table if not exists public.cust_item_master (
  customer text not null,
  item_number text not null,
  model_group text not null default '',
  ship_to text not null default '',
  model_description text not null default '',
  length_in numeric, width_in numeric, height_in numeric, weight_lb numeric,
  sort_order int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (customer, item_number)
);
alter table public.cust_item_master enable row level security;
revoke all on public.cust_item_master from anon, authenticated;

delete from public.cust_item_master where customer = 'CFMOTO';
insert into public.cust_item_master (customer, item_number, model_group, ship_to, model_description, length_in, width_in, height_in, weight_lb, sort_order)
select v.c, v.i, v.g, v.s, v.d, v.l, v.w, v.h, v.wt, row_number() over () from (values
('CFMOTO','U27BZABBMUSEH','U10 XL Highland','Everywhere','UFORCE U10 XL PRO HIGHLAND EPS Nebula Black',147.75,64.813,76.633,2469.152),
('CFMOTO','U27BZABBMUSCH','U10 XL Highland','California','UFORCE U10 XL PRO HIGHLAND EPS Nebula Black',147.75,64.813,76.633,2469.152),
('CFMOTO','U27BZABETUSEH','U10 XL Highland','Everywhere','UFORCE U10 XL PRO HIGHLAND EPS Twilight Blue',147.75,64.813,76.633,2469.152),
('CFMOTO','U27BZABETUSCH','U10 XL Highland','California','UFORCE U10 XL PRO HIGHLAND EPS Twilight Blue',147.75,64.813,76.633,2469.152),
('CFMOTO','U27BZABGGUSEH','U10 XL Highland','Everywhere','UFORCE U10 XL PRO HIGHLAND EPS Forest Green',147.75,64.813,76.633,2469.152),
('CFMOTO','U27BZABGGUSCH','U10 XL Highland','California','UFORCE U10 XL PRO HIGHLAND EPS Forest Green',147.75,64.813,76.633,2469.152),
('CFMOTO','U27BZABK1USEH','U10 XL Highland','Everywhere','UFORCE U10 XL PRO HIGHLAND EPS TT Kanati',147.75,64.813,76.633,2469.152),
('CFMOTO','U27BZABK1USCH','U10 XL Highland','California','UFORCE U10 XL PRO HIGHLAND EPS TT Kanati',147.75,64.813,76.633,2469.152),
('CFMOTO','U27BWABBMUSEH','U10 Highland (2 door)','Everywhere','UFORCE U10 PRO HIGHLAND EPS Nebula Black',116.821,64.813,76.633,2094.37),
('CFMOTO','U27BWABBMUSCH','U10 Highland (2 door)','California','UFORCE U10 PRO HIGHLAND EPS Nebula Black',116.821,64.813,76.633,2094.37),
('CFMOTO','U27BWABETUSEH','U10 Highland (2 door)','Everywhere','UFORCE U10 PRO HIGHLAND EPS Twilight Blue',116.821,64.813,76.633,2094.37),
('CFMOTO','U27BWABETUSCH','U10 Highland (2 door)','California','UFORCE U10 PRO HIGHLAND EPS Twilight Blue',116.821,64.813,76.633,2094.37),
('CFMOTO','U27BWABGGUSEH','U10 Highland (2 door)','Everywhere','UFORCE U10 PRO HIGHLAND EPS Forest Green',116.821,64.813,76.633,2094.37),
('CFMOTO','U27BWABGGUSCH','U10 Highland (2 door)','California','UFORCE U10 PRO HIGHLAND EPS Forest Green',116.821,64.813,76.633,2094.37),
('CFMOTO','U27BWABK1USEH','U10 Highland (2 door)','Everywhere','UFORCE U10 PRO HIGHLAND EPS TT Kanati',116.821,64.813,76.633,2094.37),
('CFMOTO','U27BWABK1USCH','U10 Highland (2 door)','California','UFORCE U10 PRO HIGHLAND EPS TT Kanati',116.821,64.813,76.633,2094.37),
('CFMOTO','Z27CAAMBMUSE0','Z10 (2 door)','Everywhere','ZFORCE Z10 (64"143HP 2-seat) Nebula Black',129.232,65.207,68.95,1996.2653),
('CFMOTO','Z27CAAMBMUSC0','Z10 (2 door)','California','ZFORCE Z10 (64"143HP 2-seat) Nebula Black',129.232,65.207,68.95,1996.2653),
('CFMOTO','Z27CAAMENUSE0','Z10 (2 door)','Everywhere','ZFORCE Z10 (64"143HP 2-seat) Zephyr Blue',129.232,65.207,68.95,1996.2653),
('CFMOTO','Z27CAAMENUSC0','Z10 (2 door)','California','ZFORCE Z10 (64"143HP 2-seat) Zephyr Blue',129.232,65.207,68.95,1996.2653),
('CFMOTO','Z27CBAMBMUSE0','Z10 (4 door)','Everywhere','ZFORCE Z10-4 (64"143HP 4-seat) Nebula Black',159.57,65.207,68.95,2292.784),
('CFMOTO','Z27CBAMBMUSC0','Z10 (4 door)','California','ZFORCE Z10-4 (64"143HP 4-seat) Nebula Black',159.57,65.207,68.95,2292.784),
('CFMOTO','Z27CBAMENUSE0','Z10 (4 door)','Everywhere','ZFORCE Z10-4 (64"143HP 4-seat) Zephyr Blue',159.57,65.207,68.95,2292.784),
('CFMOTO','Z27CBAMENUSC0','Z10 (4 door)','California','ZFORCE Z10-4 (64"143HP 4-seat) Zephyr Blue',159.57,65.207,68.95,2292.784)) v(c, i, g, s, d, l, w, h, wt);

do $$
declare d text; n int;
begin
  -- cust3_inventory
  d := pg_get_functiondef('public.cust3_inventory(text)'::regprocedure);
  if position('cust_item_master' in d) = 0 then
    n := length(d);
    d := replace(d, $q$public.cust3_category((select v3->'category' from cu), d.item_number, d.vendor) category$q$,
                    $q$coalesce((select nullif(mm.model_group, '') from public.cust_item_master mm, cu where mm.customer = cu.code and mm.item_number = upper(trim(d.item_number))),
                     public.cust3_category((select v3->'category' from cu), d.item_number, d.vendor)) category$q$);
    if length(d) = n then raise exception 'cust3_inventory: category anchor not found'; end if;
    n := length(d);
    d := replace(d, $q$coalesce(chm.chassis, ''),$q$,
                    $q$coalesce(chm.chassis, (select coalesce(im.ship_to, 'Not on item list') from cu left join public.cust_item_master im on im.customer = cu.code and im.item_number = upper(trim(i.item_number))
                                        where exists (select 1 from public.cust_item_master x where x.customer = cu.code)), ''),$q$);
    if length(d) = n then raise exception 'cust3_inventory: chassis anchor not found'; end if;
    execute d;
  end if;
  -- cust3_dashboard
  d := pg_get_functiondef('public.cust3_dashboard(text)'::regprocedure);
  if position('item_master' in d) = 0 then
    n := length(d);
    d := replace(d, $q$    'today', (select$q$,
      $q$    'item_master', coalesce((select jsonb_agg(jsonb_build_object('item_number', im.item_number, 'model_group', im.model_group, 'ship_to', im.ship_to,
                    'model', im.model_description, 'length_in', im.length_in, 'width_in', im.width_in, 'height_in', im.height_in, 'weight_lb', im.weight_lb,
                    'on_hand', (select count(*) from r where upper(r.item_number) = im.item_number)) order by im.sort_order)
                  from public.cust_item_master im, cu where im.customer = cu.code), '[]'::jsonb),
    'today', (select$q$);
    if length(d) = n then raise exception 'cust3_dashboard: anchor not found'; end if;
    execute d;
  end if;
end $$;

-- Inventory tab: show Ships To after Color; Category (model group) in the detail view
update public.cust_app_customers
   set v3 = jsonb_set(v3, '{columns}', (
     select jsonb_agg(c order by o) from (
       select c, o::numeric o from jsonb_array_elements(v3->'columns') with ordinality e(c, o) where c->>'key' not in ('chassis', 'category')
       union all select '{"key":"chassis","label":"Ships To"}'::jsonb, (select o from jsonb_array_elements(v3->'columns') with ordinality e(c, o) where c->>'key' = 'unique2')::numeric + 0.5
       union all select '{"key":"category","label":"Model","detail":true}'::jsonb, 1000::numeric
     ) z))
 where code = 'CFMOTO';
