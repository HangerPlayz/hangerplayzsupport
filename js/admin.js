/* HangerPlayz admin dashboard.
   - All data and every permission check live on the server (cookie session + CSRF header).
   - This file only draws the UI. All text is inserted with textContent (never innerHTML).     */
(function () {
  "use strict";
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var csrf = "", tab = "overview", timer = null;
  var filt = { status: "pending", q: "", msg: "pending" };

  /* ---------------- tiny helpers ---------------- */
  function h(tag, attrs) {
    var el = document.createElement(tag); attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k]; if (v == null || v === false) return;
      if (k === "class") el.className = v;
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else if (k === "value") el.value = v;
      else el.setAttribute(k, v === true ? "" : v);
    });
    (function add(list) {
      for (var i = 0; i < list.length; i++) {
        var c = list[i]; if (c == null || c === false) continue;
        if (Array.isArray(c)) add(c); else el.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
      }
    })(Array.prototype.slice.call(arguments, 2));
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function inr(n) { return n == null ? "—" : "₹" + Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 }); }
  function when(iso) { if (!iso) return "—"; var d = new Date(iso); return isNaN(d) ? "—" : d.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }); }
  var tt; function toast(msg, err) { var t = $("#toast"); t.textContent = msg; t.className = "toast show" + (err ? " err" : ""); clearTimeout(tt); tt = setTimeout(function () { t.className = "toast"; }, 3200); }

  function api(method, path, body) {
    var opt = { method: method, credentials: "same-origin", headers: { Accept: "application/json" } };
    if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers["Content-Type"] = "application/json"; }
    if (method !== "GET") opt.headers["X-HP-CSRF"] = csrf;
    return fetch("/api/admin" + path, opt).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401 && path !== "/login") showLogin("Your session ended. Please sign in again.");
        return { ok: res.ok, status: res.status, data: data };
      });
    }, function () { setLive(false); return { ok: false, status: 0, data: { error: "Can't reach the server. Check your connection." } }; });
  }
  function fail(r) { toast((r.data && r.data.error) || "Something went wrong.", true); }

  /* ---------------- modal ---------------- */
  function modal(title, bodyNode, actions) {
    var d = $("#dlg"); clear(d);
    var acts = h("div", { class: "acts" });
    actions.forEach(function (a) {
      var b = h("button", { class: "btn " + (a.kind || "ghost"), type: "button" }, a.label);
      b.addEventListener("click", function () {
        if (!a.run) return d.close();
        b.disabled = true;
        Promise.resolve(a.run()).then(function (keep) { b.disabled = false; if (keep !== false) d.close(); });
      });
      acts.appendChild(b);
    });
    d.appendChild(h("h2", null, title)); d.appendChild(bodyNode); d.appendChild(acts);
    d.showModal();
    var first = d.querySelector("input, textarea, select"); if (first) first.focus();
    return d;
  }
  function confirmBox(title, text, label, run) {
    modal(title, h("p", { class: "muted" }, text), [{ label: "Cancel" }, { label: label, kind: "danger", run: run }]);
  }
  $("#dlg").addEventListener("click", function (e) { if (e.target === this) this.close(); });

  /* ---------------- login / session ---------------- */
  function showLogin(note) {
    clearInterval(timer); csrf = "";
    $("#app").hidden = true; $("#login").hidden = false;
    $("#loginError").textContent = note || ""; $("#pw").value = ""; $("#pw").focus();
    document.title = "HangerPlayz Admin";
  }
  function showApp() { $("#login").hidden = true; $("#app").hidden = false; buildNav(); go(tab); clearInterval(timer); timer = setInterval(tick, 15000); }

  $("#loginForm").addEventListener("submit", function (e) {
    e.preventDefault(); var btn = $("#loginBtn"); btn.disabled = true; $("#loginError").textContent = "";
    api("POST", "/login", { password: $("#pw").value }).then(function (r) {
      btn.disabled = false;
      if (!r.ok) { $("#loginError").textContent = r.status === 429 ? "Too many attempts. Please wait a few minutes." : (r.data.error || "Sign-in failed."); $("#pw").select(); return; }
      csrf = r.data.csrf; showApp();
    });
  });
  $("#logout").addEventListener("click", function () { api("POST", "/logout", {}).then(function () { showLogin("You have been signed out."); }); });

  /* ---------------- navigation ---------------- */
  var TABS = [["overview", "Overview"], ["payments", "Payments"], ["messages", "Messages"], ["goals", "Milestones & limits"], ["updates", "Updates"], ["site", "Site & links"], ["security", "Security & log"]];
  function buildNav() {
    var nav = $("#nav"); clear(nav);
    TABS.forEach(function (t) {
      var b = h("button", { type: "button", "data-tab": t[0] }, h("span", null, t[1]), h("span", { class: "count", hidden: true, id: "cnt-" + t[0] }));
      b.addEventListener("click", function () { go(t[0]); closeMenu(); });
      nav.appendChild(b);
    });
  }
  function closeMenu() { $("#side").classList.remove("open"); $("#menuBtn").setAttribute("aria-expanded", "false"); }
  $("#menuBtn").addEventListener("click", function () { var o = $("#side").classList.toggle("open"); this.setAttribute("aria-expanded", String(o)); });

  var VIEWS = {};
  function go(name) {
    tab = name;
    document.querySelectorAll("#nav button").forEach(function (b) { b.removeAttribute("aria-current"); if (b.dataset.tab === name) b.setAttribute("aria-current", "page"); });
    $("#tabTitle").textContent = TABS.filter(function (t) { return t[0] === name; })[0][1];
    var v = $("#view"); clear(v); VIEWS[name](v); v.scrollTop = 0; window.scrollTo(0, 0);
  }
  function setLive(ok) { var l = $("#liveState"); l.classList.toggle("off", !ok); $("span", l).textContent = ok ? "Live" : "Offline"; }

  /* Light auto-refresh: badges always; lists only if you're not typing in them. */
  function tick() {
    if (document.hidden || $("#dlg").open) return;
    refreshBadges();
    var typing = document.activeElement && $("#view").contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if (!typing && (tab === "overview" || tab === "payments" || tab === "messages")) VIEWS[tab]($("#view"), true);
  }
  function refreshBadges() {
    return api("GET", "/stats?tz=" + new Date().getTimezoneOffset()).then(function (r) {
      if (!r.ok) return null; setLive(true);
      var p = r.data.pendingPayments, m = r.data.pendingMessages;
      [["payments", p], ["messages", m]].forEach(function (x) { var c = $("#cnt-" + x[0]); if (c) { c.textContent = x[1]; c.hidden = !x[1]; } });
      document.title = (p + m ? "(" + (p + m) + ") " : "") + "HangerPlayz Admin";
      return r.data;
    });
  }

  /* ---------------- Overview ---------------- */
  VIEWS.overview = function (root, quiet) {
    refreshBadges().then(function (s) {
      if (!s) return;
      var frag = h("div");
      function stat(label, val, extra, alert) { return h("div", { class: "stat" + (alert ? " alert" : "") }, h("span", { class: "muted small" }, label), h("b", null, val), extra || null); }
      var goPay = h("button", { type: "button" }, "Review now →"); goPay.addEventListener("click", function () { filt.status = "pending"; go("payments"); });
      var goMsg = h("button", { type: "button" }, "Moderate →"); goMsg.addEventListener("click", function () { filt.msg = "pending"; go("messages"); });
      frag.appendChild(h("div", { class: "grid g4", style: "margin-bottom:18px" },
        stat("Verified supporters", String(s.verifiedSupporters)),
        stat("Verified payments", String(s.verifiedPayments)),
        stat("Verified total", inr(s.verifiedTotal), h("span", { class: "muted small" }, s.showTotal ? "Shown publicly" : "Private (not shown publicly)")),
        stat("Awaiting verification", String(s.pendingPayments), s.pendingPayments ? goPay : null, s.pendingPayments > 0),
        stat("Messages to moderate", String(s.pendingMessages), s.pendingMessages ? goMsg : null, s.pendingMessages > 0)));

      var max = Math.max.apply(null, s.days.map(function (d) { return d.total; }).concat([1]));
      var W = 560, H = 150, bw = W / s.days.length, svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 " + W + " " + (H + 22)); svg.setAttribute("class", "bars"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Verified support per day, last 14 days");
      s.days.forEach(function (d, i) {
        var bh = Math.max(d.total ? 3 : 1, (d.total / max) * H), r = document.createElementNS(svg.namespaceURI, "rect");
        r.setAttribute("x", i * bw + 4); r.setAttribute("y", H - bh); r.setAttribute("width", bw - 8); r.setAttribute("height", bh); r.setAttribute("rx", 4);
        if (!d.total) r.setAttribute("opacity", ".25");
        var t = document.createElementNS(svg.namespaceURI, "title"); t.textContent = d.day + ": " + inr(d.total) + " (" + d.count + " payment" + (d.count === 1 ? "" : "s") + ")"; r.appendChild(t); svg.appendChild(r);
        if (i % 3 === 0 || i === s.days.length - 1) { var tx = document.createElementNS(svg.namespaceURI, "text"); tx.setAttribute("x", i * bw + bw / 2); tx.setAttribute("y", H + 16); tx.setAttribute("text-anchor", "middle"); tx.textContent = d.day.slice(5); svg.appendChild(tx); }
      });
      var next = s.goals.filter(function (g) { return g > s.verifiedSupporters; })[0];
      frag.appendChild(h("div", { class: "grid g2" },
        h("section", { class: "card" }, h("h2", null, "Verified support, last 14 days"), svg, h("p", { class: "muted small" }, "Hover a bar for the amount. Days use your local time.")),
        h("section", { class: "card" }, h("h2", null, "Milestones"),
          h("p", null, next ? "Next goal: " + next + " supporters (" + (next - s.verifiedSupporters) + " to go)." : "Every milestone is unlocked."),
          h("div", { class: "preview" }, s.goals.map(function (g) { return h("span", { class: g <= s.verifiedSupporters ? "ok" : "" }, (g <= s.verifiedSupporters ? "✓ " : "") + g); })),
          h("p", { class: "muted small", style: "margin-top:14px" }, "Counts distinct verified supporters. Each “Anonymous” payment counts as one supporter."))));
      clear(root); root.appendChild(frag);
    });
  };

  /* ---------------- Payments ---------------- */
  function seg(options, current, onPick) {
    var wrap = h("div", { class: "seg", role: "group" });
    options.forEach(function (o) { var b = h("button", { type: "button", "aria-pressed": String(o[0] === current) }, o[1]); b.addEventListener("click", function () { onPick(o[0]); }); wrap.appendChild(b); });
    return wrap;
  }
  function copyBtn(text, label) { var b = h("button", { class: "btn ghost sm", type: "button", title: "Copy" }, label || "Copy"); b.addEventListener("click", function () { (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { toast("Copied"); }, function () { toast("Copy failed", true); }); }); return b; }

  VIEWS.payments = function (root, quiet) {
    var qs = "?status=" + filt.status + "&q=" + encodeURIComponent(filt.q);
    api("GET", "/payments" + qs).then(function (r) {
      if (!r.ok) return fail(r);
      var frag = h("div");
      var search = h("input", { type: "text", placeholder: "Search name, receipt or UTR…", value: filt.q, "aria-label": "Search payments", maxlength: "60" });
      search.addEventListener("keydown", function (e) { if (e.key === "Enter") { filt.q = search.value.trim(); go("payments"); } });
      var add = h("button", { class: "btn primary", type: "button" }, "+ Add payment");
      add.addEventListener("click", addPaymentDialog);
      frag.appendChild(h("div", { class: "toolbar" },
        seg([["pending", "Pending"], ["verified", "Verified"], ["rejected", "Rejected"], ["all", "All"]], filt.status, function (v) { filt.status = v; go("payments"); }),
        h("div", { class: "grow" }, search), add,
        h("a", { class: "btn ghost", href: "/api/admin/export.csv", download: "" }, "Export CSV")));
      if (filt.status === "pending") frag.appendChild(h("p", { class: "muted small" }, "How to verify: open your UPI app or bank statement, find a credit with the same 12-digit UTR and amount, then press Verify. Reject anything you can't find."));
      if (!r.data.length) frag.appendChild(h("div", { class: "empty" }, filt.status === "pending" ? "Nothing waiting for verification. 🎉" : "No payments match."));
      else {
        var tb = h("tbody");
        r.data.forEach(function (p) { tb.appendChild(paymentRow(p)); });
        frag.appendChild(h("div", { class: "tbl-wrap" }, h("table", null, h("thead", null, h("tr", null, ["Receipt", "Supporter", "Amount", "UTR", "Submitted", "Status", "Actions"].map(function (x) { return h("th", { scope: "col" }, x); }))), tb)));
      }
      clear(root); root.appendChild(frag);
    });
  };

  function paymentRow(p) {
    var amountCell = p.status === "verified" && p.verifiedAmount !== p.amount ? h("span", null, inr(p.verifiedAmount), h("div", { class: "muted small" }, "claimed " + inr(p.amount))) : inr(p.status === "verified" ? p.verifiedAmount : p.amount);
    var who = h("td", null, h("div", null, p.name), p.anonymous || p.realName !== p.name ? h("div", { class: "muted small" }, p.anonymous ? "typed: " + (p.realName || "—") : "") : null,
      p.message ? h("div", { class: "muted small" }, "💬 " + p.message.status) : null);
    var act = h("div", { class: "act" });
    if (p.status === "pending") {
      var amt = h("input", { type: "text", inputmode: "decimal", value: String(p.amount), "aria-label": "Verified amount for " + p.receipt });
      var ok = h("button", { class: "btn good sm", type: "button" }, "Verify");
      ok.addEventListener("click", function () {
        ok.disabled = true;
        api("POST", "/payments/" + p.id + "/verify", { amount: amt.value }).then(function (r) { if (!r.ok) { ok.disabled = false; return fail(r); } toast("Verified " + p.receipt); go("payments"); refreshBadges(); });
      });
      var no = h("button", { class: "btn danger sm", type: "button" }, "Reject");
      no.addEventListener("click", function () {
        var note = h("input", { type: "text", maxlength: "200", placeholder: "Reason shown to the supporter (optional)" });
        modal("Reject " + p.receipt + "?", h("div", null, h("p", { class: "muted" }, "The supporter will see “Rejected” with this reason."), h("label", null, "Reason"), note),
          [{ label: "Cancel" }, { label: "Reject", kind: "danger", run: function () { return api("POST", "/payments/" + p.id + "/reject", { note: note.value }).then(function (r) { if (!r.ok) { fail(r); return false; } toast("Rejected"); go("payments"); refreshBadges(); }); } }]);
      });
      act.appendChild(amt); act.appendChild(ok); act.appendChild(no);
    } else {
      var re = h("button", { class: "btn ghost sm", type: "button" }, "Reopen");
      re.addEventListener("click", function () { api("POST", "/payments/" + p.id + "/reopen", {}).then(function (r) { if (!r.ok) return fail(r); toast("Moved back to pending"); go("payments"); refreshBadges(); }); });
      act.appendChild(re);
    }
    var del = h("button", { class: "btn danger sm", type: "button", "aria-label": "Delete " + p.receipt }, "Delete");
    del.addEventListener("click", function () {
      confirmBox("Delete " + p.receipt + "?", "This permanently removes the record" + (p.status === "verified" ? " and takes it off the leaderboard and milestones." : ".") + " This can't be undone.", "Delete",
        function () { return api("DELETE", "/payments/" + p.id).then(function (r) { if (!r.ok) { fail(r); return false; } toast("Deleted"); go("payments"); refreshBadges(); }); });
    });
    act.appendChild(del);
    return h("tr", null,
      h("td", null, h("code", null, p.receipt), h("div", null, h("span", { class: "badge src" }, p.source))),
      who, h("td", null, amountCell),
      h("td", null, p.utr ? h("span", { class: "row" }, h("code", null, p.utr), copyBtn(p.utr, "⧉")) : h("span", { class: "muted" }, "—"), p.note && p.status !== "verified" ? h("div", { class: "warn small" }, p.note) : null),
      h("td", { class: "small" }, when(p.createdAt)),
      h("td", null, h("span", { class: "badge " + p.status }, p.status), p.verifiedAt ? h("div", { class: "muted small" }, when(p.verifiedAt)) : null),
      h("td", null, act));
  }

  function addPaymentDialog() {
    var name = h("input", { type: "text", maxlength: "40", placeholder: "Supporter name" });
    var anon = h("input", { type: "checkbox" }), amount = h("input", { type: "text", inputmode: "decimal", placeholder: "e.g. 100" });
    var msg = h("textarea", { maxlength: "240", placeholder: "Optional message (shown on the wall immediately)" }), note = h("input", { type: "text", maxlength: "200", placeholder: "Private note, e.g. “cash at event”" });
    var err = h("p", { class: "error", role: "alert" });
    anon.addEventListener("change", function () { name.disabled = anon.checked; });
    var body = h("div", { class: "form" }, h("p", { class: "muted small" }, "For support received outside the website (cash, another app…). It is verified immediately."),
      h("div", null, h("label", null, "Name"), name), h("label", { class: "check" }, anon, "Show as Anonymous"),
      h("div", null, h("label", null, "Amount (₹)"), amount), h("div", null, h("label", null, "Message"), msg), h("div", null, h("label", null, "Private note"), note), err);
    modal("Add a verified payment", body, [{ label: "Cancel" }, { label: "Add payment", kind: "primary", run: function () {
      return api("POST", "/payments", { name: name.value, anonymous: anon.checked, amount: amount.value, message: msg.value, note: note.value }).then(function (r) {
        if (!r.ok) { err.textContent = r.data.error || "Failed."; return false; } toast("Added " + r.data.receipt); filt.status = "verified"; go("payments"); refreshBadges();
      });
    } }]);
  }

  /* ---------------- Messages ---------------- */
  VIEWS.messages = function (root) {
    api("GET", "/messages?status=" + filt.msg).then(function (r) {
      if (!r.ok) return fail(r);
      var frag = h("div");
      frag.appendChild(h("div", { class: "toolbar" }, seg([["pending", "To review"], ["approved", "Approved"], ["rejected", "Rejected"], ["all", "All"]], filt.msg, function (v) { filt.msg = v; go("messages"); })));
      frag.appendChild(h("p", { class: "muted small" }, "Approved messages appear on the Community Wall only after their payment is verified. Links are blocked by the server."));
      if (!r.data.length) frag.appendChild(h("div", { class: "empty" }, filt.msg === "pending" ? "No messages waiting for review." : "No messages here."));
      var list = h("div", { class: "list" });
      r.data.forEach(function (m) {
        var acts = h("div", { class: "row" });
        [["approved", "Approve", "good"], ["rejected", "Reject", "danger"], ["pending", "Reset", "ghost"]].forEach(function (a) {
          if (m.status === a[0]) return;
          var b = h("button", { class: "btn " + a[2] + " sm", type: "button" }, a[1]);
          b.addEventListener("click", function () { b.disabled = true; api("POST", "/messages/" + m.id, { status: a[0] }).then(function (x) { if (!x.ok) { b.disabled = false; return fail(x); } toast("Message " + a[0]); go("messages"); refreshBadges(); }); });
          acts.appendChild(b);
        });
        list.appendChild(h("article", { class: "item" },
          h("header", null, h("strong", null, m.name + " · " + inr(m.amount)), h("span", { class: "row" }, h("span", { class: "badge " + m.status }, m.status), h("span", { class: "badge " + m.paymentStatus }, "payment " + m.paymentStatus))),
          h("blockquote", null, m.body),
          h("div", { class: "muted small" }, m.receipt + " · " + when(m.createdAt) + (m.paymentStatus !== "verified" ? " · won't show publicly until the payment is verified" : "")), acts));
      });
      frag.appendChild(list); clear(root); root.appendChild(frag);
    });
  };

  /* ---------------- Milestones & limits ---------------- */
  function loadSettings() { return api("GET", "/settings").then(function (r) { if (!r.ok) { fail(r); return null; } return r.data; }); }
  VIEWS.goals = function (root) {
    loadSettings().then(function (s) {
      if (!s) return;
      var goals = h("input", { type: "text", value: s.milestones.join(", "), "aria-label": "Milestone supporter counts" });
      var prev = h("div", { class: "preview" });
      function drawPrev() { clear(prev); goals.value.split(/[ ,]+/).filter(Boolean).forEach(function (g) { prev.appendChild(h("span", null, g)); }); }
      goals.addEventListener("input", drawPrev); drawPrev();
      var min = h("input", { type: "number", min: "1", value: String(s.limits.min) }), max = h("input", { type: "number", min: "2", value: String(s.limits.max) });
      var total = h("input", { type: "checkbox" }); total.checked = !!s.showTotal;
      var save = h("button", { class: "btn primary", type: "button" }, "Save changes");
      save.addEventListener("click", function () {
        var nums = goals.value.split(/[ ,]+/).filter(Boolean).map(Number);
        save.disabled = true;
        api("PUT", "/settings", { milestones: nums, limits: { min: Number(min.value), max: Number(max.value) }, showTotal: total.checked }).then(function (r) { save.disabled = false; if (!r.ok) return fail(r); toast("Saved. The public site updates automatically."); });
      });
      clear(root);
      root.appendChild(h("div", { class: "grid g2" },
        h("section", { class: "card form" }, h("h2", null, "Community milestones"),
          h("p", { class: "muted small" }, "Supporter counts that unlock goals, separated by commas (e.g. 10, 25, 50). The count is real: distinct verified supporters."),
          h("div", null, h("label", null, "Goals"), goals, prev)),
        h("section", { class: "card form" }, h("h2", null, "Payment limits & privacy"),
          h("div", { class: "cols" }, h("div", null, h("label", null, "Minimum amount (₹)"), min), h("div", null, h("label", null, "Maximum amount (₹)"), max)),
          h("label", { class: "check" }, total, "Show total raised publicly on the site"),
          h("p", { class: "muted small" }, "Limits apply to the website's custom amount and to submitted payments."))));
      root.appendChild(save);
    });
  };

  /* ---------------- Updates ---------------- */
  VIEWS.updates = function (root) {
    api("GET", "/updates").then(function (r) {
      if (!r.ok) return fail(r);
      var add = h("button", { class: "btn primary", type: "button" }, "+ New update"); add.addEventListener("click", function () { updateDialog(null); });
      clear(root);
      root.appendChild(h("div", { class: "toolbar" }, add, h("span", { class: "muted small" }, "The 6 newest visible updates appear in “Latest Updates” on the website.")));
      if (!r.data.length) root.appendChild(h("div", { class: "empty" }, "No updates yet. The site shows clearly-labelled examples until you post one."));
      var list = h("div", { class: "list" });
      r.data.forEach(function (u) {
        var ed = h("button", { class: "btn ghost sm", type: "button" }, "Edit"); ed.addEventListener("click", function () { updateDialog(u); });
        var del = h("button", { class: "btn danger sm", type: "button" }, "Delete");
        del.addEventListener("click", function () { confirmBox("Delete this update?", u.title, "Delete", function () { return api("DELETE", "/updates/" + u.id).then(function (x) { if (!x.ok) { fail(x); return false; } toast("Deleted"); go("updates"); }); }); });
        list.appendChild(h("article", { class: "item" }, h("header", null, h("strong", null, u.title), h("span", { class: "row" }, h("span", { class: "badge src" }, u.tag), u.visible ? null : h("span", { class: "badge pending" }, "hidden"))),
          u.body ? h("p", { class: "muted" }, u.body) : null, h("div", { class: "row" }, h("span", { class: "muted small" }, when(u.date)), ed, del)));
      });
      root.appendChild(list);
    });
  };
  function updateDialog(u) {
    var tag = h("input", { type: "text", maxlength: "20", value: u ? u.tag : "Mod", list: "tags" }), dl = h("datalist", { id: "tags" }, ["Mod", "Plugin", "Video", "Community", "News"].map(function (x) { return h("option", { value: x }); }));
    var title = h("input", { type: "text", maxlength: "100", value: u ? u.title : "" }), body = h("textarea", { maxlength: "400" }); body.value = u ? u.body : "";
    var vis = h("input", { type: "checkbox" }); vis.checked = u ? !!u.visible : true; var err = h("p", { class: "error", role: "alert" });
    modal(u ? "Edit update" : "New update", h("div", { class: "form" }, h("div", null, h("label", null, "Tag"), tag, dl), h("div", null, h("label", null, "Title"), title), h("div", null, h("label", null, "Text"), body), h("label", { class: "check" }, vis, "Visible on the website"), err),
      [{ label: "Cancel" }, { label: "Save", kind: "primary", run: function () {
        return api(u ? "PUT" : "POST", "/updates" + (u ? "/" + u.id : ""), { tag: tag.value, title: title.value, body: body.value, visible: vis.checked }).then(function (r) { if (!r.ok) { err.textContent = r.data.error || "Failed."; return false; } toast("Saved"); go("updates"); });
      } }]);
  }

  /* ---------------- Site & links ---------------- */
  VIEWS.site = function (root) {
    loadSettings().then(function (s) {
      if (!s) return;
      var defaults = (window.HP && HP.config && HP.config.socials) || [];
      var socials = (s.socials || defaults).map(function (x) { return { id: x.id, name: x.name, handle: x.handle || "", blurb: x.blurb || "", url: x.url || "" }; });
      var annOn = h("input", { type: "checkbox" }); annOn.checked = !!s.announcement.enabled;
      var annText = h("input", { type: "text", maxlength: "200", value: s.announcement.text || "", placeholder: "e.g. New Fabric mod drops this Friday!" });
      var rows = h("div");
      function drawRows() {
        clear(rows);
        socials.forEach(function (x, i) {
          function f(label, key, cls, ph) { var inp = h("input", { type: "text", value: x[key], placeholder: ph || "", maxlength: key === "url" ? "300" : "60", "aria-label": x.name + " " + label }); inp.addEventListener("input", function () { x[key] = inp.value; }); return h("div", { class: cls || "" }, h("label", null, label), inp); }
          var rm = h("button", { class: "btn danger sm", type: "button", "aria-label": "Remove " + x.name }, "✕"); rm.addEventListener("click", function () { socials.splice(i, 1); drawRows(); });
          rows.appendChild(h("div", { class: "soc" }, f("Icon id", "id", "", "youtube"), f("Name", "name"), f("Handle", "handle"), f("Short text", "blurb"), f("Link (empty = “coming soon”)", "url", "wide", "https://…"), rm));
        });
      }
      drawRows();
      var addRow = h("button", { class: "btn ghost sm", type: "button" }, "+ Add link"); addRow.addEventListener("click", function () { socials.push({ id: "link", name: "New link", handle: "", blurb: "", url: "" }); drawRows(); });
      var save = h("button", { class: "btn primary", type: "button" }, "Save changes");
      save.addEventListener("click", function () {
        save.disabled = true;
        api("PUT", "/settings", { announcement: { enabled: annOn.checked, text: annText.value }, socials: socials }).then(function (r) { save.disabled = false; if (!r.ok) return fail(r); toast("Saved. Visitors see this on their next page load."); });
      });
      clear(root);
      root.appendChild(h("section", { class: "card form" }, h("h2", null, "Announcement banner"), h("label", { class: "check" }, annOn, "Show a banner at the top of the website"), h("div", null, h("label", null, "Text"), annText)));
      root.appendChild(h("section", { class: "card" }, h("h2", null, "Social links"), h("p", { class: "muted small" }, "Icon ids with built-in icons: modrinth, instagram, youtube, curseforge, discord. Only http(s) links are accepted."), rows, addRow));
      root.appendChild(save);
    });
  };

  /* ---------------- Security & log ---------------- */
  VIEWS.security = function (root) {
    api("GET", "/audit").then(function (r) {
      if (!r.ok) return fail(r);
      var cur = h("input", { type: "password", autocomplete: "current-password" }), nw = h("input", { type: "password", autocomplete: "new-password" }), nw2 = h("input", { type: "password", autocomplete: "new-password" });
      var err = h("p", { class: "error", role: "alert" }), btn = h("button", { class: "btn primary", type: "button" }, "Change password");
      btn.addEventListener("click", function () {
        err.textContent = "";
        if (nw.value !== nw2.value) { err.textContent = "The new passwords don't match."; return; }
        btn.disabled = true;
        api("POST", "/password", { current: cur.value, next: nw.value }).then(function (x) { btn.disabled = false; if (!x.ok) { err.textContent = x.data.error || "Failed."; return; } cur.value = nw.value = nw2.value = ""; toast("Password changed. Other sessions were signed out."); });
      });
      var log = h("div");
      if (!r.data.length) log.appendChild(h("p", { class: "muted" }, "Nothing logged yet."));
      r.data.forEach(function (a) { log.appendChild(h("div", { class: "logrow" }, h("span", { class: "muted" }, when(a.at)), h("code", null, a.action), h("span", null, a.detail))); });
      clear(root);
      root.appendChild(h("div", { class: "grid g2" },
        h("section", { class: "card form" }, h("h2", null, "Change password"), h("p", { class: "muted small" }, "At least 10 characters. Use a password you don't use anywhere else."),
          h("div", null, h("label", null, "Current password"), cur), h("div", null, h("label", null, "New password"), nw), h("div", null, h("label", null, "Repeat new password"), nw2), err, btn),
        h("section", { class: "card" }, h("h2", null, "Good to know"), h("ul", { class: "muted small", style: "padding-left:18px;margin:0" },
          h("li", null, "Sessions live on the server and expire automatically; changing the password signs out all other devices."),
          h("li", null, "Forgot it? On the server run: node server/server.js --reset-admin-password"),
          h("li", null, "Serve the site over HTTPS in production so the session cookie is marked Secure.")))));
      root.appendChild(h("section", { class: "card" }, h("h2", null, "Recent activity"), log));
    });
  };

  /* ---------------- boot ---------------- */
  setLive(true);
  api("GET", "/session").then(function (r) { if (r.ok && r.data.authenticated) { csrf = r.data.csrf; showApp(); } else showLogin(""); });
})();
