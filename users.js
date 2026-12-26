/* Users tab (admins only): add people, change roles, reset PINs, remove access, see recent activity.
   The server checks every one of these again (admin role, 6-digit PINs, unique PINs, last admin stays). */
(function () {
  "use strict";
  const A = window.App;
  const { $, esc, fmtStamp, api, busy, toast, fail, openModal, closeModal, confirmBox } = A;
  const U = { list: [], me: null };
  const ROLE_TEXT = { admin: "Admin", lwh: "LWH", customer: "Customer" };
  const roleOptions = (sel) => ["customer", "lwh", "admin"].map((r) =>
    `<option value="${r}"${r === sel ? " selected" : ""}>${ROLE_TEXT[r]}</option>`).join("");
  const roleHelp = `<p class="hint"><strong>Customer:</strong> inventory, transactions, tags, count results.
    <strong>LWH:</strong> also runs and reviews cycle counts. <strong>Admin:</strong> also manages users.</p>`;

  async function load() {
    busy(true, "Loading users");
    try {
      const r = await api("users");
      U.list = r.users; U.me = r.me;
      render(r.activity || []);
    } catch (e) { fail(e); }
    finally { busy(false); }
  }

  function render(activity) {
    $("userTable").querySelector("tbody").innerHTML = U.list.map((u) => `<tr class="${u.active ? "" : "inactive"}">
        <td><strong>${esc(u.name)}</strong>${u.id === U.me ? ' <span class="muted">(you)</span>' : ""}</td>
        <td><span class="role-pill ${esc(u.role)}">${esc(ROLE_TEXT[u.role] || u.role)}</span></td>
        <td>${u.active ? "Active" : "Removed"}</td>
        <td>${esc(fmtStamp(u.last_login)) || '<span class="muted">Never</span>'}</td>
        <td>${esc(fmtStamp(u.created_at))}</td>
        <td><div class="user-actions">${u.active
          ? `<button class="btn small" data-act="edit" data-id="${u.id}">Name / role</button>
             <button class="btn small" data-act="pin" data-id="${u.id}">Change PIN</button>
             <button class="btn small" data-act="remove" data-id="${u.id}">Remove</button>`
          : `<button class="btn small" data-act="restore" data-id="${u.id}">Give access again</button>`}</div></td></tr>`).join("")
      || '<tr><td class="empty" colspan="6">No users yet.</td></tr>';
    $("actTable").querySelector("tbody").innerHTML = activity.map((a) =>
      `<tr><td>${esc(fmtStamp(a.at))}</td><td>${esc(a.user_name)}</td><td class="wrap">${esc(a.action)}</td></tr>`).join("")
      || '<tr><td class="empty" colspan="3">No activity yet.</td></tr>';
  }

  const pinField = (id, label) => `<div class="field"><label for="${id}">${label}</label>
    <input id="${id}" class="pin-input" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password" placeholder="6 digits">
    <p class="hint">Exactly 6 digits, not all the same or in a row. Every person in this app needs a different PIN.</p></div>`;
  const pinOk = (p) => /^\d{6}$/.test(p);

  function addDialog(preset) {
    openModal(preset ? `Give ${preset.name} access again` : "Add a user", `
      <div class="field"><label for="uName">Name</label>
        <input id="uName" type="text" autocomplete="off" maxlength="60" value="${esc(preset ? preset.name : "")}" ${preset ? "readonly" : ""} placeholder="First and last name"></div>
      <div class="field"><label for="uRole">Role</label><select id="uRole">${roleOptions(preset ? preset.role : "customer")}</select>${roleHelp}</div>
      ${pinField("uPin", "PIN")}
      ${pinField("uPin2", "Type the PIN again")}
      <p id="uMsg" class="msg" role="alert"></p>`, [
      { label: "Cancel" },
      { label: preset ? "Give access" : "Add user", cls: "primary", onClick: async () => {
        const name = $("uName").value.trim(), pin = $("uPin").value.trim();
        if (name.length < 2) return ($("uMsg").textContent = "Enter the person's name.");
        if (!pinOk(pin)) return ($("uMsg").textContent = "The PIN is exactly 6 digits.");
        if (pin !== $("uPin2").value.trim()) return ($("uMsg").textContent = "The two PINs don't match.");
        try {
          await api("user_add", { name, pin, role: $("uRole").value });
          closeModal(); toast(`${name} can sign in now. Give them their PIN in person.`); load();
        } catch (e) { $("uMsg").textContent = e.message; }
      } },
    ]);
  }

  function editDialog(u) {
    openModal(`Edit ${u.name}`, `
      <div class="field"><label for="eName">Name</label><input id="eName" type="text" maxlength="60" value="${esc(u.name)}"></div>
      <div class="field"><label for="eRole">Role</label><select id="eRole">${roleOptions(u.role)}</select>${roleHelp}</div>
      <p id="eMsg" class="msg" role="alert"></p>`, [
      { label: "Cancel" },
      { label: "Save", cls: "primary", onClick: async () => {
        const patch = { id: u.id };
        const name = $("eName").value.trim(), role = $("eRole").value;
        if (name !== u.name) patch.name = name;
        if (role !== u.role) patch.role = role;
        if (Object.keys(patch).length === 1) return closeModal();
        try {
          const r = await api("user_update", patch);
          closeModal();
          if (r.signed_out) { toast("Your role changed. Sign in again."); A.signOut(true); return; }
          toast("Saved."); load();
        } catch (e) { $("eMsg").textContent = e.message; }
      } },
    ]);
  }

  function pinDialog(u) {
    openModal(`Change ${u.name}'s PIN`, `${pinField("pPin", "New PIN")}${pinField("pPin2", "Type it again")}
      <p class="hint">${u.id === U.me ? "You stay signed in on this device." : `${esc(u.name)} is signed out everywhere and uses the new PIN next time.`}</p>
      <p id="pMsg" class="msg" role="alert"></p>`, [
      { label: "Cancel" },
      { label: "Change PIN", cls: "primary", onClick: async () => {
        const pin = $("pPin").value.trim();
        if (!pinOk(pin)) return ($("pMsg").textContent = "The PIN is exactly 6 digits.");
        if (pin !== $("pPin2").value.trim()) return ($("pMsg").textContent = "The two PINs don't match.");
        try { await api("user_pin", { id: u.id, pin }); closeModal(); toast("PIN changed."); load(); }
        catch (e) { $("pMsg").textContent = e.message; }
      } },
    ]);
  }

  async function remove(u) {
    const ok = await confirmBox(`Remove ${u.name}?`, `<p>${esc(u.name)} won't be able to sign in, and is signed out everywhere right away.
      Their past activity stays in the log. You can give them access again later with a new PIN.</p>`, "Remove access", "danger");
    if (!ok) return;
    try {
      const r = await api("user_update", { id: u.id, active: false });
      if (r.signed_out) { A.signOut(true); return; }
      toast(`${u.name} removed.`); load();
    } catch (e) { fail(e); }
  }

  $("userAddBtn").onclick = () => addDialog(null);
  $("userTable").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const u = U.list.find((x) => String(x.id) === b.dataset.id); if (!u) return;
    ({ edit: editDialog, pin: pinDialog, remove, restore: addDialog })[b.dataset.act](u);
  });

  window.Users = { show: load };
})();
