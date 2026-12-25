/*===========================================================
  Carswell-OEI (CARGR) - Daily Inventory & Transactions Email
                        + Transfer request and shipped-load emails
  Logistics Warehouse, Inc.

  Every morning: HTML summary in the email body + an Excel file
  (Summary, On Hand, Received, Shipped) attached.
  Data: Supabase cust_email_report('CARGR', key, date).

  SETUP (once):
    1. Paste this file into a new Apps Script project
       (Project Settings: time zone America/Chicago).
    2. Fill in RECIPIENTS below (leave blank to send only to you while testing).
    3. Run setup()  -> stores the key, creates the daily trigger.
    4. Run sendTestToMe() to see a report right away.
  After setup() has run once, SETUP_KEY can be blanked out.

  TRANSFER EMAILS (every 5 minutes, from the app's transfer requests and outbound loads):
    Fill in TRANSFER_TO_CARSWELL and TRANSFER_TO_LWH below, then run setup() again
    (it adds the 5-minute trigger). Run transferMail() by hand to send what's waiting now.
    - LWH list: new / changed requests with a "Confirm or pick another date" button (no PIN needed)
    - Carswell list: received, confirmed, new date asked, cancelled, shipped
    - Both: every outbound load as it syncs (items, serials, carrier / trailer / seal)
===========================================================*/

const SETUP_KEY   = '';          // report key (in the zip copy only; never commit it)
const RECIPIENTS  = '';          // 'a@carswell.com, b@carswell.com' - blank = just you
const CC          = '';          // e.g. LWH managers who want a copy
const TRANSFER_TO_CARSWELL = '';  // who at Carswell gets transfer + shipped emails - blank = just you
const TRANSFER_TO_LWH      = '';  // LWH Transportation / managers (they get the Confirm button) - blank = just you
const SEND_HOUR   = 6;           // 6 AM Central
const WEEKDAYS_ONLY = true;      // Mon-Fri; Monday's email covers Fri, Sat and Sun

const CUSTOMER    = 'CARGR';
const CUST_NAME   = 'Carswell-OEI';
const APP_URL     = 'https://carswell.logisticswarehouse.net';
const SUPA_URL    = 'https://tjivcqxnkftujceumdtx.supabase.co';
const SUPA_KEY    = 'sb_publishable_PYlWSW6-Gi-QZl91IXUq0Q_W5mO3sDT';   // public key; the report key is what protects the data
const TZ          = 'America/Chicago';
const RED = '#0054A5', BLACK = '#0B2B57', STRIPE = '#FF949D';   // Carswell blue, navy, stripe

/* ---------------- setup ---------------- */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (SETUP_KEY) props.setProperty('CARGR_KEY', SETUP_KEY);
  if (!props.getProperty('CARGR_KEY')) throw new Error('Put the report key in SETUP_KEY first, then run setup() again.');
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'dailyReport')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyReport').timeBased().everyDays(1).atHour(SEND_HOUR).inTimezone(TZ).create();
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'transferMail')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('transferMail').timeBased().everyMinutes(5).create();
  Logger.log('Ready. Daily email at ' + SEND_HOUR + ':00 ' + TZ + (WEEKDAYS_ONLY ? ' (Mon-Fri).' : '.') +
    ' Transfer / shipped emails every 5 minutes.');
}

/* ---------------- entry points ---------------- */
/** Trigger: yesterday's moves (Monday: Fri-Sun) + inventory as of now. */
function dailyReport() {
  const today = new Date();
  const dow = Number(Utilities.formatDate(today, TZ, 'u'));   // 1 = Mon ... 7 = Sun
  if (WEEKDAYS_ONLY && dow >= 6) return;
  const back = (WEEKDAYS_ONLY && dow === 1) ? 3 : 1;
  const dates = [];
  for (let i = back; i >= 1; i--) dates.push(shiftDate_(today, -i));
  sendReport_(dates, recipients_(), CC);
}

/** Run by hand: report to yourself only. */
function sendTestToMe() {
  sendReport_([shiftDate_(new Date(), -1)], Session.getEffectiveUser().getEmail(), '');
}

/** Run by hand for a past day, e.g. resendForDate('2026-12-18'). */
function resendForDate(ymd) {
  sendReport_([ymd || shiftDate_(new Date(), -1)], recipients_(), CC);
}

