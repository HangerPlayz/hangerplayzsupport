/* Payment confirmation: the supporter submits their 12-digit UPI reference (UTR) and gets a
   receipt code. The server records it as PENDING; only the owner (or a signed gateway
   webhook) can verify it. This page never claims success by itself.                       */
(function () {
  var HP = window.HP, h = HP.h, U = HP.utils, KEY = "hp.receipts";

  function store() { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch (e) { return []; } }
  function save(list) { try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 6))); } catch (e) {} }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  function badge(status) {
    var map = { pending: ["warn", "Pending verification"], verified: ["ok", "Verified"], rejected: ["bad", "Rejected"] };
    var m = map[status] || ["warn", status];
    return h("span", { class: "badge " + m[0] }, m[1]);
  }

  function statusBlock(s) {
    var amt = s.status === "verified" && s.verifiedAmount != null ? s.verifiedAmount : s.amount;
    var lines = [
      h("div", { class: "status-line" }, badge(s.status), h("span", { class: "muted small" }, "Receipt " + s.receipt)),
      h("p", { class: "small" }, U.formatINR(amt) + " · submitted " + HP.timeAgo(s.createdAt)),
    ];
    if (s.status === "pending") lines.push(h("p", { class: "small muted" }, "Waiting for the payment to be checked. This updates here automatically; you can close this page and come back with your receipt code."));
    if (s.status === "verified") lines.push(h("p", { class: "small ok-text" }, "Thank you! Your support is verified and now counts on the leaderboard and milestones." + (s.messageStatus === "pending" ? " Your message is waiting for approval." : "")));
    if (s.status === "rejected") lines.push(h("p", { class: "small bad-text" }, "This submission couldn't be verified." + (s.reason ? " Reason: " + s.reason : " Please check the transaction ID and submit again.")));
    return h("div", { class: "status-block" }, lines);
  }

  HP.components.Confirm = function () {
    var form = HP.$("#claimForm"), err = HP.$("#claimError"), submit = HP.$("#claimSubmit");
    var name = HP.$("#claimName"), anon = HP.$("#claimAnon"), amount = HP.$("#claimAmount"), utr = HP.$("#claimUtr"), msg = HP.$("#claimMsg"), count = HP.$("#claimCount");
    var card = HP.$("#receiptCard"), myCard = HP.$("#myReceiptsCard"), myList = HP.$("#myReceipts");
    var amountTouched = false;

    if (!HP.api.online) { // no server => honest disabled state
      err.textContent = "Payment confirmation needs the HangerPlayz server, which isn't reachable right now. Your payment in your UPI app is unaffected; come back to submit the transaction ID.";
      submit.disabled = true;
    }

    // Keep the amount in sync with the amount picked above (until the user edits it themselves).
    HP.onAmount = function (v) { if (!amountTouched && v != null) amount.value = String(v); };
    amount.addEventListener("input", function () { amountTouched = true; });
    anon.addEventListener("change", function () { name.disabled = anon.checked; if (anon.checked) name.value = ""; });
    msg.addEventListener("input", function () { count.textContent = msg.value.length + " / 240"; });
    utr.addEventListener("input", function () { utr.value = utr.value.replace(/[^\d ]/g, ""); });

    function fail(text, el) { err.textContent = text; (el || submit).focus(); }

    form.addEventListener("submit", function (e) {
      e.preventDefault(); err.textContent = "";
      var lim = HP.config.payment;
      if (!anon.checked && name.value.trim().length < 2) return fail("Please enter your name (2+ characters), or tick “Anonymous”.", name);
      var a = U.validateAmount(amount.value, { min: lim.minAmount, max: lim.maxAmount });
      if (!a.ok) return fail(a.error || "Enter the amount you paid.", amount);
      var ref = utr.value.replace(/\s+/g, "");
      if (!/^\d{12}$/.test(ref)) return fail("The UPI reference (UTR) must be exactly 12 digits.", utr);

      submit.disabled = true; submit.classList.add("loading");
      HP.api.post("/claims", { name: name.value, anonymous: anon.checked, amount: a.value, utr: ref, message: msg.value }).then(function (r) {
        submit.classList.remove("loading"); submit.disabled = !HP.api.online;
        if (!r.ok) { err.textContent = (r.data && r.data.error) || "Something went wrong. Please try again."; return; }
        var rec = { receipt: r.data.receipt, amount: a.value, createdAt: new Date().toISOString(), status: "pending" };
        var list = store(); list.unshift(rec); save(list);
        showReceipt(rec); renderMine(); form.reset(); count.textContent = "0 / 240"; name.disabled = false; amountTouched = false;
        HP.toast("Submitted! Keep your receipt code.");
      });
    });

    function showReceipt(rec) {
      clear(card); card.hidden = false; card.classList.remove("pop"); void card.offsetWidth; card.classList.add("pop");
      var copy = h("button", { type: "button", class: "btn btn-ghost btn-sm", html: HP.icons.copy + " Copy" });
      copy.addEventListener("click", function () { HP.copy(rec.receipt, "Receipt code copied"); });
      card.appendChild(h("div", { class: "receipt-ico", html: HP.icons.receipt }));
      card.appendChild(h("h3", null, "Submission received"));
      card.appendChild(h("p", { class: "muted small" }, "Your receipt code. Keep it to check the status any time:"));
      card.appendChild(h("div", { class: "receipt-code" }, h("code", null, rec.receipt), copy));
      card.appendChild(statusBlock({ receipt: rec.receipt, status: "pending", amount: rec.amount, createdAt: rec.createdAt }));
      card.scrollIntoView({ behavior: HP.reducedMotion() ? "auto" : "smooth", block: "nearest" });
    }

    /* --- my receipts (this device) + auto-refresh of pending ones --- */
    function renderMine() {
      var list = store(); myCard.hidden = !list.length; clear(myList);
      list.forEach(function (r) {
        myList.appendChild(h("li", null, h("code", null, r.receipt), h("span", { class: "small muted" }, U.formatINR(r.amount)), badge(r.status)));
      });
    }
    function refreshMine() {
      var list = store(), pending = list.filter(function (r) { return r.status === "pending"; });
      if (!pending.length || !HP.api.online) return;
      Promise.all(pending.map(function (r) { return HP.api.get("/claims/" + r.receipt); })).then(function (res) {
        var changed = false, verified = false;
        res.forEach(function (s, i) {
          if (s && s.status && s.status !== pending[i].status) {
            changed = true; pending[i].status = s.status; if (s.status === "verified") verified = true;
            if (!card.hidden && card.textContent.indexOf(s.receipt) !== -1) { var old = HP.$(".status-block", card); if (old) old.replaceWith(statusBlock(s)); }
          }
        });
        if (changed) { save(list); renderMine(); HP.toast(verified ? "Your payment was verified. Thank you!" : "A submission was reviewed.", verified ? "" : "warn"); if (verified) HP.live.tick(); }
      });
    }
    HP.live.add(refreshMine);
    renderMine(); refreshMine();

    /* --- manual status check --- */
    var sForm = HP.$("#statusForm"), sCode = HP.$("#statusCode"), sOut = HP.$("#statusResult");
    sForm.addEventListener("submit", function (e) {
      e.preventDefault(); clear(sOut);
      var code = sCode.value.trim().toUpperCase();
      if (!/^HP-[A-Z2-9]{8}$/.test(code)) { sOut.appendChild(h("p", { class: "error" }, "Enter a code like HP-ABCD2345.")); return; }
      HP.api.get("/claims/" + code).then(function (s) {
        if (!s) sOut.appendChild(h("p", { class: "error" }, HP.api.online ? "No payment found for that code." : "Can't reach the server right now."));
        else sOut.appendChild(statusBlock(s));
      });
    });
  };
})();
