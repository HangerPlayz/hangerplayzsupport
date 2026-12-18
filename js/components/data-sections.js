/* Live public sections: Leaderboard, Recent Support, Milestones (+hero stats), Community Wall, Updates.
   All data comes from the server and only contains VERIFIED / APPROVED records.
   - Each section re-renders only when its data actually changed (no flicker on polling).
   - New entries get a brief highlight. All text is inserted with textContent (HP.h).      */
(function () {
  var HP = window.HP, h = HP.h, U = HP.utils;

  function str(v, max) { return String(v == null ? "" : v).slice(0, max || 200); }
  function num(v) { var n = Number(v); return isFinite(n) && n >= 0 ? n : 0; }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function empty(iconName, title, text) {
    return h("div", { class: "empty" }, h("div", { class: "ico", html: HP.icons[iconName] }), h("h3", null, title), h("p", null, text));
  }
  var OFFLINE = "Live data isn't available right now, so nothing is shown. Nothing on this page is made up.";

  /** Build a loader that fetches `path`, skips re-render when unchanged and ignores transient failures. */
  function liveSection(path, render) {
    var sig = null, seen = {};
    function load() {
      return HP.api.get(path).then(function (data) {
        if (data === null && sig !== null) return;            // keep what's on screen if a refresh fails
        var s = JSON.stringify(data);
        if (s === sig) return;
        var first = sig === null; sig = s;
        render(data, { first: first, seen: seen, isNew: function (k) { var n = !first && !seen[k]; seen[k] = 1; return n; } });
        HP.$$("[data-live]").forEach(function (b) { b.hidden = !HP.api.online; });
      });
    }
    HP.live.add(load);
    return load();
  }

  /* ---------------- Leaderboard ---------------- */
  HP.components.Leaderboard = function () {
    var root = HP.$("#leaderboardBody"), note = HP.$("#leaderboardNote");
    return liveSection("/leaderboard", function (data, ctx) {
      clear(root); note.textContent = "";
      var rows = arr(data).map(function (r) { return { name: str(r.name || "Anonymous", 40), total: num(r.total), message: str(r.message, 140), n: num(r.donations) }; })
        .filter(function (r) { return r.total > 0; }).slice(0, 25);
      if (!rows.length) {
        root.appendChild(data === null ? empty("trophy", "Leaderboard unavailable", OFFLINE)
          : empty("trophy", "No verified supporters yet", "Be the first name on the Hall of Supporters."));
        return;
      }
      var top = h("div", { class: "lb-top", "data-n": String(Math.min(rows.length, 3)) });
      rows.slice(0, 3).forEach(function (r, i) {
        var fresh = ctx.isNew("lb|" + r.name + "|" + r.total);
        top.appendChild(h("article", { class: "lb-card lb-" + (i + 1) + (ctx.first ? " anim-in" : "") + (fresh ? " flash" : ""), style: "--d:" + i * 120 + "ms" },
          i === 0 ? h("span", { class: "crown", html: HP.icons.trophy, "aria-hidden": "true" }) : null,
          h("span", { class: "rank", "aria-label": "Rank " + (i + 1) }, String(i + 1)),
          h("div", { class: "name" }, r.name),
          h("div", { class: "total" }, U.formatINR(r.total)),
          r.n > 1 ? h("div", { class: "msg" }, r.n + " contributions") : null,
          r.message ? h("p", { class: "msg" }, "“" + r.message + "”") : null));
      });
      root.appendChild(top);
      if (rows.length > 3) {
        var list = h("ol", { class: "lb-list" });
        rows.slice(3).forEach(function (r, i) {
          var fresh = ctx.isNew("lb|" + r.name + "|" + r.total);
          list.appendChild(h("li", { class: "lb-row" + (ctx.first ? " anim-in" : "") + (fresh ? " flash" : ""), style: "--d:" + (360 + i * 60) + "ms" },
            h("span", { class: "rank" }, String(i + 4)),
            h("div", null, h("div", { class: "name" }, r.name), r.message ? h("div", { class: "msg" }, "“" + r.message + "”") : null),
            h("span", { class: "total" }, U.formatINR(r.total))));
        });
        root.appendChild(list);
      }
    });
  };

  /* ---------------- Recent support (+ "latest supporter" stat) ---------------- */
  HP.components.RecentSupporters = function () {
    var root = HP.$("#recentBody"), latest = HP.$("#statLatest");
    return liveSection("/recent", function (data, ctx) {
      clear(root);
      var items = arr(data).slice(0, 10).map(function (r) { return { name: str(r.name || "Anonymous", 40), amount: num(r.amount), date: r.date, message: str(r.message, 140) }; }).filter(function (r) { return r.amount > 0; });
      latest.textContent = items.length ? items[0].name : "—";
      if (!items.length) {
        root.appendChild(data === null ? empty("heart", "Recent support unavailable", OFFLINE) : empty("heart", "Be the first to support HangerPlayz!", "Verified contributions will show up here."));
        return;
      }
      var list = h("ul", { class: "recent-list" });
      items.forEach(function (r, i) {
        var fresh = ctx.isNew("rc|" + r.name + "|" + r.date);
        list.appendChild(h("li", { class: "recent-item" + (ctx.first ? " anim-in" : "") + (fresh ? " flash" : ""), style: "--d:" + i * 60 + "ms" },
          h("span", { class: "avatar", "aria-hidden": "true" }, r.name.charAt(0).toUpperCase()),
          h("div", null, h("div", { class: "who" }, r.name), h("div", { class: "meta" }, HP.timeAgo(r.date)), r.message ? h("div", { class: "says" }, r.message) : null),
          h("span", { class: "amt-out" }, U.formatINR(r.amount))));
      });
      root.appendChild(list);
    });
  };

  /* ---------------- Milestones (+ hero stat tiles) ---------------- */
  HP.components.Milestones = function () {
    var root = HP.$("#milestoneBody"), lastPct = 0, lastCount = 0;
    var sS = HP.$("#statSupporters"), sN = HP.$("#statNext"), sT = HP.$("#statTotal"), tile = HP.$("#statTotalTile");
    return liveSection("/milestones", function (data, ctx) {
      var live = data && typeof data === "object", demo = false, count = 0, goals = HP.config.milestones;
      if (live) { count = Math.floor(num(data.verifiedSupporters)); if (Array.isArray(data.goals) && data.goals.length) goals = data.goals; }
      else if (HP.config.demo.enabled) { count = HP.config.demo.supporterCount; demo = true; live = true; }

      var next = U.nextMilestoneIndex(count, goals), pct = U.milestoneProgress(count, goals);
      clear(root);
      root.appendChild(h("div", { class: "ms-top" },
        h("div", null,
          h("div", { class: "ms-count" }, h("span", { class: "ms-num" }, String(lastCount)), " verified supporter" + (count === 1 ? "" : "s")),
          next >= 0 ? h("div", { class: "muted small" }, "Next milestone: " + goals[next] + " supporters (" + (goals[next] - count) + " to go)") : h("div", { class: "muted small" }, "All milestones unlocked. Thank you!")),
        demo ? h("span", { class: "badge demo" }, "DEMO DATA — not real supporters") : null));

      var track = h("div", { class: "ms-track", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(goals[goals.length - 1]), "aria-valuenow": String(count), "aria-label": "Verified supporters toward the next milestone" });
      var fill = h("div", { class: "ms-fill" }); fill.style.width = lastPct + "%";
      track.appendChild(fill);
      goals.forEach(function (g, i) {
        var unlocked = count >= g, isNext = i === next;
        track.appendChild(h("div", { class: "ms-node" + (unlocked ? " unlocked" : "") + (isNext ? " next" : ""), style: "left:" + ((i + 1) / goals.length) * 100 + "%" },
          h("span", { class: "ms-dot", html: unlocked ? HP.icons.check : isNext ? HP.icons.star : HP.icons.lock }),
          h("span", { class: "ms-label" },
            h("span", { class: "ms-long" }, i === 0 ? "First " + g + " supporters" : g + " supporters"), h("span", { class: "ms-short", "aria-hidden": "true" }, String(g)),
            h("span", { class: "ms-tag" }, unlocked ? "Unlocked" : isNext ? "Next up" : "Locked"))));
      });
      root.appendChild(track);
      root.appendChild(h("p", { class: "ms-note small muted" }, live ? "Counts only verified supporters. Updates automatically." : OFFLINE));

      // animate the bar + counter from the previous values to the new ones
      var numEl = HP.$(".ms-num", root), from = lastCount, fromPct = lastPct;
      function go() { void fill.offsetWidth; fill.style.width = pct + "%"; HP.countTo(numEl, from, count, 1100); }
      // First paint waits until the card scrolls into view (so the count-up is seen); later live updates apply at once.
      if (HP.reducedMotion() || !("IntersectionObserver" in window) || !ctx.first) go();
      else new IntersectionObserver(function (en, io) { if (en[0].isIntersecting) { io.disconnect(); requestAnimationFrame(go); } }, { threshold: 0.35 }).observe(track);
      numEl.textContent = String(from);
      lastCount = count; lastPct = pct;

      // hero stat tiles
      if (live) {
        HP.countTo(sS, num(sS.dataset.v), count, 1100); sS.dataset.v = count;
        sN.textContent = next >= 0 ? goals[next] + " supporters" : "All unlocked";
        if (typeof data.totalRaised === "number") { tile.hidden = false; sT.textContent = U.formatINR(data.totalRaised); } else tile.hidden = true;
      } else { sS.textContent = "—"; sN.textContent = "—"; tile.hidden = true; }
    });
  };

  /* ---------------- Community wall ---------------- */
  HP.components.CommunityWall = function () {
    var root = HP.$("#wallBody");
    return liveSection("/wall", function (data, ctx) {
      clear(root);
      var items = arr(data).slice(0, 60).map(function (r) { return { name: str(r.name || "Anonymous", 40), message: str(r.message, 240), date: r.date }; }).filter(function (r) { return r.message.trim(); });
      if (!items.length) {
        root.appendChild(data === null ? empty("chat", "Wall unavailable", OFFLINE) : empty("chat", "No messages yet", "Approved messages from verified supporters will appear here."));
        return;
      }
      var grid = h("div", { class: "wall-grid" });
      items.forEach(function (r, i) {
        var fresh = ctx.isNew("wl|" + r.name + "|" + r.date);
        grid.appendChild(h("article", { class: "wall-card" + (ctx.first ? " anim-in" : "") + (fresh ? " flash" : ""), style: "--d:" + (i % 6) * 80 + "ms" },
          h("blockquote", null, "“" + r.message + "”"),
          h("div", { class: "by" }, h("span", { class: "avatar sm", "aria-hidden": "true" }, r.name.charAt(0).toUpperCase()), h("strong", null, r.name), h("span", null, HP.timeAgo(r.date)))));
      });
      root.appendChild(grid);
    });
  };

  /* ---------------- Latest updates ---------------- */
  HP.components.Updates = function () {
    var root = HP.$("#updatesBody");
    return liveSection("/updates", function (data) {
      clear(root);
      var items = arr(data).slice(0, 6).map(function (u) { return { tag: str(u.tag || "News", 20), title: str(u.title, 100), body: str(u.body, 400), date: HP.fmtDate(u.date) }; }).filter(function (u) { return u.title; });
      var example = false;
      if (!items.length) { items = HP.config.updatesExamples; example = true; }
      if (example) root.appendChild(h("p", { class: "example-flag" }, h("span", { class: "badge demo" }, "EXAMPLE PLACEHOLDERS — post real updates from the admin dashboard")));
      var grid = h("div", { class: "update-grid" });
      items.forEach(function (u, i) {
        grid.appendChild(h("article", { class: "card update-card", style: "--d:" + i * 90 + "ms" },
          h("span", { class: "tag" }, u.tag), h("h3", null, u.title), h("p", null, u.body), h("span", { class: "date" }, u.date)));
      });
      root.appendChild(grid);
    });
  };
})();
