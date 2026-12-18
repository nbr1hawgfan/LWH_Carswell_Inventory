/* Unit history (the "life" of a unit): arrived + inbound Bill-To Ref + shipped from, then shipped + outbound
   Bill-To Ref + consignee. Data comes from cust_unit_events (Sync-UnitHistory.ps1), which keeps every event,
   so shipped units can still be looked up. Turned on per customer with features.unit_history. */
(function () {
  "use strict";
  const A = window.App;
  const { $, esc, num, plural, fmtDate, fmtStamp, api, busy, fail, openModal } = A;
  const H = { r: null };

  const COLS = () => [
    ["customer_id", A.labelOf("customer_id", "Customer ID")], ["status", "Status"], ["item_number", "Item"],
    ["lot_number", A.labelOf("lot_number", "Lot")], ["in_date", "Arrived"], ["in_ref", "Inbound Bill-To Ref"],
    ["in_shipper", "Shipped From"], ["out_date", "Shipped"], ["out_ref", "Outbound Bill-To Ref"],
    ["out_consignee", "Consignee / Dealer"], ["days_here", "Days Here"], ["in_lwh_id", A.labelOf("lwh_id", "LWH ID")]];
  const EV_COLS = () => [["event_date", "Date"], ["event_type", "Direction"], ["lwh_id", A.labelOf("lwh_id", "LWH ID")],
    ["inv_receipt", "INV Receipt"], ["bill_to_ref", "Bill-To Ref"], ["shipper", "Shipper"], ["consignee", "Consignee"],
    ["carrier", "Carrier"], ["location", "Warehouse"], ["qty", "Qty"]];
  const DATE = new Set(["in_date", "out_date", "event_date"]);
  const cellv = (k, v) => (DATE.has(k) ? fmtDate(v) : k === "days_here" || k === "qty" ? num(v) : (v ?? ""));

  async function lookup(q, log) {
    const r = await api("history", { query: q, log: !!log });
    H.r = r;
    return r;
  }

  function render() {
    const r = H.r; if (!r) return;
    const cols = COLS();
    $("histTable").querySelector("thead").innerHTML = "<tr>" + cols.map(([, l]) => `<th>${esc(l)}</th>`).join("") + "</tr>";
    $("histTable").querySelector("tbody").innerHTML = r.units.length ? r.units.map((u, i) => `<tr class="clickable" data-i="${i}" tabindex="0" title="Show every event">` +
        cols.map(([k]) => k === "status"
          ? `<td><span class="dir ${u.status === "Shipped" ? "Outbound" : "Inbound"}">${esc(u.status)}</span></td>`
          : `<td>${esc(cellv(k, u[k]))}</td>`).join("") + "</tr>").join("")
      : `<tr><td class="empty" colspan="${cols.length}">No history found. Check the number, or the history sync may not have run yet.</td></tr>`;
    const nf = r.not_found || [];
    $("histNotFound").hidden = !nf.length;
    if (nf.length) $("histNotFound").innerHTML = `<span><strong>${nf.length === 1 ? "1 entry" : num(nf.length) + " entries"} not found</strong>: ${esc(nf.slice(0, 40).join(", "))}${nf.length > 40 ? " ..." : ""}</span>`;
    const shipped = r.units.filter((u) => u.status === "Shipped").length;
    $("histInfo").textContent = r.units.length
      ? `${plural(r.units.length, A.unit())}: ${num(r.units.length - shipped)} in the warehouse, ${num(shipped)} shipped.` + (r.as_of ? ` History updated ${fmtStamp(r.as_of)}.` : "")
      : "";
    $("histExportBtn").disabled = !r.units.length;
  }

  function eventsTable(k) {
    const ev = H.r.events.filter((e) => e.k === k), cols = EV_COLS();
    return `<div class="table-wrap"><table><thead><tr>${cols.map(([, l]) => `<th>${esc(l)}</th>`).join("")}</tr></thead><tbody>${
      ev.map((e) => "<tr>" + cols.map(([c]) => c === "event_type"
        ? `<td><span class="dir ${esc(e[c])}">${esc(e[c])}</span></td>` : `<td>${esc(cellv(c, e[c]))}</td>`).join("") + "</tr>").join("")}</tbody></table></div>`;
  }

  async function find() {
    const q = $("histQ").value.trim();
    if (q.length < 3) { $("histQ").focus(); return; }
    busy(true, "Looking up history");
    try { await lookup(q, true); render(); }
    catch (e) { fail(e); }
    finally { busy(false); }
  }

  /* From the unit detail dialog: one unit's life */
  async function forUnit(row) {
    const q = [row.customer_id, row.lwh_id].filter(Boolean).join(" ");
    busy(true, "Looking up history");
    try {
      const r = await lookup(q, false);
      busy(false);
      const u = r.units[0];
      if (!u) { openModal("History", "<p>No history yet for this unit. The history sync may not have picked it up yet.</p>", [{ label: "Close" }]); return; }
      openModal(`History: ${u.customer_id || u.in_lwh_id}`, `
        <dl class="detail">
          <dt>Arrived</dt><dd>${esc(fmtDate(u.in_date))}</dd><dt>Inbound Bill-To Ref</dt><dd>${esc(u.in_ref || "-")}</dd>
          <dt>Shipped From</dt><dd>${esc(u.in_shipper || "-")}</dd>
          <dt>Shipped</dt><dd>${esc(u.out_date ? fmtDate(u.out_date) : "Still in the warehouse")}</dd>
          <dt>Outbound Bill-To Ref</dt><dd>${esc(u.out_ref || "-")}</dd><dt>Consignee / Dealer</dt><dd>${esc(u.out_consignee || "-")}</dd>
        </dl><h3 class="users-h">Every event</h3>${eventsTable(u.k)}`, [{ label: "Close" }]);
    } catch (e) { busy(false); fail(e); }
  }

  function exportXlsx() {
    if (!H.r || !A.xlsxReady()) return;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, A.sheet(COLS().map(([k, l]) => [k, l]), H.r.units.map((u) => ({ ...u, days_here: u.days_here }))), "Units");
    XLSX.utils.book_append_sheet(wb, A.sheet(EV_COLS().map(([k, l]) => [k, l]), H.r.events), "Events");
    XLSX.writeFile(wb, `${A.cfg.fileBase} Unit History ${A.stamp()}.xlsx`);
  }

  $("histFindBtn").onclick = find;
  $("histClearBtn").onclick = () => { $("histQ").value = ""; H.r = null; $("histTable").querySelector("tbody").innerHTML = ""; $("histInfo").textContent = ""; $("histNotFound").hidden = true; $("histQ").focus(); };
  $("histExportBtn").onclick = exportXlsx;
  $("histQ").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey || !e.target.value.includes("\n"))) { if (!e.shiftKey) { e.preventDefault(); find(); } } });
  $("histTable").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-i]"); if (!tr || !H.r) return;
    const u = H.r.units[+tr.dataset.i];
    openModal(`History: ${u.customer_id || u.in_lwh_id}`, eventsTable(u.k), [{ label: "Close" }]);
  });

  window.UnitHistory = { show: () => setTimeout(() => $("histQ").focus(), 30), forUnit };
})();
