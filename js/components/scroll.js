/* Smooth scrolling system: eased anchor scrolling, parallax, reveal variants.
   - One rAF loop, cancelled by any user input (wheel/touch/keys).
   - Reduced-motion users get instant jumps and no parallax.                         */
(function () {
  var HP = window.HP, raf = 0, active = false;

  function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; } // easeInOutCubic
  function offset() { return (parseInt(getComputedStyle(document.documentElement).getPropertyValue("--nav-h"), 10) || 68) + 8; }
  function cancel() { if (active) { cancelAnimationFrame(raf); active = false; } }

  /** Scroll to an element, selector or absolute y. Returns a Promise that resolves when done. */
  HP.scrollTo = function (target, extraOffset) {
    return new Promise(function (resolve) {
      var el = typeof target === "string" ? document.querySelector(target) : target;
      var max = document.documentElement.scrollHeight - window.innerHeight;
      var y = typeof target === "number" ? target : el ? el.getBoundingClientRect().top + window.scrollY - offset() - (extraOffset || 0) : 0;
      y = Math.max(0, Math.min(y, max));
      cancel();
      var from = window.scrollY, dist = y - from;
      if (HP.reducedMotion() || Math.abs(dist) < 3) { window.scrollTo(0, y); return resolve(); }
      var dur = Math.max(450, Math.min(1250, 380 + Math.abs(dist) * 0.32)), t0 = null;
      active = true;
      (function step(t) {
        if (!active) return resolve();
        if (t0 === null) t0 = t;
        var k = Math.min(1, (t - t0) / dur);
        window.scrollTo(0, from + dist * ease(k));
        if (k < 1) raf = requestAnimationFrame(step); else { active = false; resolve(); }
      })(performance.now());
    });
  };

  HP.components.SmoothScroll = function () {
    ["wheel", "touchstart", "mousedown", "keydown"].forEach(function (ev) { window.addEventListener(ev, cancel, { passive: true }); });

    document.addEventListener("click", function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target.closest && e.target.closest('a[href^="#"]');
      if (!a) return;
      var hash = a.getAttribute("href");
      var el = hash === "#" ? null : document.getElementById(hash.slice(1));
      if (hash !== "#" && !el) return;
      e.preventDefault();
      HP.scrollTo(el || 0).then(function () {
        if (el) { if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1"); el.focus({ preventScroll: true }); }
        try { history.replaceState(null, "", hash === "#" ? location.pathname : hash); } catch (err) {}
      });
    });

    /* Parallax: [data-parallax="0.07"] drifts slower/faster than the page while on screen.
       Uses the individual `translate` property so it never fights element animations. */
    if (HP.reducedMotion()) return;
    var items = HP.$$("[data-parallax]").map(function (el) { return { el: el, k: parseFloat(el.dataset.parallax) || 0 }; });
    if (!items.length) return;
    var ticking = false;
    function update() {
      ticking = false;
      var vh = window.innerHeight;
      items.forEach(function (it) {
        var r = it.el.parentNode.getBoundingClientRect();
        if (r.bottom < -200 || r.top > vh + 200) return;
        it.el.style.translate = "0 " + ((r.top + r.height / 2 - vh / 2) * -it.k).toFixed(1) + "px";
      });
    }
    window.addEventListener("scroll", function () { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    window.addEventListener("resize", update, { passive: true });
    update();
  };
})();