/* ---------------- report ---------------- */
function sendReport_(dates, to, cc) {
  const key = PropertiesService.getScriptProperties().getProperty('CARGR_KEY');
  if (!key) throw new Error('Run setup() first.');

  let inv = null, inbound = [], outbound = [];
  dates.forEach(d => {
    const r = fetchReport_(key, d);
    if (!inv) inv = r;
    inbound = inbound.concat((r.inbound || []).map(x => Object.assign({ date: d }, x)));
    outbound = outbound.concat((r.outbound || []).map(x => Object.assign({ date: d }, x)));
  });
  const onHand = inv.inventory || [];

  const period = dates.length === 1 ? fmtDay_(dates[0]) : fmtDay_(dates[0]) + ' - ' + fmtDay_(dates[dates.length - 1]);
  const stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const subject = CUST_NAME + ' Daily Inventory Report - ' + Utilities.formatDate(new Date(), TZ, 'EEE, MMM d, yyyy');

  const xlsx = buildExcel_(onHand, inbound, outbound, period, inv)
    .setName(CUST_NAME + ' Inventory Report ' + stamp + '.xlsx');
  const html = buildHtml_(onHand, inbound, outbound, period, inv);

  MailApp.sendEmail({
    to: to, cc: cc || undefined, subject: subject, htmlBody: html,
    name: 'Logistics Warehouse, Inc.', attachments: [xlsx]
  });
}

function fetchReport_(key, ymd) {
  const res = UrlFetchApp.fetch(SUPA_URL + '/rest/v1/rpc/cust_email_report', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY },
    payload: JSON.stringify({ p_customer: CUSTOMER, p_key: key, p_date: ymd })
  });
  if (res.getResponseCode() !== 200) throw new Error('Report fetch failed (' + res.getResponseCode() + '): ' + res.getContentText().slice(0, 300));
  return JSON.parse(res.getContentText());
}

/* ---------------- totals ---------------- */
function byItem_(rows) {
  const m = {};
  rows.forEach(r => {
    const k = r.item_number || '(no item #)';
    if (!m[k]) m[k] = { item: k, desc: r.item_description || '', vendor: vName_(r.vendor), pallets: 0, qty: 0 };
    m[k].pallets += 1; m[k].qty += Number(r.qty) || 0;
  });
  return Object.keys(m).sort().map(k => m[k]);
}
// on hand / received / shipped per vendor (brand)
function byVendor_(onHand, inbound, outbound) {
  const m = {};
  const add = (rows, f) => rows.forEach(r => { const k = vName_(r.vendor); m[k] = m[k] || { vendor: k, onhand: 0, qty: 0, models: new Set(), inn: 0, out: 0 }; f(m[k], r); });
  add(onHand, (v, r) => { v.onhand++; v.qty += Number(r.qty) || 0; v.models.add(r.item_number); });
  add(inbound, (v) => { v.inn++; }); add(outbound, (v) => { v.out++; });
  return Object.keys(m).sort((a, b) => m[b].onhand - m[a].onhand || a.localeCompare(b)).map(k => Object.assign(m[k], { models: m[k].models.size }));
}
function vName_(v) { v = String(v || '').trim(); return v ? v.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()) : 'Not recorded'; }
const sumQty_ = rows => rows.reduce((a, r) => a + (Number(r.qty) || 0), 0);
const loads_ = rows => new Set(rows.map(r => r.inv_receipt)).size;

