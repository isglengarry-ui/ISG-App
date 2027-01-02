/* ============================================================================
 * ISG — Sticker Accounts & Commission (front end)                    Dec 2026
 * Loaded after app.js. Self-contained: adds its own tab(s) and screens and
 * talks only to the "sticker…" backend actions. Existing screens are untouched.
 * Step 2: Sticker Accounts (search / add / admin edit / import / export / PINs)
 * Step 3: sticker box in Job Intake (Vinyl Stickers) + ring-up after Create Job
 * Step 4: admin Review queue + Commission report (cycles, cancel, close, CSV)
 * Job safety: Job Detail saves only send changed fields; Order # links both jobs
 * Artwork safety: intake files always uploaded + linked (even when the order-grouping question appears)
 * Multiple artwork files per job (any type), listed everywhere artwork is opened
 * School Labels: quick button in intake, artwork auto-filled, shows in Mimaki Queue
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
  const TAB_LABEL = "Commission";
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

    if (isAdmin()) {
      parts.push(adminTabs());
      if (R.view === "review") parts.push(reviewCard());
      else if (R.view === "report") parts.push(reportCard());
      else parts.push(adminCard());
    } else {
      if (!R.staffInit) { R.staffInit = true; R.view = "mine"; }
      parts.push(staffTabs());
      parts.push(myCard());
    }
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

  // Scan past jobs' artwork into the history (admin, run once).
  const BF = { running: false, done: 0, total: 0, added: 0, errors: 0, msg: "" };
  function b64ToBlob(b64, type) { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type: type || "image/png" }); }
  async function runBackfill() {
    if (BF.running) return;
    Object.assign(BF, { running: true, done: 0, total: 0, added: 0, errors: 0, msg: "Finding past jobs…" }); S.adminOpen = "art"; draw();
    try {
      const list = await api("stickerBackfillList", authBody());
      if (!list.ok) { BF.msg = list.error || "Couldn't list past jobs"; return; }
      const items = list.data || [];
      BF.total = items.length; BF.msg = items.length ? "" : "Nothing new to add — the history is up to date."; draw();
      for (let i = 0; i < items.length; i += 4) {
        const chunk = items.slice(i, i + 4);
        let res = await api("stickerBackfillFiles", Object.assign({ fileIds: chunk.map(x => x.fileId) }, authBody()));
        if (!res.ok) res = await api("stickerBackfillFiles", Object.assign({ fileIds: chunk.map(x => x.fileId) }, authBody()));
        const recs = res.ok ? res.data || [] : [];
        const byJob = {};
        for (const it of chunk) {
          const rec = recs.find(r => r.fileId === it.fileId);
          BF.done++;
          if (!rec || rec.error || (!rec.sha && !rec.thumb)) { BF.errors++; continue; }
          let vis = null;
          try { if (rec.thumb) vis = await window.ISG_visualPrint(b64ToBlob(rec.thumb, rec.thumbMime)); } catch (_e) { vis = null; }
          (byJob[it.jobNo] = byJob[it.jobNo] || { it: it, files: [] }).files.push({ fileName: rec.fileName, sha: rec.sha, vhash: vis ? vis.vhash : "", thumb: vis ? vis.thumb : "", link: it.link, fileId: it.fileId });
        }
        for (const no of Object.keys(byJob)) {
          const g = byJob[no];
          const r = await api("stickerRecordArtwork", { jobNo: no, product: g.it.product, customer: g.it.customer, date: g.it.date, source: "Backfill", files: g.files });
          if (r.ok) BF.added += Number((r.data || {}).added || 0); else BF.errors += g.files.length;
        }
        draw();
      }
      BF.msg = "Done ✅";
    } finally { BF.running = false; draw(); }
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
      <details${S.adminOpen === "art" ? " open" : ""} data-sec="art"><summary>Artwork history (reorder detection)</summary>
        <p class="stk-sub">The app decides New or Reorder by comparing the artwork with every earlier Mimaki job — both the file itself (renaming doesn't fool it) and how it looks (re-saved, resized or slightly cropped files still match). Customer name, phone and email only support a match.</p>
        <p class="stk-sub">Run this once so jobs from <strong>before</strong> the change are in the history too. It reads the artwork already saved on past Vinyl Sticker, Correx, Car Magnet and School Label jobs. It can take a few minutes — keep this page open. Running it again only adds what's missing.</p>
        <div class="stk-row"><button id="stk-bf-go" class="btn-primary"${BF.running ? " disabled" : ""}>${BF.running ? "Scanning…" : "Scan past jobs' artwork"}</button>
          ${BF.total || BF.msg ? `<span class="stk-sub">${BF.total ? `${BF.done} of ${BF.total} files checked · ${BF.added} added${BF.errors ? ` · ${BF.errors} couldn't be read` : ""}` : ""} ${esc(BF.msg || "")}</span>` : ""}</div>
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
    on("#stk-bf-go", "click", runBackfill);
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
    if (isAdmin()) {
      bindAdmin4();
      if (R.queue === null && !R.loadingQ && !R.queueErr) setTimeout(loadQueue, 0);
    } else {
      if (R.view !== "accounts" && R.view !== "mine") R.view = "accounts";
      R.queue = null; R.report = null;
      bindStaff5();
      if (R.view === "mine" && myPin() && (M.forWho !== me() || (!M.data && !M.loading && !M.err))) { M.data = null; M.err = ""; setTimeout(loadMine, 0); }
    }
  }

  // Lock the staff PIN when the header staff name changes.
  const signOutAdmin = why => { if (adminPin()) { setAdminPin(""); S.editId = ""; S.accounts = []; S.accountsLoaded = false; setMsg(why, "info"); } };
  const nameSel = document.getElementById("staff-name");
  if (nameSel) nameSel.addEventListener("change", () => { signOutAdmin("Admin signed out because the staff name changed."); S.accounts = []; S.accountsLoaded = false; S.msg = ""; if (state.tab === TAB_ID) draw(); });
  const roleSel = document.getElementById("role");
  if (roleSel) roleSel.addEventListener("change", () => { if (roleSel.value === "staff") signOutAdmin("Admin signed out (switched to Staff)."); setTimeout(() => { if (state.tab === TAB_ID) draw(); }, 0); });
  // Admin also signs out after 20 minutes without admin activity.
  setInterval(() => { if (ss.get(ADMIN_KEY) && !adminPin()) { setMsg("Admin signed out after 20 minutes of inactivity.", "info"); S.editId = ""; if (state.tab === TAB_ID) draw(); } }, 60000);


  // ======================================================================
  // Step 3 (v2): commission box inside Job Intake for Mimaki products.
  // No account owners any more: whoever takes the order (their PIN) earns it.
  // New vs Reorder is worked out from the ARTWORK itself — a fingerprint of the
  // file (renaming doesn't change it) and of how it looks (survives re-saving,
  // resizing, small crops). Customer name / phone / email only support a match.
  // ======================================================================
  const I = { website: false, amt: {}, extra: [], msg: "", pending: null, check: null, checkKey: "", checking: false, checkErr: "", sig: "" };
  const enabledYes = () => S.settings && String(S.settings.enabled).toLowerCase() === "yes";
  const money = n => "R" + Number(n || 0).toFixed(2);
  const intakeReset = () => { I.website = false; I.amt = {}; I.extra = []; I.msg = ""; I.check = null; I.checkKey = ""; I.checkErr = ""; I.checking = false; I.sig = ""; };

  // Commission applies to everything printed on the Mimaki except canvas.
  const COMM_PRODUCTS = ["Vinyl Stickers", "Correx Boards", "Car Magnets", "School Labels"];
  const HIKE_NAME = { "Vinyl Stickers": "Custom Stickers", "Correx Boards": "Correx Boards", "Car Magnets": "Car Magnets", "School Labels": "School Labels" };
  const intakeProduct = () => { const el = document.getElementById("ji-inhouse-type"); return el ? String(el.value || "").trim() : ""; };
  const hikeName = p => HIKE_NAME[p] || "Custom Stickers";
  const prodOfNotes = n => { const m = /Product:\s*([^;\n]+)/.exec(String(n || "")); return m ? m[1].trim() : ""; };
  const lineProduct = l => prodOfNotes(l && l.notes) || "Vinyl Stickers";
  const alwaysNewList = () => String((S.settings && S.settings.alwaysNewProducts) || "School Labels").split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
  const isAlwaysNew = p => alwaysNewList().indexOf(String(p || "").toLowerCase()) !== -1;
  const reorderRate = () => Number((S.settings && S.settings.rateReorder) || 5);
  function vinylHost() {
    const h = document.getElementById("ji-vinyl-extras");
    if (!h) return null;
    if (h.style.display !== "none") return h;
    const jt = document.getElementById("ji-job-type"), spec = document.getElementById("ji-inhouse-spec-fields");
    const inhouse = jt && /^in-?house/i.test(String(jt.value || ""));
    return inhouse && spec && spec.offsetParent !== null && COMM_PRODUCTS.indexOf(intakeProduct()) !== -1 ? h : null;
  }
  function intakeVal(id) { const el = document.getElementById(id); return el ? String(el.value || "").trim() : ""; }
  const creditedTo = () => (I.website ? SHOP : (staffList().indexOf(me()) !== -1 ? me() : SHOP));
  const fileKey = f => [f.name, f.size, f.lastModified].join("|");
  function intakeFiles() { const el = document.getElementById("ji-artwork-file"); return el && el.files ? Array.from(el.files) : []; }

  // ---------------------------------------------------------------- artwork fingerprints
  const FP = {}; // fileKey → { state: "busy"|"done", fileName, sha, vhash, thumb }
  async function sha256Hex(buf) {
    const d = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, "0")).join("");
  }
  let pdfjsP = null;
  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (!pdfjsP) pdfjsP = new Promise((res, rej) => {
      const sc = document.createElement("script");
      sc.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
      sc.onload = () => { try { window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js"; res(window.pdfjsLib); } catch (e) { rej(e); } };
      sc.onerror = () => { pdfjsP = null; rej(new Error("PDF reader didn't load")); };
      document.head.appendChild(sc);
    });
    return pdfjsP;
  }
  function whiteCanvas(w, h) {
    const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
    const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = "high";
    return c;
  }
  async function renderToCanvas(blob, kind) {
    if (kind === "pdf") {
      const lib = await loadPdfJs();
      const doc = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
      try {
        const page = await doc.getPage(1);
        const vp0 = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: 400 / Math.max(vp0.width, vp0.height) });
        const c = whiteCanvas(vp.width, vp.height);
        await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
        return c;
      } finally { try { doc.destroy(); } catch (_e) { /* ignore */ } }
    }
    if (kind === "image") {
      let img;
      try { img = await createImageBitmap(blob); }
      catch (_e) { // e.g. SVG
        const url = URL.createObjectURL(blob);
        try { img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; }); }
        finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
      }
      const w = img.width || 400, h = img.height || 400, sc = Math.min(1, 400 / Math.max(w, h));
      const c = whiteCanvas(w * sc, h * sc);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      return c;
    }
    return null;
  }
  // 64-bit "difference hash" of the artwork with white margins trimmed, plus a small preview.
  function visualPrint(src) {
    const w = src.width, h = src.height, d = src.getContext("2d").getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (d[i] < 238 || d[i + 1] < 238 || d[i + 2] < 238) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) { x0 = 0; y0 = 0; x1 = w - 1; y1 = h - 1; }
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const mid = whiteCanvas(64, 64); mid.getContext("2d").drawImage(src, x0, y0, cw, ch, 0, 0, 64, 64);
    const sm = whiteCanvas(9, 8); sm.getContext("2d").drawImage(mid, 0, 0, 9, 8);
    const p = sm.getContext("2d").getImageData(0, 0, 9, 8).data;
    const g = i => 0.299 * p[i * 4] + 0.587 * p[i * 4 + 1] + 0.114 * p[i * 4 + 2];
    let bits = "";
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += g(y * 9 + x) > g(y * 9 + x + 1) ? "1" : "0";
    let hex = "";
    for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    const ts = Math.min(1, 120 / Math.max(cw, ch));
    const tc = whiteCanvas(cw * ts, ch * ts); tc.getContext("2d").drawImage(src, x0, y0, cw, ch, 0, 0, tc.width, tc.height);
    return { vhash: hex, thumb: tc.toDataURL("image/jpeg", 0.75) };
  }
  function kindOf(name, type) {
    const ext = String(name || "").split(".").pop().toLowerCase();
    if (/pdf/i.test(type || "") || ext === "pdf" || ext === "ai") return "pdf";
    if (/^image\//i.test(type || "") || ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"].indexOf(ext) !== -1) return "image";
    return "";
  }
  async function fingerprintBlob(blob, name, type) {
    const out = { fileName: name || "", sha: "", vhash: "", thumb: "" };
    try { if (blob.size <= 80 * 1024 * 1024) out.sha = await sha256Hex(await blob.arrayBuffer()); } catch (_e) { /* ignore */ }
    try { const c = await renderToCanvas(blob, kindOf(name, type)); if (c) Object.assign(out, visualPrint(c)); } catch (_e) { /* not readable → exact match only */ }
    return out;
  }
  window.ISG_fingerprint = fingerprintBlob;
  window.ISG_visualPrint = async (blob) => { const c = await renderToCanvas(blob, "image"); return c ? visualPrint(c) : null; };
  function ensurePrints() {
    intakeFiles().forEach(f => {
      const k = fileKey(f);
      if (FP[k]) return;
      FP[k] = { state: "busy", fileName: f.name };
      fingerprintBlob(f, f.name, f.type)
        .then(r => { FP[k] = Object.assign({ state: "done" }, r); })
        .catch(() => { FP[k] = { state: "done", fileName: f.name, sha: "", vhash: "", thumb: "" }; })
        .then(() => { scheduleCheck(); drawIntake(); });
    });
  }

  // ---------------------------------------------------------------- server check
  let checkT = null;
  function scheduleCheck() { clearTimeout(checkT); checkT = setTimeout(runCheck, 450); }
  function checkPayload() {
    const files = intakeFiles().map(f => ({ key: fileKey(f), fp: FP[fileKey(f)] }))
      .filter(x => x.fp && x.fp.state === "done").map(x => ({ key: x.key, sha: x.fp.sha, vhash: x.fp.vhash }));
    return { product: intakeProduct(), customer: { name: intakeVal("ji-customer"), phone: intakeVal("ji-phone"), email: intakeVal("ji-email") }, files: files };
  }
  async function runCheck() {
    if (!intakeBox || (!isAdmin() && !myPin())) return;
    const p = checkPayload(), key = JSON.stringify(p);
    if (key === I.checkKey) return;
    I.checkKey = key; I.checking = true; drawIntake();
    const res = await api("stickerCheckArtwork", Object.assign({}, p, authBody()));
    if (key !== I.checkKey) return; // something changed meanwhile; a newer check is coming
    I.checking = false;
    if (res.ok) { I.check = res.data; I.checkErr = ""; } else I.checkErr = res.error || "Couldn't check the artwork";
    drawIntake();
  }

  // ---------------------------------------------------------------- lines
  function sameDesign(a, b) {
    if (!a || !b || a.state !== "done" || b.state !== "done") return false;
    if (a.sha && a.sha === b.sha) return true;
    if (!a.vhash || !b.vhash || a.vhash.length !== b.vhash.length) return false;
    let d = 0;
    for (let i = 0; i < a.vhash.length; i++) { let x = parseInt(a.vhash[i], 16) ^ parseInt(b.vhash[i], 16); while (x) { d += x & 1; x >>= 1; } }
    return d <= 5;
  }
  function plannedLines() {
    const cred = creditedTo(), prod = intakeProduct(), out = [];
    if (isAlwaysNew(prod)) {
      const a = I.amt.__single || {};
      out.push({ key: "__single", name: prod, amount: a.amount || "", listPrice: a.listPrice || "", type: "New", credited: cred, note: prod + " always count as New" });
      return out;
    }
    // Same design in more than one file (e.g. two sizes) → one line, one amount.
    const groups = [];
    intakeFiles().forEach(f => {
      const k = fileKey(f), fp = FP[k];
      const g = fp && fp.state === "done" ? groups.find(x => sameDesign(x.fp, fp)) : null;
      if (g) g.names.push(f.name); else groups.push({ key: k, fp: fp, names: [f.name] });
    });
    groups.forEach(g => {
      const k = g.key, v = I.check && I.check.files ? I.check.files[k] : null, a = I.amt[k] || {};
      out.push({ key: k, name: g.names.join(" + "), fp: g.fp, verdict: v, type: v ? v.type : "", amount: a.amount || "", listPrice: a.listPrice || "", credited: cred,
        sizes: g.names.length });
    });
    I.extra.forEach((x, i) => out.push({ key: "x" + i, extra: i, name: x.name, amount: x.amount, listPrice: x.listPrice, type: "New", credited: cred,
      note: "No artwork attached — the admin will check it" }));
    return out;
  }
  function problems() {
    const lines = plannedLines(), errs = [];
    if (!isAdmin() && !myPin()) errs.push("Enter your PIN in the commission box.");
    if (!lines.length) errs.push("Attach the artwork (each file becomes a design line), or add a design without artwork.");
    if (lines.some(l => l.fp && l.fp.state === "busy") || I.checking) errs.push("Still checking the artwork against past orders — give it a second.");
    lines.forEach(l => {
      if (!String(l.name || "").trim()) errs.push("Name each design without artwork.");
      if (!(Number(l.amount) > 0)) errs.push("Enter the amount for “" + (l.name || "design") + "”.");
    });
    return errs;
  }

  // ---------------------------------------------------------------- box html
  const thumbImg = (src, cls) => src ? `<img class="${cls || "stk-thumb"}" src="${esc(src)}" alt="">` : `<span class="${cls || "stk-thumb"} stk-thumb-none">📄</span>`;
  function statusHtml(l) {
    if (l.note && !l.fp) return `<span class="stk-pill stk-pill-new">New</span><div class="stk-sub">${esc(l.note)}</div>`;
    if (!l.fp || l.fp.state === "busy") return `<span class="stk-sub">⏳ Reading artwork…</span>`;
    if (!l.verdict) return I.checkErr ? `<span class="stk-pill stk-pill-new">New?</span><div class="stk-sub">${esc(I.checkErr)} — the server checks again when you save.</div>` : `<span class="stk-sub">⏳ Checking past orders…</span>`;
    const v = l.verdict, m = v.matches && v.matches[0];
    const pill = v.type === "Reorder" ? `<span class="stk-pill stk-pill-re">Reorder</span>` : `<span class="stk-pill stk-pill-new">New</span>`;
    const warn = v.flag === "possible" ? `<div class="stk-flag">⚠ Possibly printed before — the admin will compare</div>` : "";
    return `<div class="stk-verdict">${m && m.thumb ? `<div class="stk-match">${thumbImg(m.thumb, "stk-thumb stk-thumb-sm")}<span class="stk-sub">${esc(m.jobNo)}</span></div>` : ""}
      <div>${pill}${warn}<div class="stk-sub">${esc(v.reason || "")}</div></div></div>`;
  }
  function intakeHtml() {
    if (!isAdmin() && !myPin()) {
      if (!me()) return `<p>Select your name in the <strong>Staff</strong> box at the top first.</p>`;
      return `<p class="stk-sub">Commission sales need your PIN, ${esc(me())}, so the commission goes to the right person.</p>
        <div class="stk-row"><input id="stk-i-pin" type="password" inputmode="numeric" maxlength="8" placeholder="Your PIN" autocomplete="off"><button type="button" id="stk-i-pin-go" class="btn-primary">Unlock</button></div>
        ${I.msg ? `<div class="stk-msg stk-msg-error">${esc(I.msg)}</div>` : ""}`;
    }
    const prod = intakeProduct(), cred = creditedTo(), lines = plannedLines(), single = isAlwaysNew(prod);
    let h = `<label class="stk-check"><input type="checkbox" id="stk-i-web" ${I.website ? "checked" : ""}> Website order / not assigned to anyone → <strong>Shop</strong></label>
      <div class="stk-i-who">Commission goes to <strong>${esc(cred)}</strong> — whoever takes the order. New designs earn the tier rate; reorders earn ${reorderRate()}%.</div>`;
    if (!single && !lines.length) {
      h += `<div class="stk-i-hint">📎 Attach the customer's artwork in the <strong>Artwork</strong> field above. Each file becomes a line here and is checked against past orders automatically — renaming a file doesn't change the result.</div>`;
    }
    if (lines.length) {
      h += `<table class="stk-table stk-i-table"><thead><tr><th>Artwork</th><th>New or reorder?</th><th>Amount charged (incl VAT)</th><th>Printstation price <span class="stk-sub">(only if discounted)</span></th><th></th></tr></thead><tbody>`;
      lines.forEach(l => {
        const nameCell = l.extra !== undefined
          ? `<input class="stk-i-xname" data-i="${l.extra}" value="${esc(l.name)}" placeholder="Design name (e.g. Shop sign A1)">`
          : `<div class="stk-i-file">${l.key === "__single" ? "" : thumbImg(l.fp && l.fp.thumb)}<span class="stk-wrap">${esc(l.name)}${l.sizes > 1 ? `<div class="stk-sub">Same design in ${l.sizes} files (sizes). Enter the total for all of them.</div>` : ""}</span></div>`;
        h += `<tr><td>${nameCell}</td><td>${statusHtml(l)}</td>
          <td><input class="stk-i-amt" data-k="${esc(l.key)}" type="number" min="0" step="0.01" value="${esc(l.amount)}" placeholder="R"></td>
          <td><input class="stk-i-list" data-k="${esc(l.key)}" type="number" min="0" step="0.01" value="${esc(l.listPrice)}" placeholder="R"></td>
          <td>${l.extra !== undefined ? `<button type="button" class="stk-btn-link stk-i-xdel" data-i="${l.extra}" title="Remove">✕</button>` : ""}</td></tr>`;
      });
      h += `</tbody></table>`;
    }
    if (!single) h += `<button type="button" class="stk-btn-light" id="stk-i-xadd">+ Add a design without artwork</button>`;
    const hist = I.check && I.check.history || [];
    if (hist.length && !single) h += `<div class="stk-sub" style="margin-top:6px">ℹ️ This customer has ordered before: ${hist.map(x => esc(x.jobNo) + " (" + esc(x.product) + ")").join(", ")}.</div>`;
    if (I.msg) h += `<div class="stk-msg stk-msg-error">${esc(I.msg)}</div>`;
    return h;
  }
  function ringHtml() {
    const lines = plannedLines();
    if (!lines.length) return "";
    const prod = intakeProduct();
    return `<div class="stk-ring"><div class="stk-ring-title">Ring up in Hike as:</div>
      ${lines.map(l => {
        const disc = Number(l.listPrice) > 0 && Number(l.amount) > 0 && Number(l.amount) < Number(l.listPrice);
        return `<div class="stk-ring-line">${esc(hikeName(prod))} – ${esc(l.type || "…")} → ${esc(l.credited)} <span class="stk-ring-amt">${Number(l.amount) > 0 ? money(l.amount) : "R—"}${l.name ? " · " + esc(l.name) : ""}</span>${disc ? ` <span class="stk-pill stk-pill-lapsed">Discount — awaiting manager approval</span>` : ""}</div>`;
      }).join("")}
      <div class="stk-sub">Write the <strong>size and quantity</strong> in the Hike sale note, and put the Hike sales reference on the job.</div></div>`;
  }

  let intakeBox = null;
  function drawIntake() {
    if (!intakeBox || !document.body.contains(intakeBox)) return;
    const a = document.activeElement, keep = a && intakeBox.contains(a) && a.className ? { cls: String(a.className).split(" ")[0], k: a.dataset.k, i: a.dataset.i, id: a.id, s: a.selectionStart } : null;
    intakeBox.querySelector(".stk-i-body").innerHTML = intakeHtml();
    if (keep) {
      const sel = keep.id ? "#" + keep.id : "." + keep.cls + (keep.k ? `[data-k="${CSS.escape(keep.k)}"]` : "") + (keep.i ? `[data-i="${keep.i}"]` : "");
      const el = intakeBox.querySelector(sel);
      if (el) { el.focus(); try { if (keep.s != null) el.setSelectionRange(keep.s, keep.s); } catch (_e) { /* number inputs */ } }
    }
  }
  function refreshRing() { const r = intakeBox && intakeBox.querySelector("#stk-i-ring"); if (r) r.innerHTML = ringHtml(); }

  function mountIntake() {
    const host = vinylHost();
    if (!host || !enabledYes()) { if (intakeBox && !host) { intakeBox.remove(); intakeBox = null; intakeReset(); I.pending = null; } return; }
    if (!(intakeBox && document.body.contains(intakeBox) && intakeBox.previousElementSibling === host)) {
      if (intakeBox) intakeBox.remove();
      intakeReset();
      intakeBox = document.createElement("div");
      intakeBox.className = "stk-intake";
      intakeBox.innerHTML = `<h4>Commission sale <span class="stk-sub">— required for Mimaki jobs: vinyl stickers, Correx boards, car magnets &amp; school labels</span></h4><div class="stk-i-body"></div>`;
      host.insertAdjacentElement("afterend", intakeBox);
      bindIntake();
      drawIntake();
    }
    // Watch the artwork files, product and customer details.
    const files = intakeFiles().map(fileKey).join("/"), prod = intakeProduct();
    const cust = [intakeVal("ji-customer"), intakeVal("ji-phone"), intakeVal("ji-email")].join("|");
    const sig = files + "#" + prod;
    if (sig !== I.sig) { I.sig = sig; ensurePrints(); scheduleCheck(); drawIntake(); }
    if (cust !== I.cust) { I.cust = cust; scheduleCheck(); }
  }
  function bindIntake() {
    intakeBox.addEventListener("click", async e => {
      const t = e.target;
      if (t.id === "stk-i-pin-go") {
        const pin = intakeVal("stk-i-pin"); if (!pin) return;
        const res = await api("stickerAuth", { who: me(), pin: pin });
        if (res.ok) { ss.set(PIN_KEY(me()), pin); I.msg = ""; I.checkKey = ""; drawIntake(); scheduleCheck(); } else { I.msg = res.error || "Wrong PIN"; drawIntake(); }
      } else if (t.id === "stk-i-xadd") {
        I.extra.push({ name: "", amount: "", listPrice: "" }); drawIntake();
      } else if (t.classList.contains("stk-i-xdel")) {
        I.extra.splice(Number(t.dataset.i), 1); drawIntake();
      }
    });
    intakeBox.addEventListener("change", e => {
      if (e.target.id === "stk-i-web") { I.website = e.target.checked; drawIntake(); }
    });
    intakeBox.addEventListener("input", e => {
      const t = e.target, c = t.classList;
      if (c.contains("stk-i-amt") || c.contains("stk-i-list")) {
        const k = t.dataset.k, field = c.contains("stk-i-amt") ? "amount" : "listPrice";
        if (k.charAt(0) === "x" && I.extra[Number(k.slice(1))]) I.extra[Number(k.slice(1))][field] = t.value;
        else { I.amt[k] = I.amt[k] || {}; I.amt[k][field] = t.value; }
      } else if (c.contains("stk-i-xname")) I.extra[Number(t.dataset.i)].name = t.value;
      refreshRing();
    });
    intakeBox.addEventListener("keydown", e => {
      if (e.key === "Enter" && e.target.id === "stk-i-pin") { e.preventDefault(); intakeBox.querySelector("#stk-i-pin-go").click(); }
    });
  }
  setInterval(mountIntake, 600);

  // Block "Create Job" until the commission box is complete, and remember what to save.
  document.addEventListener("click", e => {
    const btn = e.target && e.target.closest && e.target.closest("#ji-save");
    if (!btn || !intakeBox || !vinylHost() || !enabledYes()) return;
    const errs = problems();
    if (errs.length) {
      e.preventDefault(); e.stopImmediatePropagation();
      I.msg = "Commission box: " + errs[0]; drawIntake();
      intakeBox.scrollIntoView({ behavior: "smooth", block: "center" });
      toast(errs[0], "error");
      return;
    }
    I.msg = "";
    const num = v => (v === "" || v == null ? "" : Number(v));
    I.pending = {
      at: Date.now(), website: I.website, product: intakeProduct() || "Vinyl Stickers",
      customer: { name: intakeVal("ji-customer"), phone: intakeVal("ji-phone"), email: intakeVal("ji-email") },
      items: plannedLines().map(l => ({ name: String(l.name || "").trim(), amount: num(l.amount), listPrice: num(l.listPrice),
        fp: l.fp && l.fp.state === "done" && (l.fp.sha || l.fp.vhash) ? { fileName: l.fp.fileName, sha: l.fp.sha, vhash: l.fp.vhash, thumb: l.fp.thumb } : null })),
      auth: authBody(),
    };
  }, true);

  // After the job is created, save the sticker lines against its Job # and show the ring-up.
  const origFetch = window.fetch;
  // "Create Job" never loads forever: after 60 s without a reply it stops and tells staff to check first.

  // ======================================================================
  // Job safety: (1) Job Detail "Save" only sends fields the person actually
  // changed, so an old screen can't put back yesterday's status / payment /
  // Hike ref; an explicitly chosen status is saved last so the automatic
  // status rules can't override it. (2) Order # links both jobs, so the
  // order badge shows on the cards.
  // ======================================================================
  const JD_FIELDS = [
    // [update keys, selector, how to read]
    [["systemStatus"], "#jd-status"],
    [["promisedDueDate"], "#jd-promised"],
    [["customerApproved"], "#jd-approved", "checked"],
    [["notes"], "#jd-notes"],
    [["Job Value (R)", "value"], "#jd-job-value", "num"],
    [["customerPhone", "Customer Phone"], "#jd-customer-phone", "trim"],
    [["customerEmail", "Customer Email"], "#jd-customer-email", "trim"],
    [["orderGroup", "Order #"], "#jd-order-group", "trim"],
    [["paymentStatus"], "#jd-payment"],
    [["staff", "Staff Responsible"], "#jd-staff"],
    [["Hike Quote / Sale Reference", "Return Sales Reference No."], "#jd-sales-ref", "trim"],
    [["paymentMethod", "Payment Method"], "#jd-payment-method"],
    [["communicationStatus"], "#jd-comm"],
    [["customerNotified"], "#jd-notified-risk,#jd-notified-ready"],
  ];
  const readEl = (el, how) => !el ? undefined : how === "checked" ? !!el.checked : how === "num" ? (parseFloat(el.value) || 0) : how === "trim" ? String(el.value || "").trim() : String(el.value == null ? "" : el.value);
  const sameVal = (a, b) => (typeof a === "number" || typeof b === "number") ? Number(a || 0) === Number(b || 0) : (typeof a === "boolean" || typeof b === "boolean") ? !!a === !!b : String(a == null ? "" : a) === String(b == null ? "" : b);
  let JD = null; // baseline of the open Job Detail screen
  function snapJobDetail() {
    const save = document.getElementById("jd-save");
    if (!save) { JD = null; return; }
    const cur = String(state.selectedJobNo || "");
    if (JD && JD.jobNo === cur && !JD.reset) { JD.el = save; return; } // same job redrawn — keep the "as opened" baseline

    const vals = {};
    JD_FIELDS.forEach(([keys, sel, how]) => { vals[keys[0]] = readEl(document.querySelector(sel), how); });
    const specs = Array.from(document.querySelectorAll('[id^="jd-spec-"], #jd-specs-text')).map(e => e.id + "=" + e.value).join("|");
    JD = { el: save, jobNo: cur, vals: vals, specs: specs };
    if (DIRTY.jobNo !== cur) DIRTY = { jobNo: cur, ids: {} };
  }
  // Remember what the person typed so a background refresh can't wipe it before they press Save.
  let DIRTY = { jobNo: "", ids: {} };
  const trackDirty = e => {
    const el = e.target;
    if (!el || !el.id || el.id.indexOf("jd-") !== 0 || !/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.type === "file") return;
    const cur = String(state.selectedJobNo || "");
    if (DIRTY.jobNo !== cur) DIRTY = { jobNo: cur, ids: {} };
    DIRTY.ids[el.id] = el.type === "checkbox" ? { checked: el.checked } : { value: el.value };
  };
  document.addEventListener("input", trackDirty, true);
  document.addEventListener("change", trackDirty, true);
  const renderBeforeJobSafe = render;
  render = function () {
    renderBeforeJobSafe.apply(this, arguments);
    try {
      if (state.tab !== "job_detail" || state.saving || DIRTY.jobNo !== String(state.selectedJobNo || "")) return;
      Object.keys(DIRTY.ids).forEach(id => {
        const el = document.getElementById(id); if (!el) return;
        const d = DIRTY.ids[id];
        if ("checked" in d) el.checked = d.checked; else if (el.value !== d.value) el.value = d.value;
        if (id === "jd-payment") { const row = document.getElementById("jd-payment-method-row"); if (row) row.style.display = d.value === "Paid" ? "" : "none"; }
      });
    } catch (_e) { /* ignore */ }
  };
  new MutationObserver(snapJobDetail).observe(document.getElementById("app") || document.body, { childList: true, subtree: true });

  const RECALC_KEYS = ["paymentStatus", "customerApproved", "artworkLink", "Artwork Link", "Artwork Upload Link", "artworkSource", "Artwork Source"];
  function stripUnchanged(jobNo, u) {
    // (the app redraws the screen just before it sends, so JD is the screen as it was when opened)
    if (!JD || JD.jobNo !== jobNo) return { u: u, stripped: [] };
    if (!("systemStatus" in u && "promisedDueDate" in u && "customerApproved" in u)) return { u: u, stripped: [] }; // not the Job Detail Save
    const out = Object.assign({}, u), stripped = [];
    JD_FIELDS.forEach(([keys]) => {
      const base = JD.vals[keys[0]];
      if (base === undefined) return;
      const k = keys.find(x => x in out);
      if (k === undefined) return;
      const sel = JD_FIELDS.find(f => f[0] === keys)[1].split(",").map(x => x.trim().slice(1));
      const touched = DIRTY.jobNo === jobNo && sel.some(id => id in DIRTY.ids);
      if (!touched && sameVal(out[k], base)) { keys.forEach(x => { delete out[x]; }); stripped.push(keys[0]); }
    });
    const specsNow = Array.from(document.querySelectorAll('[id^="jd-spec-"], #jd-specs-text')).map(e => e.id + "=" + e.value).join("|");
    if (specsNow === JD.specs && ("specs" in out)) { delete out.specs; delete out["Specs (All Products)"]; stripped.push("specs"); }
    return { u: out, stripped: stripped };
  }
  function normOrder(v) {
    v = String(v || "").trim();
    if (!v) return "";
    const m = v.match(/^(?:isg[-\s]?)?0*(\d{1,6})$/i);
    if (m) { const cand = "ISG-" + m[1].padStart(6, "0"); if ((state.jobs || []).some(j => j.jobNo === cand || j.orderGroup === cand)) return cand; }
    const hit = (state.jobs || []).find(j => String(j.jobNo).toLowerCase() === v.toLowerCase() || String(j.orderGroup || "").toLowerCase() === v.toLowerCase());
    return hit ? (String(hit.jobNo).toLowerCase() === v.toLowerCase() ? hit.jobNo : hit.orderGroup) : v;
  }
  async function postJob(body) {
    const r = await origFetch(API.baseUrl, { method: "POST", body: JSON.stringify(body) });
    return r;
  }
  // When a job is linked to order G and G is another job's Job #, give that job the same Order # too.
  async function linkOrderPartner(group, fromJobNo) {
    if (!group) return;
    const anchor = (state.jobs || []).find(j => j.jobNo === group && j.jobNo !== fromJobNo);
    if (!anchor || anchor.orderGroup === group) { try { render(); } catch (_e) { /* ignore */ } return; }
    try {
      const r = await postJob({ action: "updateJob", key: API.key, fastWrite: true, jobNo: anchor.jobNo, updates: { orderGroup: group, "Order #": group } });
      const out = await r.json();
      if (out && out.ok) {
        const idx = state.jobs.findIndex(j => j.jobNo === anchor.jobNo);
        if (idx >= 0) state.jobs[idx] = Object.assign({}, state.jobs[idx], { orderGroup: group });
        // keep it on screen while the server's short-lived copy catches up
        try { state.recentSaves[anchor.jobNo] = { updates: { orderGroup: group }, ts: Date.now() }; } catch (_e) { /* ignore */ }
        try { scheduleSilentRefresh_(30000); } catch (_e) { /* ignore */ }
        toast(`Linked ${anchor.jobNo} and ${fromJobNo || "the new job"} as order ${group}`, "info");
        render();
      }
    } catch (_e) { /* ignore — the normal refresh will show it */ }
  }
  function fixPendingSave(jobNo, sent) {
    setTimeout(() => {
      try {
        const store = JSON.parse(localStorage.getItem("isg_pending_saves_v1") || "{}");
        if (store[jobNo]) { if (Object.keys(sent).length) store[jobNo].updates = sent; else delete store[jobNo]; localStorage.setItem("isg_pending_saves_v1", JSON.stringify(store)); }
        if (state.recentSaves && state.recentSaves[jobNo]) state.recentSaves[jobNo].updates = sent;
        if ("orderGroup" in sent) {
          const idx = state.jobs.findIndex(j => j.jobNo === jobNo);
          if (idx >= 0) { state.jobs[idx] = Object.assign({}, state.jobs[idx], { orderGroup: sent.orderGroup }); render(); }
        }
      } catch (_e) { /* ignore */ }
      // The server keeps a ~25 s copy of the job list, so wait it out before re-reading.
      try { scheduleSilentRefresh_(30000); } catch (_e) { /* ignore */ }
    }, 400);
  }
  // Saves the browser remembered "just in case" only matter for a few minutes; older ones
  // used to be re-shown (and re-sent) for 24 h, which made changes appear to jump back.
  function prunePendingSaves() {
    try {
      const store = JSON.parse(localStorage.getItem("isg_pending_saves_v1") || "{}");
      let changed = false;
      Object.keys(store).forEach(k => { if (!store[k] || Date.now() - Number(store[k].ts || 0) > 10 * 60 * 1000) { delete store[k]; changed = true; } });
      if (changed) localStorage.setItem("isg_pending_saves_v1", JSON.stringify(store));
    } catch (_e) { /* ignore */ }
  }
  prunePendingSaves();
  setInterval(prunePendingSaves, 60000);

  async function guardedUpdate(body) {
    const jobNo = String(body.jobNo || "");
    const r = stripUnchanged(jobNo, body.updates || {});
    let u = r.u;
    const multi = ART.joined[jobNo];
    const newLink = u.artworkLink !== undefined ? u.artworkLink : u["Artwork Upload Link"];
    if (multi && newLink && newLink !== multi && splitLinks(multi).indexOf(String(newLink).trim()) !== -1) {
      u.artworkLink = multi; u["Artwork Upload Link"] = multi; if ("Artwork Link" in u) u["Artwork Link"] = multi;
    }
    if ("orderGroup" in u || "Order #" in u) {
      const g = normOrder(u.orderGroup !== undefined ? u.orderGroup : u["Order #"]);
      u.orderGroup = g; u["Order #"] = g;
    }
    const send = upd => postJob(Object.assign({}, body, { updates: upd }));
    let res;
    const hasStatus = "systemStatus" in u;
    const needsSplit = hasStatus && RECALC_KEYS.some(k => k in u);
    if (needsSplit) {
      const first = Object.assign({}, u); delete first.systemStatus;
      const r1 = await send(first);
      const o1 = await r1.clone().json().catch(() => null);
      if (!o1 || !o1.ok) return r1;
      res = await send({ systemStatus: u.systemStatus });
    } else if (!Object.keys(u).length) {
      res = new Response(JSON.stringify({ ok: false, error: "No valid update fields provided" }), { headers: { "Content-Type": "application/json" } });
    } else {
      res = await send(u);
    }
    const out = await res.clone().json().catch(() => null);
    if (out && out.ok) {
      if (DIRTY.jobNo === jobNo) DIRTY = { jobNo: jobNo, ids: {} };
      if (JD && JD.jobNo === jobNo) JD.reset = true;
      if (r.stripped.length || "orderGroup" in u) fixPendingSave(jobNo, u);
      if (u.orderGroup) linkOrderPartner(u.orderGroup, jobNo);
    }
    return res;
  }


  // ======================================================================
  // Artwork safety: a file attached in Job Intake is ALWAYS uploaded and
  // linked to the new job — before, it was silently skipped whenever the
  // "group into one order?" question popped up. Duplicate uploads of the
  // same file are merged, and the page warns before closing mid-upload.
  // ======================================================================
  const ART = { inflight: {}, active: 0, joined: {} };
  window.addEventListener("beforeunload", e => { if (ART.active > 0) { e.preventDefault(); e.returnValue = "Artwork is still uploading."; return e.returnValue; } });
  function dedupeUpload(body) {
    const key = String(body.fileName || "") + "|" + String((body.contentBase64 || "").length) + "|" + String(body.contentBase64 || "").slice(-64);
    const hit = ART.inflight[key];
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.p.then(t => new Response(t, { headers: { "Content-Type": "application/json" } }));
    const p = origFetch(API.baseUrl, { method: "POST", body: JSON.stringify(body) }).then(r => r.text());
    ART.inflight[key] = { at: Date.now(), p: p };
    p.then(t => { try { if (!JSON.parse(t).ok) delete ART.inflight[key]; } catch (_e) { delete ART.inflight[key]; } }, () => { delete ART.inflight[key]; });
    return p.then(t => new Response(t, { headers: { "Content-Type": "application/json" } }));
  }
  async function ensureIntakeArtwork(jobNo, files, customer, typedLink) {
    if (!jobNo || !files || !files.length || typeof uploadArtworkFile_ !== "function") return;
    ART.active++;
    toast(`Uploading ${files.length} artwork file${files.length === 1 ? "" : "s"} for ${jobNo}… please keep this page open.`, "info");
    try {
      let urls;
      try { urls = await uploadMany(files, customer); }
      catch (err) { toast(`⚠ ${jobNo}: artwork did NOT upload (${String(err && err.message ? err.message : err)}). Open the job and use Upload Replacement.`, "error"); return; }
      const joined = joinLinks(splitLinks(typedLink).concat(urls));
      const saved = await saveArtworkLinks(jobNo, joined);
      if (!saved) { toast(`⚠ ${jobNo}: artwork uploaded but the link didn't save. Open the job and use Upload Replacement.`, "error"); return; }
      toast(`✅ ${urls.length} artwork file${urls.length === 1 ? "" : "s"} linked to ${jobNo}.`, "info");
      try { render(); } catch (_e) { /* ignore */ }
    } finally { ART.active--; }
  }


  // ======================================================================
  // Multiple artwork files per job (any type: PDF, PNG, JPG, AI…). Links are
  // stored one per line in the job's artwork link field; every "View/Open
  // Artwork" spot lists all of them.
  // ======================================================================
  const splitLinks = v => String(v || "").split(/\s*[\r\n]+\s*|\s+(?=https?:\/\/)/).map(s => s.trim()).filter(Boolean);
  const joinLinks = arr => Array.from(new Set(arr.filter(Boolean))).join("\n");
  const fileLabel = (u, i) => {
    const m = String(u).match(/\.(pdf|png|jpe?g|ai|eps|svg|psd|tiff?|webp|heic|gif)(\?|$)/i);
    return `Design ${i + 1}${m ? " (" + m[1].toUpperCase() + ")" : ""}`;
  };
  if (typeof normalizeUrl_ === "function") {
    const origNormalize = normalizeUrl_;
    window.normalizeUrl_ = function (u) { const l = splitLinks(u); return origNormalize(l.length > 1 ? l[0] : u); };
  }
  if (typeof renderArtworkCurrentHtml_ === "function") {
    const origArtHtml = renderArtworkCurrentHtml_;
    window.renderArtworkCurrentHtml_ = function (url) {
      const links = splitLinks(url);
      if (links.length <= 1) return origArtHtml(url);
      return `<div class="stk-art-list"><strong>${links.length} artwork files</strong>${links.map((l, i) =>
        `<div class="stk-art-item"><a href="${esc(window.normalizeUrl_(l))}" target="_blank" rel="noopener noreferrer">📎 Open ${fileLabel(l, i)}</a>
         <button type="button" class="stk-btn-link stk-art-del" data-i="${i}" title="Remove this file from the job">✕</button></div>`).join("")}</div>`;
    };
  }
  const jobByFirstLink = href => (state.jobs || []).find(j => { const l = splitLinks(j.artworkLink); return l.length > 1 && window.normalizeUrl_(l[0]) === href; });
  function showArtChooser(job) {
    const links = splitLinks(job.artworkLink);
    const m = document.createElement("div");
    m.className = "modal-overlay stk-modal"; m.style.zIndex = "10060";
    m.innerHTML = `<div class="modal-card" style="max-width:420px;width:92vw"><div class="modal-title">Artwork — ${esc(job.jobNo)}</div>
      ${links.map((l, i) => `<div style="margin:8px 0"><a class="panel-artwork-btn" style="display:inline-block" href="${esc(window.normalizeUrl_(l))}" target="_blank" rel="noopener noreferrer">📎 Open ${fileLabel(l, i)}</a></div>`).join("")}
      <div class="stk-row" style="justify-content:flex-end"><button type="button" class="btn-primary" id="stk-art-close">Close</button></div></div>`;
    document.body.appendChild(m);
    m.querySelector("#stk-art-close").onclick = () => m.remove();
    m.addEventListener("click", e => { if (e.target === m) m.remove(); });
  }
  // Panel "View Artwork" buttons → one button per file
  function expandArtButtons() {
    document.querySelectorAll("a.panel-artwork-btn:not([data-stk-multi])").forEach(a => {
      a.dataset.stkMulti = "1";
      const job = jobByFirstLink(a.getAttribute("href"));
      if (!job) return;
      const links = splitLinks(job.artworkLink);
      const wrap = document.createElement("span");
      wrap.className = "stk-art-btns";
      wrap.innerHTML = links.map((l, i) => `<a href="${esc(window.normalizeUrl_(l))}" target="_blank" rel="noopener noreferrer" class="panel-artwork-btn" data-stk-multi="1">View ${fileLabel(l, i)}</a>`).join(" ");
      a.replaceWith(wrap);
    });
    ["ji-artwork-file", "jd-artwork-file"].forEach(id => { const el = document.getElementById(id); if (el && !el.multiple) el.multiple = true; });
    const rep = document.getElementById("jd-artwork-replace");
    if (rep && !document.getElementById("stk-art-add")) {
      const b = document.createElement("button");
      b.type = "button"; b.id = "stk-art-add"; b.textContent = "➕ Add to existing artwork";
      b.title = "Upload the chosen file(s) and keep the artwork already on this job";
      rep.insertAdjacentElement("afterend", b);
      rep.title = "Upload the chosen file(s) and replace the artwork on this job";
    }
  }
  new MutationObserver(expandArtButtons).observe(document.body, { childList: true, subtree: true });

  // Mimaki queue "Open Artwork" → chooser when there are several files
  document.addEventListener("click", e => {
    const btn = e.target.closest && e.target.closest(".vq-open-art");
    if (!btn) return;
    const tr = btn.closest("tr"); const m = tr && tr.innerText.match(/ISG-\d{6}/);
    const job = m && (state.jobs || []).find(j => j.jobNo === m[0]);
    if (job && splitLinks(job.artworkLink).length > 1) { e.preventDefault(); e.stopImmediatePropagation(); showArtChooser(job); }
  }, true);

  async function uploadMany(files, customer, onStep) {
    const urls = [];
    for (let i = 0; i < files.length; i++) {
      if (onStep) onStep(i + 1, files.length, files[i].name);
      let url = "", lastErr = "";
      for (let attempt = 1; attempt <= 3 && !url; attempt++) {
        try { url = await uploadArtworkFile_(files[i], customer || ""); } catch (e) { lastErr = String(e && e.message ? e.message : e); await new Promise(r => setTimeout(r, 1500 * attempt)); }
      }
      if (!url) throw new Error(`${files[i].name}: ${lastErr || "no link returned"}`);
      urls.push(url);
    }
    return urls;
  }
  // Artwork added in Job Detail goes into the reorder-detection history (commission products only).
  async function recordJobArtwork(job, files, urls) {
    try {
      const prod = String(job.inhouseType || job.product || "");
      if (String(job.category || "") !== "In-house" || COMM_PRODUCTS.indexOf(prod) === -1) return;
      const fps = [];
      for (let i = 0; i < files.length; i++) fps.push(Object.assign(await fingerprintBlob(files[i], files[i].name, files[i].type), { link: urls[i] || "" }));
      await api("stickerRecordArtwork", { jobNo: job.jobNo, product: prod, customer: { name: job.customer || "", phone: job.customerPhone || "", email: job.customerEmail || "" }, source: "Job Detail", files: fps });
    } catch (_e) { /* history is best-effort */ }
  }
  async function saveArtworkLinks(jobNo, joined) {
    ART.joined[jobNo] = joined;
    const upd = { artworkLink: joined, "Artwork Upload Link": joined, artworkSource: "Customer supplied now", "Artwork Source": "Customer supplied now" };
    if (!joined) { delete upd.artworkSource; delete upd["Artwork Source"]; upd.clearArtworkLink = true; }
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const r = await origFetch(API.baseUrl, { method: "POST", body: JSON.stringify({ action: "updateJob", key: API.key, fastWrite: true, jobNo: jobNo, updates: upd }) });
        const out = await r.json();
        if (out && out.ok) {
          const idx = state.jobs.findIndex(j => j.jobNo === jobNo);
          if (idx >= 0) state.jobs[idx] = Object.assign({}, state.jobs[idx], { artworkLink: joined }, joined ? { artworkSource: "Customer supplied now" } : {});
          try { state.recentSaves[jobNo] = { updates: { artworkLink: joined }, ts: Date.now() }; } catch (_e) { /* ignore */ }
          return true;
        }
      } catch (_e) { /* retry */ }
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
    return false;
  }
  // Job Detail: "Upload Replacement" (replace all) and "Add to existing artwork" (append)
  document.addEventListener("click", async e => {
    const t = e.target;
    const isRep = t && t.id === "jd-artwork-replace", isAdd = t && t.id === "stk-art-add", del = t && t.classList && t.classList.contains("stk-art-del");
    if (!isRep && !isAdd && !del) return;
    const jobNo = String(state.selectedJobNo || "");
    const job = (state.jobs || []).find(j => j.jobNo === jobNo);
    if (!job) return;
    const msgEl = document.getElementById("jd-artwork-msg");
    const say = s => { if (msgEl) msgEl.textContent = s; };
    if (del) {
      e.preventDefault(); e.stopImmediatePropagation();
      const links = splitLinks(job.artworkLink);
      const i = Number(t.dataset.i);
      if (!window.confirm(`Remove ${fileLabel(links[i], i)} from ${jobNo}? (The file stays in Google Drive.)`)) return;
      links.splice(i, 1);
      ART.active++; say("Saving…");
      try { const ok = await saveArtworkLinks(jobNo, joinLinks(links)); say(ok ? "File removed from this job." : "Couldn't save — try again."); try { render(); } catch (_e) { /* ignore */ } }
      finally { ART.active--; }
      return;
    }
    const fileEl = document.getElementById("jd-artwork-file");
    const files = fileEl && fileEl.files ? Array.from(fileEl.files) : [];
    if (!files.length) { if (isAdd) { e.preventDefault(); say("Choose one or more files first."); } return; } // replace with no file → app shows its own message
    e.preventDefault(); e.stopImmediatePropagation();
    ART.active++;
    try {
      const urls = await uploadMany(files, job.customer, (n, of, name) => say(`Uploading ${n} of ${of}: ${name}… keep this page open.`));
      const joined = joinLinks((isAdd ? splitLinks(job.artworkLink) : []).concat(urls));
      const ok = await saveArtworkLinks(jobNo, joined);
      recordJobArtwork(job, files, urls);
      say(ok ? `✅ ${urls.length} file${urls.length === 1 ? "" : "s"} ${isAdd ? "added" : "uploaded"} — this job now has ${splitLinks(joined).length} artwork file${splitLinks(joined).length === 1 ? "" : "s"}.` : "Uploaded, but the link didn't save. Try again.");
      if (fileEl) fileEl.value = "";
      try { render(); } catch (_e) { /* ignore */ }
    } catch (err) {
      say(`Upload failed — ${String(err && err.message ? err.message : err)}`);
    } finally { ART.active--; }
  }, true);


  // ======================================================================
  // No automatic Mimaki "batching": vinyl jobs stay Ready (they still show in
  // the Mimaki Queue) until staff mark them In Production.
  // ======================================================================
  const VINYL_BATCH = "Batched (Vinyl Print Run)";
  if (typeof saveJobChanges === "function") {
    const origSave = saveJobChanges;
    window.saveJobChanges = function (jobNo, updates, options) {
      if (updates && updates.systemStatus === VINYL_BATCH && options && options.skipAutoQueue) return Promise.resolve(true);
      return origSave.apply(this, arguments);
    };
  }
  if (typeof getStatusOptionsForJob_ === "function") {
    const origOpts = getStatusOptionsForJob_;
    window.getStatusOptionsForJob_ = function (job) {
      const cur = String((job && job.status) || "");
      return origOpts(job).filter(st => st !== VINYL_BATCH || st === cur);
    };
  }

  // ======================================================================
  // Job value / staff changes show straight away after Save (the app only
  // updated them after the next refresh, so it looked like nothing saved).
  // DTF: after artwork approval the job goes to Ready (to be ordered from
  // Customisable), not In Production.
  // ======================================================================
  if (typeof applyLocalJobUpdates_ === "function") {
    const origApply = applyLocalJobUpdates_;
    window.applyLocalJobUpdates_ = function (job, updates) {
      const next = origApply.apply(this, arguments);
      const u = updates || {};
      const v = u["Job Value (R)"] !== undefined ? u["Job Value (R)"] : u.value;
      if (v !== undefined && v !== "") { const n = Number(v); if (isFinite(n)) next.jobValue = n; }
      if (u["Staff Responsible"] !== undefined) next.staff = String(u["Staff Responsible"] || "");
      if (u["Payment Method"] !== undefined) next.paymentMethod = String(u["Payment Method"] || "");
      return next;
    };
  }
  const isInhouseDtf = j => j && String(j.category || "") === "In-house" && typeof isDtfJob_ === "function" && isDtfJob_(j);
  const DTF_TO_READY_FROM = ["Waiting Payment", "Waiting Artwork", "Awaiting Artwork Approval", "Awaiting Hard Proof Approval"];
  if (typeof getNextStatuses_ === "function") {
    const origNext = getNextStatuses_;
    window.getNextStatuses_ = function (job) {
      const out = origNext.apply(this, arguments);
      if (!isInhouseDtf(job) || DTF_TO_READY_FROM.indexOf(String(job.status || "")) === -1) return out;
      return out.map(x => (x === "In Production" ? "Ready" : x));
    };
  }
  if (typeof buildJobPipeline_ === "function") {
    const origPipe = buildJobPipeline_;
    window.buildJobPipeline_ = function (job) {
      const r = origPipe.apply(this, arguments);
      if (!isInhouseDtf(job) || r.pipeline.indexOf("Ready") !== -1) return r;
      const i = r.pipeline.indexOf("In Production");
      if (i === -1) return r;
      const pipeline = r.pipeline.slice(0, i).concat(["Ready"], r.pipeline.slice(i));
      return { pipeline: pipeline, currentIdx: pipeline.indexOf(String(job.status || "").trim()) };
    };
  }
  if (typeof handlePillAction_ === "function") {
    const origPill = handlePillAction_;
    window.handlePillAction_ = function (toStatus, job, panel) {
      if (toStatus === "Ready" && isInhouseDtf(job) && ["Waiting Artwork", "Waiting Approval", "Awaiting Artwork Approval", "Awaiting Hard Proof Approval"].indexOf(String(job.status || "")) !== -1) {
        try { addCommLogEntryLocal_(job, "Status", "Artwork approved by " + (state.staffName || "?")); } catch (_e) { /* ignore */ }
        if (!panel && typeof closeJobPanel_ === "function") closeJobPanel_();
        return optimisticPillUpdate_(job, { systemStatus: "Ready", customerApproved: true }, panel);
      }
      return origPill.apply(this, arguments);
    };
  }

  // ======================================================================
  // Mimaki Queue: split each media group into "Print & cut now" and
  // "Print now, cut after 12 h" (full-coverage dark/medium ink needs to
  // outgas before cutting). Worked out from the artwork; can be overridden.
  // ======================================================================
  const INK_KEY = "isg_ink_v1";
  const INK = { cache: {}, busy: false, queued: {} };
  try { INK.cache = JSON.parse(localStorage.getItem(INK_KEY) || "{}") || {}; } catch (_e) { INK.cache = {}; }
  const saveInk = () => { try { localStorage.setItem(INK_KEY, JSON.stringify(INK.cache)); } catch (_e) { /* ignore */ } };
  const driveIds = link => splitLinks(link).map(u => { const m = u.match(/\/d\/([A-Za-z0-9_-]{20,})/) || u.match(/[?&]id=([A-Za-z0-9_-]{20,})/); return m ? m[1] : ""; }).filter(Boolean);
  // Ink load of the artwork: average ink (0 = white, 1 = black) over the artwork area with white margins trimmed.
  function inkOfCanvas(c) {
    const w = c.width, h = c.height, d = c.getContext("2d").getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
    if (x1 < 0) return { ink: 0, cov: 0 };
    let sum = 0, inked = 0, n = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = (y * w + x) * 4, lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
      sum += 1 - lum; if (lum < 0.9) inked++; n++;
    }
    return { ink: Math.round(sum / n * 100) / 100, cov: Math.round(inked / n * 100) / 100 };
  }
  const isHeavy = r => r && (r.ink >= 0.35 || (r.cov >= 0.6 && r.ink >= 0.25));
  async function inkFromThumb(b64, mime) {
    const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const img = await createImageBitmap(new Blob([u], { type: mime || "image/png" }));
    const sc = Math.min(1, 200 / Math.max(img.width, img.height));
    const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(img.width * sc)); c.height = Math.max(1, Math.round(img.height * sc));
    const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
    return inkOfCanvas(c);
  }
  async function fetchInk() {
    if (INK.busy) return;
    const ids = Object.keys(INK.queued).filter(id => !INK.cache[id]).slice(0, 6);
    if (!ids.length) return;
    INK.busy = true;
    try {
      const res = await api("stickerArtThumbs", { fileIds: ids });
      const list = res && res.ok ? res.data || [] : [];
      for (const id of ids) {
        delete INK.queued[id];
        const r = list.find(x => x.fileId === id);
        if (!r || r.error || !r.thumb) { INK.cache[id] = { err: true, t: Date.now() }; continue; }
        try { INK.cache[id] = Object.assign(await inkFromThumb(r.thumb, r.mime), { t: Date.now() }); } catch (_e) { INK.cache[id] = { err: true, t: Date.now() }; }
      }
      saveInk();
    } finally { INK.busy = false; }
    if (state.tab === "vinyl_queue") { try { render(); } catch (_e) { /* ignore */ } }
    if (Object.keys(INK.queued).length) setTimeout(fetchInk, 300);
  }
  function cutPlan(job) {
    const tag = typeof extractTaggedValue_ === "function" ? extractTaggedValue_(job.notes, "CUT").toUpperCase() : "";
    if (tag === "NOW") return { k: "now", manual: true };
    if (tag === "LATER") return { k: "later", manual: true };
    const ids = driveIds(job.artworkLink);
    if (!ids.length) return { k: "unknown", why: "no artwork file to check" };
    let pending = false, heavy = false, err = false, maxInk = 0;
    ids.forEach(id => {
      const r = INK.cache[id];
      if (!r || (r.err && Date.now() - r.t > 6 * 3600 * 1000)) { INK.queued[id] = true; pending = true; return; }
      if (r.err) { err = true; return; }
      maxInk = Math.max(maxInk, r.ink);
      if (isHeavy(r)) heavy = true;
    });
    if (heavy) return { k: "later", ink: maxInk };
    if (pending) return { k: "pending" };
    if (err) return { k: "unknown", why: "couldn't read the artwork" };
    return { k: "now", ink: maxInk };
  }
  const PLAN_HEAD = {
    now: ["Print &amp; cut now", "#e8f5e9"],
    later: ["Print now, cut after 12 hours (heavy ink, needs to outgas)", "#fff3e0"],
    pending: ["Checking artwork…", "#f3f4f6"],
    unknown: ["Not sure: open the artwork and choose", "#fdecea"],
  };
  function splitQueue(wrap) {
    wrap.querySelectorAll("table.vinyl-queue-table").forEach(table => {
      const head = table.previousElementSibling;
      if (head && /^Canvas/i.test(head.textContent || "")) return;
      const tbody = table.tBodies[0]; if (!tbody) return;
      const rows = Array.from(tbody.rows);
      const groups = { now: [], later: [], pending: [], unknown: [] };
      rows.forEach(tr => {
        const btn = tr.querySelector(".vq-open-job"); if (!btn) return;
        const job = (state.jobs || []).find(j => j.jobNo === btn.textContent.trim()); if (!job) return;
        const p = cutPlan(job);
        const cell = tr.cells[6];
        if (cell) {
          const sel = document.createElement("select");
          sel.className = "stk-cutsel"; sel.dataset.job = job.jobNo;
          sel.innerHTML = `<option value="">Auto${p.manual ? "" : p.k === "later" ? " (wait 12 h)" : p.k === "now" ? " (cut now)" : ""}</option><option value="NOW"${p.manual && p.k === "now" ? " selected" : ""}>Cut now</option><option value="LATER"${p.manual && p.k === "later" ? " selected" : ""}>Wait 12 h</option>`;
          sel.title = p.ink !== undefined ? `Ink coverage about ${Math.round(p.ink * 100)}%` : (p.why || "");
          const d = document.createElement("div"); d.style.marginTop = "4px"; d.appendChild(sel); cell.appendChild(d);
        }
        groups[p.k].push(tr);
      });
      tbody.innerHTML = "";
      ["now", "later", "pending", "unknown"].forEach(k => {
        if (!groups[k].length) return;
        const h = document.createElement("tr");
        h.className = "stk-cut-head";
        h.innerHTML = `<td colspan="${table.tHead ? table.tHead.rows[0].cells.length : 11}" style="background:${PLAN_HEAD[k][1]}">${PLAN_HEAD[k][0]} (${groups[k].length})</td>`;
        tbody.appendChild(h);
        groups[k].forEach(tr => tbody.appendChild(tr));
      });
    });
    if (Object.keys(INK.queued).length) setTimeout(fetchInk, 50);
  }
  document.addEventListener("change", async e => {
    const sel = e.target && e.target.classList && e.target.classList.contains("stk-cutsel") ? e.target : null;
    if (!sel) return;
    const job = (state.jobs || []).find(j => j.jobNo === sel.dataset.job); if (!job) return;
    sel.disabled = true;
    await saveJobChanges(job.jobNo, { notes: upsertTaggedValue_(job.notes || "", "CUT", sel.value) }, { keepTab: true, quiet: true });
    try { render(); } catch (_e) { /* ignore */ }
  });
  if (typeof renderVinylQueue === "function") {
    const origVQ = renderVinylQueue;
    window.renderVinylQueue = function () {
      const w = origVQ.apply(this, arguments);
      try { splitQueue(w); } catch (_e) { /* queue still shows unsplit */ }
      return w;
    };
  }
  const CREATE_TIMEOUT_MS = 60000;
  function createTimeout(opts, p) {
    if (!(opts && typeof opts.body === "string" && opts.body.indexOf('"createJob"') !== -1)) return p;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        reject(new Error("No reply from the server after 60 seconds. The job MAY still have been created — search for the customer on the Staff Board before trying again, so you don't create it twice."));
        toast("Create Job took too long — check the Staff Board before trying again.", "error");
      }, CREATE_TIMEOUT_MS);
      p.then(r => { clearTimeout(t); resolve(r); }, e => { clearTimeout(t); reject(e); });
    });
  }
  window.fetch = function (url, opts) {
    try { // the same artwork file is only uploaded once
      if (opts && typeof opts.body === "string" && opts.body.indexOf('"uploadArtwork"') !== -1) {
        const ab = JSON.parse(opts.body);
        if (ab && ab.action === "uploadArtwork") return dedupeUpload(ab);
      }
    } catch (_e) { /* fall through */ }
    try { // Job Detail saves go through the safety checks above
      if (opts && typeof opts.body === "string" && opts.body.indexOf('"updateJob"') !== -1) {
        const ub = JSON.parse(opts.body);
        if (ub && ub.action === "updateJob" && ub.updates) return guardedUpdate(ub);
      }
    } catch (_e) { /* fall through to the normal request */ }
    try { // School Labels are always printed on matt vinyl
      if (opts && typeof opts.body === "string" && opts.body.indexOf('"createJob"') !== -1 && opts.body.indexOf(SL_NAME) !== -1) {
        const b = JSON.parse(opts.body), j = b.job || {};
        if ((j["Product Type"] === SL_NAME || j["In-House Product Type"] === SL_NAME) && !/Material:/i.test(j.specs || "")) {
          j.specs = [j.specs, "Material: Matt Vinyl (Outdoor)"].filter(Boolean).join("\n");
          opts = Object.assign({}, opts, { body: JSON.stringify(b) });
          arguments[1] = opts;
        }
      }
    } catch (_e) { /* ignore */ }
    const p = createTimeout(opts, origFetch.apply(this, arguments));
    let body = null;
    try { if (opts && typeof opts.body === "string" && opts.body.indexOf('"createJob"') !== -1) body = JSON.parse(opts.body); } catch (_e) { /* ignore */ }
    if (body && body.action === "createJob") {
      const fileEl = document.getElementById("ji-artwork-file");
      const files = fileEl && fileEl.files ? Array.from(fileEl.files) : [];
      if (files.length) {
        p.then(r => r.clone().json()).then(out => {
          if (!out || !out.ok) return;
          const d = out.data || {};
          const no = d["Job #"] || d.jobNo || (typeof toLocalJob === "function" ? toLocalJob(d).jobNo : "");
          ensureIntakeArtwork(no, files, body.job && body.job.customer, body.job && body.job.artworkLink);
        }).catch(() => { /* app shows its own error */ });
      }
    }
    if (body && body.action === "createJob" && body.job && body.job.orderGroup) {
      const g = String(body.job.orderGroup);
      p.then(r => r.clone().json()).then(out => {
        if (!out || !out.ok) return;
        const d = out.data || {};
        setTimeout(() => linkOrderPartner(g, d["Job #"] || d.jobNo || ""), 800);
      }).catch(() => { /* ignore */ });
    }
    if (!body || body.action !== "createJob" || !I.pending || !vinylHost() || Date.now() - I.pending.at > 120000) { if (body && body.action === "createJob") I.pending = null; return p; }
    const pending = I.pending; I.pending = null;
    p.then(r => r.clone().json()).then(out => {
      if (!out || !out.ok) { I.pending = pending; return; } // job failed → keep for the retry
      const d = out.data || {};
      const jobNo = d["Job #"] || d.jobNo || (typeof toLocalJob === "function" ? toLocalJob(d).jobNo : "");
      const orderNo = (body.job && body.job.orderGroup) || d["Order #"] || "";
      saveLines(Object.assign({ jobNo: jobNo, orderNo: orderNo, note: "" }, pending));
    }).catch(() => { /* app shows its own error */ });
    return p;
  };
  async function saveLines(p) {
    const body = Object.assign({}, p.auth, { v: 2, jobNo: p.jobNo, orderNo: p.orderNo, website: p.website, product: p.product, customer: p.customer, items: p.items });
    let res = await api("stickerSaveLines", body);
    if (!res.ok && !res.authFailed) res = await api("stickerSaveLines", body); // one retry for a cold server
    intakeReset();
    ringModal(p, res);
  }
  function ringModal(p, res) {
    const m = document.createElement("div");
    m.className = "modal-overlay stk-modal stk-ring-modal"; m.style.zIndex = "10050";
    const ok = res && res.ok, lines = ok ? res.data.lines : [];
    m.innerHTML = `<div class="modal-card" style="max-width:560px;width:94vw">
      <div class="modal-title">${ok ? "Commission saved" : "Commission NOT saved"}</div>
      ${ok ? `<p class="stk-sub">Job ${esc(p.jobNo)}${p.orderNo ? " · Order " + esc(p.orderNo) : ""}</p>
        ${lines.map(l => `<div class="stk-ring-line">${esc(l.type)} → ${esc(l.credited)}<div class="stk-ring-amt">${money(l.amount)}${l.design ? " · " + esc(l.design) : ""}${l.discount ? " · <span class='stk-pill stk-pill-lapsed'>Discount — awaiting manager approval</span>" : ""}</div>${l.reason ? `<div class="stk-ring-why">${l.flag === "possible" ? "⚠ " : ""}${esc(l.reason)}</div>` : ""}</div>`).join("")}
        <p class="stk-sub">Put the <strong>Hike sales reference</strong> on the job and mark it Paid — commission only counts once paid.</p>`
      : `<p>The job ${esc(p.jobNo)} was created, but the commission details didn't save: <strong>${esc((res && res.error) || "unknown error")}</strong>.</p><p>Tell Wesley or Natasché so they can add it, and note the Job # above.</p>`}
      <div class="stk-row" style="justify-content:flex-end"><button type="button" class="btn-primary" id="stk-ring-ok">Done</button></div></div>`;
    document.body.appendChild(m);
    m.querySelector("#stk-ring-ok").addEventListener("click", () => m.remove());
  }


  // ======================================================================
  // School Labels: in-house product made in the School Labels app.
  // Artwork lives in that app, so the intake fills the artwork fields for
  // staff and the job flows into the Mimaki Queue like other vinyl work.
  // ======================================================================
  const SL_NAME = "School Labels";
  const SL_SOURCE = "School Labels app";
  const SL_URL = "https://isglengarry-ui.github.io/ISG-App/school-labels/";
  try {
    if (typeof SPEC_SCHEMAS !== "undefined" && SPEC_SCHEMAS.inhouse && !SPEC_SCHEMAS.inhouse[SL_NAME]) {
      SPEC_SCHEMAS.inhouse[SL_NAME] = [
        { id: "label_names", label: "Name(s) on the labels", type: "text", placeholder: "e.g. Emma Smith, Liam Smith" },
        { id: "sheets", label: "Number of sheets", type: "number", placeholder: "e.g. 2" },
      ];
    }
  } catch (_e) { /* ignore */ }
  try {
    if (typeof getIntakeAllProducts_ === "function") {
      const origProducts = getIntakeAllProducts_;
      window.getIntakeAllProducts_ = function () {
        const list = origProducts.apply(this, arguments);
        if (!list.some(p => String(p.value).toLowerCase() === "school labels")) {
          const i = list.findIndex(p => p.value === "Vinyl Stickers");
          list.splice(i >= 0 ? i + 1 : 0, 0, { label: SL_NAME, value: SL_NAME });
        }
        return list;
      };
    }
    if (typeof getMimakiMediaGroup_ === "function") {
      const origGroup = getMimakiMediaGroup_;
      window.getMimakiMediaGroup_ = function (job) {
        const p = String((job && (job.product || job.inhouseType)) || "").toLowerCase();
        return p.indexOf("school label") !== -1 ? "matte_vinyl" : origGroup.apply(this, arguments);
      };
    }
    if (typeof isMimakiJob_ === "function") {
      const origMimaki = isMimakiJob_;
      window.isMimakiJob_ = function (job) {
        const p = String((job && (job.product || job.inhouseType)) || "").toLowerCase();
        return p.indexOf("school label") !== -1 || origMimaki.apply(this, arguments);
      };
    }
  } catch (_e) { /* ignore */ }

  const isSchoolLabels = () => intakeVal("ji-job-type") === "In-house Printing" && intakeVal("ji-inhouse-type") === SL_NAME;
  function setField(id, value) {
    const el = document.getElementById(id); if (!el) return;
    if (el.tagName === "SELECT" && !Array.from(el.options).some(o => (o.value || o.text) === value)) {
      const o = document.createElement("option"); o.value = value; o.text = value; el.add(o);
    }
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function applySchoolLabels() {
    const on = isSchoolLabels();
    const src = document.getElementById("ji-artwork-source");
    if (!src) return;
    if (on) {
      if (src.value !== SL_SOURCE) setField("ji-artwork-source", SL_SOURCE);
      if (intakeVal("ji-artwork-link") !== SL_URL) setField("ji-artwork-link", SL_URL);
      if (intakeVal("ji-artwork-approved") !== "true") setField("ji-artwork-approved", "true");
      src.dataset.slAuto = "1";
    } else if (src.dataset.slAuto) {
      delete src.dataset.slAuto;
      if (src.value === SL_SOURCE) setField("ji-artwork-source", "");
      if (intakeVal("ji-artwork-link") === SL_URL) setField("ji-artwork-link", "");
      if (intakeVal("ji-artwork-approved") === "true") setField("ji-artwork-approved", "false");
    }
    let note = document.getElementById("stk-sl-note");
    const sec = document.getElementById("ji-artwork-section");
    if (on && sec && !note) {
      note = document.createElement("div"); note.id = "stk-sl-note"; note.className = "stk-sl-note";
      note.innerHTML = `<strong>🏷️ School labels:</strong> no artwork needed here — the labels are set up in the <a href="${SL_URL}" target="_blank" rel="noopener">School Labels app</a>. Printed on <strong>matt vinyl</strong>. Artwork and approval are filled in for you, so once it's paid the job goes to the <strong>Mimaki Queue</strong>.`;
      sec.insertBefore(note, sec.children[1] || null);
    } else if (!on && note) note.remove();
  }
  function pickSchoolLabels() {
    const wrap = document.getElementById("ji-inhouse-search-wrap");
    const input = wrap && wrap.querySelector(".ji-product-search-input");
    if (input) input.value = SL_NAME;
    const sel = document.getElementById("ji-inhouse-type");
    if (!sel) return;
    if (!Array.from(sel.options).some(o => (o.value || o.text) === SL_NAME)) { const o = document.createElement("option"); o.value = SL_NAME; o.text = SL_NAME; sel.add(o); }
    sel.value = SL_NAME;
    sel.dispatchEvent(new Event("change"));
    setTimeout(applySchoolLabels, 0);
  }
  function mountSchoolButton() {
    const wrap = document.getElementById("ji-inhouse-search-wrap");
    if (!wrap) return;
    const kv = wrap.parentElement;
    const sel = document.getElementById("ji-inhouse-type");
    if (sel && !Array.from(sel.options).some(o => (o.value || o.text) === SL_NAME)) {
      const o = document.createElement("option"); o.value = SL_NAME; o.text = SL_NAME;
      const v = Array.from(sel.options).find(x => x.text === "Vinyl Stickers");
      sel.insertBefore(o, v ? v.nextSibling : null);
    }
    let btn = document.getElementById("stk-sl-btn");
    if (false) {
      btn = document.createElement("button");
      btn.type = "button"; btn.id = "stk-sl-btn"; btn.className = "stk-sl-btn";
      btn.textContent = "🏷️ School Labels";
      btn.title = "Labels made in the School Labels app — no artwork needed";
      btn.addEventListener("click", pickSchoolLabels);
      kv.appendChild(btn);
    }
    if (btn) btn.remove();
    applySchoolLabels();
  }
  document.addEventListener("change", e => {
    if (e.target && (e.target.id === "ji-inhouse-type" || e.target.id === "ji-job-type")) setTimeout(mountSchoolButton, 0);
  }, true);
  setInterval(mountSchoolButton, 700);


  // ======================================================================
  // Step 4: admin Review queue + Commission report (per 22nd–21st cycle)
  // ======================================================================
  const R = { view: "accounts", queue: null, queueErr: "", loadingQ: false, editId: "", rejectId: "",
    month: "", report: null, reportErr: "", loadingR: false, cancelFor: "", person: "" };
  const rand = n => "R" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const firstEnd = () => { const f = String((S.settings && S.settings.firstCycleEnd) || ""); return /^\d{4}-\d{2}-\d{2}$/.test(f) ? f : ""; };
  const nextMonth = ym => { const p = ym.split("-").map(Number); p[1] += 1; if (p[1] > 12) { p[1] = 1; p[0] += 1; } return p[0] + "-" + String(p[1]).padStart(2, "0"); };
  function cycleOf(d) { // "YYYY-MM-DD" → cycle named by the month it ends in
    const endDay = Number((S.settings && S.settings.cycleEndDay) || 21);
    const fe = firstEnd();
    if (fe && d <= fe) return fe.slice(0, 7);
    const p = d.split("-").map(Number);
    let y = p[0], m = p[1];
    if (p[2] > endDay) { m += 1; if (m > 12) { m = 1; y += 1; } }
    let c = y + "-" + String(m).padStart(2, "0");
    if (fe && c <= fe.slice(0, 7)) c = nextMonth(fe.slice(0, 7));
    return c;
  }
  const todayStr = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  function cycleList() {
    const start = cycleOf(String((S.settings && S.settings.schemeStart) || "2026-12-01"));
    const cur = cycleOf(todayStr());
    const out = []; let [y, m] = start.split("-").map(Number);
    for (let i = 0; i < 60; i++) {
      const c = y + "-" + String(m).padStart(2, "0");
      out.push(c); if (c >= cur) break;
      m += 1; if (m > 12) { m = 1; y += 1; }
    }
    return out.reverse();
  }
  function cycleLabel(c) {
    const endDay = Number((S.settings && S.settings.cycleEndDay) || 21);
    const [y, m] = c.split("-").map(Number);
    const mon = i => ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][(i + 12) % 12];
    let start = `${endDay + 1} ${mon(m - 2)}`;
    const fe = firstEnd();
    if (fe && c === fe.slice(0, 7)) { const fp = fe.split("-").map(Number); const sd = String((S.settings && S.settings.schemeStart) || "").split("-").map(Number); const sDay = sd[0] === fp[0] && sd[1] === fp[1] ? sd[2] : 1; return `${sDay} ${mon(fp[1] - 1)} – ${fp[2]} ${mon(fp[1] - 1)} ${fp[0]}`; }
    if (fe && c === nextMonth(fe.slice(0, 7))) { const fp = fe.split("-").map(Number); start = `${fp[2] + 1} ${mon(fp[1] - 1)}`; }
    const ss = String((S.settings && S.settings.schemeStart) || "");
    if (ss && cycleOf(ss) === c) { const sp = ss.split("-").map(Number); start = `${sp[2]} ${mon(sp[1] - 1)}`; }
    return `${start} – ${endDay} ${mon(m - 1)} ${y}`;
  }

  async function loadQueue() {
    R.loadingQ = true; draw();
    const res = await api("stickerReviewQueue", authBody());
    R.loadingQ = false;
    if (res.ok) { R.queue = res.data || []; R.queueErr = ""; } else R.queueErr = res.error || "Could not load the review queue";
    draw();
  }
  async function loadReport() {
    if (!R.month) R.month = cycleOf(todayStr());
    R.loadingR = true; draw();
    const res = await api("stickerReport", Object.assign({ month: R.month }, authBody()));
    R.loadingR = false;
    if (res.ok) { R.report = res.data; R.reportErr = ""; } else { R.report = null; R.reportErr = res.error || "Could not load the report"; }
    draw();
  }

  function adminTabs() {
    const n = R.queue ? R.queue.length : null;
    const b = (id, label) => `<button type="button" class="stk-tab${R.view === id ? " on" : ""}" data-view="${id}">${label}</button>`;
    return `<div class="stk-tabs">${b("accounts", "⚙️ Settings")}${b("review", "Review queue" + (n ? ` <span class="stk-badge">${n}</span>` : ""))}${b("report", "Commission report")}</div>`;
  }

  // ---------------------------------------------------------------- review
  const FLAG_TEXT = { possible: "⚠ Possibly printed before", "no-artwork": "⚠ No artwork was checked", "late-match": "⚠ Artwork added later matches an old job", "customer-before": "ℹ Customer ordered before", "late-checked": "Artwork added later — no match" };
  // Amount warnings per job: lines adding up to more than the job value, or the same amount on more than one line.
  function amountWarn(l) {
    const all = (R.queue || []).filter(x => x.jobNo === l.jobNo);
    if (all.length < 2) return "";
    const sum = all.reduce((t, x) => t + (Number(x.amount) || 0), 0);
    const job = ((typeof state !== "undefined" && state && state.jobs) || []).find(j => j.jobNo === l.jobNo);
    const jv = job ? Number(job.jobValue) || 0 : 0;
    if (jv > 0 && sum > jv + 0.5) return `This job has ${all.length} lines adding up to ${rand(sum)}, but the job value is ${rand(jv)}. Check the amounts before approving.`;
    const same = all.filter(x => Math.abs((Number(x.amount) || 0) - (Number(l.amount) || 0)) < 0.01).length;
    if (same > 1) return `This job has ${same} lines of ${rand(l.amount)} each. Check the total wasn't entered on every line. Use Edit to fix the amount.`;
    return "";
  }
  const needsLook = l => !!l.discount || !!amountWarn(l) || /Check:\s*(possible|no-artwork|late-match)/.test(String(l.notes || ""));
  function checkFlag(l) {
    const m = /Check:\s*([a-z-]+)/.exec(String(l.notes || ""));
    const why = String(l.reviewNote || "").split(" | ").filter(x => x && !/^Discount below/.test(x)).join(" · ");
    return (m && FLAG_TEXT[m[1]] ? `<div class="stk-flag">${FLAG_TEXT[m[1]]}</div>` : "") + (why ? `<div class="stk-sub stk-why">${esc(why)}</div>` : "");
  }
  function artEvidence(l) {
    const art = (l.art || []).filter(a => a.thumb || (a.match && a.match.thumb));
    if (!art.length) return "";
    return `<div class="stk-evidence">${art.map(a => `<div class="stk-ev-pair">
        <figure>${a.thumb ? `<img class="stk-ev-img" src="${esc(a.thumb)}" alt="">` : `<span class="stk-ev-img stk-thumb-none">📄</span>`}<figcaption>This job</figcaption></figure>
        ${a.match ? `<span class="stk-ev-vs">${a.match.exact ? "= same file" : "≈ " + Math.max(0, 100 - Math.round(Number(a.match.dist) * 100 / 64)) + "% alike"}</span>
        <figure>${a.match.thumb ? `<img class="stk-ev-img" src="${esc(a.match.thumb)}" alt="">` : `<span class="stk-ev-img stk-thumb-none">📄</span>`}<figcaption><a href="#" class="stk-job" data-job="${esc(a.match.jobNo)}">${esc(a.match.jobNo)}</a> · ${esc(a.match.customer || "")}<br>${esc(a.match.date || "")}</figcaption></figure>` : `<span class="stk-ev-vs">no earlier match</span>`}
      </div>`).join("")}</div>`;
  }
  function reviewCard() {
    if (R.loadingQ && !R.queue) return `<section class="panel stk-card"><p class="stk-sub">Loading review queue…</p></section>`;
    if (R.queueErr) return `<section class="panel stk-card"><div class="stk-msg stk-msg-error">${esc(R.queueErr)}</div></section>`;
    const q = (R.queue || []).slice().sort((a, b) => (b.discount - a.discount) || String(a.captured).localeCompare(String(b.captured)));
    let h = `<section class="panel stk-card"><div class="stk-head-row"><div><h4>Review queue</h4>
      <div class="stk-sub">Every Mimaki sale credited to a staff member waits here for an admin. Lines marked ⚠ need a closer look — compare the artwork pictures side by side; use <strong>Edit</strong> to switch New ↔ Reorder. Approved lines count towards commission once the job is <strong>Paid</strong> with a Hike sales reference. Shop sales are approved automatically.</div></div>
      <button type="button" class="stk-btn-light" id="stk-q-refresh">↻ Refresh</button></div>`;
    if (!q.length) return h + `<div class="stk-empty-box">✅ Nothing waiting — all commission sales have been reviewed.</div></section>`;
    const dc = q.filter(l => l.discount).length;
    h += `<div class="stk-count">${q.length} line${q.length === 1 ? "" : "s"} waiting${dc ? ` · <strong style="color:#9f3f08">${dc} with a discount</strong> (need Wesley or Natasché's OK)` : ""}</div>
      <div class="stk-table-wrap"><table class="stk-table"><thead><tr><th>Captured</th><th>Job</th><th>Customer · design</th><th>Type</th><th>Credited to</th><th>Amount</th><th>Paid?</th><th></th></tr></thead><tbody>`;
    q.forEach(l => {
      const editing = R.editId === l.id, rejecting = R.rejectId === l.id;
      h += `<tr class="${l.discount ? "stk-disc-row" : ""}">
        <td class="stk-nowrap">${esc(String(l.captured).slice(0, 10))}<div class="stk-sub">by ${esc(l.capturedBy || "?")}</div></td>
        <td class="stk-nowrap"><a href="#" class="stk-job" data-job="${esc(l.jobNo)}">${esc(l.jobNo)}</a>${l.orderNo && l.orderNo !== l.jobNo ? `<div class="stk-sub">Order ${esc(l.orderNo)}</div>` : ""}</td>
        <td class="stk-wrap"><strong>${esc(l.customer)}</strong><div class="stk-sub">${esc(lineProduct(l))} · ${esc(l.design)}</div>${artEvidence(l)}</td>
        <td><span class="stk-pill ${l.type === "New" ? "stk-pill-new" : "stk-pill-re"}">${esc(l.type)}</span>${checkFlag(l)}</td>
        <td class="stk-strong">${esc(l.credited)}</td>
        <td class="stk-nowrap">${rand(l.amount)}${amountWarn(l) ? `<div class="stk-flag" style="white-space:normal;max-width:220px">⚠ ${esc(amountWarn(l))}</div>` : ""}${l.discount ? `<div class="stk-disc">Discounted from ${rand(l.listPrice)} (−${rand(l.listPrice - l.amount)})</div>` : ""}${l.reprint ? `<div class="stk-sub">Reprint −${rand(l.reprint)}</div>` : ""}</td>
        <td>${l.paid ? `<span class="stk-pill stk-pill-active">Paid</span><div class="stk-sub">${esc(l.salesRef || "")}</div>` : `<span class="stk-pill stk-pill-lapsed">Not yet</span><div class="stk-sub">${esc(l.jobStatus || "")}</div>`}</td>
        <td class="stk-nowrap">${editing || rejecting ? "" : `<button type="button" class="btn-primary stk-q-ok" data-id="${esc(l.id)}">Approve</button>
          <button type="button" class="stk-btn-light stk-q-edit" data-id="${esc(l.id)}">Edit</button>
          <button type="button" class="stk-btn-light stk-l-reprint" data-id="${esc(l.id)}" title="A reprint was needed: no commission on this sale">Reprint</button>
          <button type="button" class="stk-btn-light stk-q-rej" data-id="${esc(l.id)}">Reject</button>`}</td></tr>`;
      if (editing) h += `<tr class="stk-sub-row"><td colspan="8"><div class="stk-inline">
          <label>Type<select id="stk-qe-type"><option${l.type === "New" ? " selected" : ""}>New</option><option${l.type === "Reorder" ? " selected" : ""}>Reorder</option></select></label>
          <label>Credited to<select id="stk-qe-cred">${ownerOptions().map(o => `<option${o === l.credited ? " selected" : ""}>${esc(o)}</option>`).join("")}</select></label>
          <label>Amount (incl VAT)<input id="stk-qe-amt" type="number" step="0.01" min="0" value="${esc(l.amount)}"></label>
          <label style="flex:1;min-width:200px">Note (optional)<input id="stk-qe-note" placeholder="Why it was changed"></label>
          <div class="stk-inline-btns"><button type="button" class="btn-primary stk-qe-save" data-id="${esc(l.id)}">Save &amp; approve</button><button type="button" class="stk-btn-light stk-q-cancel">Cancel</button></div></div></td></tr>`;
      if (rejecting) h += `<tr class="stk-sub-row"><td colspan="8"><div class="stk-inline">
          <label style="flex:1;min-width:260px">Reason for rejecting (the staff member will see this)<input id="stk-qr-note" placeholder="e.g. Not a sticker sale / discount not approved / misuse"></label>
          <div class="stk-inline-btns"><button type="button" class="stk-btn-danger stk-qr-go" data-id="${esc(l.id)}">Reject line</button><button type="button" class="stk-btn-light stk-q-cancel">Cancel</button></div></div></td></tr>`;
    });
    h += `</tbody></table></div>`;
    const easy = q.filter(l => !needsLook(l)).length;
    if (q.length > 1 && easy) h += `<div class="stk-row" style="justify-content:flex-end"><button type="button" class="stk-btn-light" id="stk-q-okall">Approve all ${easy} without a discount or ⚠ warning</button></div>`;
    return h + `</section>`;
  }

  // ---------------------------------------------------------------- report
  function reportCard() {
    const cycles = cycleList();
    if (!R.month) R.month = cycles[0];
    const rep = R.report;
    let h = `<section class="panel stk-card"><div class="stk-head-row"><div><h4>Commission report</h4>
      <div class="stk-sub">Counts approved lines on jobs that are <strong>Paid</strong>, in the cycle of the paid date. New sales are tiered on the person's whole New total (ex VAT); reorders earn a flat ${esc((S.settings && S.settings.rateReorder) || 5)}%.</div></div>
      <div class="stk-row"><select id="stk-r-month">${cycles.map(c => `<option value="${c}"${c === R.month ? " selected" : ""}>${esc(cycleLabel(c))}${c === cycleOf(todayStr()) ? " (current)" : ""}</option>`).join("")}</select>
      <button type="button" class="stk-btn-light" id="stk-r-refresh">↻</button></div></div>`;
    if (R.loadingR && !rep) return h + `<p class="stk-sub">Working it out…</p></section>`;
    if (R.reportErr) return h + `<div class="stk-msg stk-msg-error">${esc(R.reportErr)}</div></section>`;
    if (!rep) return h + `</section>`;
    const closed = rep.closed;
    const ended = todayStr() > rep.range.end;
    h += `<div class="stk-cycle-bar"><div><strong>${esc(rep.range.start)} → ${esc(rep.range.end)}</strong>
        ${closed ? `<span class="stk-pill stk-pill-admin">Closed</span> <span class="stk-sub">by ${esc(closed.by)} ${esc(String(closed.at).slice(0, 16))} — figures are locked</span>`
                 : ended ? `<span class="stk-pill stk-pill-lapsed">Ended — ready to close</span>` : `<span class="stk-pill stk-pill-active">In progress</span> <span class="stk-sub">figures change as jobs are paid and approved</span>`}</div>
      <div class="stk-total">Total commission <strong>${rand(rep.totalCommission)}</strong></div></div>`;
    if (rep.awaiting && rep.awaiting.length) h += `<div class="stk-msg stk-msg-warn">⚠️ ${rep.awaiting.length} paid line${rep.awaiting.length === 1 ? "" : "s"} in this cycle still need reviewing — they aren't counted yet. <button type="button" class="stk-btn-link" data-view="review">Open the review queue</button></div>`;
    const who = R.person;
    h += `<div class="stk-pay-cards">
      <button type="button" class="stk-pay${!who ? " on" : ""}" data-person=""><div class="stk-pay-name">Everyone</div><div class="stk-pay-amt">${rand(rep.totalCommission)}</div><div class="stk-sub">payable this cycle</div></button>
      ${rep.people.map(p => `<button type="button" class="stk-pay${who === p.name ? " on" : ""}${p.cancelled ? " cancelled" : ""}" data-person="${esc(p.name)}">
        <div class="stk-pay-name">${esc(p.name)}</div><div class="stk-pay-amt">${rand(p.totalCommission)}</div>
        <div class="stk-sub">${p.cancelled ? "cancelled" : `New ${rand(p.newCommission)} · Reorders ${rand(p.reorderCommission)}`}${p.awaitingReview ? `<br><span style="color:#9f3f08">${p.awaitingReview} awaiting review</span>` : ""}</div></button>`).join("")}
    </div>`;
    h += `<div class="stk-table-wrap"><table class="stk-table stk-rep"><thead><tr><th>Person</th><th>New sales<br><span class="stk-sub">incl VAT</span></th><th>New ex VAT</th><th>Tier</th><th>New commission</th><th>Reorders ex VAT</th><th>Reorder commission</th><th>Total</th><th></th></tr></thead><tbody>`;
    rep.people.filter(p => !who || p.name === who).forEach(p => {
      const next = p.nextTierRate ? `<div class="stk-sub">${rand(p.toNextTier)} more for ${p.nextTierRate}%</div>` : "";
      h += `<tr class="${p.cancelled ? "stk-cancel-row" : ""}"><td class="stk-strong">${esc(p.name)}${p.awaitingReview ? `<div class="stk-sub" style="color:#9f3f08">${p.awaitingReview} awaiting review</div>` : ""}${p.cancelled ? `<div class="stk-sub" style="color:#9e1f1f">Cancelled: ${esc(p.cancelNote)}</div>` : ""}</td>
        <td>${rand(p.newIncl)}</td><td>${rand(p.newEx)}</td>
        <td class="stk-nowrap">Tier ${p.tier} · ${p.tierRate}%${next}</td>
        <td>${rand(p.newCommission)}</td><td>${rand(p.reorderEx)}</td><td>${rand(p.reorderCommission)}</td>
        <td class="stk-strong">${p.cancelled ? `<s>${rand(p.calculatedCommission)}</s> R0.00` : rand(p.totalCommission)}</td>
        <td class="stk-nowrap">${closed ? "" : p.cancelled ? `<button type="button" class="stk-btn-light stk-r-uncancel" data-p="${esc(p.name)}">Restore</button>` : `<button type="button" class="stk-btn-light stk-r-cancel" data-p="${esc(p.name)}" title="Misuse cancels this person's commission for the cycle">Cancel…</button>`}</td></tr>`;
      if (R.cancelFor === p.name) h += `<tr class="stk-sub-row"><td colspan="9"><div class="stk-inline"><label style="flex:1;min-width:260px">Reason (misuse cancels ${esc(p.name)}'s commission for this cycle)<input id="stk-rc-note" placeholder="What happened"></label>
        <div class="stk-inline-btns"><button type="button" class="stk-btn-danger" id="stk-rc-go">Cancel commission</button><button type="button" class="stk-btn-light" id="stk-rc-x">Keep</button></div></div></td></tr>`;
    });
    if (!who) h += `<tr class="stk-shop-row"><td>Shop <span class="stk-sub">(no commission)</span></td><td>${rand(rep.shop.newIncl)}</td><td colspan="3"></td><td colspan="4" class="stk-sub">Reorders incl VAT ${rand(rep.shop.reorderIncl)}</td></tr>`;
    h += `</tbody></table></div>`;
    // counted lines
    const lines = (rep.lines || []).filter(l => !who || l.credited === who);
    h += `<details class="stk-lines"${who ? " open" : ""}><summary>${who ? esc(who) + "'s sales counted" : "Lines counted"} (${lines.length})</summary>${lines.length ? linesTable(lines, false, "counted") : `<p class="stk-sub">None yet.</p>`}</details>`;
    const rej = (rep.rejected || []).filter(l => !who || l.credited === who);
    const unp = (rep.unpaid || []).filter(l => !who || l.credited === who);
    if (unp.length) h += `<details class="stk-lines"${who ? " open" : ""}><summary>Waiting for payment (${unp.length})</summary><p class="stk-sub">Not counted yet. These count once the job is marked Paid with a Hike sales reference.</p>${linesTable(unp.map(l => Object.assign({}, l, { date: l.approval === "Approved" ? "Approved" : "Not reviewed" })), false, "")}</details>`;
    if (rej.length) h += `<details class="stk-lines"><summary>Rejected (${rej.length})</summary>${linesTable(rej, true, "rejected")}</details>`;
    h += `<div class="stk-row" style="justify-content:space-between;margin-top:12px">
      <button type="button" class="stk-btn-light" id="stk-r-csv">⬇ Export for payroll (CSV)</button>
      ${closed ? `<button type="button" class="stk-btn-light" id="stk-r-reopen">Reopen cycle</button>`
               : ended ? `<button type="button" class="btn-primary" id="stk-r-close">Close cycle &amp; lock figures</button>` : `<span class="stk-sub">You can close this cycle after ${esc(rep.range.end)}.</span>`}</div>`;
    if (!closed && ended && rep.awaiting && rep.awaiting.length) h += `<div class="stk-msg stk-msg-warn" style="margin-top:8px">${rep.awaiting.length} sale${rep.awaiting.length === 1 ? " paid in this cycle still needs" : "s paid in this cycle still need"} approving or rejecting before it can be closed: ${rep.awaiting.map(l => esc(l.jobNo) + " (" + esc(l.credited) + ")").join(", ")}. <button type="button" class="stk-btn-light" id="stk-r-goreview">Review them now</button></div>`;
    if (R.closeMsg) h += `<div class="stk-msg stk-msg-${R.closeMsg.t}" style="margin-top:8px">${esc(R.closeMsg.m)}</div>`;
    return h + `</section>`;
  }
  function lineActions(l, kind) {
    if (kind === "counted") return `<td class="stk-nowrap"><button type="button" class="stk-btn-light stk-l-reprint" data-id="${esc(l.id)}" title="A reprint was needed: no commission on this sale">Reprint</button> <button type="button" class="stk-btn-light stk-l-unapprove" data-id="${esc(l.id)}" title="Send back to the Review queue">Unapprove</button></td>`;
    if (kind === "rejected") return `<td class="stk-nowrap"><button type="button" class="stk-btn-light stk-l-unapprove" data-id="${esc(l.id)}" title="Send back to the Review queue">Back to review</button></td>`;
    return "";
  }
  function linesTable(lines, showNote, kind) {
    return `<div class="stk-table-wrap"><table class="stk-table stk-mini"><thead><tr><th>Paid</th><th>Job</th><th>Hike ref</th><th>Customer · design</th><th>Type</th><th>Credited</th><th>Amount</th>${showNote ? "<th>Reason</th>" : ""}${kind ? "<th></th>" : ""}</tr></thead><tbody>${lines.map(l => `<tr>
      <td class="stk-nowrap">${esc(l.date)}${l.dateEstimated ? "*" : ""}</td><td><a href="#" class="stk-job" data-job="${esc(l.jobNo)}">${esc(l.jobNo)}</a></td><td>${esc(l.salesRef || "")}</td>
      <td class="stk-wrap">${esc(l.customer)}<div class="stk-sub">${esc(lineProduct(l))} · ${esc(l.design)}</div></td><td>${esc(l.type)}</td><td>${esc(l.credited)}</td>
      <td class="stk-nowrap">${rand(l.amount)}${l.reprint ? `<div class="stk-sub">−${rand(l.reprint)} reprint</div>` : ""}</td>${showNote ? `<td class="stk-wrap">${esc(l.reviewNote)}</td>` : ""}${kind ? lineActions(l, kind) : ""}</tr>`).join("")}</tbody></table></div>`;
  }

  async function review(id, decision, extra) {
    const res = await api("stickerReviewLine", Object.assign({ lineId: id, decision: decision, reviewer: me() || "Admin" }, extra || {}, authBody()));
    if (!res.ok) { setMsg(res.error, "error"); return false; }
    return true;
  }
  function bindAdmin4() {
    root.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click", e => {
      e.preventDefault(); R.view = b.dataset.view; S.msg = "";
      if (R.view === "review") loadQueue(); else if (R.view === "report") { loadReport(); if (!R.queue) loadQueue(); } else draw();
    }));
    root.querySelectorAll(".stk-job").forEach(a => a.addEventListener("click", e => {
      e.preventDefault(); state.selectedJobNo = a.dataset.job; state.tab = "job_detail"; render();
    }));
    on("#stk-q-refresh", "click", loadQueue);
    root.querySelectorAll(".stk-q-ok").forEach(b => b.addEventListener("click", () => run(async () => {
      if (await review(b.dataset.id, "Approved")) { setMsg("Approved.", "ok"); R.queue = R.queue.filter(l => l.id !== b.dataset.id); }
    })));
    root.querySelectorAll(".stk-l-reprint").forEach(b => b.addEventListener("click", () => run(async () => {
      if (!window.confirm("Mark this sale as a reprint? No commission will be paid on it.")) return;
      if (await review(b.dataset.id, "Rejected", { note: "Reprint needed - no commission" })) {
        setMsg("Marked as a reprint. No commission on that sale.", "ok");
        if (R.queue) R.queue = R.queue.filter(l => l.id !== b.dataset.id);
        if (R.view === "report") await loadReport();
      }
    })));
    root.querySelectorAll(".stk-l-unapprove").forEach(b => b.addEventListener("click", () => run(async () => {
      const rep = R.report || {}, all = [].concat(rep.lines || [], rep.rejected || [], rep.awaiting || []);
      const ln = all.find(x => x.id === b.dataset.id);
      const keep = String((ln && ln.reviewNote) || "").split(" | ").filter(x => x && !/^Reprint needed|^Changed:/.test(x)).join(" | ");
      if (await review(b.dataset.id, "Pending", { note: keep })) {
        setMsg("Sent back to the Review queue.", "ok");
        R.queue = null;
        await loadReport();
      }
    })));
    root.querySelectorAll(".stk-q-edit").forEach(b => b.addEventListener("click", () => { R.editId = b.dataset.id; R.rejectId = ""; draw(); }));
    root.querySelectorAll(".stk-q-rej").forEach(b => b.addEventListener("click", () => { R.rejectId = b.dataset.id; R.editId = ""; draw(); const el = root.querySelector("#stk-qr-note"); if (el) el.focus(); }));
    root.querySelectorAll(".stk-q-cancel").forEach(b => b.addEventListener("click", () => { R.editId = ""; R.rejectId = ""; draw(); }));
    root.querySelectorAll(".stk-qe-save").forEach(b => b.addEventListener("click", () => run(async () => {
      const updates = { type: val("#stk-qe-type"), credited: val("#stk-qe-cred"), amount: val("#stk-qe-amt") };
      if (await review(b.dataset.id, "Approved", { updates: updates, note: val("#stk-qe-note") })) { setMsg("Saved and approved.", "ok"); R.editId = ""; R.queue = R.queue.filter(l => l.id !== b.dataset.id); }
    })));
    root.querySelectorAll(".stk-qr-go").forEach(b => b.addEventListener("click", () => run(async () => {
      const note = val("#stk-qr-note");
      if (!note) { setMsg("Give a reason for rejecting.", "error"); return; }
      if (await review(b.dataset.id, "Rejected", { note: note })) { setMsg("Rejected.", "ok"); R.rejectId = ""; R.queue = R.queue.filter(l => l.id !== b.dataset.id); }
    })));
    on("#stk-q-okall", "click", () => run(async () => {
      const ids = R.queue.filter(l => !needsLook(l)).map(l => l.id);
      let n = 0;
      for (const id of ids) { if (await review(id, "Approved")) { n++; R.queue = R.queue.filter(l => l.id !== id); } else break; }
      if (n) setMsg(`Approved ${n} line${n === 1 ? "" : "s"}.`, "ok");
    }));
    // report
    on("#stk-r-month", "change", e => { R.closeMsg = null; R.month = e.target.value; R.report = null; R.cancelFor = ""; loadReport(); });
    on("#stk-r-refresh", "click", loadReport);
    root.querySelectorAll(".stk-pay").forEach(b => b.addEventListener("click", () => { R.person = b.dataset.person; R.cancelFor = ""; draw(); }));
    root.querySelectorAll(".stk-r-cancel").forEach(b => b.addEventListener("click", () => { R.cancelFor = b.dataset.p; draw(); }));
    on("#stk-rc-x", "click", () => { R.cancelFor = ""; draw(); });
    on("#stk-rc-go", "click", () => run(async () => {
      const note = val("#stk-rc-note");
      if (!note) { setMsg("Give a reason for cancelling.", "error"); return; }
      const res = await api("stickerSetPersonCycle", Object.assign({ month: R.month, person: R.cancelFor, cancelled: true, note: note }, authBody()));
      if (!res.ok) { setMsg(res.error, "error"); return; }
      setMsg(`${R.cancelFor}'s commission is cancelled for this cycle.`, "ok"); R.cancelFor = ""; await loadReport();
    }));
    root.querySelectorAll(".stk-r-uncancel").forEach(b => b.addEventListener("click", () => run(async () => {
      const res = await api("stickerSetPersonCycle", Object.assign({ month: R.month, person: b.dataset.p, cancelled: false, note: "" }, authBody()));
      if (!res.ok) { setMsg(res.error, "error"); return; }
      setMsg(`${b.dataset.p}'s commission is restored.`, "ok"); await loadReport();
    })));
    on("#stk-r-goreview", "click", () => { R.view = "review"; R.closeMsg = null; loadQueue(); });
    on("#stk-r-close", "click", () => run(async () => {
      R.closeMsg = { t: "info", m: "Closing…" }; draw();
      const res = await api("stickerCloseCycle", Object.assign({ month: R.month }, authBody()));
      if (!res.ok) { R.closeMsg = { t: "error", m: res.error || "Could not close the cycle." }; return; }
      R.closeMsg = { t: "ok", m: `Cycle closed and locked. Total commission ${rand(res.data.totalCommission)}.` }; await loadReport();
    }));
    on("#stk-r-reopen", "click", () => run(async () => {
      const res = await api("stickerCloseCycle", Object.assign({ month: R.month, reopen: true }, authBody()));
      if (!res.ok) { setMsg(res.error, "error"); return; }
      setMsg("Cycle reopened — figures are live again.", "ok"); await loadReport();
    }));
    on("#stk-r-csv", "click", () => {
      const rep = R.report; if (!rep) return;
      const rows = [["Mimaki commission", cycleLabel(R.month), rep.range.start + " to " + rep.range.end, rep.closed ? "Closed" : "Not closed"], [],
        ["Person", "New sales incl VAT", "New ex VAT", "Tier", "Tier rate %", "New commission", "Reorders ex VAT", "Reorder commission", "Total commission", "Cancelled"]];
      rep.people.forEach(p => rows.push([p.name, p.newIncl, p.newEx, p.tier, p.tierRate, p.newCommission, p.reorderEx, p.reorderCommission, p.totalCommission, p.cancelled ? "Yes: " + p.cancelNote : ""]));
      rows.push(["TOTAL", "", "", "", "", "", "", "", rep.totalCommission, ""], [], ["Lines counted"], ["Paid date", "Job #", "Hike ref", "Customer", "Product", "Design", "Type", "Credited", "Amount incl VAT", "Reprint deduction"]);
      (rep.lines || []).forEach(l => rows.push([l.date, l.jobNo, l.salesRef, l.customer, lineProduct(l), l.design, l.type, l.credited, l.amount, l.reprint || ""]));
      downloadCsv(`sticker-commission-${R.month}.csv`, rows);
    });
  }


  // ======================================================================
  // Step 5: staff "My commission" — their own approved figures per cycle
  // ======================================================================
  const M = { month: "", data: null, err: "", loading: false, forWho: "" };
  async function loadMine() {
    if (!M.month) M.month = cycleOf(todayStr());
    M.loading = true; M.forWho = me(); draw();
    const res = await api("stickerMyMonth", Object.assign({ month: M.month }, authBody()));
    M.loading = false;
    if (res.ok) { M.data = res.data; M.err = ""; } else { M.data = null; M.err = res.error || "Could not load your commission"; }
    draw();
  }
  function staffTabs() {
    const b = (id, label) => `<button type="button" class="stk-tab${R.view === id ? " on" : ""}" data-sview="${id}">${label}</button>`;
    return `<div class="stk-tabs">${b("mine", "💰 My commission")}</div>`;
  }
  function myCard() {
    const cycles = cycleList();
    if (!M.month) M.month = cycles[0];
    const d = M.data;
    let h = `<section class="panel stk-card"><div class="stk-head-row"><div><h4>My commission</h4>
      <div class="stk-sub">${esc(me())} · cycles run from the ${Number((S.settings && S.settings.cycleEndDay) || 21) + 1}nd to the ${Number((S.settings && S.settings.cycleEndDay) || 21)}st and are paid with that month's salary</div></div>
      <div class="stk-row"><select id="stk-m-month">${cycles.map(c => `<option value="${c}"${c === M.month ? " selected" : ""}>${esc(cycleLabel(c))}${c === cycleOf(todayStr()) ? " (current)" : ""}</option>`).join("")}</select>
      <button type="button" class="stk-btn-light" id="stk-m-refresh">↻</button></div></div>`;
    if (M.loading && !d) return h + `<p class="stk-sub">Loading…</p></section>`;
    if (M.err) return h + `<div class="stk-msg stk-msg-error">${esc(M.err)}</div></section>`;
    if (!d) return h + `</section>`;
    if (!d.inScheme) return h + `<div class="stk-msg stk-msg-info">You're not part of the sticker commission scheme, so sticker sales you ring up go to <strong>Shop</strong>.</div></section>`;
    const p = d.summary || {}, t = d.tiers || {};
    const cancelled = !!p.cancelled;
    // progress towards next tier (New sales ex VAT)
    const nextAt = p.tier === 1 ? t.tier2From : p.tier === 2 ? t.tier3From : null;
    const pct = nextAt ? Math.max(3, Math.min(100, Math.round(100 * (p.newEx || 0) / nextAt))) : 100;
    h += `<div class="stk-my-hero${cancelled ? " cancelled" : ""}">
        <div><div class="stk-my-label">${d.closed ? "Final approved commission" : "Approved commission so far"}</div>
          <div class="stk-my-amt">${rand(p.totalCommission)}</div>
          <div class="stk-sub">${esc(d.range.start)} → ${esc(d.range.end)} · ${d.closed ? "cycle closed — this is the amount going to payroll" : "keeps growing as your sales are paid and approved"}</div></div>
        <div class="stk-my-split"><div><span>New sales</span><strong>${rand(p.newCommission)}</strong></div><div><span>Reorders</span><strong>${rand(p.reorderCommission)}</strong></div></div>
      </div>`;
    if (cancelled) h += `<div class="stk-msg stk-msg-error">Your commission for this cycle was cancelled: ${esc(p.cancelNote || "")}. Speak to Wesley or Natasché if you have questions.</div>`;
    h += `<div class="stk-my-tier"><div class="stk-row" style="justify-content:space-between;margin:0"><strong>Tier ${p.tier || 1} · ${p.tierRate || t.rateTier1}% on New sales</strong>
        <span class="stk-sub">New sales this cycle ${rand(p.newEx)} ex VAT</span></div>
      <div class="stk-bar"><div style="width:${pct}%"></div></div>
      <div class="stk-sub">${nextAt ? `Sell <strong>${rand(p.toNextTier)}</strong> more (ex VAT) in New stickers to reach <strong>${p.nextTierRate}%</strong> on <em>all</em> your New sales this cycle.` : `🎉 You're on the top tier — ${t.rateTier3}% on all your New sales this cycle.`}
        Reorders earn ${t.rateReorder}%.</div>
      <div class="stk-tierkey"><span${p.tier === 1 ? ' class="on"' : ""}>Up to ${rand(t.tier2From - 1)}: ${t.rateTier1}%</span><span${p.tier === 2 ? ' class="on"' : ""}>${rand(t.tier2From)} – ${rand(t.tier3From - 1)}: ${t.rateTier2}%</span><span${p.tier === 3 ? ' class="on"' : ""}>${rand(t.tier3From)}+: ${t.rateTier3}%</span></div></div>`;
    const lines = d.lines || [], aw = d.awaiting || [], rj = d.rejected || [], up = d.unpaid || [];
    h += `<h4 style="margin:14px 0 4px">Approved sales (${lines.length})</h4>` + (lines.length ? myLines(lines) : `<p class="stk-sub">No approved sales in this cycle yet.</p>`);
    if (aw.length) h += `<h4 style="margin:14px 0 4px">Waiting for approval (${aw.length})</h4><p class="stk-sub">Paid, but a manager still needs to approve them before they count.</p>` + myLines(aw);
    if (up.length) h += `<h4 style="margin:14px 0 4px">Waiting for payment (${up.length})</h4><p class="stk-sub">These count once the job is marked Paid with a Hike sales reference.</p>` + myLines(up.map(l => Object.assign({}, l, { date: "Not paid" })));
    if (rj.length) h += `<h4 style="margin:14px 0 4px">Not approved (${rj.length})</h4>` + myLines(rj, true);
    h += `<div class="stk-my-note">ℹ️ <strong>Please note:</strong> amounts shown are <strong>before tax</strong>. Commission is added to your salary for this cycle and is subject to PAYE and any other statutory deductions, so the amount you receive will be less. Figures can still change until the cycle is closed (for example if a sale is refunded, has to be reprinted, or a discount isn't approved). A sale that has to be reprinted earns no commission. Only paid, approved Mimaki sales count: vinyl stickers, Correx boards, car magnets and school labels (not canvas prints).</div>`;
    return h + `</section>`;
  }
  function myLines(lines, showNote) {
    return `<div class="stk-table-wrap"><table class="stk-table stk-mini"><thead><tr><th>Paid</th><th>Job</th><th>Customer · design</th><th>Type</th><th>Amount</th>${showNote ? "<th>Reason</th>" : ""}</tr></thead><tbody>${lines.map(l => `<tr>
      <td class="stk-nowrap">${esc(l.date)}</td><td>${esc(l.jobNo)}</td><td class="stk-wrap">${esc(l.customer)}<div class="stk-sub">${esc(lineProduct(l))} · ${esc(l.design)}</div></td>
      <td>${esc(l.type)}</td><td class="stk-nowrap">${rand(l.amount)}${l.reprint ? `<div class="stk-sub">−${rand(l.reprint)} reprint</div>` : ""}</td>${showNote ? `<td class="stk-wrap">${esc(l.reviewNote)}</td>` : ""}</tr>`).join("")}</tbody></table></div>`;
  }
  function bindStaff5() {
    root.querySelectorAll("[data-sview]").forEach(b => b.addEventListener("click", () => {
      R.view = b.dataset.sview; S.msg = "";
      if (R.view === "mine") loadMine(); else draw();
    }));
    on("#stk-m-month", "change", e => { M.month = e.target.value; M.data = null; loadMine(); });
    on("#stk-m-refresh", "click", loadMine);
  }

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
  .stk-intake{border:2px solid #f0b429;background:#fffaf0;border-radius:12px;padding:12px 14px;margin:12px 0}
  .stk-intake h4{margin:0 0 8px}
  .stk-intake .stk-sub,.stk-ring-modal .stk-sub{font-size:12px;color:var(--muted);font-weight:400}
  .stk-intake .stk-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0}
  .stk-intake .stk-check{display:flex;gap:8px;align-items:center;font-size:13px;margin-bottom:8px}
  .stk-intake .stk-i-acc{display:flex;justify-content:space-between;gap:10px;background:#fff;border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin:6px 0;font-size:13px}
  .stk-intake .stk-i-sug{display:flex;flex-direction:column;gap:4px;margin:6px 0}
  .stk-intake .stk-i-search{background:#fff;border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:6px 0}
  .stk-intake .stk-i-search-row{display:flex;gap:8px;margin-bottom:6px}
  .stk-intake .stk-i-search-row input{flex:1;min-width:0;font-size:15px;padding:9px 12px}
  .stk-intake .stk-i-go{white-space:nowrap;padding:9px 18px}
  .stk-intake .stk-i-hint{font-size:13px;color:var(--muted);padding:6px 2px}
  .stk-intake .stk-i-found{font-size:13px;font-weight:650;color:#12633e;margin:8px 0 6px}
  .stk-intake .stk-i-results{display:flex;flex-direction:column;gap:6px}
  .stk-intake .stk-i-res{display:flex;justify-content:space-between;align-items:center;gap:12px;background:#fff;border:1px solid var(--line);border-radius:10px;padding:9px 12px}
  .stk-intake .stk-i-res:hover{border-color:var(--primary)}
  .stk-intake .stk-i-res-name{font-weight:700;font-size:14px}
  .stk-intake .stk-i-res-meta{font-size:12px;margin-top:3px}
  .stk-intake .stk-i-none{background:#fff3de;border:1px solid #f0c27a;border-radius:10px;padding:10px 12px;margin:8px 0;font-size:13px}
  .stk-intake .stk-i-none-title{font-weight:700;color:#9f3f08;margin-bottom:4px}
  .stk-intake .stk-btn-light{background:var(--surface);border:1px solid var(--line);color:var(--text)}
  .stk-intake .stk-btn-link{background:none;border:0;padding:0;color:var(--primary);font-weight:650;cursor:pointer}
  .stk-intake .stk-table{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0}
  .stk-intake .stk-table th{text-align:left;font-size:12px;color:var(--muted);border-bottom:1px solid var(--line);padding:4px 6px}
  .stk-intake .stk-table td{border-bottom:1px solid var(--line-soft);padding:5px 6px;vertical-align:top}
  .stk-intake .stk-table input[type=number]{width:110px}
  .stk-intake .stk-i-xname,.stk-intake .stk-i-xart{display:block;width:100%;margin-bottom:4px}
  .stk-intake .stk-msg,.stk-ring-modal .stk-msg{margin-top:8px;padding:8px 12px;border-radius:8px;font-size:13px}
  .stk-intake .stk-msg-info{background:var(--primary-soft);color:#1e4f9c}.stk-intake .stk-msg-error{background:#fee6e6;color:#9e1f1f}
  .stk-intake .stk-pill,.stk-ring-modal .stk-pill{display:inline-block;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:600}
  .stk-intake .stk-pill-active{background:#dbf6e7;color:#12633e}.stk-pill-lapsed{background:#fff3de;color:#9f3f08}
  .stk-ring{background:#0f1e38;color:#fff;border-radius:10px;padding:10px 14px;margin-top:10px}
  .stk-ring .stk-sub{color:#c9d3e6}
  .stk-ring-title{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#f0b429;font-weight:700}
  .stk-ring-line{font-size:18px;font-weight:800;margin:4px 0}
  .stk-ring-amt{font-size:13px;font-weight:500;opacity:.9}
  .stk-ring-modal .stk-ring-line.big{font-size:20px;background:#0f1e38;color:#fff;border-radius:10px;padding:10px 14px;margin:8px 0}
  .stk-ring-modal .stk-steps{font-size:14px;padding-left:20px}
  .stk-ring-modal .stk-row{display:flex;gap:8px;margin-top:10px}
  .stk-sl-btn{margin-top:8px;padding:8px 14px;border-radius:999px;border:2px solid #f0b429;background:#fffaf0;color:#7a4b00;font-weight:700;cursor:pointer}
  .stk-sl-btn:hover{background:#fff1d1}.stk-sl-btn.on{background:#f0b429;color:#1b1b1b}
  .stk-sl-note{background:#fff8e6;border:1px solid #f0c27a;border-radius:10px;padding:10px 12px;margin:8px 0;font-size:13px}
  .stk-root .stk-tabs{display:flex;gap:6px;margin:0 0 10px;flex-wrap:wrap}
  .stk-root .stk-tab{background:var(--surface);border:1px solid var(--line);border-radius:999px;padding:8px 16px;font-weight:650;cursor:pointer;color:var(--text)}
  .stk-root .stk-tab.on{background:#0f1e38;color:#fff;border-color:#0f1e38}
  .stk-root .stk-badge{display:inline-block;min-width:20px;padding:0 6px;border-radius:999px;background:#e0533d;color:#fff;font-size:12px;text-align:center}
  .stk-root .stk-empty-box{background:#dbf6e7;color:#12633e;border-radius:10px;padding:14px;margin-top:10px;font-weight:600}
  .stk-root .stk-pill-new{background:#e5efff;color:#1e4f9c}.stk-root .stk-pill-re{background:#f1e8ff;color:#5a2d91}
  .stk-root .stk-disc-row td{background:#fff8ec}
  .stk-root .stk-disc{font-size:12px;color:#9f3f08;font-weight:600}
  .stk-root .stk-sub-row>td{background:var(--surface-soft)}
  .stk-root .stk-inline{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end}
  .stk-root .stk-inline label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:600}
  .stk-root .stk-inline input[type=number]{width:120px}
  .stk-root .stk-inline-btns{display:flex;gap:6px}
  .stk-root .stk-cycle-bar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;background:var(--surface-soft);border-radius:10px;padding:10px 14px;margin:10px 0}
  .stk-root .stk-total{font-size:16px}.stk-root .stk-total strong{font-size:22px;margin-left:6px}
  .stk-root .stk-rep td{white-space:nowrap}
  .stk-root .stk-cancel-row td{background:#fff1f1}
  .stk-root .stk-shop-row td{color:var(--muted);background:var(--surface-soft)}
  .stk-root .stk-lines{margin-top:8px}
  .stk-root .stk-my-hero{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;background:linear-gradient(135deg,#0f1e38,#22406e);color:#fff;border-radius:14px;padding:18px 20px;margin:10px 0}
  .stk-root .stk-my-hero .stk-sub{color:#c9d3e6}
  .stk-root .stk-my-hero.cancelled{background:#6b1f1f}
  .stk-root .stk-my-label{font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:#f0b429;font-weight:700}
  .stk-root .stk-my-amt{font-size:40px;font-weight:800;line-height:1.1;margin:4px 0}
  .stk-root .stk-my-split{display:flex;gap:18px}
  .stk-root .stk-my-split div{display:flex;flex-direction:column;background:rgba(255,255,255,.08);border-radius:10px;padding:8px 14px}
  .stk-root .stk-my-split span{font-size:12px;color:#c9d3e6}.stk-root .stk-my-split strong{font-size:18px}
  .stk-root .stk-my-tier{background:var(--surface-soft);border-radius:12px;padding:12px 14px;margin:10px 0}
  .stk-root .stk-bar{height:12px;background:#e3e8f0;border-radius:999px;overflow:hidden;margin:8px 0}
  .stk-root .stk-bar div{height:100%;background:linear-gradient(90deg,#f0b429,#e0533d);border-radius:999px}
  .stk-root .stk-tierkey{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
  .stk-root .stk-tierkey span{font-size:12px;padding:3px 10px;border-radius:999px;background:#fff;border:1px solid var(--line)}
  .stk-root .stk-tierkey span.on{background:#0f1e38;color:#fff;border-color:#0f1e38}
  .stk-root .stk-my-note{margin-top:14px;background:#fff8e6;border:1px solid #f0c27a;border-radius:10px;padding:10px 12px;font-size:13px}
  .stk-root .stk-pay-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:10px 0 14px}
  .stk-root .stk-pay{text-align:left;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:12px 14px;cursor:pointer;color:var(--text)}
  .stk-root .stk-pay:hover{border-color:var(--primary)}
  .stk-root .stk-pay.on{border:2px solid #0f1e38;box-shadow:0 2px 8px rgba(15,30,56,.12)}
  .stk-root .stk-pay.cancelled .stk-pay-amt{color:#9e1f1f}
  .stk-root .stk-pay-name{font-weight:700;font-size:14px}
  .stk-root .stk-pay-amt{font-size:22px;font-weight:800;margin:2px 0}
  .stk-art-list{display:flex;flex-direction:column;gap:4px}
  .stk-art-item{display:flex;align-items:center;gap:8px}
  .stk-art-item .stk-btn-link{background:none;border:0;color:#c62828;cursor:pointer;font-weight:700}
  #vq-queue-ready{display:none!important}
  .stk-i-who{font-size:13px;margin:4px 0 8px}
  .stk-i-file{display:flex;align-items:center;gap:8px;max-width:260px}
  .stk-thumb{width:48px;height:48px;object-fit:contain;border:1px solid var(--line);border-radius:6px;background:#fff;flex:none;display:inline-flex;align-items:center;justify-content:center}
  .stk-thumb-sm{width:36px;height:36px}
  .stk-thumb-none{font-size:20px;color:var(--muted)}
  .stk-verdict{display:flex;gap:8px;align-items:flex-start}
  .stk-match{display:flex;flex-direction:column;align-items:center;gap:2px}
  .stk-flag{color:#9f3f08;font-weight:700;font-size:12px;margin-top:3px}
  .stk-why{max-width:280px}
  .stk-ring-why{font-size:12px;opacity:.85;margin-top:2px}
  .stk-evidence{display:flex;flex-direction:column;gap:6px;margin-top:6px}
  .stk-ev-pair{display:flex;align-items:center;gap:8px}
  .stk-ev-pair figure{margin:0;text-align:center;font-size:11px;color:var(--muted)}
  .stk-ev-img{width:84px;height:84px;object-fit:contain;border:1px solid var(--line);border-radius:8px;background:#fff;display:inline-flex;align-items:center;justify-content:center}
  .stk-ev-vs{font-size:12px;font-weight:700;color:#334;white-space:nowrap;min-width:84px;text-align:center}
  .stk-cut-head td{font-weight:700;font-size:13px;padding:6px 10px!important}
  .stk-cutsel{font-size:12px;padding:2px 4px}
  .stk-art-btns{display:inline-flex;flex-wrap:wrap;gap:6px}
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

;(function () {
  // Francois in the Job Intake and Job Detail staff dropdowns (app.js lists staff there by hand).
  function addFrancois() {
    ["ji-staff", "jd-staff"].forEach(function (id) {
      var s = document.getElementById(id);
      if (!s || Array.prototype.some.call(s.options, function (o) { return o.value === "Francois"; })) return;
      var after = Array.prototype.find.call(s.options, function (o) { return o.value === "Faith"; });
      s.insertBefore(new Option("Francois", "Francois"), after ? after.nextSibling : null);
    });
  }
  try { new MutationObserver(function () { try { addFrancois(); } catch (_e) {} }).observe(document.documentElement, { childList: true, subtree: true }); } catch (_e) {}
  try { addFrancois(); } catch (_e) {}
})();
