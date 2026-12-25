/* Mower Load Planner (Warehouse Tools): how many mower crates fit on a trailer or box truck.
   Floor spots (best mix of crates turned lengthwise and crosswise), stacking by height and the crate's own limit,
   payload by weight, and how many trucks a shipment needs. Crate sizes saved per model on this device. */
(function () {
  'use strict';
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const S = () => window.LWHStorage;
  // inside dimensions (inches) and usual payload (lb); flatbeds use the legal load height on a standard deck
  const EQUIP = {
    van53: { name: "53' dry van", L: 630, W: 98.5, H: 108, lb: 45000 },
    van48: { name: "48' dry van", L: 570, W: 98.5, H: 108, lb: 45000 },
    flat53: { name: "53' flatbed", L: 636, W: 102, H: 102, lb: 48000 },
    flat48: { name: "48' flatbed", L: 576, W: 102, H: 102, lb: 48000 },
    step53: { name: "53' step deck (lower deck)", L: 444, W: 102, H: 120, lb: 48000 },
    box26: { name: "26' box truck", L: 312, W: 96, H: 96, lb: 10000 },
    box24: { name: "24' box truck", L: 288, W: 96, H: 96, lb: 8000 },
    custom: { name: 'Custom', L: 0, W: 0, H: 0, lb: 0 }
  };
  const num = (id) => { const v = parseFloat(el(id).value); return v > 0 ? v : 0; };
  const fmt = (n, d = 0) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });

  function equip() {
    const k = el('lpEquip').value, e = Object.assign({}, EQUIP[k] || EQUIP.van53);
    if (k === 'custom') { e.L = num('lpTL'); e.W = num('lpTW'); e.H = num('lpTH'); e.lb = num('lpTLb'); }
    return e;
  }
  // best floor layout: k rows with the crate's length along the trailer, the rest turned crosswise
  function floor(e, L, W, rotate) {
    const a = Math.floor(e.W / W), b = rotate ? Math.floor(e.W / L) : 0;   // crates across per row
    let best = { spots: 0, kA: 0, kB: 0, a, b, used: 0 };
    if (!(L > 0 && W > 0)) return best;
    const maxA = a ? Math.floor(e.L / L) : 0;
    for (let kA = 0; kA <= maxA; kA++) {
      const rest = e.L - kA * L, kB = b ? Math.floor(rest / W) : 0;
      const spots = kA * a + kB * b;
      if (spots > best.spots || (spots === best.spots && kA * L + kB * W < best.used))
        best = { spots, kA, kB, a, b, used: kA * L + kB * W };
    }
    return best;
  }

  // used by Transfer requests > Load sizes: mowers per 53' dry van for a crate (inches, lb), stacked up to maxStack
  window.LoadPlan = { fit(L, W, H, lb, maxStack) {
    const e = EQUIP.van53, f = floor(e, L, W, true), levels = H > 0 ? Math.min(Math.max(1, maxStack || 1), Math.floor(e.H / H)) : 0;
    const bySpace = f.spots * levels, byWeight = lb > 0 ? Math.floor(e.lb / lb) : Infinity;
    return { fit: Math.min(bySpace, byWeight), spots: f.spots, levels, limit: byWeight < bySpace ? 'weight' : 'space' };
  } };

  function calc() {
    const e = equip(), L = num('lpL'), W = num('lpW'), H = num('lpH'), lb = num('lpLb'), qty = Math.floor(num('lpQty'));
    const maxStack = Math.max(1, parseInt(el('lpStack').value, 10) || 1);
    const out = el('lpResult');
    if (!(e.L && e.W && e.H) || !(L && W && H)) { out.innerHTML = '<p class="hint">Enter the crate size to see how many fit.</p>'; el('lpDiagram').innerHTML = ''; return; }
    const f = floor(e, L, W, el('lpRotate').checked);
    const levels = Math.min(maxStack, Math.floor(e.H / H));
    const bySpace = f.spots * levels;
    const byWeight = lb > 0 && e.lb > 0 ? Math.floor(e.lb / lb) : Infinity;
    const fit = Math.min(bySpace, byWeight);
    const limit = byWeight < bySpace ? 'weight' : 'space';
    let html = '';
    if (!fit) html = `<p class="fi-warn"><b>Won't fit.</b> ${levels ? 'The crate is wider than the floor.' : 'The crate is taller than the inside height.'}</p>`;
    else {
      const trucks = qty ? Math.ceil(qty / fit) : 0, last = qty ? qty - (trucks - 1) * fit : 0;
      const ftUsed = qty && trucks === 1 ? Math.ceil(Math.min(f.used, (Math.ceil(qty / levels) / f.spots) * f.used) / 12) : Math.ceil(f.used / 12);
      html = `<div class="grid-3">
        <div class="card" style="text-align:center;background:var(--bg)"><div class="hint">Mowers per ${esc(e.name)}</div><div style="font-size:2.6em;font-weight:900;color:var(--brand)">${fmt(fit)}</div><div class="hint">${limit === 'weight' ? 'limited by weight' : 'limited by space'}</div></div>
        <div class="card" style="text-align:center;background:var(--bg)"><div class="hint">Floor spots x stack</div><div style="font-size:2.2em;font-weight:900">${fmt(f.spots)} x ${levels}</div><div class="hint">${fmt(ftUsed)} ft of floor used</div></div>
        <div class="card" style="text-align:center;background:var(--bg)"><div class="hint">${qty ? 'Trucks for ' + fmt(qty) + ' mowers' : 'Load weight (full)'}</div><div style="font-size:2.2em;font-weight:900;color:var(--brand)">${qty ? fmt(trucks) : (lb ? fmt(fit * lb) + ' lb' : '-')}</div><div class="hint">${qty ? (trucks > 1 ? `last truck: ${fmt(last)} mowers` : `${fmt(fit - qty)} spots left`) : (e.lb ? 'payload ' + fmt(e.lb) + ' lb' : '')}</div></div>
      </div>
      <p class="hint" style="margin-top:10px">${f.kA ? `${f.kA} row${f.kA === 1 ? '' : 's'} of ${f.a} lengthwise` : ''}${f.kA && f.kB ? ' + ' : ''}${f.kB ? `${f.kB} row${f.kB === 1 ? '' : 's'} of ${f.b} turned crosswise` : ''}; ${levels} high${maxStack > 1 && levels < maxStack ? ' (height limits stacking)' : ''}. Leave room for straps, blocking and the door swing; check the crate's own stacking label.</p>`;
    }
    out.innerHTML = html;
    diagram(e, L, W, f);
    S().set('lpLast', { equip: el('lpEquip').value, L: el('lpL').value, W: el('lpW').value, H: el('lpH').value, lb: el('lpLb').value, stack: el('lpStack').value, rotate: el('lpRotate').checked,
      TL: el('lpTL').value, TW: el('lpTW').value, TH: el('lpTH').value, TLb: el('lpTLb').value });
  }

  // top view of the floor: nose on the left, doors on the right
  function diagram(e, L, W, f) {
    if (!f.spots) { el('lpDiagram').innerHTML = ''; return; }
    const sc = 900 / e.L, h = e.W * sc, rects = [];
    let x = 0;
    for (let r = 0; r < f.kA; r++) { for (let i = 0; i < f.a; i++) rects.push([x, i * W, L, W]); x += L; }
    for (let r = 0; r < f.kB; r++) { for (let i = 0; i < f.b; i++) rects.push([x, i * L, W, L]); x += W; }
    el('lpDiagram').innerHTML = `<svg viewBox="-4 -4 ${900 + 70} ${h + 30}" style="width:100%;max-width:980px;height:auto" role="img" aria-label="Top view of the floor">
      <rect x="0" y="0" width="900" height="${h}" fill="#F3F6FA" stroke="#0A2342" stroke-width="2" rx="4"/>
      ${rects.map(([rx, ry, rw, rh]) => `<rect x="${(rx * sc + 1).toFixed(1)}" y="${(ry * sc + 1).toFixed(1)}" width="${(rw * sc - 2).toFixed(1)}" height="${(rh * sc - 2).toFixed(1)}" fill="#0054A5" fill-opacity=".85" rx="3"/>`).join('')}
      <text x="4" y="${h + 20}" font-size="15" fill="#5B6675">Nose</text><text x="900" y="${h + 20}" font-size="15" fill="#5B6675" text-anchor="end">Doors / rear</text>
      <text x="910" y="${h / 2 + 5}" font-size="14" fill="#5B6675">${fmt(e.W)}"</text></svg>`;
  }

  /* crate sizes saved per model on this device */
  const crates = () => S().get('lpCrates', []);
  function fillCrates() {
    el('lpCrate').innerHTML = '<option value="">Saved crate sizes...</option>' + crates().map((c, i) => `<option value="${i}">${esc(c.name)} (${c.L}x${c.W}x${c.H} in${c.lb ? ', ' + c.lb + ' lb' : ''})</option>`).join('');
  }
  function saveCrate() {
    if (!(num('lpL') && num('lpW') && num('lpH'))) return window.LWHUI.toast('Enter the crate size first');
    const name = (prompt('Name this crate (model or item #):') || '').trim(); if (!name) return;
    const list = crates().filter((c) => c.name.toLowerCase() !== name.toLowerCase());
    list.push({ name, L: num('lpL'), W: num('lpW'), H: num('lpH'), lb: num('lpLb'), stack: el('lpStack').value });
    list.sort((a, b) => a.name.localeCompare(b.name)); S().set('lpCrates', list); fillCrates();
    window.LWHUI.toast('Saved ' + name + ' on this device');
  }

  function init() {
    if (!el('utilLoadplan')) return;
    el('lpEquip').innerHTML = Object.keys(EQUIP).map((k) => `<option value="${k}">${esc(EQUIP[k].name)}${EQUIP[k].L ? ` (${fmt(EQUIP[k].L)}" x ${EQUIP[k].W}" x ${EQUIP[k].H}")` : ''}</option>`).join('');
    const last = S().get('lpLast', null);
    if (last) {
      el('lpEquip').value = last.equip || 'van53';
      ['L', 'W', 'H', 'TL', 'TW', 'TH', 'TLb'].forEach((k) => { if (last[k] != null) el('lp' + k).value = last[k]; });
      el('lpLb').value = last.lb || ''; el('lpStack').value = last.stack || '1'; el('lpRotate').checked = last.rotate !== false;
    }
    const custom = () => { el('lpCustom').hidden = el('lpEquip').value !== 'custom'; };
    custom(); fillCrates();
    el('utilLoadplan').addEventListener('input', calc);
    el('lpEquip').addEventListener('change', () => { custom(); calc(); });
    el('lpCrate').onchange = () => {
      const c = crates()[+el('lpCrate').value]; if (!c) return;
      el('lpL').value = c.L; el('lpW').value = c.W; el('lpH').value = c.H; el('lpLb').value = c.lb || ''; el('lpStack').value = c.stack || '1'; calc();
    };
    el('lpSaveCrate').onclick = saveCrate;
    el('lpDelCrate').onclick = () => {
      const i = el('lpCrate').value; if (i === '') return window.LWHUI.toast('Pick a saved crate first');
      const list = crates(); const [gone] = list.splice(+i, 1); S().set('lpCrates', list); fillCrates(); window.LWHUI.toast('Removed ' + gone.name);
    };
    calc();
    window.LWHToolClear = window.LWHToolClear || {};
    window.LWHToolClear.loadplan = () => { ['lpL', 'lpW', 'lpH', 'lpLb', 'lpQty'].forEach((k) => (el(k).value = '')); el('lpStack').value = '1'; calc(); };
  }
  window.addEventListener('load', init);
})();
