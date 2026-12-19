/* The only file that changes per customer app.
   Labels, the 4x6 tag layout and which tabs show live in Supabase (cust_app_customers.v3 for CARGR). See README. */
window.APP_CONFIG = {
  customer: "CARGR",                         // WMS customer code (must exist in cust_app_customers)
  title: "Carswell-OEI Inventory",           // header + browser tab
  shortTitle: "Carswell Inventory",          // home-screen icon label
  account: "Carswell-OEI",                   // shown under the title
  fileBase: "Carswell-OEI",                  // Excel / PDF file names start with this
  api: "https://tjivcqxnkftujceumdtx.supabase.co/functions/v1/customer-app-v3",
  syncLateMin: 30,                           // "sync is late" after this many minutes (inventory syncs every 15)
  weather: { lat: 35.3859, lon: -94.3985, place: "Fort Smith" },
  hints: {
    find: "Serial Number, item #, model, lot, Bill-To Ref, Control #, bay...",
    tips: 'Paste a list of Serial Numbers or item #s to look them all up at once. Try <code>item:</code>, <code>lot:</code>, <code>ref:</code> or <code>bay:A0*</code>.',
    filters: '<strong>Field filters:</strong> <code>sn:</code> (Serial Number) <code>item:</code> <code>desc:</code> <code>lot:</code> <code>ref:</code> (Bill-To Ref) <code>bay:</code> <code>ctrl:</code> (Control #) <code>rcv:</code> (INV receipt)'
  }
};