/* ---------------- email body ---------------- */
function buildHtml_(onHand, inbound, outbound, period, meta) {
  const th = 'style="background:' + BLACK + ';color:#fff;text-align:left;padding:8px 10px;font-size:15px;"';
  const td = 'style="padding:7px 10px;border-bottom:1px solid #ddd;font-size:15px;"';
  const tdr = 'style="padding:7px 10px;border-bottom:1px solid #ddd;font-size:15px;text-align:right;"';
  const table = (heads, rows, rightCols) => '<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;margin:6px 0 18px;">' +
    '<tr>' + heads.map(h => '<th ' + th + '>' + h + '</th>').join('') + '</tr>' +
    rows.map(r => '<tr>' + r.map((c, i) => '<td ' + ((rightCols || []).indexOf(i) >= 0 ? tdr : td) + '>' + esc_(c) + '</td>').join('') + '</tr>').join('') +
    '</table>';
  const h2 = t => '<h2 style="font-size:19px;margin:22px 0 4px;border-bottom:3px solid ' + RED + ';padding-bottom:4px;">' + t + '</h2>';
  const tile = (n, label) => '<td style="padding:12px 14px;border:1px solid #ddd;text-align:center;"><div style="font-size:28px;font-weight:bold;">' +
    n + '</div><div style="font-size:14px;color:#555;">' + label + '</div></td>';

  const MAX = 60;
  const lines = (rows, who) => rows.length === 0 ? '<p style="font-size:15px;color:#555;">None.</p>' :
    table(['Date', 'Vendor', 'Item #', 'Description', 'Serial Number', 'Lot #', 'Qty', who, 'Receipt'],
      rows.slice(0, MAX).map(r => [fmtDay_(r.date), vName_(r.vendor), r.item_number, r.item_description, r.serial, r.lot, fmtN_(r.qty), r.shipper || r.consignee || '', r.inv_receipt]), [6]) +
    (rows.length > MAX ? '<p style="font-size:14px;color:#555;">Showing ' + MAX + ' of ' + rows.length + ' lines. All lines are in the attached Excel file.</p>' : '');

  const stale = meta.inventory_as_of && (Date.now() - new Date(meta.inventory_as_of).getTime()) > 3 * 3600 * 1000;

  return '<div style="font-family:Arial,Helvetica,sans-serif;color:' + BLACK + ';max-width:900px;">' +
    '<div style="background:' + RED + ';color:#fff;padding:14px 18px;">' +
      '<div style="font-size:24px;font-weight:bold;">' + CUST_NAME + ' Daily Inventory Report</div>' +
      '<div style="font-size:15px;">Logistics Warehouse, Inc. &middot; Activity for ' + period + '</div></div>' +
    '<div style="background-color:' + STRIPE + ';background-image:repeating-linear-gradient(-60deg,' + STRIPE + ' 0 5px,#ffffff 5px 10px);height:6px;"></div>' +
    (stale ? '<p style="font-size:15px;color:' + RED + ';"><b>Note:</b> inventory was last updated ' + fmtTime_(meta.inventory_as_of) + '.</p>' : '') +
    '<table cellspacing="6" style="margin:14px 0;"><tr>' +
      tile(fmtN_(onHand.length), 'Mowers on hand') + tile(fmtN_(sumQty_(onHand)), 'Qty on hand') +
      tile(fmtN_(inbound.length), 'Mowers received') + tile(fmtN_(outbound.length), 'Mowers shipped') +
    '</tr></table>' +
    h2('By Vendor') +
    table(['Vendor', 'Mowers on hand', 'Models', 'Received', 'Shipped'], byVendor_(onHand, inbound, outbound).map(v => [v.vendor, fmtN_(v.onhand), fmtN_(v.models), fmtN_(v.inn), fmtN_(v.out)]), [1, 2, 3, 4]) +
    h2('On Hand by Item') +
    (onHand.length ? table(['Vendor', 'Item #', 'Description', 'Mowers', 'Qty'], byItem_(onHand).map(r => [r.vendor, r.item, r.desc, fmtN_(r.pallets), fmtN_(r.qty)]), [3, 4])
                   : '<p style="font-size:15px;color:#555;">No inventory on hand.</p>') +
    h2('Received (' + inbound.length + ' mowers, ' + loads_(inbound) + ' loads)') + lines(inbound, 'Shipper') +
    h2('Shipped (' + outbound.length + ' mowers, ' + loads_(outbound) + ' loads)') + lines(outbound, 'Consignee') +
    '<p style="font-size:15px;">Full detail is in the attached Excel file. Live inventory, downloads and history: ' +
      '<a href="' + APP_URL + '" style="color:' + RED + ';">' + APP_URL.replace('https://', '') + '</a></p>' +
    '<p style="font-size:13px;color:#777;">Inventory as of ' + fmtTime_(meta.inventory_as_of) + '. Sent automatically by Logistics Warehouse, Inc.</p>' +
    '</div>';
}

