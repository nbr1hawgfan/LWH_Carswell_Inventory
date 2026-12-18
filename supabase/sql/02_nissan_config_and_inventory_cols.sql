/* Applied 2026-11-28 alongside 01_cust3_backend.sql (see Supabase migration history):
   - inventory_add_lot_additional_bay_area : current_inventory(+_staging).lot_additional, bay_area; refresh_current_inventory() copies them
   - nissan_part_map                       : nissan_part_map table, nissan_part_map_replace(), nissan_chassis_for()
   - cust3_separate_v3_config              : cust_app_customers.v3 jsonb (v3 labels / tag / category; v2 'columns' left alone)
   - cust3_inventory_fast_category, cust3_search_json_output : the versions in 01_cust3_backend.sql
   Nissan v3 config: select v3 from cust_app_customers where code = 'NISSAN';  */
