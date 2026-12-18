/* Cube Calculator (Warehouse Tools): L x W x H x Qty per line, totalled in cubic feet.
   For customers who pay freight by cube. Lines and settings stay on this device (LWHStorage). */
(function () {
  'use strict';
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const TO_FT = { in: 1 / 12, ft: 1, cm: 1 / 30.48 };          // length unit -> feet
  const UNIT = { in: 'in', ft: 'ft', cm: 'cm' };
  const blank = () => ({ desc: '', l: '', w: '', h: '', qty: '1' });
  const fmt = (n, d = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const money = (n) => '$' + fmt(n, 2);

  let rows = [blank()];

  function load() {
    const saved = window.LWHStorage.get('cubeRows', null);
    rows = Array.isArray(saved) && saved.length ? saved : [blank()];
    el('cubeUnit').value = window.LWHStorage.get('cubeUnit', 'in');
    el('cubeRate').value = window.LWHStorage.get('cubeRate', '');
    el('cubeRoundUp').checked = !!window.LWHStorage.get('cubeRoundUp', false);
  }
  function save() {
    window.LWHStorage.set('cubeRows', rows);
    window.LWHStorage.set('cubeUnit', el('cubeUnit').value);
    window.LWHStorage.set('cubeRate', el('cubeRate').value);
    window.LWHStorage.set('cubeRoundUp', el('cubeRoundUp').checked);
  }

  const dim = (v) => { const n = parseFloat(v); if (!(n > 0)) return 0; return el('cubeRoundUp').checked ? Math.ceil(n) : n; };
  // cubic feet for one line (all pieces)
  function lineCuFt(r) {
    const f = TO_FT[el('cubeUnit').value] || TO_FT.in;
    const q = Math.max(0, parseFloat(r.qty) || 0);
    return dim(r.l) * f * dim(r.w) * f * dim(r.h) * f * q;
  }
  function totals() {
    const cuft = rows.reduce((a, r) => a + lineCuFt(r), 0);
    const pieces = rows.reduce((a, r) => a + (lineCuFt(r) > 0 ? Math.max(0, parseFloat(r.qty) || 0) : 0), 0);
    const rate = parseFloat(el('cubeRate').value);
    return { cuft, pieces, cuin: cuft * 1728, m3: cuft * 0.0283168, cost: rate > 0 ? cuft * rate : null, rate };
  }

  function renderRows() {
    const u = UNIT[el('cubeUnit').value] || 'in';
    el('cubeRows').innerHTML = rows.map((r, i) => `
      <div class="cube-row" data-i="${i}">
        <label class="cube-desc">Description<input data-k="desc" value="${esc(r.desc)}" placeholder="Line ${i + 1} (optional)"></label>
        <label>L (${u})<input data-k="l" inputmode="decimal" value="${esc(r.l)}" placeholder="0"></label>
        <label>W (${u})<input data-k="w" inputmode="decimal" value="${esc(r.w)}" placeholder="0"></label>
        <label>H (${u})<input data-k="h" inputmode="decimal" value="${esc(r.h)}" placeholder="0"></label>
        <label>Qty<input data-k="qty" inputmode="numeric" value="${esc(r.qty)}" placeholder="1"></label>
        <div class="cube-line"><span class="hint">Cube</span><b data-out>${fmt(lineCuFt(r))}</b><span class="hint">cu ft</span></div>
        ${rows.length > 1 ? `<button type="button" class="ghost cube-rm" data-rm="${i}" aria-label="Remove line ${i + 1}">Remove</button>` : '<span></span>'}
      </div>`).join('');
    recalc();
  }
  function recalc() {
    document.querySelectorAll('#cubeRows .cube-row').forEach((row) => {
      const r = rows[+row.dataset.i]; if (r) row.querySelector('[data-out]').textContent = fmt(lineCuFt(r));
    });
    const t = totals();
    el('cubeTotal').textContent = fmt(t.cuft) + ' cu ft';
    el('cubeTotalDetail').textContent = t.cuft > 0 ? `${fmt(t.cuin, 0)} cu in  ·  ${fmt(t.m3, 3)} m³` : '—';
    el('cubePieces').textContent = fmt(t.pieces, 0);
    el('cubeCost').textContent = t.cost === null ? '—' : money(t.cost);
    save();
  }

  function summaryLines() {
    const u = UNIT[el('cubeUnit').value] || 'in', t = totals();
    const lines = ['Cube Summary - ' + new Date().toLocaleString()];
    rows.forEach((r, i) => {
      const c = lineCuFt(r); if (!(c > 0)) return;
      lines.push(`${r.desc || 'Line ' + (i + 1)}: ${dim(r.l)} x ${dim(r.w)} x ${dim(r.h)} ${u} x ${r.qty || 0} = ${fmt(c)} cu ft`);
    });
    lines.push(`Total: ${fmt(t.cuft)} cu ft (${fmt(t.pieces, 0)} pieces)`);
    if (t.cost !== null) lines.push(`Estimated freight: ${money(t.cost)} at ${money(t.rate)} per cu ft`);
    if (el('cubeRoundUp').checked) lines.push('Dimensions rounded up to the next whole ' + u);
    return lines;
  }

  function init() {
    if (!el('utilCube')) return;
    load(); renderRows();
    el('cubeRows').addEventListener('input', (e) => {
      const inp = e.target.closest('[data-k]'), row = e.target.closest('.cube-row');
      if (!inp || !row) return;
      rows[+row.dataset.i][inp.dataset.k] = inp.value; recalc();
    });
    el('cubeRows').addEventListener('click', (e) => {
      const b = e.target.closest('[data-rm]'); if (!b) return;
      rows.splice(+b.dataset.rm, 1); if (!rows.length) rows = [blank()]; renderRows();
    });
    el('cubeAddRow').onclick = () => {
      rows.push(blank()); renderRows();
      const last = document.querySelector('#cubeRows .cube-row:last-child [data-k="l"]'); if (last) last.focus();
    };
    el('cubeUnit').onchange = renderRows;
    el('cubeRate').oninput = recalc;
    el('cubeRoundUp').onchange = recalc;
    el('cubeCopyBtn').onclick = () => {
      const t = summaryLines().join('\n');
      (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => window.LWHUI.toast('Summary copied')).catch(() => alert(t));
    };
    el('cubeCsvBtn').onclick = () => {
      const u = UNIT[el('cubeUnit').value] || 'in';
      const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const out = [['Description', `Length (${u})`, `Width (${u})`, `Height (${u})`, 'Qty', 'Cubic Feet'].map(q).join(',')];
      rows.forEach((r, i) => { const c = lineCuFt(r); if (c > 0) out.push([r.desc || 'Line ' + (i + 1), dim(r.l), dim(r.w), dim(r.h), r.qty, c.toFixed(2)].map(q).join(',')); });
      const t = totals();
      out.push(['Total', '', '', '', t.pieces, t.cuft.toFixed(2)].map(q).join(','));
      if (t.cost !== null) out.push(['Estimated freight', '', '', '', '', t.cost.toFixed(2)].map(q).join(','));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([out.join('\r\n')], { type: 'text/csv' }));
      a.download = ((window.APP_CONFIG && APP_CONFIG.fileBase) || 'LWH') + ' Cube ' + new Date().toISOString().slice(0, 10) + '.csv';
      document.body.appendChild(a); a.click(); a.remove();
      window.LWHUI.toast('CSV downloaded');
    };
    el('cubePrintBtn').onclick = () => {
      const u = UNIT[el('cubeUnit').value] || 'in', t = totals(), out = el('cubePrintOutput');
      const th = 'style="text-align:left;border-bottom:2px solid #000;padding:5px"', td = 'style="padding:5px;border-bottom:1px solid #999"';
      const body = rows.map((r, i) => { const c = lineCuFt(r); return c > 0 ? `<tr><td ${td}>${esc(r.desc || 'Line ' + (i + 1))}</td><td ${td}>${dim(r.l)}</td><td ${td}>${dim(r.w)}</td><td ${td}>${dim(r.h)}</td><td ${td}>${esc(r.qty)}</td><td ${td}>${fmt(c)}</td></tr>` : ''; }).join('');
      out.innerHTML = `<div class="checklist-page">
        <h1 style="font-size:22px;margin:0 0 4px">${esc((window.APP_CONFIG && APP_CONFIG.fileBase) || "LWH")} Cube Summary</h1>
        <p style="color:#555;font-size:12px;margin:0 0 14px">Generated ${new Date().toLocaleString()}${el('cubeRoundUp').checked ? ' · dimensions rounded up to the next whole ' + u : ''}</p>
        <table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr><th ${th}>Description</th><th ${th}>L (${u})</th><th ${th}>W (${u})</th><th ${th}>H (${u})</th><th ${th}>Qty</th><th ${th}>Cu Ft</th></tr></thead><tbody>${body}</tbody></table>
        <p style="font-size:20px;font-weight:900;margin-top:14px">Total: ${fmt(t.cuft)} cu ft &nbsp;·&nbsp; ${fmt(t.pieces, 0)} pieces</p>
        <p style="font-size:13px;margin:0">${fmt(t.cuin, 0)} cu in · ${fmt(t.m3, 3)} m³</p>
        ${t.cost !== null ? `<p style="font-size:16px;font-weight:700">Estimated freight: ${money(t.cost)} at ${money(t.rate)} per cu ft</p>` : ''}
      </div>`;
      setTimeout(() => window.toolsPrint(out), 50);
    };
    window.LWHToolClear = window.LWHToolClear || {};
    window.LWHToolClear.cube = () => { rows = [blank()]; el('cubeRate').value = ''; el('cubeRoundUp').checked = false; renderRows(); };
  }
  window.addEventListener('load', init);
})();