/* ---------------- Excel ---------------- */
function buildExcel_(onHand, inbound, outbound, period, meta) {
  const ss = SpreadsheetApp.create(CUST_NAME + ' report temp');
  try {
    const sum = ss.getSheets()[0].setName('Summary');
    const sumRows = [[CUST_NAME + ' Daily Inventory Report', ''], ['Activity for', period],
      ['Inventory as of', fmtTime_(meta.inventory_as_of)], ['', ''],
      ['Mowers on hand', onHand.length], ['Qty on hand', sumQty_(onHand)],
      ['Mowers received', inbound.length], ['Mowers shipped', outbound.length], ['', ''], ['Vendor', 'Mowers on hand', 'Received', 'Shipped']]
      .concat(byVendor_(onHand, inbound, outbound).map(v => [v.vendor, v.onhand, v.inn, v.out]))
      .concat([['', ''], ['Vendor', 'Item #', 'Description', 'Mowers']]);
    const items = byItem_(onHand).map(r => [r.vendor, r.item, r.desc, r.pallets]);
    const pad = r => r.concat(Array(4 - r.length).fill(''));
    sum.getRange(1, 1, sumRows.length + items.length, 4).setValues(sumRows.map(pad).concat(items));
    sum.getRange(1, 1).setFontSize(14).setFontWeight('bold');
    [10, sumRows.length].forEach(row => sum.getRange(row, 1, 1, 4).setFontWeight('bold').setBackground(BLACK).setFontColor('#ffffff'));
    sum.autoResizeColumns(1, 4);

    sheet_(ss, 'On Hand',
      ['Warehouse', 'Bay', 'Vendor', 'Item #', 'Description', 'Serial Number', 'Lot #', 'Qty', 'Date Received', 'Age (Days)', 'Control #', 'INV Receipt', 'Bill-To Ref'],
      onHand.map(r => [r.warehouse, r.bay, vName_(r.vendor), r.item_number, r.item_description, r.serial, r.lot, r.qty, r.arrived, r.days, r.control, r.inv_receipt, r.bill_to_ref]));
    sheet_(ss, 'Received',
      ['Date', 'Warehouse', 'Vendor', 'Item #', 'Description', 'Serial Number', 'Lot #', 'Qty', 'Shipper', 'Carrier', 'Trailer', 'Seal', 'INV Receipt', 'Bill-To Ref', 'Control #'],
      inbound.map(r => [r.date, r.warehouse, vName_(r.vendor), r.item_number, r.item_description, r.serial, r.lot, r.qty, r.shipper, r.carrier, r.trailer, r.seal, r.inv_receipt, r.bill_to_ref, r.control]));
    sheet_(ss, 'Shipped',
      ['Date', 'Warehouse', 'Vendor', 'Item #', 'Description', 'Serial Number', 'Lot #', 'Qty', 'Consignee', 'Carrier', 'Trailer', 'Seal', 'INV Receipt', 'Bill-To Ref', 'Control #'],
      outbound.map(r => [r.date, r.warehouse, vName_(r.vendor), r.item_number, r.item_description, r.serial, r.lot, r.qty, r.consignee, r.carrier, r.trailer, r.seal, r.inv_receipt, r.bill_to_ref, r.control]));
    SpreadsheetApp.flush();

    const url = 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx';
    return UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } }).getBlob();
  } finally {
    DriveApp.getFileById(ss.getId()).setTrashed(true);
  }
}

function sheet_(ss, name, heads, rows) {
  const sh = ss.insertSheet(name);
  // text columns stay text (serials / receipts with leading zeros)
  const data = [heads].concat(rows.map(r => r.map(v => v === null || v === undefined ? '' : v)));
  sh.getRange(1, 1, data.length, heads.length).setNumberFormat('@').setValues(data.map(r => r.map(String)));
  const qtyCol = heads.indexOf('Qty') + 1;
  if (qtyCol && rows.length) sh.getRange(2, qtyCol, rows.length, 1).setNumberFormat('0').setValues(rows.map(r => [Number(r[qtyCol - 1]) || 0]));
  sh.getRange(1, 1, 1, heads.length).setFontWeight('bold').setBackground(BLACK).setFontColor('#ffffff');
  sh.setFrozenRows(1);
  if (rows.length) sh.getRange(1, 1, data.length, heads.length).createFilter();
  sh.autoResizeColumns(1, heads.length);
}

