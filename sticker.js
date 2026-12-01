/* ============================================================================
 * ISG — Sticker Accounts & Commission (front end)                    Dec 2026
 * Loaded after app.js. Self-contained: adds its own tab(s) and screens and
 * talks only to the "sticker…" backend actions. Existing screens are untouched.
 * Step 2: Sticker Accounts (search / add / admin edit / import / export / PINs)
 * ========================================================================== */
(function () {
  "use strict";
  if (window.__ISG_STICKER_LOADED__) return;
  window.__ISG_STICKER_LOADED__ = true;

  // Add Francois to the staff list without touching app.js.
  if (typeof STAFF_NAMES_ !== "undefined" && STAFF_NAMES_.indexOf("Francois") === -1) STAFF_NAMES_.splice(3, 0, "Francois");
  (function addFrancoisToPicker() {
    const pick = document.getElementById("staff-picker-modal");
    if (!pick || pick.querySelector('[data-name="Francois"]')) return;
    const grid = pick.querySelector(".sending-as-chip") && pick.querySelector(".sending-as-chip").parentElement;
    if (!grid) return;
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "sending-as-chip"; btn.dataset.name = "Francois"; btn.textContent = "Francois";
    btn.addEventListener("click", () => {
      state.staffName = "Francois";
      try { localStorage.setItem(ISG_STAFF_KEY, "Francois"); } catch (_e) { /* ignore */ }
      const el = document.getElementById("staff-name"); if (el) el.value = "Francois";
      pick.remove(); render();
    });
    grid.appendChild(btn);
  })();

  const TAB_ID = "sticker_accounts";
  const TAB_LABEL = "Sticker Accounts";
  const SHOP = "Shop";
  const PIN_KEY = n => "ISG_STK_PIN_" + n;
  const ADMIN_KEY = "ISG_STK_ADMIN_PIN";

  const S = {
    settings: null, settingsError: "",
    accounts: [], accountsLoaded: false, loading: false,
    query: "", statusFilter: "ALL", ownerFilter: "ALL",
    showAdd: false, editId: "", confirmDeleteId: "", openDesigns: "", confirmDesignDel: "",
    adminOpen: false, importRows: null, importResult: null,
    msg: "", msgType: "info", busy: false,
  };

  // ---------------------------------------------------------------- helpers
  const esc = s => (typeof escapeHtml === "function" ? escapeHtml(s) : String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
  const toast = (m, t) => { try { showToast_(m, t || "info"); } catch (_e) { /* ignore */ } };
  const ss = {
    get(k) { try { return sessionStorage.getItem(k) || ""; } catch (_e) { return ""; } },
    set(k, v) { try { v ? sessionStorage.setItem(k, v) : sessionStorage.removeItem(k); } catch (_e) { /* ignore */ } },
  };
  const me = () => String((state && state.staffName) || "").trim();
  const ADMIN_IDLE_MS = 20 * 60 * 1000;
  const adminPin = () => {
    const raw = ss.get(ADMIN_KEY);
    if (!raw) return "";
    const i = raw.lastIndexOf("|");
    const pin = i > 0 ? raw.slice(0, i) : raw, ts = i > 0 ? Number(raw.slice(i + 1)) : 0;
    if (!ts || Date.now() - ts > ADMIN_IDLE_MS) { ss.set(ADMIN_KEY, ""); return ""; }
    return pin;
  };
  const setAdminPin = pin => ss.set(ADMIN_KEY, pin ? pin + "|" + Date.now() : "");
  const touchAdmin = () => { const p = adminPin(); if (p) setAdminPin(p); };
  const myPin = () => (me() ? ss.get(PIN_KEY(me())) : "");
  const isAdmin = () => !!adminPin();
  const isOwnerRole = () => state && (state.role === "owner" || state.role === "admin");
  const staffList = () => (S.settings && S.settings.staffList) || [];
  const ownerOptions = () => staffList().concat([SHOP]);
  const authBody = () => (isAdmin() ? { adminPin: adminPin(), who: me() || SHOP } : { who: me(), pin: myPin() });

  async function api(action, body) {
    if (body && body.adminPin) touchAdmin();
    const payload = Object.assign({ action: action, key: API.key }, body || {});
    let res;
    try {
      const r = await fetch(API.baseUrl, { method: "POST", body: JSON.stringify(payload) });
      res = await r.json();
    } catch (e) {
      res = { ok: false, error: "Could not reach the server — check the internet and try again." };
    }
    if (res && res.authFailed) {
      if (body && body.adminPin) setAdminPin("");
      else if (me()) ss.set(PIN_KEY(me()), "");
    }
    return res || { ok: false, error: "No response" };
  }

  // ---------------------------------------------------------------- tab wiring
  function ensureTab() {
    const enabled = S.settings && String(S.settings.enabled).toLowerCase() === "yes";
    ["staff", "owner", "admin"].forEach(role => {
      const list = tabsByRole[role];
      if (!list) return;
      const has = list.some(([id]) => id === TAB_ID);
      const want = role !== "staff" || enabled;
      if (want && !has) list.push([TAB_ID, TAB_LABEL]);
      if (!want && has) list.splice(list.findIndex(([id]) => id === TAB_ID), 1);
    });
  }

  let root = null; // persistent DOM so background refreshes don't wipe what staff are typing
  const origRender = render;
  render = function () {
    origRender.apply(this, arguments);
    if (state.tab !== TAB_ID) return;
    const app = document.getElementById("app");
    if (!app) return;
    if (state.loading) app.innerHTML = "";
    if (!root) { root = document.createElement("div"); root.className = "stk-root"; draw(); }
    else if (S.drawnFor !== who_()) draw(); // who's signed in changed since last draw (role/name/admin) → redraw
    app.appendChild(root);
  };

  async function loadSettings() {
    const res = await api("stickerSettings", {});
    if (res.ok) { S.settings = res.data; S.settingsError = ""; }
    else S.settingsError = res.error || "Could not load sticker settings";
    ensureTab();
  }
  async function loadAccounts() {
    if (!isAdmin() && !myPin()) return;
    S.loading = true; draw();
    const res = await api("stickerAccounts", authBody());
    S.loading = false;
    if (res.ok) { S.accounts = res.data || []; S.accountsLoaded = true; }
    else setMsg(res.error, "error");
    draw();
  }
  function setMsg(m, t) { S.msg = m || ""; S.msgType = t || "info"; }

  // ---------------------------------------------------------------- drawing
  function who_() { return [isAdmin() ? "A" : "", me(), myPin() ? "P" : "", state.role].join("|"); }
  function draw() {
    if (!root) return;
    S.drawnFor = who_();
    const scrollY = window.scrollY;
    const focusId = document.activeElement && root.contains(document.activeElement) ? document.activeElement.id : "";
    root.innerHTML = view();
    bind();
    if (focusId) { const el = root.querySelector("#" + focusId); if (el) { el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); } }
    window.scrollTo(0, scrollY);
  }

  function view() {
    if (!S.settings) {
      return `<section class="panel"><h3>${TAB_LABEL}</h3><p>${S.settingsError ? esc(S.settingsError) + ` <button id="stk-retry">Retry</button>` : "Loading…"}</p></section>`;
    }
    const parts = [];
    parts.push(`<section class="panel stk-head">
      <div class="stk-head-row">
        <div><h3 style="margin:0">${TAB_LABEL}</h3>
          <div class="stk-sub">${isAdmin() ? `<span class="stk-pill stk-pill-admin">Admin</span> signed in` : me() ? `Signed in as <strong>${esc(me())}</strong>` : "Pick your name in the header"}</div></div>
        <div class="stk-head-actions">
          ${isAdmin() ? `<button id="stk-admin-out" class="stk-btn-light">Sign out admin</button>`
                      : (S.settings.adminPinSet ? `<button id="stk-admin-in" class="stk-btn-light">Admin sign-in</button>` : "")}
          ${!isAdmin() && myPin() ? `<button id="stk-staff-out" class="stk-btn-light">Lock</button>` : ""}
        </div>
      </div>
      ${S.msg ? `<div class="stk-msg stk-msg-${S.msgType}">${esc(S.msg)}</div>` : ""}
    </section>`);

    if (!S.settings.adminPinSet) { parts.push(firstRunCard()); return parts.join(""); }
    if (S.showAdminLogin && !isAdmin()) parts.push(adminLoginCard());
    if (!isAdmin() && !myPin()) { parts.push(pinCard()); return parts.join(""); }

    parts.push(listCard());
    if (isAdmin()) parts.push(adminCard());
    if (S.editId) parts.push(editModal());
    return parts.join("");
  }

  function firstRunCard() {
    if (!isOwnerRole()) return `<section class="panel"><p>Sticker accounts haven't been set up yet. Ask the admin.</p></section>`;
    return `<section class="panel stk-card">
      <h4>First-time setup: create the admin PIN</h4>
      <p class="stk-sub">This PIN unlocks owner changes, deleting, the import and (later) the commission report. Only you should know it. 4–8 digits.</p>
      <div class="stk-row"><input id="stk-first-pin" type="password" inputmode="numeric" maxlength="8" placeholder="New admin PIN" autocomplete="new-password">
      <input id="stk-first-pin2" type="password" inputmode="numeric" maxlength="8" placeholder="Repeat PIN" autocomplete="new-password">
      <button id="stk-first-save" class="btn-primary">Save admin PIN</button></div>
    </section>`;
  }
  function adminLoginCard() {
    return `<section class="panel stk-card"><h4>Admin sign-in</h4>
      <div class="stk-row"><input id="stk-admin-pin" type="password" inputmode="numeric" maxlength="8" placeholder="Admin PIN" autocomplete="off">
      <button id="stk-admin-go" class="btn-primary">Sign in</button><button id="stk-admin-cancel" class="stk-btn-light">Cancel</button></div></section>`;
  }
  function pinCard() {
    if (!me()) return `<section class="panel stk-card"><p>Select your name in the <strong>Staff</strong> box at the top first.</p></section>`;
    return `<section class="panel stk-card"><h4>Enter your sticker PIN, ${esc(me())}</h4>
      <p class="stk-sub">Your PIN keeps your sticker figures private. Not ${esc(me())}? Change the Staff name at the top. No PIN yet? Ask the admin.</p>
      <div class="stk-row"><input id="stk-pin" type="password" inputmode="numeric" maxlength="8" placeholder="PIN" autocomplete="off">
      <button id="stk-pin-go" class="btn-primary">Unlock</button></div></section>`;
  }

  function filtered() {
    const q = S.query.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");
    return S.accounts.filter(a => {
      if (S.statusFilter !== "ALL" && a.status !== S.statusFilter) return false;
      if (S.ownerFilter !== "ALL" && a.owner !== S.ownerFilter) return false;
      if (!q) return true;
      if ((a.name + " " + a.company + " " + a.email).toLowerCase().includes(q)) return true;
      return qDigits.length >= 3 && String(a.phone).replace(/\D/g, "").includes(qDigits.replace(/^27/, "0"));
    }).sort((a, b) => (a.company || a.name).localeCompare(b.company || b.name));
  }

  function listCard() {
    const rows = filtered();
    const owners = ownerOptions();
    return `<section class="panel stk-card">
      <div class="stk-row stk-toolbar">
        <input id="stk-q" type="search" placeholder="Search name, company or phone…" value="${esc(S.query)}" autocomplete="off" style="flex:1;min-width:220px">
        <select id="stk-status"><option value="ALL">All statuses</option>${["Active", "Lapsed"].map(s => `<option${S.statusFilter === s ? " selected" : ""}>${s}</option>`).join("")}</select>
        <select id="stk-owner"><option value="ALL">All owners</option>${owners.map(o => `<option${S.ownerFilter === o ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>
        <button id="stk-add-toggle" class="btn-primary">${S.showAdd ? "Close" : "+ Add sticker customer"}</button>
        <button id="stk-refresh" class="stk-btn-light" title="Reload accounts">↻</button>
      </div>
      ${S.showAdd ? addForm() : ""}
      ${S.loading && !S.accountsLoaded ? `<p>Loading accounts…</p>` : `
      <div class="stk-count">${rows.length} of ${S.accounts.length} account${S.accounts.length === 1 ? "" : "s"}</div>
      <div class="stk-table-wrap"><table class="stk-table">
        <thead><tr><th>Customer</th><th>Phone</th><th>Owner</th><th>Status</th><th>Last order</th><th>Designs</th><th>Notes</th>${isAdmin() ? "<th></th>" : ""}</tr></thead>
        <tbody>${rows.length ? rows.map(rowHtml).join("") : `<tr><td colspan="8" class="stk-empty">${S.query ? "No match — if this is a new sticker customer, add them." : "No sticker accounts yet."}</td></tr>`}</tbody>
      </table></div>`}
    </section>`;
  }
  function rowHtml(a) {
    const del = S.confirmDeleteId === a.id;
    return `<tr>
      <td><div class="stk-strong">${esc(a.company || a.name)}</div>${a.company ? `<div class="stk-sub">${esc(a.name)}</div>` : ""}${a.email ? `<div class="stk-sub">${esc(a.email)}</div>` : ""}</td>
      <td>${esc(a.phone || "—")}</td>
      <td><span class="stk-owner${a.owner === SHOP ? " stk-owner-shop" : ""}">${esc(a.owner || SHOP)}</span></td>
      <td><span class="stk-pill ${a.status === "Active" ? "stk-pill-active" : "stk-pill-lapsed"}">${esc(a.status)}</span></td>
      <td>${esc(a.lastOrder || "—")}<div class="stk-sub">since ${esc(a.registered || "?")}</div></td>
      <td class="stk-wrap"><button class="stk-designs-toggle stk-btn-link" data-id="${esc(a.id)}">${(a.designs || []).length} design${(a.designs || []).length === 1 ? "" : "s"} ${S.openDesigns === a.id ? "▲" : "▼"}</button>
        <div class="stk-sub">${esc((a.designs || []).slice(0, 3).map(d => d.name).join(", "))}${(a.designs || []).length > 3 ? "…" : ""}</div></td>
      <td class="stk-wrap">${esc(a.notes || "")}</td>
      ${isAdmin() ? `<td class="stk-nowrap">${del
        ? `<button class="stk-del-yes stk-btn-danger" data-id="${esc(a.id)}">Yes, delete</button> <button class="stk-del-no stk-btn-light">Keep</button>`
        : `<button class="stk-edit stk-btn-light" data-id="${esc(a.id)}">Edit</button> <button class="stk-del stk-btn-light" data-id="${esc(a.id)}">Delete</button>`}</td>` : ""}
    </tr>${S.openDesigns === a.id ? designsRow(a) : ""}`;
  }
  function designsRow(a) {
    const ds = a.designs || [];
    return `<tr class="stk-designs-row"><td colspan="${isAdmin() ? 8 : 7}">
      <div class="stk-designs">
        <div class="stk-sub" style="margin-bottom:6px">Saved designs = <strong>Reorders</strong>. A design we have never printed for this customer = <strong>New</strong>.${a.artwork ? " Old artwork note: " + esc(a.artwork) : ""}</div>
        ${ds.length ? `<table class="stk-table stk-mini"><thead><tr><th>Design</th><th>Artwork file / link</th><th>Added</th>${isAdmin() ? "<th></th>" : ""}</tr></thead><tbody>
          ${ds.map(d => `<tr><td class="stk-strong">${esc(d.name)}</td><td class="stk-wrap">${/^https?:\/\//.test(d.artwork) ? `<a href="${esc(d.artwork)}" target="_blank" rel="noopener">${esc(d.artwork)}</a>` : esc(d.artwork || "—")}</td>
            <td>${esc(d.created)}<div class="stk-sub">${esc(d.createdBy)}</div></td>
            ${isAdmin() ? `<td class="stk-nowrap">${S.confirmDesignDel === d.id ? `<button class="stk-ddel-yes stk-btn-danger" data-id="${esc(d.id)}">Yes, remove</button> <button class="stk-ddel-no stk-btn-light">Keep</button>` : `<button class="stk-dren stk-btn-light" data-id="${esc(d.id)}" data-name="${esc(d.name)}" data-art="${esc(d.artwork)}">Edit</button> <button class="stk-ddel stk-btn-light" data-id="${esc(d.id)}">Remove</button>`}</td>` : ""}</tr>`).join("")}
        </tbody></table>` : `<div class="stk-sub">No saved designs yet.</div>`}
        <div class="stk-row"><input id="stk-d-name" placeholder="New design name (e.g. Round logo 50mm)" autocomplete="off" style="min-width:220px">
          <input id="stk-d-art" placeholder="Artwork file / folder / link" autocomplete="off" style="min-width:240px;flex:1">
          <button id="stk-d-add" class="btn-primary" data-id="${esc(a.id)}">Add design</button></div>
      </div></td></tr>`;
  }
  function addForm() {
    const ownerNote = isAdmin()
      ? `<label>Owner<select id="stk-new-owner">${ownerOptions().map(o => `<option>${esc(o)}</option>`).join("")}</select></label>`
      : `<div class="stk-sub" style="align-self:end">Owner will be <strong>${esc(staffList().indexOf(me()) !== -1 ? me() : SHOP)}</strong></div>`;
    return `<div class="stk-add">
      <div class="stk-grid">
        <label>Customer name *<input id="stk-new-name" autocomplete="off"></label>
        <label>Company<input id="stk-new-company" autocomplete="off"></label>
        <label>Phone<input id="stk-new-phone" inputmode="tel" autocomplete="off" placeholder="e.g. 082 123 4567"></label>
        <label>Email<input id="stk-new-email" type="email" autocomplete="off"></label>
        <label>First design (optional)<input id="stk-new-design" autocomplete="off" placeholder="e.g. Round logo 50mm"></label>
        <label>Its artwork file / folder<input id="stk-new-artwork" autocomplete="off" placeholder="e.g. Customer Artwork/Builders Co/logo.pdf"></label>
        <label>Notes<input id="stk-new-notes" autocomplete="off"></label>
        ${ownerNote}
      </div>
      <div class="stk-row"><button id="stk-new-save" class="btn-primary"${S.busy ? " disabled" : ""}>Save account</button></div>
    </div>`;
  }
  function editModal() {
    const a = S.accounts.find(x => x.id === S.editId);
    if (!a) return "";
    return `<div class="modal-overlay stk-modal" id="stk-edit-overlay"><div class="modal-card" style="max-width:560px;width:94vw">
      <div class="modal-title">Edit ${esc(a.id)}</div>
      <div class="stk-grid">
        <label>Customer name<input id="stk-e-name" value="${esc(a.name)}"></label>
        <label>Company<input id="stk-e-company" value="${esc(a.company)}"></label>
        <label>Phone<input id="stk-e-phone" value="${esc(a.phone)}"></label>
        <label>Email<input id="stk-e-email" value="${esc(a.email)}"></label>
        <label>Owner<select id="stk-e-owner">${ownerOptions().map(o => `<option${o === a.owner ? " selected" : ""}>${esc(o)}</option>`).join("")}</select></label>
        <label>Date registered<input id="stk-e-registered" type="date" value="${esc(a.registered)}"></label>
        <label>Last order date<input id="stk-e-lastorder" type="date" value="${esc(a.lastOrder)}"></label>
        <label>Old artwork note<input id="stk-e-artwork" value="${esc(a.artwork)}" placeholder="(designs are listed under the account)"></label>
        <label style="grid-column:1/-1">Notes<input id="stk-e-notes" value="${esc(a.notes)}"></label>
      </div>
      ${a.history ? `<details class="stk-history"><summary>Owner history</summary><pre>${esc(a.history)}</pre></details>` : ""}
      <div class="stk-row" style="justify-content:flex-end"><button id="stk-e-cancel" class="stk-btn-light">Cancel</button><button id="stk-e-save" class="btn-primary">Save changes</button></div>
    </div></div>`;
  }

  function adminCard() {
    const st = S.settings;
    const everyone = Array.from(new Set((typeof STAFF_NAMES_ !== "undefined" ? STAFF_NAMES_ : []).concat(staffList())));
    const imp = S.importRows;
    return `<section class="panel stk-card">
      <h4 style="margin-bottom:6px">Admin tools</h4>
      <details${S.adminOpen === "launch" ? " open" : ""} data-sec="launch"><summary>Launch switch</summary>
        <p class="stk-sub">Staff only see the Sticker tab when this is on. You can always see it in Owner mode.</p>
        <div class="stk-row"><strong>Staff can see sticker screens:</strong> ${String(st.enabled).toLowerCase() === "yes" ? `<span class="stk-pill stk-pill-active">On</span> <button id="stk-enable-off" class="stk-btn-light">Turn off</button>` : `<span class="stk-pill stk-pill-lapsed">Off</span> <button id="stk-enable-on" class="btn-primary">Turn on</button>`}</div>
      </details>
      <details${S.adminOpen === "pins" ? " open" : ""} data-sec="pins"><summary>Staff PINs</summary>
        <p class="stk-sub">PINs set: ${staffList().map(n => `${esc(n)} ${st.pinsSet.indexOf(n) !== -1 ? "✅" : "❌"}`).join(" · ")}. Others who ring up stickers (e.g. Wesley) need a PIN too; their sales go to Shop.</p>
        <div class="stk-row"><select id="stk-pin-who">${everyone.map(n => `<option>${esc(n)}</option>`).join("")}<option value="__ADMIN__">Admin (change my admin PIN)</option></select>
        <input id="stk-pin-new" type="password" inputmode="numeric" maxlength="8" placeholder="New PIN (4–8 digits)" autocomplete="new-password">
        <button id="stk-pin-set" class="btn-primary">Set PIN</button></div>
      </details>
      <details${S.adminOpen === "import" ? " open" : ""} data-sec="import"><summary>Launch import — add existing sticker customers</summary>
        <p class="stk-sub">Copy rows from Excel / Google Sheets and paste below. Columns in this order:<br>
        <strong>Name · Company · Phone · Email · Owner · Last order date · Designs · Notes</strong><br>
        Designs: the customer's existing sticker designs, separated with a semicolon (e.g. <em>Round logo; Box label</em>) — these become their Reorders.<br>
        Owner: leave blank for customers who ordered before the scheme (they are <strong>Shop</strong> customers), or ${staffList().map(esc).join(", ")}. Dates like 2026-08-15 or 15/08/2026. A header row is ignored.</p>
        <div class="stk-row"><button id="stk-template" class="stk-btn-light">Download template (CSV)</button></div>
        <textarea id="stk-import-text" rows="6" style="width:100%" placeholder="Paste rows here…"></textarea>
        <div class="stk-row"><button id="stk-import-preview" class="stk-btn-light">Check rows</button>
          ${imp && imp.valid.length ? `<button id="stk-import-go" class="btn-primary"${S.busy ? " disabled" : ""}>Import ${imp.valid.length} customer${imp.valid.length === 1 ? "" : "s"}</button>` : ""}</div>
        ${imp ? importPreview(imp) : ""}
        ${S.importResult ? `<div class="stk-msg stk-msg-${S.importResult.skipped.length ? "warn" : "ok"}">Imported ${S.importResult.added}.${S.importResult.skipped.length ? " Skipped: " + S.importResult.skipped.map(s => `row ${s.row} ${esc(s.name || "")} (${esc(s.reason)})`).join("; ") : ""}</div>` : ""}
      </details>
      <details${S.adminOpen === "export" ? " open" : ""} data-sec="export"><summary>Export</summary>
        <div class="stk-row"><button id="stk-export" class="stk-btn-light">Download all sticker accounts (CSV)</button></div>
      </details>
    </section>`;
  }
  function importPreview(imp) {
    return `<div class="stk-table-wrap"><table class="stk-table"><thead><tr><th>#</th><th>Name</th><th>Company</th><th>Phone</th><th>Owner</th><th>Last order</th><th>Designs</th><th>Check</th></tr></thead><tbody>
      ${imp.all.map(r => `<tr class="${r.problem ? "stk-bad" : ""}"><td>${r.n}</td><td>${esc(r.name)}</td><td>${esc(r.company)}</td><td>${esc(r.phone)}</td><td>${esc(r.owner)}</td><td>${esc(r.lastOrder)}</td><td>${esc(r.designs)}</td><td>${r.problem ? "⚠ " + esc(r.problem) : "OK"}</td></tr>`).join("")}
    </tbody></table></div>`;
  }

  // ---------------------------------------------------------------- import / export
  function parseDate(s) {
    const t = String(s || "").trim();
    if (!t) return "";
    let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (m) { const y = m[3].length === 2 ? "20" + m[3] : m[3]; return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; }
    return "INVALID";
  }
  function splitLine(line) {
    if (line.indexOf("\t") !== -1) return line.split("\t");
    const out = []; let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if ((c === "," || c === ";") && !q) { out.push(cur); cur = ""; }
      else cur += c;
    }
    out.push(cur);
    return out;
  }
  function parseImport(text) {
    const owners = ownerOptions().map(o => o.toLowerCase());
    const lines = String(text || "").split(/\r?\n/).filter(l => l.trim());
    const all = [];
    const seenPhones = {};
    const existingPhones = {};
    S.accounts.forEach(a => { const d = String(a.phone).replace(/\D/g, ""); if (d) existingPhones[d] = a.company || a.name; });
    lines.forEach((line, i) => {
      const c = splitLine(line).map(x => String(x || "").trim());
      if (i === 0 && /^name$/i.test(c[0] || "")) return; // header
      const ownerRaw = c[4] || "";
      const owner = ownerRaw ? (ownerOptions()[owners.indexOf(ownerRaw.toLowerCase())] || ownerRaw) : SHOP;
      const r = { n: all.length + 1, name: c[0] || "", company: c[1] || "", phone: c[2] || "", email: c[3] || "", owner: owner,
        lastOrder: parseDate(c[5]), designs: c[6] || "", notes: c[7] || "" };
      const digits = r.phone.replace(/\D/g, "").replace(/^27(?=\d{9}$)/, "0");
      if (!r.name) r.problem = "Name missing";
      else if (owners.indexOf(r.owner.toLowerCase()) === -1) r.problem = "Owner must be " + ownerOptions().join(" / ");
      else if (r.lastOrder === "INVALID") r.problem = "Date not understood: " + c[5];
      else if (digits && existingPhones[digits]) r.problem = "Phone already on " + existingPhones[digits];
      else if (digits && seenPhones[digits]) r.problem = "Same phone as row " + seenPhones[digits];
      if (digits && !seenPhones[digits]) seenPhones[digits] = r.n;
      all.push(r);
    });
    return { all: all, valid: all.filter(r => !r.problem) };
  }
  function downloadCsv(name, rows) {
    const csv = rows.map(r => r.map(v => { const s = String(v == null ? "" : v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\r\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  // ---------------------------------------------------------------- events
  function on(sel, ev, fn) { const el = root.querySelector(sel); if (el) el.addEventListener(ev, fn); }
  function val(sel) { const el = root.querySelector(sel); return el ? String(el.value || "").trim() : ""; }
  async function run(fn) { if (S.busy) return; S.busy = true; try { await fn(); } finally { S.busy = false; draw(); } }

  function bind() {
    on("#stk-retry", "click", () => loadSettings().then(draw));
    on("#stk-admin-in", "click", () => { S.showAdminLogin = true; draw(); const el = root.querySelector("#stk-admin-pin"); if (el) el.focus(); });
    on("#stk-admin-cancel", "click", () => { S.showAdminLogin = false; draw(); });
    on("#stk-admin-out", "click", () => { setAdminPin(""); S.editId = ""; setMsg("Admin signed out.", "info"); if (!myPin()) { S.accounts = []; S.accountsLoaded = false; } draw(); });
    on("#stk-staff-out", "click", () => { ss.set(PIN_KEY(me()), ""); S.accounts = []; S.accountsLoaded = false; setMsg("Locked.", "info"); draw(); });

    const adminGo = () => run(async () => {
      const pin = val("#stk-admin-pin");
      const res = await api("stickerAuth", { adminPin: pin });
      if (!res.ok) { setMsg(res.error, "error"); return; }
      setAdminPin(pin); S.showAdminLogin = false; setMsg("Admin signed in.", "ok");
      await loadAccounts();
    });
    on("#stk-admin-go", "click", adminGo);
    on("#stk-admin-pin", "keydown", e => { if (e.key === "Enter") adminGo(); });

    const pinGo = () => run(async () => {
      const pin = val("#stk-pin");
      const res = await api("stickerAuth", { who: me(), pin: pin });
      if (!res.ok) { setMsg(res.error, "error"); return; }
      ss.set(PIN_KEY(me()), pin); setMsg("", "info");
      await loadAccounts();
    });
    on("#stk-pin-go", "click", pinGo);
    on("#stk-pin", "keydown", e => { if (e.key === "Enter") pinGo(); });

    on("#stk-first-save", "click", () => run(async () => {
      const a = val("#stk-first-pin"), b = val("#stk-first-pin2");
      if (!/^\d{4,8}$/.test(a)) { setMsg("PIN must be 4 to 8 digits.", "error"); return; }
      if (a !== b) { setMsg("The two PINs don't match.", "error"); return; }
      const res = await api("stickerSetPin", { target: "__ADMIN__", newPin: a });
      if (!res.ok) { setMsg(res.error, "error"); return; }
      setAdminPin(a); setMsg("Admin PIN saved. You're signed in as admin.", "ok");
      await loadSettings(); await loadAccounts();
    }));

    // list
    on("#stk-q", "input", e => { S.query = e.target.value; const pos = e.target.selectionStart; draw(); const el = root.querySelector("#stk-q"); if (el) { el.focus(); el.setSelectionRange(pos, pos); } });
    on("#stk-status", "change", e => { S.statusFilter = e.target.value; draw(); });
    on("#stk-owner", "change", e => { S.ownerFilter = e.target.value; draw(); });
    on("#stk-add-toggle", "click", () => { S.showAdd = !S.showAdd; draw(); const el = root.querySelector("#stk-new-name"); if (el) el.focus(); });
    on("#stk-refresh", "click", () => { setMsg("", "info"); loadSettings().then(loadAccounts); });
    on("#stk-new-save", "click", () => run(async () => {
      const account = { name: val("#stk-new-name"), company: val("#stk-new-company"), phone: val("#stk-new-phone"),
        email: val("#stk-new-email"), notes: val("#stk-new-notes") };
      if (val("#stk-new-design")) account.designs = [{ name: val("#stk-new-design"), artwork: val("#stk-new-artwork") }];
      if (isAdmin()) account.owner = val("#stk-new-owner");
      if (!account.name) { setMsg("Customer name is required.", "error"); return; }
      const res = await api("stickerCreateAccount", Object.assign({ account: account }, authBody()));
      if (!res.ok) { setMsg(res.error, "error"); return; }
      setMsg(`Saved ${account.company || account.name} — owner ${res.data.owner}.`, "ok");
      S.showAdd = false; toast("Sticker account saved", "success");
      await loadAccounts();
    }));
    root.querySelectorAll(".stk-designs-toggle").forEach(b => b.addEventListener("click", () => { S.openDesigns = S.openDesigns === b.dataset.id ? "" : b.dataset.id; S.confirmDesignDel = ""; draw(); }));
    on("#stk-d-add", "click", e => run(async () => {
      const name = val("#stk-d-name"), artwork = val("#stk-d-art");
      if (!name) { setMsg("Give the design a name.", "error"); return; }
      const res = await api("stickerAddDesign", Object.assign({ accountId: e.target.dataset.id, design: { name: name, artwork: artwork } }, authBody()));
      if (!res.ok) { setMsg(res.error, "error"); return; }
      setMsg("Design saved — next time it's a Reorder.", "ok"); await loadAccounts();
    }));
    root.querySelectorAll(".stk-ddel").forEach(b => b.addEventListener("click", () => { S.confirmDesignDel = b.dataset.id; draw(); }));
    root.querySelectorAll(".stk-ddel-no").forEach(b => b.addEventListener("click", () => { S.confirmDesignDel = ""; draw(); }));
    root.querySelectorAll(".stk-ddel-yes").forEach(b => b.addEventListener("click", () => run(async () => {
      const res = await api("stickerUpdateDesign", Object.assign({ designId: b.dataset.id, updates: { Deleted: "Yes" } }, authBody()));
      S.confirmDesignDel = "";
      if (!res.ok) { setMsg(res.error, "error"); return; }
      setMsg("Design removed.", "ok"); await loadAccounts();
    })));
    root.querySelectorAll(".stk-dren").forEach(b => b.addEventListener("click", () => {
      const cell = b.closest("tr");
      cell.innerHTML = `<td><input class="stk-dren-name" value="${esc(b.dataset.name)}"></td><td><input class="stk-dren-art" value="${esc(b.dataset.art)}" style="width:100%"></td><td colspan="2"><button class="stk-dren-save btn-primary">Save</button></td>`;
      cell.querySelector(".stk-dren-save").addEventListener("click", () => run(async () => {
        const res = await api("stickerUpdateDesign", Object.assign({ designId: b.dataset.id, updates: { name: cell.querySelector(".stk-dren-name").value, artwork: cell.querySelector(".stk-dren-art").value } }, authBody()));
        if (!res.ok) { setMsg(res.error, "error"); return; }
        setMsg("Design updated.", "ok"); await loadAccounts();
      }));
    }));
    root.querySelectorAll(".stk-edit").forEach(b => b.addEventListener("click", () => { S.editId = b.dataset.id; draw(); }));
    root.querySelectorAll(".stk-del").forEach(b => b.addEventListener("click", () => { S.confirmDeleteId = b.dataset.id; draw(); }));
    root.querySelectorAll(".stk-del-no").forEach(b => b.addEventListener("click", () => { S.confirmDeleteId = ""; draw(); }));
    root.querySelectorAll(".stk-del-yes").forEach(b => b.addEventListener("click", () => run(async () => {
      const res = await api("stickerDeleteAccount", Object.assign({ accountId: b.dataset.id }, authBody()));
      S.confirmDeleteId = "";
      if (!res.ok) { setMsg(res.error, "error"); return; }
      setMsg("Account deleted.", "ok"); await loadAccounts();
    })));

    // edit modal
    on("#stk-e-cancel", "click", () => { S.editId = ""; draw(); });
    on("#stk-edit-overlay", "click", e => { if (e.target.id === "stk-edit-overlay") { S.editId = ""; draw(); } });
    on("#stk-e-save", "click", () => run(async () => {
      const updates = { name: val("#stk-e-name"), company: val("#stk-e-company"), phone: val("#stk-e-phone"), email: val("#stk-e-email"),
        owner: val("#stk-e-owner"), registered: val("#stk-e-registered"), lastOrder: val("#stk-e-lastorder"), artwork: val("#stk-e-artwork"), notes: val("#stk-e-notes") };
      if (!updates.name) { setMsg("Customer name is required.", "error"); return; }
      const res = await api("stickerUpdateAccount", Object.assign({ accountId: S.editId, updates: updates }, authBody()));
      if (!res.ok) { setMsg(res.error, "error"); return; }
      S.editId = ""; setMsg("Account updated.", "ok"); await loadAccounts();
    }));

    // admin tools
    root.querySelectorAll("details[data-sec]").forEach(d => d.addEventListener("toggle", () => { if (d.open) S.adminOpen = d.dataset.sec; else if (S.adminOpen === d.dataset.sec) S.adminOpen = false; }));
    const setEnabled = v => run(async () => {
      const res = await api("stickerSaveSettings", Object.assign({ settings: { enabled: v } }, authBody()));
      if (!res.ok) { setMsg(res.error, "error"); return; }
      S.settings = res.data; ensureTab(); setMsg(v === "Yes" ? "Staff can now see the Sticker Accounts tab." : "Sticker tab hidden from staff.", "ok");
      renderTabs();
    });
    on("#stk-enable-on", "click", () => setEnabled("Yes"));
    on("#stk-enable-off", "click", () => setEnabled("No"));
    on("#stk-pin-set", "click", () => run(async () => {
      const target = val("#stk-pin-who"), pin = val("#stk-pin-new");
      if (!/^\d{4,8}$/.test(pin)) { setMsg("PIN must be 4 to 8 digits.", "error"); return; }
      const res = await api("stickerSetPin", { target: target, newPin: pin, adminPin: adminPin() });
      if (!res.ok) { setMsg(res.error, "error"); return; }
      if (target === "__ADMIN__") setAdminPin(pin);
      setMsg(`PIN set for ${target === "__ADMIN__" ? "admin" : target}. Tell them privately.`, "ok");
      await loadSettings();
    }));
    on("#stk-template", "click", () => downloadCsv("sticker-accounts-template.csv", [
      ["Name", "Company", "Phone", "Email", "Owner", "Last order date", "Designs", "Notes"],
      ["Jane Smith", "Smith Bakery", "082 123 4567", "jane@example.com", "", "2026-09-15", "Round logo 50mm; Box label", "Existing customer = Shop"],
    ]));
    on("#stk-import-preview", "click", () => { S.importRows = parseImport(root.querySelector("#stk-import-text").value); S.importResult = null; S.adminOpen = "import"; S.importText = root.querySelector("#stk-import-text").value; draw(); const t = root.querySelector("#stk-import-text"); if (t) t.value = S.importText; });
    on("#stk-import-go", "click", () => run(async () => {
      const rows = S.importRows.valid.map(r => ({ name: r.name, company: r.company, phone: r.phone, email: r.email, owner: r.owner, lastOrder: r.lastOrder, designs: r.designs, notes: r.notes }));
      const res = await api("stickerImportAccounts", Object.assign({ rows: rows }, authBody()));
      if (!res.ok) { setMsg(res.error, "error"); return; }
      S.importResult = res.data; S.importRows = null; S.importText = "";
      await loadAccounts();
    }));
    on("#stk-export", "click", () => downloadCsv(`sticker-accounts-${new Date().toISOString().slice(0, 10)}.csv`,
      [["Account ID", "Customer", "Company", "Phone", "Email", "Owner", "Status", "Registered", "Last order", "Designs", "Notes"]]
        .concat(S.accounts.map(a => [a.id, a.name, a.company, a.phone, a.email, a.owner, a.status, a.registered, a.lastOrder, (a.designs || []).map(d => d.name + (d.artwork ? " [" + d.artwork + "]" : "")).join("; "), a.notes]))));
    const t = root.querySelector("#stk-import-text"); if (t && S.importText) t.value = S.importText;
  }

  // Lock the staff PIN when the header staff name changes.
  const signOutAdmin = why => { if (adminPin()) { setAdminPin(""); S.editId = ""; S.accounts = []; S.accountsLoaded = false; setMsg(why, "info"); } };
  const nameSel = document.getElementById("staff-name");
  if (nameSel) nameSel.addEventListener("change", () => { signOutAdmin("Admin signed out because the staff name changed."); S.accounts = []; S.accountsLoaded = false; S.msg = ""; if (state.tab === TAB_ID) draw(); });
  const roleSel = document.getElementById("role");
  if (roleSel) roleSel.addEventListener("change", () => { if (roleSel.value === "staff") signOutAdmin("Admin signed out (switched to Staff)."); setTimeout(() => { if (state.tab === TAB_ID) draw(); }, 0); });
  // Admin also signs out after 20 minutes without admin activity.
  setInterval(() => { if (ss.get(ADMIN_KEY) && !adminPin()) { setMsg("Admin signed out after 20 minutes of inactivity.", "info"); S.editId = ""; if (state.tab === TAB_ID) draw(); } }, 60000);

  // ---------------------------------------------------------------- styles
  const css = document.createElement("style");
  css.textContent = `
  .stk-root .stk-head-row{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}
  .stk-root .stk-head-actions{display:flex;gap:8px;flex-wrap:wrap}
  .stk-root .stk-sub{font-size:12px;color:var(--muted)}
  .stk-root .stk-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0}
  .stk-root .stk-card h4{margin:0 0 6px}
  .stk-root .stk-msg{margin-top:10px;padding:8px 12px;border-radius:8px;font-size:13px}
  .stk-root .stk-msg-ok{background:#dbf6e7;color:#12633e}.stk-root .stk-msg-error{background:#fee6e6;color:#9e1f1f}
  .stk-root .stk-msg-warn{background:#fff3de;color:#9f3f08}.stk-root .stk-msg-info{background:var(--primary-soft);color:#1e4f9c}
  .stk-root .stk-pill{display:inline-block;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:600}
  .stk-root .stk-pill-active{background:#dbf6e7;color:#12633e}.stk-root .stk-pill-lapsed{background:#fff3de;color:#9f3f08}
  .stk-root .stk-pill-admin{background:#0f1e38;color:#fff}
  .stk-root .stk-owner{font-weight:700}.stk-root .stk-owner-shop{color:var(--muted);font-weight:600}
  .stk-root .stk-count{font-size:12px;color:var(--muted);margin:6px 0}
  .stk-root .stk-table-wrap{overflow-x:auto}
  .stk-root .stk-table{width:100%;border-collapse:collapse;font-size:13px}
  .stk-root .stk-table th{text-align:left;font-size:12px;color:var(--muted);border-bottom:1px solid var(--line);padding:6px 8px;white-space:nowrap}
  .stk-root .stk-table td{border-bottom:1px solid var(--line-soft);padding:7px 8px;vertical-align:top}
  .stk-root .stk-strong{font-weight:650}.stk-root .stk-wrap{max-width:200px;word-break:break-word}.stk-root .stk-nowrap{white-space:nowrap}
  .stk-root .stk-empty{color:var(--muted);text-align:center;padding:18px}
  .stk-root .stk-bad td{background:#fff8f0}
  .stk-root .stk-add{background:var(--surface-soft);border:1px solid var(--line);border-radius:10px;padding:12px;margin:8px 0}
  .stk-root .stk-grid,.stk-modal .stk-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px}
  .stk-root .stk-grid label,.stk-modal .stk-grid label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:600}
  .stk-root details{border-top:1px solid var(--line-soft);padding:8px 0}
  .stk-root summary{cursor:pointer;font-weight:650}
  .stk-root .stk-btn-light{background:var(--surface);border:1px solid var(--line);color:var(--text)}
  .stk-root .stk-btn-danger{background:#c62828;color:#fff;border:0}
  .stk-root .stk-btn-link{background:none;border:0;padding:0;color:var(--primary);font-weight:650;cursor:pointer}
  .stk-root .stk-designs-row>td{background:var(--surface-soft)}
  .stk-root .stk-designs{padding:6px 4px}
  .stk-root .stk-mini th,.stk-root .stk-mini td{padding:4px 6px}
  .stk-modal .stk-history pre{white-space:pre-wrap;font-size:12px;background:var(--surface-soft);padding:8px;border-radius:8px}
  `;
  document.head.appendChild(css);

  // ---------------------------------------------------------------- boot
  loadSettings().then(() => { renderTabs(); draw(); if (state.tab === TAB_ID) loadAccounts(); });
  const origTabsClick = document.getElementById("tabs");
  if (origTabsClick) origTabsClick.addEventListener("click", () => setTimeout(() => {
    if (state.tab === TAB_ID && !S.accountsLoaded && (isAdmin() || myPin())) loadAccounts();
  }, 0));
  window.ISG_STICKER = { state: S, reload: () => loadSettings().then(loadAccounts) };
})();
