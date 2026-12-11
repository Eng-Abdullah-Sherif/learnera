/* ============================================================================
   LearnEra - shared application layer
   - creates the two Supabase clients
   - authentication guard
   - shared UI chrome (animated background + top bar)
   - small helpers used by every page
   ========================================================================== */
(function () {
  "use strict";

  var cfg = window.LEARNERA_CONFIG || {};
  var sdk = window.supabase;

  var CONFIG_READY =
    !!sdk &&
    typeof cfg.SUPABASE_URL === "string" &&
    cfg.SUPABASE_URL.indexOf("YOUR-PROJECT") === -1 &&
    typeof cfg.SUPABASE_ANON_KEY === "string" &&
    cfg.SUPABASE_ANON_KEY.indexOf("PASTE_YOUR") === -1;

  var AVATAR_BUCKET = cfg.AVATAR_BUCKET || "avatars";
  var CERTIFICATE_BUCKET = cfg.CERTIFICATE_BUCKET || "certificates";
  var COURSE_FILE_BUCKET = cfg.COURSE_FILE_BUCKET || "course-files";
  var SUBMISSION_BUCKET = cfg.SUBMISSION_BUCKET || "submissions";

  var currentProfile = null;   /* signed-in profile, kept for the Settings dialog */
  var menusBound = false;

  /* --- Clients ------------------------------------------------------------ */
  var db = null;
  /* Secondary client used ONLY to create accounts. persistSession:false keeps
     the admin's own session untouched (the admin stays logged in). */
  var adminAuth = null;

  if (CONFIG_READY) {
    db = sdk.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    adminAuth = sdk.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: "learnera-account-setup"
      }
    });
  }

  /* --- Constants ---------------------------------------------------------- */
  var ROLES = ["student", "coordinator", "instructor"];
  var ROLE_LABELS = {
    admin: "Administrator",
    student: "Student",
    coordinator: "Coordinator",
    instructor: "Instructor"
  };

  /* --- Helpers ------------------------------------------------------------ */
  function esc(value) {
    return String(value === null || value === undefined ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function initials(text) {
    var parts = String(text || "?").trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function roleLabel(role) {
    return ROLE_LABELS[role] || "Member";
  }

  /* Comparator that orders people by their hand-typed ID (member_id). Numeric
     IDs (e.g. 9 before 10) sort numerically, everything else alphabetically. */
  function byMemberId(a, b) {
    var x = String((a && a.member_id) || "");
    var y = String((b && b.member_id) || "");
    var nx = Number(x), ny = Number(y);
    if (x !== "" && y !== "" && !isNaN(nx) && !isNaN(ny)) return nx - ny;
    return x.localeCompare(y);
  }

  function fmtDate(value) {
    if (!value) return "-";
    var d = new Date(value);
    if (isNaN(d.getTime())) return "-";
    return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  }

  function dateLabel(value) {
    if (!value) return "";
    var d = new Date(String(value) + "T00:00:00");
    if (isNaN(d.getTime())) return String(value);
    return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
  }

  function datesLabel(dates, max) {
    if (!dates || !dates.length) return "No dates set";
    var sorted = dates.slice().sort();
    if (max && sorted.length > max) {
      return sorted.slice(0, max).map(dateLabel).join(", ") + " +" + (sorted.length - max) + " more";
    }
    return sorted.map(dateLabel).join(", ");
  }

  /* Course dates pill. Instead of truncating the dates into a "+N more" badge,
     a "Days" button opens a modal listing every session date. The dates ride
     along in data-days (ISO values, safe to join with commas). */
  function daysButton(dates) {
    var sorted = (dates || []).slice().sort();
    if (!sorted.length) return '<span class="badge badge-muted">No dates set</span>';
    return '<button type="button" class="badge badge-btn" data-days-btn ' +
      'data-days="' + esc(sorted.join(",")) + '" aria-haspopup="dialog">' +
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="15.5" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/></svg>' +
        "Days" +
        '<span class="badge-count">' + sorted.length + "</span>" +
      "</button>";
  }

  /* Read-only month calendar for the course days: one grid per month,
     course days filled, and the next session (first day >= today) ringed. */
  function calendarMarkup(dates) {
    var list = (dates || []).slice().sort();
    if (!list.length) return '<p class="days-summary">No sessions scheduled.</p>';

    var today = todayISO();
    var pad2 = function (n) { return (n < 10 ? "0" : "") + n; };
    var nextIso = list.filter(function (d) { return d >= today; })[0] || list[list.length - 1];

    var months = [];
    var index = {};
    list.forEach(function (iso) {
      var p = iso.split("-");
      if (p.length < 3) return;
      var key = p[0] + "-" + p[1];
      if (!index[key]) {
        index[key] = { year: Number(p[0]), month: Number(p[1]) - 1, days: {} };
        months.push(index[key]);
      }
      index[key].days[Number(p[2])] = true;
    });

    var dows = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    var html = '<div class="cal">';
    months.forEach(function (m) {
      var first = new Date(m.year, m.month, 1);
      var daysInMonth = new Date(m.year, m.month + 1, 0).getDate();
      var lead = (first.getDay() + 6) % 7;
      var cells = "";
      for (var b = 0; b < lead; b++) cells += '<span class="cal-cell is-blank"></span>';
      for (var day = 1; day <= daysInMonth; day++) {
        var iso = m.year + "-" + pad2(m.month + 1) + "-" + pad2(day);
        var cls = "cal-cell";
        if (m.days[day]) cls += " is-session";
        if (iso === nextIso) cls += " is-next";
        if (iso === today) cls += " is-today";
        cells += '<span class="' + cls + '">' + day + "</span>";
      }
      html +=
        '<div class="cal-month">' +
          '<div class="cal-month-name">' +
            first.toLocaleDateString("en-GB", { month: "long" }) + " " + m.year +
          "</div>" +
          '<div class="cal-grid">' +
            dows.map(function (n) { return '<span class="cal-dow">' + n + "</span>"; }).join("") +
            cells +
          "</div>" +
        "</div>";
    });
    html += "</div>";

    html +=
      '<div class="cal-legend">' +
        '<span class="cal-key"><span class="cal-swatch is-session"></span>' +
          list.length + (list.length === 1 ? " session" : " sessions") +
        "</span>" +
        '<span class="cal-key"><span class="cal-swatch is-next"></span>' +
          "Next session · " + esc(dateLabel(nextIso)) +
        "</span>" +
      "</div>";
    return html;
  }

  /* Shared "Days" modal, created on demand so every page gets it for free. */
  function ensureDaysModal() {
    var modal = document.getElementById("daysModal");
    if (modal) return modal;
    modal = document.createElement("div");
    modal.className = "modal";
    modal.id = "daysModal";
    modal.setAttribute("aria-hidden", "true");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "daysModalTitle");
    modal.innerHTML =
      '<div class="modal-card">' +
        '<div class="modal-head">' +
          '<h2 id="daysModalTitle">Course days</h2>' +
          '<button type="button" class="icon-btn" data-close="daysModal" aria-label="Close">' +
            '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>' +
          "</button>" +
        "</div>" +
        '<div class="modal-body" id="daysModalBody"></div>' +
        '<div class="modal-foot">' +
          '<button type="button" class="btn" data-close="daysModal">Close</button>' +
        "</div>" +
      "</div>";
    document.body.appendChild(modal);
    return modal;
  }

  /* Opens the shared "Days" modal for any pill inside a container (delegated). */
  function bindDaysButtons(container) {
    if (!container) return;
    container.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-days-btn]");
      if (!btn) return;
      e.stopPropagation();
      var dates = (btn.getAttribute("data-days") || "").split(",").filter(Boolean).sort();
      var modal = ensureDaysModal();
      var body = modal.querySelector("#daysModalBody");
      body.innerHTML = calendarMarkup(dates);
      openModal("daysModal");
    });
  }

  function todayISO() {
    var d = new Date();
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function avatarMarkup(url, name, sizeClass, position) {
    var cls = "avatar " + (sizeClass || "avatar-md");
    var style = position ? ' style="object-position:' + esc(position) + '"' : "";
    if (url) {
      return '<img class="' + cls + '" src="' + esc(url) + '" alt="' + esc(name || "Profile picture") + '"' + style + ">";
    }
    return '<span class="' + cls + " avatar-fallback\">" + esc(initials(name)) + "</span>";
  }

  /* --- Draggable avatar frame --------------------------------------------- */
  /* Turns a round <img> into a picture the user repositions by dragging it,
     instead of two sliders. The visible object-position is read back as
     "X% Y%" so it can be stored in profiles.avatar_position. */
  function draggableAvatar(img) {
    var pos = { x: 50, y: 50 };
    var dragging = false;
    var startX = 0, startY = 0, originX = 50, originY = 50;

    function clamp(v) { return Math.max(0, Math.min(100, v)); }
    function apply() { img.style.objectPosition = pos.x + "% " + pos.y + "%"; }

    function onDown(e) {
      if (!img.getAttribute("src")) return;
      e.preventDefault();
      dragging = true;
      startX = e.clientX; startY = e.clientY;
      originX = pos.x; originY = pos.y;
      img.classList.add("is-dragging");
      if (img.setPointerCapture) { try { img.setPointerCapture(e.pointerId); } catch (_) {} }
    }
    function onMove(e) {
      if (!dragging) return;
      e.preventDefault();
      var rect = img.getBoundingClientRect();
      if (rect.width) pos.x = clamp(originX - ((e.clientX - startX) / rect.width) * 100);
      if (rect.height) pos.y = clamp(originY - ((e.clientY - startY) / rect.height) * 100);
      apply();
    }
    function onUp(e) {
      if (!dragging) return;
      dragging = false;
      img.classList.remove("is-dragging");
      if (img.releasePointerCapture && e.pointerId != null) {
        try { img.releasePointerCapture(e.pointerId); } catch (_) {}
      }
    }

    img.addEventListener("pointerdown", onDown);
    img.addEventListener("pointermove", onMove);
    img.addEventListener("pointerup", onUp);
    img.addEventListener("pointercancel", onUp);

    return {
      get: function () { return pos.x.toFixed(1) + "% " + pos.y.toFixed(1) + "%"; },
      set: function (value) {
        var parts = String(value || "50% 50%").trim().split(/\s+/);
        var x = parseFloat(parts[0]);
        var y = parseFloat(parts[1]);
        pos.x = isNaN(x) ? 50 : clamp(x);
        pos.y = isNaN(y) ? 50 : clamp(y);
        apply();
      },
      setImage: function (src) { img.src = src || ""; apply(); }
    };
  }

  function homeFor(role) {
    if (role === "admin") return "admin.html";
    if (role === "instructor") return "instructor.html";
    if (role === "coordinator") return "coordinator.html";
    return "student.html";
  }

  function currentPage() {
    var name = location.pathname.split("/").pop();
    return name || "index.html";
  }

  /* --- Toast -------------------------------------------------------------- */
  function toast(message, kind) {
    var host = document.getElementById("toast-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "toast-host";
      host.className = "toast-host";
      document.body.appendChild(host);
    }
    var el = document.createElement("div");
    el.className = "toast" + (kind ? " toast-" + kind : "");
    el.textContent = message;
    host.appendChild(el);
    requestAnimationFrame(function () { el.classList.add("show"); });
    setTimeout(function () {
      el.classList.remove("show");
      setTimeout(function () { el.remove(); }, 250);
    }, kind === "error" ? 5200 : 3200);
  }

  /* --- Modals ------------------------------------------------------------- */
  function openModal(id) {
    var m = document.getElementById(id);
    if (!m) return;
    m.classList.add("open");
    m.setAttribute("aria-hidden", "false");
    document.body.classList.add("modal-open");
    var first = m.querySelector("input,select,textarea,button");
    if (first) setTimeout(function () { first.focus(); }, 60);
  }

  function closeModal(id) {
    var m = document.getElementById(id);
    if (!m) return;
    m.classList.remove("open");
    m.setAttribute("aria-hidden", "true");
    if (!document.querySelector(".modal.open")) document.body.classList.remove("modal-open");
  }

  function bindModalDismiss() {
    document.addEventListener("click", function (e) {
      var closer = e.target.closest("[data-close]");
      if (closer) {
        var modal = closer.closest(".modal");
        if (modal) closeModal(modal.id);
        return;
      }
      if (e.target.classList && e.target.classList.contains("modal")) {
        closeModal(e.target.id);
      }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      var open = document.querySelector(".modal.open");
      if (open) closeModal(open.id);
    });
  }

  /* --- Background chrome -------------------------------------------------- */
  function mountBackground() {
    if (document.getElementById("app-bg")) return;
    var bg = document.createElement("div");
    bg.id = "app-bg";
    bg.className = "app-bg";
    bg.setAttribute("aria-hidden", "true");
    bg.innerHTML =
      '<div class="parallax" data-depth="1.4"><span class="orb orb-violet"></span></div>' +
      '<div class="parallax" data-depth="2.2"><span class="orb orb-indigo"></span></div>' +
      '<div class="parallax" data-depth="0.8"><span class="orb orb-cyan"></span></div>' +
      '<div class="stars" id="star-field"></div>';
    document.body.insertBefore(bg, document.body.firstChild);

    var field = bg.querySelector("#star-field");
    var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var total = reduced ? 24 : 60;
    var html = "";
    for (var i = 0; i < total; i++) {
      var top = (Math.random() * 100).toFixed(2);
      var left = (Math.random() * 100).toFixed(2);
      var size = (Math.random() * 2 + 1).toFixed(2);
      var delay = (Math.random() * 6).toFixed(2);
      html += '<span class="star" style="top:' + top + "%;left:" + left + "%;width:" + size +
        "px;height:" + size + "px;animation-delay:" + delay + 's"></span>';
    }
    field.innerHTML = html;

    if (reduced) return;
    var layers = Array.prototype.slice.call(bg.querySelectorAll(".parallax"));
    window.addEventListener("mousemove", function (e) {
      var x = (e.clientX / window.innerWidth - 0.5) * 2;
      var y = (e.clientY / window.innerHeight - 0.5) * 2;
      layers.forEach(function (layer) {
        var depth = parseFloat(layer.getAttribute("data-depth")) || 1;
        layer.style.setProperty("--tx", (x * 18 * depth).toFixed(1) + "px");
        layer.style.setProperty("--ty", (y * 18 * depth).toFixed(1) + "px");
      });
    });
  }

  /* --- Top bar ------------------------------------------------------------ */
  var ICON_BELL = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>';
  var ICON_CHEVRON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
  var ICON_GRID = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>';
  var ICON_OUT = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>';
  var ICON_CERT = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="5"/><path d="M8.2 12.3 7 22l5-3 5 3-1.2-9.7"/></svg>';
  var ICON_SETTINGS = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>';
  var LOGO = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10 12 5 2 10l10 5 10-5Z"/><path d="M6 12v5c0 1.4 2.7 3 6 3s6-1.6 6-3v-5"/></svg>';

  function closeMenus() {
    document.querySelectorAll(".menu.open").forEach(function (m) {
      m.classList.remove("open");
      var btn = m.parentElement.querySelector("[aria-expanded]");
      if (btn) btn.setAttribute("aria-expanded", "false");
    });
  }

  function toggleMenu(menu, btn) {
    var isOpen = menu.classList.contains("open");
    closeMenus();
    if (!isOpen) {
      menu.classList.add("open");
      btn.setAttribute("aria-expanded", "true");
    }
  }

  function renderTopbar(profile) {
    var host = document.getElementById("app-topbar");
    if (!host || !profile) return;
    currentProfile = profile;
    var name = profile.full_name || profile.email || "Member";
    var home = homeFor(profile.role);
    var homeLabel = profile.role === "admin" ? "Admin dashboard"
      : profile.role === "instructor" ? "Instructor dashboard"
      : profile.role === "coordinator" ? "Coordinator dashboard" : "My dashboard";

    host.innerHTML =
      '<header class="topbar"><div class="topbar-inner">' +
        '<a class="topbar-brand" href="' + home + '">' +
          '<img class="topbar-logo" src="assets/learn-era-brand.png" alt="LearnEra">' +
          '<span class="brand-name"><span class="brand-name-accent">L</span>earn<span class="brand-name-accent">E</span>ra</span>' +
        "</a>" +
        '<div class="topbar-actions">' +
          '<div class="menu-anchor">' +
            '<button type="button" class="icon-btn" id="notifBtn" aria-label="Notifications" aria-haspopup="true" aria-expanded="false">' +
              ICON_BELL + '<span class="notif-dot" id="notifDot" hidden></span>' +
            "</button>" +
            '<div class="menu menu-wide" id="notifMenu">' +
              '<div class="menu-head">Notifications</div>' +
              '<div class="notif-list" id="notifList"><p class="notif-empty">You are all caught up.</p></div>' +
            "</div>" +
          "</div>" +
          '<div class="menu-anchor">' +
            '<button type="button" class="profile-btn" id="profileBtn" aria-haspopup="true" aria-expanded="false">' +
              avatarMarkup(profile.avatar_url, name, "avatar-md", profile.avatar_position) +
              '<span class="who"><span class="who-name">' + esc(name) + "</span>" +
              '<span class="who-role">' + esc(roleLabel(profile.role)) + "</span></span>" +
              '<span class="chev">' + ICON_CHEVRON + "</span>" +
            "</button>" +
            '<div class="menu" id="profileMenu">' +
              '<a class="menu-item" href="' + home + '">' + ICON_GRID +
                "<span>" + homeLabel + "</span></a>" +
              (profile.role === "student"
                ? '<a class="menu-item" href="certificates.html">' + ICON_CERT + "<span>My certificates</span></a>"
                : "") +
              '<button type="button" class="menu-item" id="settingsBtn">' + ICON_SETTINGS +
                "<span>Settings</span></button>" +
              '<button type="button" class="menu-item menu-item-danger" id="logoutBtn">' + ICON_OUT +
                "<span>Sign out</span></button>" +
            "</div>" +
          "</div>" +
        "</div>" +
      "</div></header>";

    var profileBtn = host.querySelector("#profileBtn");
    var profileMenu = host.querySelector("#profileMenu");
    var notifBtn = host.querySelector("#notifBtn");
    var notifMenu = host.querySelector("#notifMenu");

    profileBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      toggleMenu(profileMenu, profileBtn);
    });
    notifBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      toggleMenu(notifMenu, notifBtn);
    });
    if (!menusBound) {
      document.addEventListener("click", closeMenus);
      menusBound = true;
    }

    host.querySelector("#settingsBtn").addEventListener("click", function () {
      closeMenus();
      openSettings();
    });

    host.querySelector("#logoutBtn").addEventListener("click", function () {
      db.auth.signOut().then(function () { location.replace("index.html"); });
    });
  }

  /* --- Settings dialog (password + picture) ------------------------------- */
  function sanitizeFilename(name) {
    return String(name).replace(/[^a-zA-Z0-9._-]/g, "-").slice(-60) || "avatar";
  }

  /* --- Avatar sizing -------------------------------------------------------- */
  /* Downscales an oversized picture before upload. The aspect ratio is kept on
     purpose, so the drag-to-reposition frame still has the whole photo to move
     inside. Sending the browser a right-sized image is what keeps the avatar
     crisp instead of looking pixelated in a small round frame. */
  function resizeAvatar(file, maxSide) {
    var max = maxSide || 512;
    return new Promise(function (resolve) {
      if (!file || !/^image\//.test(file.type)) return resolve(file);
      var png = file.type === "image/png";
      var url = URL.createObjectURL(file);
      var img = new Image();
      var finish = function (out) { URL.revokeObjectURL(url); resolve(out); };
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h || Math.max(w, h) <= max) return finish(file);
        var scale = max / Math.max(w, h);
        var canvas = document.createElement("canvas");
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        var ctx = canvas.getContext("2d");
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(function (blob) {
          if (!blob) return finish(file);
          finish(new File([blob], png ? "avatar.png" : "avatar.jpg", { type: png ? "image/png" : "image/jpeg" }));
        }, png ? "image/png" : "image/jpeg", 0.92);
      };
      img.onerror = function () { finish(file); };
      img.src = url;
    });
  }

  var settingsDragger = null;

  function setSettingsMessage(error, success) {
    var e = document.getElementById("setError");
    var s = document.getElementById("setSuccess");
    if (e) { e.hidden = !error; e.textContent = error || ""; }
    if (s) { s.hidden = !success; s.textContent = success || ""; }
  }

  function mountSettingsModal() {
    if (document.getElementById("settingsModal")) return;
    var el = document.createElement("div");
    el.className = "modal";
    el.id = "settingsModal";
    el.setAttribute("aria-hidden", "true");
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-labelledby", "settingsTitle");
    el.innerHTML =
      '<div class="modal-card modal-lg">' +
        '<div class="modal-head">' +
          '<h2 id="settingsTitle">Settings</h2>' +
          '<button type="button" class="icon-btn" data-close="settingsModal" aria-label="Close">' +
            '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>' +
          "</button>" +
        "</div>" +
        '<div class="modal-body">' +
          '<p class="form-error" id="setError" hidden></p>' +
          '<p class="form-success" id="setSuccess" hidden></p>' +
          '<h3 class="settings-sub">Profile picture</h3>' +
          '<div class="field">' +
            '<div class="pos-control">' +
              '<img class="avatar-preview avatar-preview-lg avatar-drag" id="setPreview" alt="">' +
              '<span class="hint">Choose a picture, then drag it inside the circle to frame it.</span>' +
            "</div>" +
            '<input type="file" id="setAvatarFile" accept="image/png,image/jpeg,image/webp,image/gif">' +
            '<span class="hint">PNG or JPG, up to 3 MB. Leave empty to keep the current picture.</span>' +
          "</div>" +
          '<button type="button" class="btn btn-primary" id="setPictureBtn">Save picture</button>' +
          '<h3 class="settings-sub">Password</h3>' +
          '<div class="field-row">' +
            '<div class="field"><label for="setPass1">New password</label>' +
              '<input class="input" type="password" id="setPass1" minlength="6" autocomplete="new-password" placeholder="At least 6 characters"></div>' +
            '<div class="field"><label for="setPass2">Confirm password</label>' +
              '<input class="input" type="password" id="setPass2" minlength="6" autocomplete="new-password" placeholder="Repeat it"></div>' +
          "</div>" +
          '<label class="show-pass"><input type="checkbox" id="setShowPass"> Show password</label>' +
          '<button type="button" class="btn btn-primary" id="setPassBtn">Change password</button>' +
        "</div>" +
        '<div class="modal-foot"><button type="button" class="btn" data-close="settingsModal">Close</button></div>' +
      "</div>";
    document.body.appendChild(el);

    var $s = function (id) { return document.getElementById(id); };
    settingsDragger = draggableAvatar($s("setPreview"));
    $s("setAvatarFile").addEventListener("change", function () {
      var file = this.files[0];
      if (!file) {
        settingsDragger.setImage(currentProfile ? currentProfile.avatar_url || "" : "");
        return;
      }
      settingsDragger.setImage(URL.createObjectURL(file));
    });
    $s("setPictureBtn").addEventListener("click", savePicture);
    $s("setShowPass").addEventListener("change", function () {
      var type = this.checked ? "text" : "password";
      $s("setPass1").type = type;
      $s("setPass2").type = type;
    });
    $s("setPassBtn").addEventListener("click", savePassword);
  }

  function openSettings() {
    mountSettingsModal();
    if (!currentProfile) return;
    setSettingsMessage("", "");
    document.getElementById("setPass1").value = "";
    document.getElementById("setPass2").value = "";
    document.getElementById("setShowPass").checked = false;
    document.getElementById("setPass1").type = "password";
    document.getElementById("setPass2").type = "password";
    document.getElementById("setAvatarFile").value = "";

    settingsDragger.setImage(currentProfile.avatar_url || "");
    settingsDragger.set(currentProfile.avatar_position);
    openModal("settingsModal");
  }

  function savePicture() {
    if (!currentProfile) return;
    var file = document.getElementById("setAvatarFile").files[0];
    var position = settingsDragger.get();
    var btn = document.getElementById("setPictureBtn");
    setSettingsMessage("", "");
    if (file && file.size > 3 * 1024 * 1024) return setSettingsMessage("Profile picture must be smaller than 3 MB.", "");

    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    var uploaded = null;
    var upload = Promise.resolve(null);
    if (file) {
      upload = resizeAvatar(file).then(function (prepared) {
        var path = currentProfile.id + "/" + Date.now() + "-" + sanitizeFilename(prepared.name);
        return uploadWithProgress(AVATAR_BUCKET, path, prepared).then(function (up) {
          if (up.error) throw new Error("Picture upload failed: " + up.error.message);
          return db.storage.from(AVATAR_BUCKET).getPublicUrl(path).data.publicUrl;
        });
      });
    }

    upload
      .then(function (url) {
        uploaded = url;
        return db.rpc("update_my_avatar", { new_avatar_url: url || "", new_avatar_position: position });
      })
      .then(function (res) {
        if (res && res.error) throw new Error(res.error.message);
        if (uploaded) currentProfile.avatar_url = uploaded;
        currentProfile.avatar_position = position;
        renderTopbar(currentProfile);
        setSettingsMessage("", "Picture updated.");
      })
      .catch(function (err) { setSettingsMessage(err.message, ""); })
      .finally(function () {
        btn.disabled = false;
        btn.textContent = "Save picture";
      });
  }

  function savePassword() {
    var p1 = document.getElementById("setPass1").value;
    var p2 = document.getElementById("setPass2").value;
    var btn = document.getElementById("setPassBtn");
    setSettingsMessage("", "");
    if (p1.length < 6) return setSettingsMessage("Password must be at least 6 characters long.", "");
    if (p1 !== p2) return setSettingsMessage("The two passwords do not match.", "");

    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    db.auth.updateUser({ password: p1 })
      .then(function (res) {
        if (res.error) throw new Error(res.error.message);
        document.getElementById("setPass1").value = "";
        document.getElementById("setPass2").value = "";
        setSettingsMessage("", "Password changed.");
        /* Keep the admin-readable copy in sync (see
           supabase/migration_account_details.sql). */
        return db.rpc("update_my_password", { new_password: p1 });
      })
      .then(function (rpc) {
        if (rpc && rpc.error) {
          setSettingsMessage("", "Password changed, but the copy shown in the admin panel could not be updated.");
        }
      })
      .catch(function (err) { setSettingsMessage(err.message, ""); })
      .finally(function () {
        btn.disabled = false;
        btn.textContent = "Change password";
      });
  }

  function setNotifications(items) {
    var list = document.getElementById("notifList");
    var dot = document.getElementById("notifDot");
    if (!list) return;
    if (!items || !items.length) {
      list.innerHTML = '<p class="notif-empty">You are all caught up.</p>';
      if (dot) dot.hidden = true;
      return;
    }
    list.innerHTML = items.map(function (item) {
      return '<div class="notif-item">' +
        '<span class="notif-icon">' + (item.icon || ICON_BELL) + "</span>" +
        '<span class="notif-body"><strong>' + esc(item.title) + "</strong>" +
        "<span>" + esc(item.text) + "</span></span></div>";
    }).join("");
    if (dot) dot.hidden = false;
  }

  /* --- Uploads with progress ---------------------------------------------- */
  /* A floating bar that reports how much of a file has been sent. */
  function uploadProgress(label) {
    var el = document.getElementById("uploadProgress");
    if (!el) {
      el = document.createElement("div");
      el.id = "uploadProgress";
      el.className = "upload-progress";
      el.innerHTML =
        '<span class="upload-progress-title"></span>' +
        '<span class="upload-progress-bar"><span></span></span>' +
        '<span class="upload-progress-pct">0%</span>';
      document.body.appendChild(el);
    }
    var title = el.querySelector(".upload-progress-title");
    var fill = el.querySelector(".upload-progress-bar > span");
    var pct = el.querySelector(".upload-progress-pct");
    title.textContent = label || "Uploading…";
    fill.style.width = "0%";
    pct.textContent = "0%";
    el.classList.add("is-open");

    return {
      update: function (value) {
        var p = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
        fill.style.width = p + "%";
        pct.textContent = p + "%";
      },
      close: function () { el.classList.remove("is-open"); }
    };
  }

  /* Supabase's storage upload() runs through fetch and cannot report progress,
     so this talks to the storage REST endpoint through XMLHttpRequest instead.
     It resolves with the same { data, error } shape as the SDK, which keeps the
     callers' existing error checks unchanged. */
  function uploadWithProgress(bucket, path, file, onProgress) {
    var name = (file && file.name) ? file.name : "file";
    var bar = uploadProgress("Uploading " + name + "…");
    var base = String(cfg.SUPABASE_URL || "").replace(/\/+$/, "");
    var url = base + "/storage/v1/object/" + bucket + "/" + path;

    return db.auth.getSession().then(function (res) {
      var session = res && res.data ? res.data.session : null;
      var token = session ? session.access_token : cfg.SUPABASE_ANON_KEY;

      return new Promise(function (resolve) {
        var settled = false;
        function finish(result) {
          if (settled) return;
          settled = true;
          bar.close();
          resolve(result);
        }

        var xhr = new XMLHttpRequest();
        xhr.open("POST", url, true);
        xhr.setRequestHeader("authorization", "Bearer " + token);
        xhr.setRequestHeader("apikey", cfg.SUPABASE_ANON_KEY);
        xhr.setRequestHeader("cache-control", "max-age=3600");
        xhr.setRequestHeader("x-upsert", "false");
        if (file && file.type) xhr.setRequestHeader("content-type", file.type);

        if (xhr.upload) {
          xhr.upload.onprogress = function (e) {
            if (!e.lengthComputable) return;
            var p = Math.round((e.loaded / e.total) * 100);
            bar.update(p);
            if (onProgress) onProgress(p);
          };
        }
        xhr.onload = function () {
          if (xhr.status >= 200 && xhr.status < 300) {
            var data = null;
            try { data = JSON.parse(xhr.responseText); } catch (err) { data = {}; }
            finish({ data: data, error: null });
            return;
          }
          var message = "";
          try {
            var body = JSON.parse(xhr.responseText);
            message = body.message || body.error || "";
          } catch (err) { message = xhr.responseText; }
          finish({ data: null, error: { message: message || ("Upload failed (" + xhr.status + ")") } });
        };
        xhr.onerror = function () {
          finish({ data: null, error: { message: "Network error while uploading the file." } });
        };
        xhr.onabort = function () {
          finish({ data: null, error: { message: "Upload cancelled." } });
        };

        xhr.send(file);
      });
    });
  }

  /* --- Student view ------------------------------------------------------- */
  /* A read-only preview, for staff, of the page a course's students see:
     the course files, the assignments and the announcements. The staff member
     picks one of the courses available to them (an administrator sees them
     all). Files can be opened, but nothing can be submitted from here. */
  var svCourses = [];
  var svAssignments = [];

  function svEmpty(text) { return '<div class="empty">' + esc(text) + "</div>"; }
  function svCurrentCourseId() {
    var sel = document.getElementById("svCourse");
    return sel ? sel.value : "";
  }

  function svFileRow(f) {
    return '<div class="row">' +
      '<div class="row-main row-grow">' +
        '<span class="title">' + esc(f.title) + "</span>" +
        '<span class="sub">Added ' + fmtDate(f.uploaded_at) + "</span>" +
      "</div>" +
      '<div class="row-actions">' +
        '<button type="button" class="btn btn-sm" data-download-file="' + esc(f.file_path) + '">Download</button>' +
      "</div></div>";
  }

  function svAssignRow(a) {
    var actions = a.file_path
      ? '<button type="button" class="btn btn-sm" data-download-file="' + esc(a.file_path) + '">Attachment</button>'
      : "";
    return '<div class="row row-clickable" data-assignment-id="' + esc(a.id) + '" style="flex-direction:column;align-items:stretch;gap:8px">' +
      '<div class="row">' +
        '<div class="row-main row-grow">' +
          '<span class="title">' + esc(a.title) + "</span>" +
          '<span class="sub">' + (a.due_date ? "Due " + fmtDate(a.due_date) : "No due date") + "</span>" +
        "</div>" +
        '<div class="row-actions">' + actions + "</div>" +
      "</div>" +
    "</div>";
  }

  function svAnnRow(a) {
    return '<div class="row" style="flex-direction:column;align-items:stretch;gap:8px">' +
      '<div class="row">' +
        '<div class="row-main row-grow">' +
          '<span class="title">' + esc(a.title) + "</span>" +
          '<span class="sub">Posted ' + fmtDate(a.created_at) + "</span>" +
        "</div>" +
      "</div>" +
      (a.body ? '<p class="muted" style="font-size:.88rem">' + esc(a.body) + "</p>" : "") +
    "</div>";
  }

  async function svDownload(path, btn) {
    var label = btn.textContent;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    var res = await db.storage.from(COURSE_FILE_BUCKET).createSignedUrl(path, 300);
    btn.disabled = false;
    btn.textContent = label;
    if (res.error) return toast("Could not open the file: " + res.error.message, "error");
    window.open(res.data.signedUrl, "_blank", "noopener");
  }

  /* --- Assignment detail popup -------------------------------------------- */
  /* A shared, read-only popup that shows one assignment in full. The modal is
     created on demand and appended to <body>, so every dashboard that lists
     assignments gets the same behaviour without carrying its own markup. */
  var ASSIGNMENT_MODAL_ID = "assignmentDetailModal";
  /* Context of the assignment currently shown, used by the "View students" button. */
  var rosterCtx = null;

  function assignmentModalEl() {
    var m = document.getElementById(ASSIGNMENT_MODAL_ID);
    if (m) return m;
    m = document.createElement("div");
    m.className = "modal";
    m.id = ASSIGNMENT_MODAL_ID;
    m.setAttribute("aria-hidden", "true");
    m.setAttribute("role", "dialog");
    m.setAttribute("aria-modal", "true");
    m.setAttribute("aria-labelledby", "assignmentDetailTitle");
    m.innerHTML =
      '<div class="modal-card">' +
        '<div class="modal-head">' +
          '<h2 id="assignmentDetailTitle">Assignment</h2>' +
          '<button type="button" class="icon-btn" data-close="' + ASSIGNMENT_MODAL_ID + '" aria-label="Close">' +
            '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>' +
          "</button>" +
        "</div>" +
        '<div class="modal-body" id="assignmentDetailBody"></div>' +
        '<div class="modal-foot"><button type="button" class="btn" data-close="' + ASSIGNMENT_MODAL_ID + '">Close</button></div>' +
      "</div>";
    document.body.appendChild(m);
    m.addEventListener("click", function (e) {
      var dl = e.target.closest("[data-download-file]");
      if (dl) { assignmentDownload(dl.dataset.downloadFile, dl); return; }
      var rosterBtn = e.target.closest("#showRosterBtn");
      if (rosterBtn && rosterCtx) {
        var box = document.getElementById("assignmentRoster");
        if (box && box.innerHTML.trim()) {
          box.innerHTML = "";
          rosterBtn.textContent = "View students";
        } else {
          rosterBtn.textContent = "Hide students";
          loadAssignmentRoster(rosterCtx.assignment, rosterCtx.courseId);
        }
      }
    });
    return m;
  }

  async function assignmentDownload(path, btn) {
    var label = btn.textContent;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    var res = await db.storage.from(COURSE_FILE_BUCKET).createSignedUrl(path, 300);
    btn.disabled = false;
    btn.textContent = label;
    if (res.error) return toast("Could not open the file: " + res.error.message, "error");
    window.open(res.data.signedUrl, "_blank", "noopener");
  }

  /* `a` is an assignment row ({ id, title, description, due_date, created_at, file_path }).
     With opts.showRoster and opts.courseId the popup gains a button that lists
     the course's students, each name coloured by their submission state. */
  function openAssignmentDetail(a, opts) {
    if (!a) return;
    opts = opts || {};
    var withRoster = !!(opts.showRoster && opts.courseId);
    rosterCtx = withRoster ? { assignment: a, courseId: opts.courseId } : null;
    var m = assignmentModalEl();
    m.querySelector("#assignmentDetailTitle").textContent = a.title || "Assignment";
    m.querySelector("#assignmentDetailBody").innerHTML =
      '<div class="detail-meta">' +
        '<span class="badge badge-violet">' + esc(a.due_date ? "Due " + fmtDate(a.due_date) : "No due date") + "</span>" +
        (a.created_at ? '<span class="badge badge-muted">Created ' + esc(fmtDate(a.created_at)) + "</span>" : "") +
      "</div>" +
      '<p class="detail-text">' +
        (a.description ? esc(a.description).replace(/\n/g, "<br>") : '<span class="muted">No description provided.</span>') +
      "</p>" +
      '<div class="detail-foot">' +
        (a.file_path
          ? '<button type="button" class="btn btn-sm" data-download-file="' + esc(a.file_path) + '">Download attachment</button>'
          : "") +
        (withRoster ? '<button type="button" class="btn btn-sm" id="showRosterBtn">View students</button>' : "") +
      "</div>" +
      '<div id="assignmentRoster"></div>';
    openModal(ASSIGNMENT_MODAL_ID);
  }

  /* Lists the course's students with a colour per submission state:
     green = submitted in time, blue = submitted after the due date,
     red = overdue and missing, neutral = not submitted yet. */
  async function loadAssignmentRoster(a, courseId) {
    var host = document.getElementById("assignmentRoster");
    if (!host) return;
    host.innerHTML = '<p class="muted">Loading students…</p>';

    var studentsRes = await db.from("profiles")
      .select("id, full_name, email, member_id")
      .eq("role", "student")
      .eq("course_id", courseId)
      .order("member_id", { ascending: true });
    if (studentsRes.error) { host.innerHTML = '<p class="muted">' + esc(studentsRes.error.message) + "</p>"; return; }
    var students = (studentsRes.data || []).sort(byMemberId);
    if (!students.length) { host.innerHTML = '<h3 class="acc-detail-sub">Students</h3><p class="muted">No students are enrolled in this course yet.</p>'; return; }

    var subsRes = await db.from("assignment_submissions")
      .select("student_id, submitted_at")
      .eq("assignment_id", a.id);
    var submitted = {};
    (subsRes.data || []).forEach(function (r) { submitted[r.student_id] = r.submitted_at; });

    var dueEnd = a.due_date ? new Date(String(a.due_date) + "T23:59:59") : null;
    var now = new Date();
    var done = 0;

    var items = students.map(function (s) {
      var name = s.full_name || s.email || "Student";
      var at = submitted[s.id];
      var cls, status;
      if (at) {
        done += 1;
        if (dueEnd && new Date(at) > dueEnd) { cls = "is-late"; status = "Submitted late · " + fmtDate(at); }
        else { cls = "is-submitted"; status = "Submitted · " + fmtDate(at); }
      } else if (dueEnd && now > dueEnd) {
        cls = "is-missing"; status = "Overdue · not submitted";
      } else {
        cls = "is-pending"; status = "Not submitted";
      }
      return '<li class="subs-roster-item ' + cls + '">' +
        '<span class="subs-roster-name">' + esc(name) + "</span>" +
        '<span class="subs-roster-status">' + esc(status) + "</span></li>";
    }).join("");

    host.innerHTML = '<h3 class="acc-detail-sub">Students (' + done + "/" + students.length + " submitted)</h3>" +
      '<ul class="subs-roster">' + items + "</ul>";
  }

  async function svLoad() {
    var filesBody = document.getElementById("svFilesBody");
    var assignBody = document.getElementById("svAssignBody");
    var annBody = document.getElementById("svAnnBody");
    if (!filesBody || !assignBody || !annBody) return;

    var sel = document.getElementById("svCourse");
    var course = svCourses.find(function (c) { return c.id === sel.value; });
    if (!course) {
      filesBody.innerHTML = svEmpty("Choose a course to preview its student page.");
      assignBody.innerHTML = "";
      annBody.innerHTML = "";
      return;
    }

    filesBody.innerHTML = svEmpty("Loading…");
    assignBody.innerHTML = svEmpty("Loading…");
    annBody.innerHTML = svEmpty("Loading…");

    var filesRes = await db.from("course_files")
      .select("id, title, file_path, uploaded_at")
      .eq("course_id", course.id)
      .order("uploaded_at", { ascending: false });
    var assignRes = await db.from("assignments")
      .select("id, title, description, file_path, due_date, created_at")
      .eq("course_id", course.id)
      .order("created_at", { ascending: false });
    var annRes = await db.from("announcements")
      .select("title, body, created_at")
      .eq("course_id", course.id)
      .order("created_at", { ascending: false });

    var files = filesRes.data || [];
    filesBody.innerHTML = filesRes.error ? svEmpty(filesRes.error.message)
      : !files.length ? svEmpty("No files have been shared yet.")
      : '<div class="list">' + files.map(svFileRow).join("") + "</div>";

    var assign = assignRes.data || [];
    svAssignments = assign;
    assignBody.innerHTML = assignRes.error ? svEmpty(assignRes.error.message)
      : !assign.length ? svEmpty("No assignments yet.")
      : '<div class="list">' + assign.map(svAssignRow).join("") + "</div>";

    var ann = annRes.data || [];
    annBody.innerHTML = annRes.error ? svEmpty(annRes.error.message)
      : !ann.length ? svEmpty("No announcements yet.")
      : '<div class="list">' + ann.map(svAnnRow).join("") + "</div>";
  }

  /* Renders the section into #hostId. Called whenever the section is opened,
     so the course list always reflects the signed-in member's courses. */
  function mountStudentView(hostId, courses) {
    svCourses = (courses || []).slice();
    var host = document.getElementById(hostId);
    if (!host) return;

    if (!host.dataset.ready) {
      host.innerHTML =
        '<div class="field" style="max-width:360px">' +
          '<label for="svCourse">Course</label>' +
          '<select class="select" id="svCourse"></select>' +
        "</div>" +
        '<div class="grid grid-2" style="margin-top:18px">' +
          '<section class="card"><div class="section-head"><div><h2>Course files</h2></div></div>' +
            '<div id="svFilesBody"></div></section>' +
          '<section class="card"><div class="section-head"><div><h2>Assignments</h2></div></div>' +
            '<div id="svAssignBody"></div></section>' +
        "</div>" +
        '<section class="card" style="margin-top:18px"><div class="section-head"><div><h2>Announcements</h2></div></div>' +
          '<div id="svAnnBody"></div></section>';
      host.dataset.ready = "1";
      document.getElementById("svCourse").addEventListener("change", svLoad);
      host.addEventListener("click", function (e) {
        var dl = e.target.closest("[data-download-file]");
        if (dl) return svDownload(dl.dataset.downloadFile, dl);
        var row = e.target.closest("[data-assignment-id]");
        if (row) {
          var a = svAssignments.find(function (x) { return x.id === row.dataset.assignmentId; });
          if (a) openAssignmentDetail(a, { courseId: svCurrentCourseId(), showRoster: true });
        }
      });
    }

    var sel = document.getElementById("svCourse");
    var previous = sel.value;
    sel.innerHTML = svCourses.length
      ? svCourses.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + "</option>"; }).join("")
      : '<option value="">No courses assigned</option>';
    sel.disabled = !svCourses.length;
    if (previous && svCourses.some(function (c) { return c.id === previous; })) sel.value = previous;
    return svLoad();
  }

  /* --- Config warning ----------------------------------------------------- */
  function configWarning(host) {
    var box = document.createElement("div");
    box.className = "notice notice-warn";
    box.innerHTML = "<strong>Supabase is not configured.</strong> Open <code>js/config.js</code> and set " +
      "<code>SUPABASE_URL</code> and <code>SUPABASE_ANON_KEY</code>, then run the SQL in " +
      "<code>supabase/schema.sql</code>. Setup steps are in <code>README.md</code>.";
    (host || document.body).appendChild(box);
  }

  /* --- Auth guard --------------------------------------------------------- */
  /* Returns { session, user, profile } or null (after redirecting). */
  function requireAuth(requiredRole) {
    if (!CONFIG_READY) {
      configWarning(document.body);
      return Promise.resolve(null);
    }
    return db.auth.getSession().then(function (res) {
      var session = res.data ? res.data.session : null;
      if (!session) {
        location.replace("index.html");
        return null;
      }
      return db.from("profiles").select("*").eq("id", session.user.id).maybeSingle().then(function (q) {
        var profile = q.data;
        if (q.error || !profile) {
          toast("Your account has no profile record. Ask an administrator to fix it.", "error");
          return db.auth.signOut().then(function () {
            location.replace("index.html");
            return null;
          });
        }
        var home = homeFor(profile.role);
        var here = currentPage();
        if (requiredRole && profile.role !== requiredRole && home !== here) {
          location.replace(home);
          return null;
        }
        return { session: session, user: session.user, profile: profile };
      });
    });
  }

  /* --- Public API --------------------------------------------------------- */
  window.App = {
    configReady: CONFIG_READY,
    db: db,
    adminAuth: adminAuth,
    AVATAR_BUCKET: AVATAR_BUCKET,
    CERTIFICATE_BUCKET: CERTIFICATE_BUCKET,
    COURSE_FILE_BUCKET: COURSE_FILE_BUCKET,
    SUBMISSION_BUCKET: SUBMISSION_BUCKET,
    ROLES: ROLES,
    esc: esc,
    uploadWithProgress: uploadWithProgress,
    initials: initials,
    roleLabel: roleLabel,
    byMemberId: byMemberId,
    fmtDate: fmtDate,
    dateLabel: dateLabel,
    datesLabel: datesLabel,
    daysButton: daysButton,
    bindDaysButtons: bindDaysButtons,
    todayISO: todayISO,
    avatarMarkup: avatarMarkup,
    draggableAvatar: draggableAvatar,
    resizeAvatar: resizeAvatar,
    homeFor: homeFor,
    toast: toast,
    openModal: openModal,
    closeModal: closeModal,
    mountBackground: mountBackground,
    renderTopbar: renderTopbar,
    setNotifications: setNotifications,
    mountStudentView: mountStudentView,
    openAssignmentDetail: openAssignmentDetail,
    openSettings: openSettings,
    requireAuth: requireAuth,
    configWarning: configWarning
  };

  mountBackground();
  bindModalDismiss();
})();