/* ---------------- helpers ---------------- */
function recipients_() { return RECIPIENTS || Session.getEffectiveUser().getEmail(); }
function shiftDate_(d, days) { return Utilities.formatDate(new Date(d.getTime() + days * 86400000), TZ, 'yyyy-MM-dd'); }
function fmtDay_(ymd) { if (!ymd) return ''; const p = String(ymd).split('-'); return Number(p[1]) + '/' + Number(p[2]) + '/' + p[0]; }
function fmtTime_(iso) { return iso ? Utilities.formatDate(new Date(iso), TZ, 'M/d/yyyy h:mm a') : 'n/a'; }
function fmtN_(n) { return (Number(n) || 0).toLocaleString('en-US'); }
function esc_(v) { return String(v === null || v === undefined ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

/* =====================================================================
   TRANSFER REQUESTS + SHIPPED LOADS (trigger: transferMail every 5 min)
   The app and the inventory sync queue emails in Supabase (cust_outbox); this sends them and marks them sent.
   ===================================================================== */
function transferMail() {
  const key = PropertiesService.getScriptProperties().getProperty('CARGR_KEY');
  if (!key) throw new Error('Run setup() first.');
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    const rows = rpc_('cust_outbox_pull', { p_customer: CUSTOMER, p_key: key }) || [];
    const done = [];
    rows.forEach(m => {
      try { trMail_(m); done.push(m.id); }
      catch (e) { Logger.log('Email ' + m.id + ' (' + m.kind + ') failed: ' + e); }
    });
    if (done.length) rpc_('cust_outbox_ack', { p_customer: CUSTOMER, p_key: key, p_ids: done });
    if (rows.length) Logger.log('Sent ' + done.length + ' of ' + rows.length + ' transfer / shipped emails.');
  } finally { lock.releaseLock(); }
}

function rpc_(fn, args) {
  const res = UrlFetchApp.fetch(SUPA_URL + '/rest/v1/rpc/' + fn, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY }, payload: JSON.stringify(args)
  });
  if (res.getResponseCode() !== 200) throw new Error(fn + ' failed (' + res.getResponseCode() + '): ' + res.getContentText().slice(0, 300));
  return JSON.parse(res.getContentText());
}

const TR_CARSWELL_ = () => TRANSFER_TO_CARSWELL || Session.getEffectiveUser().getEmail();
const TR_LWH_ = () => TRANSFER_TO_LWH || Session.getEffectiveUser().getEmail();
const trDay_ = ymd => { if (!ymd) return ''; const p = String(ymd).split('-'); return Utilities.formatDate(new Date(+p[0], +p[1] - 1, +p[2], 12), TZ, 'EEE, MMM d'); };

