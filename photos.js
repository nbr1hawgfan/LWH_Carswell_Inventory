/* Dock photos — seal, loading and unloading photos taken in the dock appointment app, matched to a unit or load
   by its Bill-To Ref. View in a grid, open full size, download one or the whole load as a .zip. */
(function () {
  "use strict";
  const A = window.App;
  const { $, esc, fmtDate, api, busy, fail, openModal, closeModal } = A;
  const KIND = { seal: "Seal", open: "Trailer open", load: "Product / load", paperwork: "BOL / paperwork", full: "Full trailer", unit: "Unit", damage: "Damage" };
  const kindLabel = (k) => KIND[k] || (k ? k[0].toUpperCase() + k.slice(1) : "Photo");
  const P = { loads: [], flat: [], at: -1 };

  const on = () => {
    const f = Object.assign({}, A.S.features, (A.S.dash && A.S.dash.customer && A.S.dash.customer.features) || {});
    return !!f.dock_photos;
  };

  async function show(query, title) {
    busy(true, "Loading dock photos");
    let r;
    try { r = await api("photos", { query, log: true }); }
    catch (e) { fail(e); return; }
    finally { busy(false); }
    P.loads = r.loads || [];
    P.flat = P.loads.flatMap((l, li) => (l.photos || []).filter((p) => p.url).map((p, pi) => ({ ...p, li, n: pi + 1 })));
    if (!P.flat.length) {
      openModal(title || "Dock photos", `<p>No dock photos were found for <strong>${esc(query)}</strong>.</p>
        <p class="muted">Photos are taken at the dock when a trailer is loaded or unloaded, and are matched by Bill-To Ref.</p>`, [{ label: "Close" }]);
      return;
    }
    let i = 0;
    const html = P.loads.map((l, li) => {
      const ph = (l.photos || []).filter((p) => p.url);
      const grid = ph.map((p) => { const k = i++; return `<button class="ph-thumb" data-k="${k}" title="${esc(kindLabel(p.kind))}">
          <img src="${esc(p.url)}" alt="${esc(kindLabel(p.kind))} photo" loading="lazy"><span>${esc(kindLabel(p.kind))}</span></button>`; }).join("");
      return `<section class="ph-load">
        <div class="ph-head"><div><strong>${esc(l.ref_no || "")}</strong>${l.trailer_no ? ` &middot; Trailer ${esc(l.trailer_no)}` : ""}
          <div class="muted">${esc(l.carrier || "")}${l.carrier ? " &middot; " : ""}${fmtDate(String(l.date || "").slice(0, 10))} &middot; ${ph.length} photo${ph.length === 1 ? "" : "s"}</div></div>
          <button class="btn small" data-zip="${li}">Download all (.zip)</button></div>
        <div class="ph-grid">${grid}</div></section>`;
    }).join("");
    openModal(title || "Dock photos", `<div class="ph-wrap">${html}</div>`, [{ label: "Close" }]);
    $("modal").classList.add("wide");
    const body = $("modalBody");
    body.onclick = (e) => {
      const t = e.target.closest("[data-k]"); if (t) return viewer(Number(t.dataset.k));
      const z = e.target.closest("[data-zip]"); if (z) return zip(Number(z.dataset.zip), z);
    };
  }

  /* ---------- full-size viewer ---------- */
  function viewer(k) {
    P.at = k;
    let v = $("phViewer");
    if (!v) {
      v = document.createElement("div");
      v.id = "phViewer"; v.className = "ph-viewer"; v.setAttribute("role", "dialog"); v.setAttribute("aria-modal", "true");
      v.innerHTML = `<button class="ph-x" aria-label="Close">&times;</button>
        <button class="ph-nav prev" aria-label="Previous photo">&#8249;</button>
        <figure><img alt=""><figcaption></figcaption></figure>
        <button class="ph-nav next" aria-label="Next photo">&#8250;</button>
        <a class="btn small ph-dl" download>Download</a>`;
      document.body.appendChild(v);
      v.querySelector(".ph-x").onclick = closeViewer;
      v.querySelector(".prev").onclick = () => step(-1);
      v.querySelector(".next").onclick = () => step(1);
      v.addEventListener("click", (e) => { if (e.target === v) closeViewer(); });
      // Capture phase so Escape closes only the photo, not the photo list behind it.
      window.addEventListener("keydown", (e) => {
        if (v.hidden) return;
        if (e.key === "Escape") { e.stopImmediatePropagation(); e.preventDefault(); closeViewer(); }
        else if (e.key === "ArrowLeft") step(-1); else if (e.key === "ArrowRight") step(1);
      }, true);
      v.querySelector(".ph-dl").onclick = async (e) => {   // signed URLs are cross-origin, so fetch then save
        e.preventDefault();
        const p = P.flat[P.at];
        try { saveBlob(await (await fetch(p.url)).blob(), fileName(p)); } catch { window.open(p.url, "_blank"); }
      };
    }
    v.hidden = false;
    paint();
  }
  function step(d) { P.at = (P.at + d + P.flat.length) % P.flat.length; paint(); }
  function paint() {
    const v = $("phViewer"), p = P.flat[P.at], l = P.loads[p.li];
    v.querySelector("img").src = p.url;
    v.querySelector("img").alt = kindLabel(p.kind) + " photo";
    v.querySelector("figcaption").textContent =
      `${l.ref_no || ""}${l.trailer_no ? " · Trailer " + l.trailer_no : ""} · ${kindLabel(p.kind)} · ${P.at + 1} of ${P.flat.length}`;
  }
  function closeViewer() { const v = $("phViewer"); if (v) { v.hidden = true; v.querySelector("img").src = ""; } }

  /* ---------- downloads ---------- */
  const safe = (s) => String(s || "").replace(/[^\w\-]+/g, "_").replace(/^_+|_+$/g, "");
  function fileName(p) {
    const l = P.loads[p.li];
    return [safe(l.ref_no), safe(l.trailer_no), safe(kindLabel(p.kind)), String(p.n).padStart(2, "0")].filter(Boolean).join("_") + ".jpg";
  }
  function saveBlob(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  function loadZipLib() {
    if (window.JSZip) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = "assets/js/jszip.min.js";
      s.onload = res; s.onerror = () => rej(new Error("The zip tool didn't load. Check your connection and try again."));
      document.head.appendChild(s);
    });
  }
  async function zip(li, btn) {
    const l = P.loads[li], items = P.flat.filter((p) => p.li === li);
    const label = btn.textContent;
    btn.disabled = true;
    try {
      await loadZipLib();
      const z = new window.JSZip();
      let done = 0;
      await Promise.all(items.map(async (p) => {
        const b = await (await fetch(p.url)).blob();
        z.file(fileName(p), b);
        btn.textContent = `Preparing ${++done} of ${items.length}...`;
      }));
      const blob = await z.generateAsync({ type: "blob" });
      saveBlob(blob, `Dock photos ${safe(l.ref_no)}${l.trailer_no ? "_" + safe(l.trailer_no) : ""}.zip`);
    } catch (e) { fail(e); }
    finally { btn.disabled = false; btn.textContent = label; }
  }

  // The shared dialog gets the wide layout only while photos are open.
  const mo = new MutationObserver(() => { if ($("modal").hidden) $("modal").classList.remove("wide"); });
  mo.observe($("modal"), { attributes: true, attributeFilter: ["hidden"] });

  window.DockPhotos = { on, show };
})();
