/* Open orders + allocation. The WMS has no allocation (a unit is on hand, or scanned to a load and gone), so LWH uploads
   ArcBest's "Orders Submitted Rolling" sheet here and the app nets it against inventory:
     Available = On hand - Allocated (ordered qty not yet shipped against the order's Arcbest Ref / Load ID).
   An order drops out of Allocated as its units are scanned out under the 801 ref in the WMS, and is closed once that
   outbound load is Completed. Server side: cust3_orders / cust3_orders_upload (supabase/sql/05_open_orders.sql).
   Turned on per customer with features.open_orders. */
(function () {
  "use strict";
  const A = window.App;
  const { $, esc, num, plural, fmtDate, fmtStamp, api, busy, toast, fail, openModal, closeModal } = A;
  const O = { r: null, view: "items", showShipped: false };

  const shipPill = (s) => !s ? "" : `<span class="pill ship ${s === "Everywhere" ? "ev" : s === "Not on item list" ? "no" : "ca"}">${esc(s === "Everywhere" || s === "Not on item list" ? s : s + " only")}</span>`;
  const statusPill = (s) => `<span class="pill ord-${esc(s.toLowerCase())}">${esc(s)}</span>`;
  const clean = (v) => String(v ?? "").replace(/_x000D_/gi, "").replace(/\r/g, "").trim();
  /* Delivery # = ArcBest's 801 ref (or a Delivery # column, if their sheet ever carries one). The pickup time comes from the
     outbound booking for that ref in the dock appointment app. */
  const delNo = (x) => x.delivery_no || x.ref || x.arcbest_ref || "";
  const apptTxt = (v) => v ? fmtStamp(v) : "";
  const delChips = (ds) => (ds || []).map((d) => `<button type="button" class="del-chip" data-ref="${esc(d.ref)}"
      title="${esc([d.dealer, d.state].filter(Boolean).join(", "))}${d.load_id ? " · Load " + esc(d.load_id) : ""} · ${num(d.open)} open${d.appt_at ? " · pickup " + esc(apptTxt(d.appt_at)) : " · no pickup booked"}">
      <b>${esc(delNo(d))}</b><span>${num(d.open)}${d.appt_at ? " · " + esc(apptTxt(d.appt_at)) : ""}</span></button>`).join("");

  /* ---------- load + render ---------- */
  async function load() {
    busy(true, "Loading open orders");
    try { O.r = await api("orders"); render(); }
    catch (e) { fail(e); }
    finally { busy(false); }
  }

  function render() {
    const r = O.r; if (!r) return;
    const open = r.lines.filter((l) => l.open_qty > 0);
    const onHand = r.items.reduce((s, i) => s + Number(i.on_hand || 0), 0);
    const alloc = r.items.reduce((s, i) => s + Number(i.allocated || 0), 0);
    const short = r.items.filter((i) => Number(i.available) < 0);
    $("ordOnHand").textContent = num(onHand);
    $("ordAlloc").textContent = num(alloc);
    $("ordAvail").textContent = num(onHand - alloc);
    $("ordLoads").textContent = num(new Set(open.map((l) => l.arcbest_ref)).size);
    $("ordOpen").textContent = num(open.reduce((s, l) => s + Number(l.open_qty || 0), 0));
    const up = r.uploads[0];
    $("ordAsOf").textContent = (up ? `Orders from ${up.file_name || "upload"}, ${fmtStamp(up.uploaded_at)} by ${up.uploaded_by}. ` : "No open orders uploaded yet. ")
      + (r.as_of ? `Inventory and shipments as of ${fmtStamp(r.as_of)}.` : "");
    $("ordShort").hidden = !short.length;
    if (short.length) $("ordShort").innerHTML = `<span><strong>Short:</strong> ${short.map((i) => `${esc(i.item_number)} needs ${num(-i.available)} more`).join(" · ")}</span>`;
    $("ordUploadBtn").hidden = !A.isLwh();
    $("ordHistBtn").hidden = !A.isLwh() || !r.uploads.length;
    document.querySelectorAll("#ordSeg .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === O.view));
    $("ordShippedWrap").hidden = O.view !== "orders";
    O.view === "items" ? renderItems() : renderOrders();
  }

  function renderItems() {
    const f = $("ordQ").value.trim().toUpperCase();
    const rows = O.r.items.filter((i) => f ? [i.item_number, i.model, i.model_group, i.ship_to, ...(i.deliveries || []).flatMap((d) => [d.ref, d.delivery_no, d.load_id, d.dealer])]
        .some((v) => String(v || "").toUpperCase().includes(f))
      : Number(i.on_hand) || Number(i.allocated));   // listed items with none on hand and none ordered show only when filtered
    $("ordTable").querySelector("thead").innerHTML = `<tr><th>Item #</th><th>Model</th><th>Ships To</th><th class="r">On Hand</th>
      <th class="r">Allocated</th><th class="r">Available</th><th class="r">Open Loads</th><th>Allocated To (Delivery # · open · pickup)</th></tr>`;
    $("ordTable").querySelector("tbody").innerHTML = rows.length ? rows.map((i) => {
      const av = Number(i.available), cls = av < 0 ? "neg" : av === 0 && Number(i.on_hand) ? "zero" : "";
      return `<tr class="${Number(i.allocated) ? "clickable" : ""}" data-item="${esc(i.item_number)}" tabindex="0">
        <td>${esc(i.item_number)}</td><td>${esc(i.model || "")}</td><td>${shipPill(i.ship_to)}</td>
        <td class="r">${num(i.on_hand)}</td><td class="r">${Number(i.allocated) ? num(i.allocated) : '<span class="sub">0</span>'}</td>
        <td class="r"><span class="avail ${cls}">${num(av)}</span></td><td class="r">${Number(i.loads) ? num(i.loads) : ""}</td><td class="del-cell">${delChips(i.deliveries)}</td></tr>`;
    }).join("") : `<tr><td class="empty" colspan="8">Nothing matches.</td></tr>`;
    const t = (k) => rows.reduce((s, i) => s + Number(i[k] || 0), 0), tav = t("on_hand") - t("allocated");
    const openLoads = new Set(O.r.lines.filter((l) => l.open_qty > 0 && rows.some((i) => i.item_number === l.item_number)).map((l) => l.arcbest_ref)).size;
    $("ordTable").querySelector("tfoot").innerHTML = rows.length ? `<tr><td colspan="3"><b>Total${f ? " (filtered)" : ""}</b></td>
      <td class="r"><b>${num(t("on_hand"))}</b></td><td class="r"><b>${num(t("allocated"))}</b></td>
      <td class="r"><span class="avail ${tav < 0 ? "neg" : ""}">${num(tav)}</span></td><td class="r"><b>${num(openLoads)}</b></td><td></td></tr>` : "";
    $("ordInfo").textContent = "Available = on hand minus allocated. Select an item to see its orders, or a delivery # to see that load. Pickup times come from the dock appointment bookings.";
  }

  function orderRows() {
    const f = $("ordQ").value.trim().toUpperCase();
    return O.r.lines.filter((l) => (O.showShipped || l.status !== "Shipped") &&
      (!f || [l.arcbest_ref, l.delivery_no, l.load_id, l.order_no, l.dealer, l.city, l.state, l.item_number, l.model, l.status].some((v) => String(v || "").toUpperCase().includes(f))));
  }

  function renderOrders() {
    const rows = orderRows();
    const hasDel = O.r.lines.some((l) => l.delivery_no && l.delivery_no !== l.arcbest_ref);   // only if ArcBest sends a separate Delivery # column
    $("ordTable").querySelector("thead").innerHTML = `<tr><th>Status</th>${hasDel ? "<th>Delivery #</th>" : ""}<th>${hasDel ? "Arcbest Ref" : "Delivery # (Arcbest Ref)"}</th><th>Load ID</th><th>Pickup Appt</th><th>Order #</th><th>Dealer</th>
      <th>City, State</th><th>Item #</th><th>Model</th><th class="r">Qty</th><th class="r">Shipped</th><th class="r">Open</th></tr>`;
    const cols = hasDel ? 13 : 12;
    $("ordTable").querySelector("tbody").innerHTML = rows.length ? rows.map((l) => `<tr class="clickable" data-i="${O.r.lines.indexOf(l)}" tabindex="0">
        <td>${statusPill(l.status)}</td>${hasDel ? `<td><b>${esc(l.delivery_no)}</b></td>` : ""}<td>${hasDel ? esc(l.arcbest_ref) : `<b>${esc(l.arcbest_ref)}</b>`}</td><td>${esc(l.load_id)}</td>
        <td>${l.appt_at ? esc(apptTxt(l.appt_at)) : l.status === "Shipped" ? "" : '<span class="sub">Not booked</span>'}</td><td>${esc(l.order_no)}</td><td>${esc(l.dealer)}</td>
        <td>${esc([l.city, l.state].filter(Boolean).join(", "))}</td><td>${esc(l.item_number)}${l.ship_to === "Not on item list" ? " " + shipPill(l.ship_to) : ""}</td>
        <td>${esc(l.model || "")}</td><td class="r">${num(l.qty)}</td><td class="r">${Number(l.shipped) ? num(l.shipped) : ""}</td>
        <td class="r"><b>${Number(l.open_qty) ? num(l.open_qty) : ""}</b></td></tr>`).join("")
      : `<tr><td class="empty" colspan="${cols}">${O.r.lines.length ? "Nothing matches." : "No open orders yet."}</td></tr>`;
    const t = (k) => rows.reduce((s, l) => s + Number(l[k] || 0), 0);
    $("ordTable").querySelector("tfoot").innerHTML = rows.length ? `<tr><td colspan="${cols - 3}"><b>Total: ${plural(rows.length, "line")} on ${plural(new Set(rows.map((l) => l.arcbest_ref)).size, "load")}</b></td>
      <td class="r"><b>${num(t("qty"))}</b></td><td class="r"><b>${num(t("shipped"))}</b></td><td class="r"><b>${num(t("open_qty"))}</b></td></tr>` : "";
    const loads = new Set(rows.map((l) => l.arcbest_ref)).size;
    $("ordInfo").textContent = `${plural(rows.length, "order line")} on ${plural(loads, "load")}. Open orders come off Allocated as they are scanned out under their Arcbest Ref or Load ID.`;
  }

  function showLine(l) {
    const hours = clean(l.comments).split(/\||\n/).map((s) => s.trim()).filter(Boolean)
      .map((s) => esc(/^[A-Za-z]+day,/.test(s) ? s.replace(/,/, ": ").replace(/,/g, " to ") : s)).join("<br>");
    openModal(`${l.dealer || "Order"} · ${l.arcbest_ref}`, `
      <dl class="detail">
        <dt>Status</dt><dd>${statusPill(l.status)}${l.ship_date ? ` ${esc(fmtDate(l.ship_date))}` : ""}</dd>
        ${l.delivery_no && l.delivery_no !== l.arcbest_ref ? `<dt>Delivery #</dt><dd>${esc(l.delivery_no)}</dd>` : ""}
        <dt>${l.delivery_no && l.delivery_no !== l.arcbest_ref ? "Arcbest Ref" : "Delivery # (Arcbest Ref)"}</dt><dd>${esc(l.arcbest_ref)}</dd><dt>Load ID</dt><dd>${esc(l.load_id || "-")}</dd>
        <dt>Pickup appointment</dt><dd>${l.appt_at ? `${esc(apptTxt(l.appt_at))} <span class="sub">(${esc(String(l.appt_status || "").replace("_", " ").toLowerCase())})</span>` : "Not booked yet"}</dd>
        <dt>Order #</dt><dd>${esc(l.order_no || "-")}</dd>
        <dt>Item</dt><dd>${esc(l.item_number)} ${shipPill(l.ship_to)}<br><span class="sub">${esc(l.model || "")}</span>${l.unit_desc && l.unit_desc !== l.model ? `<br><span class="sub">ArcBest: ${esc(l.unit_desc)}</span>` : ""}</dd>
        <dt>Qty / shipped / open</dt><dd>${num(l.qty)} / ${num(l.shipped)} / <b>${num(l.open_qty)}</b></dd>
        <dt>Dealer</dt><dd>${esc(l.dealer)}<br>${esc(l.address)}<br>${esc([l.city, l.state].filter(Boolean).join(", "))} ${esc(l.zip)}${l.ship_zip && l.ship_zip !== l.zip ? `<br><span class="sub">Shipping zip ${esc(l.ship_zip)}</span>` : ""}</dd>
        <dt>Phone</dt><dd>${esc(l.phone || "-")}</dd><dt>Email</dt><dd>${esc(l.email || "-")}</dd>
        <dt>Receiving hours</dt><dd>${hours || "-"}</dd>
        <dt>On the list since</dt><dd>${esc(fmtStamp(l.first_seen))}</dd>
      </dl>`, [{ label: "Close" }]);
  }

  /* ---------- upload ---------- */
  const COLS = {   // normalized sheet header -> field
    arcbestref: "arcbest_ref", loadid: "load_id", orderno: "order_no", ordernumber: "order_no", customer: "dealer",
    address: "address", city: "city", state: "state", zipcode: "zip", zip: "zip", phone: "phone", email: "email",
    abfcomments: "comments", comments: "comments", productshortcode: "item_number", item: "item_number", qty: "qty", quantity: "qty",
    unitdesc: "unit_desc", unitdescription: "unit_desc", shippingzip: "ship_zip", shipzip: "ship_zip",
  };
  const colFor = (h) => COLS[norm(h)] || (/deliver/.test(norm(h)) ? "delivery_no" : null);   // "Delivery #", "Delivery Number", "ABF Delivery No" ...
  const norm = (h) => String(h ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

  function parse(buf) {
    const wb = XLSX.read(buf, { type: "array" });
    for (const name of wb.SheetNames) {
      const aoa = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: "" });
      const hi = aoa.slice(0, 15).findIndex((row) => row.some((c) => norm(c) === "arcbestref") && row.some((c) => norm(c) === "productshortcode"));
      if (hi < 0) continue;
      const map = aoa[hi].map(colFor);
      const rows = [], bad = [];
      aoa.slice(hi + 1).forEach((row, n) => {
        const o = {};
        map.forEach((k, i) => { if (k && !(k in o)) o[k] = clean(row[i]); });
        if (!o.arcbest_ref && !o.item_number) return;                 // spacer row
        const q = Number(o.qty);
        if (!o.arcbest_ref || !o.item_number || !(q > 0) || !Number.isFinite(q)) { bad.push(hi + n + 2); return; }
        o.arcbest_ref = o.arcbest_ref.replace(/\.0+$/, "").toUpperCase();
        o.item_number = o.item_number.toUpperCase(); o.load_id = (o.load_id || "").toUpperCase(); o.qty = String(q);
        if (o.delivery_no) o.delivery_no = o.delivery_no.replace(/\.0+$/, "").toUpperCase();
        if (o.unit_desc) o.unit_desc = o.unit_desc.replace(/\s+/g, " ");
        if (o.comments === "0") o.comments = "";
        rows.push(o);
      });
      return { sheet: name, rows, bad };
    }
    return null;
  }

  function pickFile() {
    if (!A.xlsxReady()) return;
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = ".xlsx,.xls,.xlsm,.csv";
    inp.onchange = async () => {
      const f = inp.files && inp.files[0]; if (!f) return;
      busy(true, "Reading the file");
      let p;
      try { p = parse(await f.arrayBuffer()); } catch { p = null; }
      busy(false);
      if (!p) return alert("This doesn't look like the ArcBest open-orders sheet. It needs columns named Arcbest Ref and Product Short Code.");
      if (!p.rows.length) return alert("No order lines were found in that file.");
      preview(f.name, p);
    };
    inp.click();
  }

  function preview(file, p) {
    const master = new Set(((A.S.dash && A.S.dash.item_master) || []).map((m) => m.item_number));
    const units = p.rows.reduce((s, r) => s + Number(r.qty), 0);
    const loads = new Set(p.rows.map((r) => r.arcbest_ref)).size;
    const key = (r) => [r.arcbest_ref, (r.order_no || "").toUpperCase(), r.item_number].join("|");
    const cur = new Set((O.r ? O.r.lines : []).map(key)), incoming = new Set(p.rows.map(key));
    const isNew = [...incoming].filter((k) => !cur.has(k)).length;
    const gone = (O.r ? O.r.lines : []).filter((l) => !incoming.has(key(l)));
    const goneOpen = gone.filter((l) => l.status !== "Shipped");
    const unknown = [...new Set(p.rows.filter((r) => master.size && !master.has(r.item_number)).map((r) => r.item_number))];
    const warn = [];
    if (unknown.length) warn.push(`<li><b>Not on CFMoto's item list:</b> ${esc(unknown.join(", "))}. They will be allocated but can't match any inventory until the item list or the item # is fixed.</li>`);
    if (p.bad.length) warn.push(`<li><b>Skipped ${plural(p.bad.length, "row")}</b> missing a ref, item or qty: sheet row${p.bad.length === 1 ? "" : "s"} ${esc(p.bad.slice(0, 20).join(", "))}${p.bad.length > 20 ? " ..." : ""}</li>`);
    openModal("Upload open orders", `
      <p><b>${esc(file)}</b> (sheet ${esc(p.sheet)}): ${plural(p.rows.length, "order line")}, ${plural(units, "unit")} on ${plural(loads, "load")}.
        ${O.r && O.r.lines.length ? `${num(isNew)} new since the last upload.` : ""}</p>
      ${warn.length ? `<ul class="ord-warn">${warn.join("")}</ul>` : ""}
      <fieldset class="ord-mode">
        <label><input type="radio" name="ordMode" value="replace" checked> <b>Replace</b> the list with this file (use this for the full rolling list)</label>
        ${goneOpen.length ? `<p class="sub">${plural(goneOpen.length, "open line")} on the current list ${goneOpen.length === 1 ? "is" : "are"} not in this file and would be dropped: ${esc([...new Set(goneOpen.map((l) => l.arcbest_ref))].slice(0, 12).join(", "))}${goneOpen.length > 12 ? " ..." : ""}</p>` : ""}
        <label><input type="radio" name="ordMode" value="add"> <b>Add</b> to the current list (a file with only new orders)</label>
      </fieldset>
      <p class="sub">Orders come off Allocated automatically as they ship under their Arcbest Ref or Load ID.</p>`,
      [{ label: "Cancel" }, { label: "Upload", cls: "primary", onClick: async () => {
        const mode = (document.querySelector('input[name="ordMode"]:checked') || {}).value || "replace";
        closeModal(); busy(true, "Uploading open orders");
        try {
          const r = await api("orders_upload", { file, mode, rows: p.rows });
          toast(`Uploaded ${plural(r.lines, "line")}: ${num(r.added)} new, ${num(r.changed)} changed${r.removed ? `, ${num(r.removed)} dropped` : ""}.`, 5000);
          O.r = await api("orders"); render();
        } catch (e) { fail(e); }
        finally { busy(false); }
      } }]);
  }

  function uploads() {
    const u = O.r.uploads;
    openModal("Recent uploads", `<div class="table-wrap"><table><thead><tr><th>When</th><th>Who</th><th>File</th><th>How</th>
      <th class="r">Lines</th><th class="r">Units</th><th class="r">New</th><th class="r">Changed</th><th class="r">Dropped</th></tr></thead><tbody>${
      u.map((x) => `<tr><td>${esc(fmtStamp(x.uploaded_at))}</td><td>${esc(x.uploaded_by)}</td><td>${esc(x.file_name)}</td><td>${x.mode === "add" ? "Added" : "Replaced"}</td>
        <td class="r">${num(x.lines)}</td><td class="r">${num(x.units)}</td><td class="r">${num(x.added)}</td><td class="r">${num(x.changed)}</td><td class="r">${num(x.removed)}</td></tr>`).join("")
    }</tbody></table></div>`, [{ label: "Close" }]);
  }

  /* ---------- Excel ---------- */
  function exportXlsx() {
    if (!O.r || !A.xlsxReady()) return;
    const wb = XLSX.utils.book_new();
    const aoa = (cols, rows) => {
      const ws = XLSX.utils.aoa_to_sheet([cols.map((c) => c[1])].concat(rows.map((r) => cols.map(([k, , t]) =>
        t === "n" ? Number(r[k] || 0) : t === "d" ? (r[k] ? new Date(r[k] + "T00:00:00") : "") : String(r[k] ?? "")))), { cellDates: true, dateNF: "mm/dd/yyyy" });
      ws["!cols"] = cols.map(([k, l]) => ({ wch: Math.min(48, Math.max(l.length + 2, ...rows.slice(0, 300).map((r) => String(r[k] ?? "").length + 2))) }));
      return ws;
    };
    XLSX.utils.book_append_sheet(wb, aoa([["item_number", "Item #"], ["model", "Model"], ["ship_to", "Ships To"], ["on_hand", "On Hand", "n"],
      ["allocated", "Allocated", "n"], ["available", "Available", "n"], ["loads", "Open Loads", "n"], ["dels", "Allocated To (Delivery #)"]],
      O.r.items.map((i) => ({ ...i, dels: (i.deliveries || []).map((d) => `${delNo(d)} (${d.open}${d.appt_at ? ", pickup " + apptTxt(d.appt_at) : ""})`).join("; ") }))), "Available");
    XLSX.utils.book_append_sheet(wb, aoa([["status", "Status"], ["delivery_no", "Delivery #"], ["arcbest_ref", "Arcbest Ref"], ["load_id", "Load ID"], ["appt", "Pickup Appt"], ["order_no", "Order #"],
      ["dealer", "Dealer"], ["city", "City"], ["state", "State"], ["item_number", "Item #"], ["model", "Model"], ["ship_to", "Ships To"],
      ["qty", "Qty", "n"], ["shipped", "Shipped", "n"], ["open_qty", "Open", "n"], ["ship_date", "Ship Date", "d"]],
      O.r.lines.map((l) => ({ ...l, delivery_no: l.delivery_no || l.arcbest_ref, appt: apptTxt(l.appt_at) }))), "Orders");
    XLSX.writeFile(wb, `${A.cfg.fileBase} Open Orders ${A.stamp()}.xlsx`);
  }

  /* ---------- wiring ---------- */
  document.querySelectorAll("#ordSeg .seg-btn").forEach((b) => (b.onclick = () => { O.view = b.dataset.view; render(); }));
  $("ordShipped").addEventListener("change", () => { O.showShipped = $("ordShipped").checked; render(); });
  let t = null;
  $("ordQ").addEventListener("input", () => { clearTimeout(t); t = setTimeout(render, 150); });
  $("ordRefreshBtn").onclick = load;
  $("ordUploadBtn").onclick = pickFile;
  $("ordHistBtn").onclick = uploads;
  $("ordExportBtn").onclick = exportXlsx;
  $("ordTable").addEventListener("click", (e) => {
    const c = e.target.closest(".del-chip"); if (!c) return;
    e.stopPropagation(); O.view = "orders"; $("ordQ").value = c.dataset.ref; render();
  }, true);
  const pick = (tr) => {
    if (!tr || !O.r) return;
    if (tr.dataset.i !== undefined) return showLine(O.r.lines[+tr.dataset.i]);
    const it = O.r.items.find((i) => i.item_number === tr.dataset.item);
    if (it && Number(it.allocated)) { O.view = "orders"; $("ordQ").value = it.item_number; render(); }
  };
  $("ordTable").addEventListener("click", (e) => pick(e.target.closest("tr[data-i],tr[data-item]")));
  $("ordTable").addEventListener("keydown", (e) => { if (e.key === "Enter") pick(e.target.closest("tr[data-i],tr[data-item]")); });

  window.Orders = { show: () => load() };
})();