function trMail_(m) {
  const d = m.data || {};
  if (m.kind === 'outbound') return shippedMail_(d);
  const t = d, id = t.id, when = trDay_(t.req_date), newDay = trDay_(t.proposed_date), by = d.by || '';
  const respond = APP_URL + '/respond.html?t=' + t.link;
  const appLink = APP_URL + '/#transfers';
  const summary = trTable_(t) + trFit_(t) + (t.notes ? p_('<b>Carswell\'s notes:</b> ' + esc_(t.notes)) : '') +
    (t.lwh_note ? p_('<b>Logistics Warehouse note:</b> ' + esc_(t.lwh_note)) : '');
  const lwhBtn = btn_(respond, 'Confirm or pick another date');
  const custBtn = btn_(appLink, 'Open transfer requests');
  let cs, ch, ls, lh;     // Carswell subject/html, LWH subject/html (null = no email to that list)
  switch (m.kind) {
    case 'new':
      ls = 'Action needed: ' + CUST_NAME + ' transfer #' + id + ' for ' + when + ' (' + t.units + ' mowers)';
      lh = p_('<b>' + esc_(by) + '</b> asked for <b>' + t.units + ' mowers</b> to ship back to ' + CUST_NAME + ' on <b>' + when + '</b>.') + summary + lwhBtn;
      cs = 'We got your transfer request #' + id + ' for ' + when;
      ch = p_('Thanks, ' + esc_(by) + '. Logistics Warehouse Transportation will confirm <b>' + when + '</b> or suggest another day. You\'ll get an email either way.') + summary + custBtn;
      break;
    case 'changed':
      ls = 'Changed: ' + CUST_NAME + ' transfer #' + id + ' now ' + when + ' (' + t.units + ' mowers)';
      lh = p_(esc_(lastWhat_(t)) + ' (' + esc_(by) + '). Please confirm again.') + summary + lwhBtn;
      cs = 'Transfer #' + id + ' changed: ' + when;
      ch = p_(esc_(lastWhat_(t)) + ' (' + esc_(by) + '). Logistics Warehouse will confirm the date again.') + summary + custBtn;
      break;
    case 'confirm':
      cs = 'Confirmed: transfer #' + id + ' ships ' + when;
      ch = p_('Logistics Warehouse confirmed transfer #' + id + ' for <b>' + when + '</b> (' + esc_(by) + ').') + summary + custBtn;
      ls = 'Confirmed: ' + CUST_NAME + ' transfer #' + id + ' ships ' + when;
      lh = p_('Confirmed by ' + esc_(by) + '.') + summary + btn_(respond, 'Open the request');
      break;
    case 'propose':
      cs = 'Please answer: can transfer #' + id + ' ship ' + newDay + ' instead?';
      ch = p_('Logistics Warehouse asked to ship transfer #' + id + ' on <b>' + newDay + '</b> instead of ' + when + ' (' + esc_(by) + ').') +
        (t.lwh_note ? p_('"' + esc_(t.lwh_note) + '"') : '') + p_('Open the app to accept the new date or pick another day.') + trTable_(t) + custBtn;
      ls = 'New date sent: ' + CUST_NAME + ' transfer #' + id + ' -> ' + newDay;
      lh = p_(esc_(by) + ' asked Carswell to move it from ' + when + ' to <b>' + newDay + '</b>. You\'ll get an email when they answer.') + summary + btn_(respond, 'Open the request');
      break;
    case 'accept':
      cs = 'Set: transfer #' + id + ' ships ' + when;
      ch = p_('You accepted <b>' + when + '</b> for transfer #' + id + '. It is on the schedule.') + summary + custBtn;
      ls = 'Accepted: ' + CUST_NAME + ' transfer #' + id + ' ships ' + when;
      lh = p_(esc_(by) + ' accepted <b>' + when + '</b>. It is confirmed.') + summary + btn_(respond, 'Open the request');
      break;
    case 'cancel':
      cs = 'Cancelled: transfer #' + id + ' (' + when + ')';
      ch = p_('Transfer #' + id + ' for ' + when + ' was cancelled by ' + esc_(by) + '.') + summary;
      ls = 'Cancelled: ' + CUST_NAME + ' transfer #' + id + ' (' + when + ')';
      lh = ch;
      break;
    case 'shipped':
      cs = 'Shipped: transfer #' + id; ch = p_('Transfer #' + id + ' was marked shipped by ' + esc_(by) + '.') + summary + custBtn;
      ls = 'Marked shipped: ' + CUST_NAME + ' transfer #' + id; lh = ch;
      break;
    default:
      return;
  }
  if (cs) send_(TR_CARSWELL_(), cs, ch);
  if (ls) send_(TR_LWH_(), ls, lh);
}

function shippedMail_(d) {
  const L = d.load || {}, t = d.transfer;
  const lines = (d.lines || []).map(l => [vName_(l.vendor), '<b>' + esc_(l.item_number) + '</b><br><span style="color:#5B6675">' + esc_(l.description) + '</span>',
    fmtN_(l.qty), '<span style="font-size:12px">' + esc_(l.serials || '') + '</span>']);
  const facts = [['Shipped', fmtDay_(d.date)], ['INV receipt', d.receipt], ['Bill-To Ref', L.bill_to_ref], ['Carrier', L.carrier],
    ['Trailer', L.trailer], ['Seal', L.seal], ['Consignee', L.consignee]].filter(r => r[1]);
  let html = p_('<b>' + fmtN_(d.units) + ' mowers</b> left Logistics Warehouse for ' + CUST_NAME + '.') +
    '<table cellpadding="6" style="border-collapse:collapse;font-size:14px;margin:6px 0 12px">' +
    facts.map(r => '<tr><td style="color:#5B6675">' + r[0] + '</td><td><b>' + esc_(r[1]) + '</b></td></tr>').join('') + '</table>' +
    trTbl_(['Vendor', 'Item', 'Mowers', 'Serial Numbers'], lines, [2]);
  let subj = 'Shipped: ' + fmtN_(d.units) + ' mowers to ' + CUST_NAME + ' (receipt ' + d.receipt + ')';
  if (t) {
    html += p_('This load is for <b>transfer request #' + t.id + '</b> (' + trDay_(t.req_date) + '): ' +
      (t.status === 'shipped' ? '<b>all ' + t.units + ' have shipped.</b>' : '<b>' + t.units_shipped + ' of ' + t.units + ' shipped so far.</b>'));
    subj = 'Shipped: transfer #' + t.id + ' - ' + fmtN_(d.units) + ' mowers (receipt ' + d.receipt + ')';
  }
  html += btn_(APP_URL + '/#transactions', 'See it in the app');
  send_(TR_CARSWELL_(), subj, html);
  send_(TR_LWH_(), subj, html);
}

