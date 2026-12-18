/* Applied 2026-11-28 (see Supabase migration history):
   - inventory_add_bill_to_ref_inbound_shipper : current_inventory.bill_to_ref, inbound_shipper (current_inventory.sql 2.4)
   - cust3_origin_billtoref_sn_color : origin (v3.origin = shipper), Bill-To Ref from the unit, sn: and color: filters
   - cust_unit_events_history : cust_unit_events (kept forever), upsert/mark functions, cust3_unit_history()
   - cfmoto_customer_v3 : CFMOTO customer row + v3 config, WHSE30 = 8501 State Hwy 45
   CFMoto config: select v3 from cust_app_customers where code = 'CFMOTO';  */

/* Applied 2026-11-30 — cfmoto_color_from_unique2:
   CFMoto color lives in the WMS Unique2 field; lot_number is the lot/arrival date.
   - cust3_search: color: filter now matches unique2 (was lot_number).
   - CFMOTO v3 config: column "Color" = unique2, "Lot Date" = lot_number (detail only);
     tag fields = item_number, item_description, unique2, date_received, bill_to_ref, bay. */

/* Applied 2026-11-30 — cust3_dashboard_inbound_from_inventory:
   Inbound per day (In today + 14-day chart) = greater of transaction_history inbound and units on hand
   received that day, so it matches Units on hand when the transactions feed lags. "Today" is now the
   Chicago calendar date (was the latest day in the transactions feed). */
