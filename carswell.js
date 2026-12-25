/* Carswell-OEI app shell (carswell.css): the top bar shows the open section's name, and on phones the
   bottom bar keeps the open section in view. Only presentation; all data work stays in app.js. */
(function () {
  "use strict";
  const title = document.getElementById("pageTitle");
  const nav = document.querySelector(".side .tabs");
  function sync() {
    const t = document.querySelector(".tab.active");
    if (!t) return;
    const label = (t.querySelector("span") || t).textContent.trim();
    if (title && title.textContent !== label) title.textContent = label;
    document.body.dataset.tab = t.dataset.tab;
    if (nav && nav.scrollWidth > nav.clientWidth) t.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }
  new MutationObserver(sync).observe(nav, { subtree: true, attributes: true, attributeFilter: ["class"] });
  sync();
})();