function trTable_(t) {
  const rows = (t.lines || []).map(l => [vName_(l.vendor), '<b>' + esc_(l.item_number) + '</b><br><span style="color:#5B6675">' + esc_(l.description) + '</span>',
    fmtN_(l.qty) + (l.shipped ? '<br><span style="color:#1F7A3D;font-size:12px">' + l.shipped + ' shipped</span>' : '')]);
  return trTbl_(['Vendor', 'Item', 'Mowers'], rows, [2]) +
    '<p style="margin:4px 0 0;font-size:14px"><b>Ship date: ' + trDay_(t.req_date) + '</b> &middot; ' + t.units + ' mowers &middot; request #' + t.id + '</p>';
}
function trFit_(t) {
  if (t.trailer_pct === null || t.trailer_pct === undefined) return '';
  const pct = Number(t.trailer_pct), w = Math.min(100, pct);
  const notes = (t.lines || []).filter(l => l.note).map(l => '<div style="background:#FFF0E0;color:#5A2C05;border-radius:6px;padding:6px 10px;margin-top:6px;font-size:13px"><b>' +
    esc_(l.item_number) + ':</b> ' + esc_(l.note) + '</div>').join('');
  return '<div style="margin:12px 0 4px;height:12px;border-radius:6px;background:#EEF2F7;overflow:hidden"><div style="height:12px;width:' + w + '%;background:' + RED + '"></div></div>' +
    '<p style="margin:2px 0;font-size:14px"><b>' + pct + '%</b> of a 53\' trailer' + (pct > 100 ? ' (' + Math.ceil(pct / 100) + ' trucks)' : '') + '</p>' + notes;
}
// like the daily email's table, but cells are already-escaped HTML
function trTbl_(heads, rows, rightCols) {
  const th = 'style="background:' + BLACK + ';color:#fff;text-align:left;padding:7px 9px;font-size:13px;"';
  const td = 'style="padding:7px 9px;border-bottom:1px solid #ddd;font-size:14px;vertical-align:top;"';
  const tdr = 'style="padding:7px 9px;border-bottom:1px solid #ddd;font-size:14px;text-align:right;vertical-align:top;"';
  return '<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;margin:6px 0 10px;">' +
    '<tr>' + heads.map(h => '<th ' + th + '>' + h + '</th>').join('') + '</tr>' +
    rows.map(r => '<tr>' + r.map((c, i) => '<td ' + ((rightCols || []).indexOf(i) >= 0 ? tdr : td) + '>' + c + '</td>').join('') + '</tr>').join('') + '</table>';
}
function lastWhat_(t) { const h = t.history || []; return h.length ? h[h.length - 1].what : 'Request changed'; }
function p_(html) { return '<p style="margin:0 0 10px;font-size:15px">' + html + '</p>'; }
function btn_(url, label) {
  return '<p style="margin:18px 0 6px"><a href="' + esc_(url) + '" style="background:' + RED + ';color:#fff;text-decoration:none;font-weight:700;padding:11px 20px;border-radius:999px;display:inline-block">' +
    esc_(label) + '</a></p>';
}
function send_(to, subject, inner) {
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#1F2A37;max-width:680px">' +
    '<div style="background:' + BLACK + ';color:#fff;padding:14px 18px;border-bottom:5px solid ' + STRIPE + '">' +
    '<div style="font-size:12px;color:#C9D6E8">Logistics Warehouse, Inc.</div><div style="font-size:20px;font-weight:700">' + esc_(CUST_NAME) + ' transfers</div></div>' +
    '<div style="padding:16px 18px;background:#fff">' + inner + '</div>' +
    '<div style="padding:10px 18px;font-size:12px;color:#5B6675">Sent by the ' + esc_(CUST_NAME) + ' inventory app.</div></div>';
  MailApp.sendEmail({ to: to, subject: subject, htmlBody: html, name: 'Logistics Warehouse, Inc.' });
}
