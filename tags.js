/* 4x6 tags (Code 128). One unit per 4 x 6 in label.
   What goes on the tag comes from the customer's v3 config (Supabase cust_app_customers.v3.tag):
     big       field for the large barcode (Nissan: customer_id = Return Auth)
     fallback  field used when "big" is blank (Nissan: lwh_id = Control #), and the tag says so
     small     second, smaller barcode (Nissan: lwh_id)
     fields    the text lines under the barcodes ("bay" adds the big Bay box; leave it out to hide the bay)
     codes     extra scannable barcodes in a row of their own, e.g. ["item_number", "vendor"] (Carswell);
               a field shown here is left out of the text lines
     brand     "customer" = the customer's name only: no Logistics Warehouse / ArcBest name and no LWH
               warehouse code (CFMoto: the tag travels with the unit to the dealer)
   Labels come from the customer's column names, so CFMoto / ArcBest only need their own config. */
(function () {
  "use strict";
  const A = window.App;
  const { $, esc, num, plural, fmtDate, api, busy, toast, fail, confirmBox } = A;
  const T = { rows: [], last: "" };
  const PREVIEW_MAX = 12;
  const ASK_OVER = 150;

  const cfg = () => Object.assign({ big: "customer_id", fallback: "lwh_id", small: "lwh_id",
    fields: ["item_number", "item_description", "unique2", "date_received", "bay"] },
    (A.S.dash && A.S.dash.customer && A.S.dash.customer.tag) || (A.S.config && A.S.config.tag) || {});   // dashboard copy is fresh
  const label = (k) => A.labelOf(k, { lwh_id: "LWH ID", customer_id: "Customer ID", item_number: "Item", bay: "Bay",
    date_received: "Received", lot_number: "Lot", unique2: "Color", item_description: "Description" }[k] || k);
  const val = (row, k) => {
    const v = row[k];
    if (v === null || v === undefined) return "";
    return k === "date_received" ? fmtDate(v) : String(v);
  };

  function tagHtml(row) {
    const c = cfg();
    let bigKey = c.big, bigVal = val(row, c.big), note = "";
    if (!bigVal) { bigKey = c.fallback; bigVal = val(row, c.fallback); note = `No ${label(c.big)} on file: large barcode is the ${label(c.fallback)}`; }
    const smallVal = c.small && c.small !== bigKey ? val(row, c.small) : "";
    const codes = (c.codes || []).map((k) => [k, val(row, k)]).filter(([, v]) => v);
    const lines = (c.fields || []).filter((k) => k !== "bay" && !codes.some(([ck]) => ck === k)).map((k) => [label(k), val(row, k)]).filter(([, v]) => v);
    const custOnly = c.brand === "customer";
    const custName = esc((A.cfg.fileBase || A.S.dash.customer.name || "").toUpperCase());
    return `<div class="t46">
      <div class="t46-head${custOnly ? " solo" : ""}">
        ${custOnly ? "" : `<div class="t46-co">Logistics Warehouse, Inc.<small>${esc(A.cfg.account ? A.cfg.account + " account" : "Fort Smith, AR")}</small></div>`}
        <div class="t46-cust">${custName}</div>
      </div>
      <div class="t46-biglab">${esc(label(bigKey))}</div>
      <svg class="t46-big" data-bc="${esc(bigVal)}" data-size="big"></svg>
      <div class="t46-bigtxt">${esc(bigVal)}</div>
      ${note ? `<div class="t46-note">${esc(note)}</div>` : ""}
      <div class="t46-row">
        ${smallVal ? `<div class="t46-small"><svg data-bc="${esc(smallVal)}" data-size="small"></svg>
          <div>${esc(label(c.small))} ${esc(smallVal)}</div></div>` : '<div class="t46-small"></div>'}
        ${(c.fields || []).includes("bay") ? `<div class="t46-bay">Bay<b>${esc(val(row, "bay"))}</b></div>` : ""}
      </div>
      ${codes.length ? `<div class="t46-codes">${codes.map(([k, v]) => `<div class="t46-code">
        <div class="t46-codelab">${esc(label(k))}</div><svg data-bc="${esc(v)}" data-size="code"></svg>
        <div class="t46-codetxt">${esc(v)}</div></div>`).join("")}</div>` : ""}
      <dl class="t46-grid">${lines.map(([l, v]) => `<dt>${esc(l)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      <div class="t46-foot"><span>${custOnly ? "" : esc(row.location || "")}</span><span>Printed ${esc(new Date().toLocaleDateString("en-US"))}</span></div>
    </div>`;
  }

  function draw(root) {
    if (!window.JsBarcode) return false;
    root.querySelectorAll("svg[data-bc]").forEach((svg) => {
      const v = svg.getAttribute("data-bc"), big = svg.dataset.size === "big", code = svg.dataset.size === "code";
      if (!v) { svg.remove(); return; }
      try {
        window.JsBarcode(svg, v, { format: "CODE128", displayValue: false, margin: 0,
          width: big ? (v.length > 16 ? 2 : 3) : (v.length > 10 ? 1.4 : 2), height: big ? 120 : code ? 50 : 44 });
        svg.setAttribute("preserveAspectRatio", "none");
      } catch { svg.outerHTML = '<span class="bc-err">Can\'t make a barcode for this value</span>'; }
    });
    return true;
  }

  /* print: a 4x6 page size only while the tags print, so the other sheets still print on letter paper */
  function print(rows, what) {
    if (!rows.length) return;
    if (!window.JsBarcode) { alert("The barcode tool didn't load. Check your connection, refresh the page and try again."); return; }
    let host = $("tagPrint");
    if (!host) { host = document.createElement("div"); host.id = "tagPrint"; document.body.appendChild(host); }
    host.innerHTML = rows.map(tagHtml).join("");
    draw(host);
    const page = document.createElement("style");
    page.textContent = "@page{size:4in 6in;margin:0}";
    document.head.appendChild(page);
    document.body.classList.add("printing-tags");
    const old = document.title;
    document.title = `${A.cfg.fileBase} Tags ${A.stamp()}`;
    const done = () => {
      document.body.classList.remove("printing-tags"); page.remove(); host.innerHTML = ""; document.title = old;
      window.removeEventListener("afterprint", done);
    };
    window.addEventListener("afterprint", done);
    api("tag_log", { count: rows.length, what: what || "" }).catch(() => {});
    setTimeout(() => window.print(), 80);
  }

  async function printChecked(rows, what) {
    if (rows.length > ASK_OVER && !(await confirmBox("Print a lot of tags?",
      `<p>This prints <strong>${num(rows.length)}</strong> tags, one label each. Continue?</p>`, `Print ${num(rows.length)} tags`))) return;
    print(rows, what);
  }

  /* ---------- Tags tab ---------- */
  function render(r) {
    const nf = (r && r.not_found) || [];
    $("tagNotFound").hidden = !nf.length;
    if (nf.length) $("tagNotFound").innerHTML = `<span><strong>${nf.length === 1 ? "1 entry" : num(nf.length) + " entries"} not found</strong> in current inventory: ${esc(nf.slice(0, 40).join(", "))}${nf.length > 40 ? " ..." : ""}</span>`;
    $("tagPrintBtn").disabled = !T.rows.length;
    $("tagPrintBtn").textContent = T.rows.length ? `Print ${plural(T.rows.length, "tag")}` : "Print tags";
    $("tagInfo").textContent = r ? (T.rows.length ? `${plural(T.rows.length, A.unit())} found.` + (T.rows.length > PREVIEW_MAX ? ` Showing the first ${PREVIEW_MAX}.` : "") : "Nothing found.") : "";
    const host = $("tagPreview");
    host.innerHTML = T.rows.slice(0, PREVIEW_MAX).map(tagHtml).join("") +
      (T.rows.length > PREVIEW_MAX ? `<p class="tag-more">+ ${num(T.rows.length - PREVIEW_MAX)} more</p>` : "");
    draw(host);
  }

  async function find() {
    const q = $("tagQ").value.trim();
    if (!q) { $("tagQ").focus(); return; }
    busy(true, "Finding units");
    try {
      const r = await api("export", { query: q, location: "ALL", purpose: "tags" });
      T.rows = r.rows || []; T.last = q;
      render(r);
    } catch (e) { fail(e); }
    finally { busy(false); }
  }

  async function fromSearch(query, location) {
    busy(true, "Getting the units");
    let r;
    try { r = await api("export", { query, location, purpose: "tags" }); }
    catch (e) { busy(false); fail(e); return; }
    busy(false);
    printChecked(r.rows || [], query ? `search "${query.slice(0, 60)}"` : "all on hand");
  }

  function sample() {
    const row = (A.S.lastSearch && A.S.lastSearch.rows[0]) || T.rows[0];
    if (row) return print([row], "test tag");
    print([{ lwh_id: "4369393", customer_id: "5931-T26228662", item_number: "3102MX427CRE", item_description: "3102M-X427CRE",
      category: "Transmissions", chassis: "", unique2: "NEBULA BLACK", lot_additional: "", lot_number: "20261125",
      date_received: "2026-11-25", bay: "TEST", location: "TEST TAG" }], "test tag");
  }

  function show() {
    $("tagBigName").textContent = label(cfg().big);
    if (!$("tagQ").value) setTimeout(() => $("tagQ").focus(), 30);
  }

  $("tagFindBtn").onclick = find;
  $("tagClearBtn").onclick = () => { $("tagQ").value = ""; T.rows = []; render(null); $("tagQ").focus(); };
  $("tagPrintBtn").onclick = () => printChecked(T.rows, T.last ? `"${T.last.slice(0, 60)}"` : "");
  $("tagSampleBtn").onclick = sample;
  $("tagQ").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); find(); } });

  window.Tags = { show, print: printChecked, fromSearch };
})();
