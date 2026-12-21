/* Daily Forklift Inspection (Warehouse Tools).
   Fill out on the phone or tablet, print one letter page. Nothing is sent anywhere: the operator's name,
   the lift list (number, fuel, last hour meter) and the last location stay on this device (LWHStorage).
   Checklist follows the usual daily pre-shift check for sit-down counterbalance lifts (OSHA 1910.178(q)(7)). */
(function () {
  'use strict';
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const S = () => window.LWHStorage;

  const FUELS = { lp: 'Propane (LP)', elec: 'Electric', ic: 'Gas / Diesel' };
  // fuel: which lifts the item applies to (omitted = all)
  const ITEMS = [
    { sec: 'v', id: 'tires', q: 'Tires and wheels: no cuts, chunks missing or loose lug nuts' },
    { sec: 'v', id: 'forks', q: 'Forks: no cracks or bends, fork locking pins in place' },
    { sec: 'v', id: 'mast', q: 'Mast, chains and rollers: no damage, chains even and lubricated' },
    { sec: 'v', id: 'backrest', q: 'Carriage and load backrest in place, not damaged' },
    { sec: 'v', id: 'guard', q: 'Overhead guard in place, not bent or cracked' },
    { sec: 'v', id: 'hyd', q: 'Hydraulic hoses, cylinders and fittings: no leaks or damage' },
    { sec: 'v', id: 'leaks', q: 'No fluid leaks under the lift (oil, hydraulic, coolant)' },
    { sec: 'v', id: 'fluids', q: 'Fluid levels OK (hydraulic; engine oil and coolant as equipped)' },
    { sec: 'v', id: 'lp1', q: 'Propane tank secure, locating pin in its hole, tank not damaged', fuel: 'lp' },
    { sec: 'v', id: 'lp2', q: 'Propane hose and connections tight; no leak smell, hiss or frost', fuel: 'lp' },
    { sec: 'v', id: 'lp3', q: 'Propane tank relief valve facing up', fuel: 'lp' },
    { sec: 'v', id: 'el1', q: 'Battery charged (check the gauge)', fuel: 'elec' },
    { sec: 'v', id: 'el2', q: 'Battery cables and connector not damaged, plugged in tight', fuel: 'elec' },
    { sec: 'v', id: 'el3', q: 'Battery hold-down in place, cover closed; water level OK if lead-acid', fuel: 'elec' },
    { sec: 'v', id: 'ic1', q: 'Fuel level OK, fuel cap on, no fuel leaks', fuel: 'ic' },
    { sec: 'v', id: 'belt', q: 'Seat and seat belt in place and working' },
    { sec: 'v', id: 'plate', q: 'Capacity / data plate present and readable' },
    { sec: 'v', id: 'ext', q: 'Fire extinguisher present and charged (if equipped)' },
    { sec: 'v', id: 'decals', q: 'Warning decals readable; operator manual on the lift' },
    { sec: 'v', id: 'clean', q: 'Lift clean: no debris, rags or loose items on the deck or engine' },
    { sec: 'o', id: 'horn', q: 'Horn works' },
    { sec: 'o', id: 'lights', q: 'Lights, strobe and backup alarm work' },
    { sec: 'o', id: 'brakes', q: 'Service brakes stop smoothly' },
    { sec: 'o', id: 'park', q: 'Parking brake holds' },
    { sec: 'o', id: 'steer', q: 'Steering smooth, no extra play' },
    { sec: 'o', id: 'lift', q: 'Lift and lower smooth, forks hold without drifting' },
    { sec: 'o', id: 'tilt', q: 'Tilt forward and back smooth, mast holds' },
    { sec: 'o', id: 'shift', q: 'Side shift / attachments work (if equipped)' },
    { sec: 'o', id: 'gauges', q: 'Gauges and warning lights normal' },
    { sec: 'o', id: 'noise', q: 'No unusual noise, vibration or smell' },
    { sec: 'o', id: 'seatsw', q: 'Seat switch / operator presence system works (if equipped)' }
  ];
  const MARK = { ok: 'OK', na: 'N/A', bad: 'Problem' };

  let ans = {};   // id -> { r: 'ok'|'na'|'bad', note }

  const lifts = () => S().get('fiLifts', []);
  const saveLifts = (l) => S().set('fiLifts', l);
  const fuelOf = () => el('fiFuel').value;
  const itemsFor = (fuel) => ITEMS.filter((it) => !it.fuel || it.fuel === fuel);
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const nowTime = () => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const fmtDate = (ymd) => { const p = String(ymd || '').split('-'); return p.length === 3 ? `${+p[1]}/${+p[2]}/${p[0]}` : ymd; };
  const fmtTime = (hm) => { if (!hm) return ''; let [h, m] = hm.split(':').map(Number); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return `${h}:${String(m).padStart(2, '0')} ${ap}`; };

  function fillLifts(sel) {
    const l = lifts();
    el('fiLift').innerHTML = '<option value="">Pick a lift...</option>' +
      l.map((x) => `<option value="${esc(x.num)}">${esc(x.num)}${x.fuel ? ' - ' + esc(FUELS[x.fuel] || '') : ''}</option>`).join('') +
      '<option value="__new">+ Add a new lift...</option>';
    if (sel != null && l.some((x) => x.num === sel)) el('fiLift').value = sel;
  }
  function liftChanged() {
    const v = el('fiLift').value;
    if (v === '__new') {
      const num = (prompt('Lift number (as painted on the lift):') || '').trim();
      if (!num) { fillLifts(S().get('fiLastLift', '')); return liftChanged(); }
      const l = lifts();
      if (!l.some((x) => x.num.toLowerCase() === num.toLowerCase())) { l.push({ num, fuel: el('fiFuel').value || 'lp' }); l.sort((a, b) => a.num.localeCompare(b.num, undefined, { numeric: true })); saveLifts(l); }
      fillLifts(num); window.LWHUI.toast('Lift ' + num + ' saved on this device');
    }
    const x = lifts().find((y) => y.num === el('fiLift').value);
    if (x) {
      if (x.fuel) el('fiFuel').value = x.fuel;
      el('fiHoursLast').textContent = x.hours ? `Last reading on this device: ${x.hours}` : '';
      S().set('fiLastLift', x.num);
    } else el('fiHoursLast').textContent = '';
    renderItems();
  }
  function fuelChanged() {
    const x = lifts().find((y) => y.num === el('fiLift').value);
    if (x) { const l = lifts(); l.find((y) => y.num === x.num).fuel = fuelOf(); saveLifts(l); }
    renderItems();
  }

  function renderItems() {
    const fuel = fuelOf();
    const row = (it, i) => {
      const a = ans[it.id] || {};
      const btn = (r, txt) => `<button type="button" class="fi-b fi-${r}${a.r === r ? ' on' : ''}" data-id="${it.id}" data-r="${r}" aria-pressed="${a.r === r}">${txt}</button>`;
      return `<div class="fi-row${a.r ? ' set-' + a.r : ''}" id="fiRow_${it.id}">
        <div class="fi-q"><span class="fi-n">${i}.</span> ${esc(it.q)}</div>
        <div class="fi-btns">${btn('ok', 'OK')}${btn('na', 'N/A')}${btn('bad', 'Problem')}</div>
        ${a.r === 'bad' ? `<input class="fi-note" data-note="${it.id}" placeholder="What's wrong?" value="${esc(a.note || '')}">` : ''}
      </div>`;
    };
    let n = 0;
    const sec = (s, title) => `<h4 class="fi-sec">${title}</h4>` + itemsFor(fuel).filter((it) => it.sec === s).map((it) => row(it, ++n)).join('');
    el('fiItems').innerHTML = sec('v', 'Before starting: visual check, key off') + sec('o', 'Operational check: lift running');
    status();
  }
  function status() {
    const list = itemsFor(fuelOf()), done = list.filter((it) => ans[it.id] && ans[it.id].r).length;
    const bad = list.filter((it) => ans[it.id] && ans[it.id].r === 'bad').length;
    el('fiProgress').textContent = `${done} of ${list.length} checked` + (bad ? ` - ${bad} problem${bad === 1 ? '' : 's'}` : '');
    el('fiBadWarn').hidden = !bad;
    if (bad && !el('fiResultSet').value) el('fiResult').value = 'unsafe';
  }

  function collect(requireAll) {
    const lift = lifts().find((x) => x.num === el('fiLift').value);
    const miss = [];
    if (!el('fiOperator').value.trim()) miss.push('operator name');
    if (!lift) miss.push('lift number');
    const list = itemsFor(fuelOf());
    const open = list.filter((it) => !(ans[it.id] && ans[it.id].r));
    if (open.length) miss.push(open.length + ' checklist item' + (open.length === 1 ? '' : 's'));
    const noNote = list.filter((it) => ans[it.id] && ans[it.id].r === 'bad' && !(ans[it.id].note || '').trim());
    if (noNote.length) miss.push('what is wrong on ' + noNote.length + ' problem item' + (noNote.length === 1 ? '' : 's'));
    if (requireAll && miss.length) {
      window.LWHUI.toast('Still needed: ' + miss.join(', ') + '.');
      const first = open[0] || noNote[0]; if (first) el('fiRow_' + first.id).scrollIntoView({ behavior: 'smooth', block: 'center' });
      return null;
    }
    return { lift, list };
  }

  function page(blank) {
    const fuel = blank ? '' : fuelOf();
    const list = blank ? ITEMS : itemsFor(fuel);
    const v = (id) => blank ? '' : esc(el(id).value.trim());
    const co = (window.APP_CONFIG && APP_CONFIG.account) || 'Logistics Warehouse';
    const mark = (it, r) => { if (blank) return ''; const a = ans[it.id] || {}; return a.r === r ? '&#10004;' : ''; };
    let n = 0;
    const rows = (s) => list.filter((it) => it.sec === s).map((it) => {
      const a = ans[it.id] || {}; n++;
      const fuelTag = blank && it.fuel ? ` <i>(${it.fuel === 'lp' ? 'propane' : it.fuel === 'elec' ? 'electric' : 'gas/diesel'})</i>` : '';
      return `<tr${!blank && a.r === 'bad' ? ' class="bad"' : ''}><td class="n">${n}</td><td>${esc(it.q)}${fuelTag}${!blank && a.r === 'bad' ? `<div class="note">Problem: ${esc(a.note)}</div>` : ''}</td>
        <td class="m">${mark(it, 'ok')}</td><td class="m">${mark(it, 'na')}</td><td class="m">${mark(it, 'bad')}</td></tr>`;
    }).join('');
    const head = (t) => `<tr class="sec"><th colspan="2">${t}</th><th>OK</th><th>N/A</th><th>Problem</th></tr>`;
    const bad = blank ? [] : list.filter((it) => (ans[it.id] || {}).r === 'bad');
    const res = blank ? '' : el('fiResult').value;
    const box = (on) => `<span class="bx">${on ? '&#10004;' : ''}</span>`;
    return `<div class="fi-print${blank ? " blank" : ""}">
      <div class="fp-head"><div><h1>Daily Forklift Inspection</h1><p>${esc(co)} &middot; Pre-shift check (OSHA 1910.178(q)(7))</p></div>
        <div class="fp-res ${res === 'unsafe' ? 'unsafe' : res === 'safe' ? 'safe' : ''}">${res === 'unsafe' ? 'DO NOT OPERATE' : res === 'safe' ? 'SAFE TO OPERATE' : 'RESULT'}</div></div>
      <table class="fp-info"><tr>
        <td><b>Date</b>${blank ? '' : fmtDate(el('fiDate').value)}</td><td><b>Time</b>${blank ? '' : fmtTime(el('fiTime').value)}</td>
        <td><b>Shift</b>${v('fiShift')}</td><td><b>Lift #</b>${blank ? '' : esc(el('fiLift').value)}</td></tr><tr>
        <td colspan="2"><b>Operator</b>${v('fiOperator')}</td><td><b>Hour meter</b>${v('fiHours')}</td>
        <td><b>Fuel</b>${blank ? 'LP &nbsp; Elec &nbsp; Gas/Dsl' : esc(FUELS[fuel] || '')}</td></tr>
        <tr><td colspan="4"><b>Location</b>${v('fiLocation')}</td></tr></table>
      <table class="fp-list">${head('Before starting: visual check, key off')}${rows('v')}${head('Operational check: lift running')}${rows('o')}</table>
      <div class="fp-notes"><b>Comments / problems found</b><div class="fp-lines">${blank ? '' : esc(el('fiNotes').value.trim()) || (bad.length ? '' : 'None.')}</div></div>
      <div class="fp-result"><b>Result:</b> ${box(res === 'safe')} Safe to operate &nbsp;&nbsp; ${box(res === 'unsafe')} <b>Do not operate</b>: lift tagged out and supervisor told</div>
      <table class="fp-sign"><tr><td>Operator signature</td><td>Date</td><td>Supervisor (if a problem was found)</td><td>Date</td></tr>
        <tr class="ln"><td></td><td></td><td></td><td></td></tr></table>
      <p class="fp-foot">A lift with a problem that affects safe operation must not be used until it is repaired. Printed ${new Date().toLocaleString()}.</p>
    </div>`;
  }

  function doPrint(blank) {
    if (!blank) {
      const c = collect(true); if (!c) return;
      const l = lifts(), x = l.find((y) => y.num === c.lift.num);
      if (el('fiHours').value.trim()) x.hours = el('fiHours').value.trim();
      x.fuel = fuelOf(); x.last = today(); saveLifts(l);
      S().set('fiOperator', el('fiOperator').value.trim());
      S().set('fiLocation', el('fiLocation').value.trim());
      S().set('fiShift', el('fiShift').value);
    }
    const out = el('fiPrintOutput');
    out.innerHTML = page(blank);
    setTimeout(() => window.toolsPrint(out), 50);
  }

  function next() {
    ans = {};
    el('fiHours').value = ''; el('fiNotes').value = ''; el('fiResult').value = 'safe'; el('fiResultSet').value = '';
    el('fiDate').value = today(); el('fiTime').value = nowTime();
    el('fiLift').value = ''; el('fiHoursLast').textContent = '';
    renderItems(); el('fiLift').focus();
  }

  function manage() {
    const l = lifts();
    const body = l.length ? l.map((x) => `${x.num} (${FUELS[x.fuel] || 'fuel not set'})${x.last ? ', last checked ' + fmtDate(x.last) : ''}`).join('\n') : 'No lifts saved on this device yet.';
    const num = (prompt('Lifts saved on this device:\n\n' + body + '\n\nType a lift number to REMOVE it, or leave blank to close.') || '').trim();
    if (!num) return;
    const i = l.findIndex((x) => x.num.toLowerCase() === num.toLowerCase());
    if (i < 0) return window.LWHUI.toast('No lift ' + num + ' on this device');
    l.splice(i, 1); saveLifts(l); fillLifts(''); liftChanged(); window.LWHUI.toast('Lift ' + num + ' removed');
  }

  function init() {
    if (!el('utilForklift')) return;
    el('fiOperator').value = S().get('fiOperator', '');
    el('fiLocation').value = S().get('fiLocation', '');
    el('fiShift').value = S().get('fiShift', '');
    el('fiDate').value = today(); el('fiTime').value = nowTime();
    fillLifts(S().get('fiLastLift', ''));
    el('fiLift').onchange = liftChanged; el('fiFuel').onchange = fuelChanged;
    liftChanged();
    el('fiItems').addEventListener('click', (e) => {
      const b = e.target.closest('[data-r]'); if (!b) return;
      const id = b.dataset.id, a = ans[id] || (ans[id] = {});
      a.r = a.r === b.dataset.r ? '' : b.dataset.r;
      renderItems();
      if (a.r === 'bad') { const n = document.querySelector(`[data-note="${id}"]`); if (n) n.focus(); }
    });
    el('fiItems').addEventListener('input', (e) => { const n = e.target.closest('[data-note]'); if (n) { (ans[n.dataset.note] || (ans[n.dataset.note] = {})).note = n.value; } });
    el('fiResult').onchange = () => { el('fiResultSet').value = '1'; };
    el('fiPrint').onclick = () => doPrint(false);
    el('fiBlank').onclick = () => doPrint(true);
    el('fiNext').onclick = next;
    el('fiLifts').onclick = manage;
    window.LWHToolClear = window.LWHToolClear || {};
    window.LWHToolClear.forklift = next;
  }
  window.addEventListener('load', init);
})();
