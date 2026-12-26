// Ported from the WordPress theme "kyyba-studios" (assets/js, via LiteSpeed bundle).
// Vanilla DOM code that powers reveal animations, parallax, nav, FAQ, gallery
// lightbox, etc. on the migrated HTML. Called by <LegacyRuntime/> after each
// page renders. Global listeners are only attached once.
//
// Changes vs. the original:
//  - initBook (old fake booking wizard) removed — real booking lives at /booking
//  - initNewsletter posts to the Node backend instead of alert("placeholder")
//  - initSiteForms / initPodcastPopup replace the Thryv contact form and the
//    WordPress Popup Maker podcast form

let globalsBound = false;

function initThemeToggle() {
  document.querySelectorAll("[data-theme-toggle]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var html = document.documentElement;
      var next =
        html.getAttribute("data-theme") === "dark" ? "light" : "dark";
      html.setAttribute("data-theme", next);
      try {
        localStorage.setItem("km-theme", next);
      } catch {}
    });
  });
}
function initReveal() {
  var els = document.querySelectorAll(".reveal");
  if (!els.length) return;
  if (!("IntersectionObserver" in window)) {
    els.forEach(function (el) {
      el.classList.add("in");
    });
    return;
  }
  var io = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) {
          e.target.classList.add("in");
          io.unobserve(e.target);
        }
      });
    },
    { rootMargin: "-10% 0px -8% 0px", threshold: 0.05 },
  );
  els.forEach(function (el) {
    io.observe(el);
  });
}
function initParallax() {
  var els = document.querySelectorAll("[data-parallax]");
  if (!els.length) return;
  var raf = 0;
  function update() {
    var wh = window.innerHeight;
    els.forEach(function (el) {
      var speed = parseFloat(el.getAttribute("data-parallax")) || 0.18;
      var rect = el.getBoundingClientRect();
      var center = rect.top + rect.height / 2;
      var dy = (center - wh / 2) * -speed;
      el.style.transform = "translate3d(0, " + dy.toFixed(1) + "px, 0)";
    });
  }
  function onScroll() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(update);
  }
  update();
  window.addEventListener("scroll", onScroll, { passive: !0 });
}
function initScrolly() {
  document
    .querySelectorAll("[data-scrolly]:not(.kyyba-scrolly)")
    .forEach(function (root) {
      var imgs = root.querySelectorAll(".scrolly-img");
      var steps = root.querySelectorAll(".scrolly-step");
      var fill = root.querySelector(".scrolly-rail-fill");
      if (!steps.length || !("IntersectionObserver" in window)) return;
      var io = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (e) {
            if (!e.isIntersecting) return;
            var idx = parseInt(e.target.getAttribute("data-idx"), 10);
            imgs.forEach(function (img) {
              img.classList.toggle(
                "is-active",
                parseInt(img.getAttribute("data-idx"), 10) === idx,
              );
            });
            if (fill)
              fill.style.height = ((idx + 1) / steps.length) * 100 + "%";
          });
        },
        { rootMargin: "-45% 0px -45% 0px", threshold: 0 },
      );
      steps.forEach(function (s) {
        io.observe(s);
      });
    });
}
function initFaq() {
  document.querySelectorAll("[data-faq]").forEach(function (faq) {
    faq.querySelectorAll(".faq-q").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var item = btn.closest(".faq-item");
        var wasOpen = item.classList.contains("open");
        faq.querySelectorAll(".faq-item").forEach(function (it) {
          it.classList.remove("open");
          var q = it.querySelector(".faq-q");
          if (q) q.setAttribute("aria-expanded", "false");
        });
        if (!wasOpen) {
          item.classList.add("open");
          btn.setAttribute("aria-expanded", "true");
        }
      });
    });
  });
}
function initGallery() {
  var grid = document.getElementById("gal-grid");
  if (!grid) return;
  var chips = document.querySelectorAll(".gal-chip");
  var lightbox = document.getElementById("lightbox");
  var current = -1;
  function visibleItems() {
    return Array.prototype.filter.call(
      grid.querySelectorAll(".gal-item"),
      function (it) {
        return !it.classList.contains("is-hidden");
      },
    );
  }
  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      var tag = chip.getAttribute("data-tag");
      chips.forEach(function (c) {
        c.classList.toggle("is-active", c === chip);
      });
      grid.querySelectorAll(".gal-item").forEach(function (it) {
        it.classList.toggle(
          "is-hidden",
          tag !== "all" && it.getAttribute("data-tag") !== tag,
        );
      });
    });
  });
  if (!lightbox) return;
  var lbImg = lightbox.querySelector(".lb-img");
  var lbCaption = lightbox.querySelector(".lb-caption");
  var lbCount = lightbox.querySelector(".lb-count");
  function pad(n) {
    return String(n).padStart(2, "0");
  }
  function show(idx) {
    var items = visibleItems();
    if (!items.length) return;
    current = ((idx % items.length) + items.length) % items.length;
    var it = items[current];
    lbImg.src = it.getAttribute("data-src");
    lbImg.alt = it.getAttribute("data-caption") || "";
    lbCaption.textContent = it.getAttribute("data-caption") || "";
    lbCount.textContent = pad(current + 1) + " / " + pad(items.length);
    lightbox.hidden = !1;
  }
  function close() {
    lightbox.hidden = !0;
    current = -1;
  }
  grid.addEventListener("click", function (e) {
    var item = e.target.closest(".gal-item");
    if (!item) return;
    show(visibleItems().indexOf(item));
  });
  lightbox.addEventListener("click", function (e) {
    if (e.target === lightbox) close();
  });
  lightbox.querySelector(".lb-close").addEventListener("click", close);
  lightbox.querySelector(".lb-prev").addEventListener("click", function () {
    show(current - 1);
  });
  lightbox.querySelector(".lb-next").addEventListener("click", function () {
    show(current + 1);
  });
  window.addEventListener("keydown", function (e) {
    if (lightbox.hidden) return;
    if (e.key === "Escape") close();
    if (e.key === "ArrowLeft") show(current - 1);
    if (e.key === "ArrowRight") show(current + 1);
  });
}
function initJournalFilter() {
  var chips = document.querySelectorAll(".jr-chip");
  var cards = document.querySelectorAll("[data-jr-card]");
  if (!chips.length || !cards.length) return;
  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      var cat = chip.getAttribute("data-cat");
      chips.forEach(function (c) {
        c.classList.toggle("is-active", c === chip);
      });
      cards.forEach(function (card) {
        card.hidden = cat !== "all" && card.getAttribute("data-cat") !== cat;
      });
    });
  });
}
function initContact() {
  var form = document.getElementById("ct-form");
  if (!form) return;
  var done = document.getElementById("ct-done");
  var topicInput = document.getElementById("ct-topic");
  var chips = document.querySelectorAll(".ct-chip");
  function setTopic(topic) {
    var found = !1;
    chips.forEach(function (c) {
      var is = c.getAttribute("data-topic") === topic;
      c.classList.toggle("is-active", is);
      if (is) found = !0;
    });
    if (found && topicInput) topicInput.value = topic;
  }
  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      setTopic(chip.getAttribute("data-topic"));
    });
  });
  try {
    var q = new URLSearchParams(window.location.search).get("topic");
    if (q) setTopic(q);
  } catch {}
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    form.hidden = !0;
    if (done) done.hidden = !1;
  });
}
function initNavDropdown() {
  var trigger = document.querySelector(".nav-dropdown-trigger");
  if (!trigger) return;
  trigger.addEventListener("click", function () {
    var expanded = trigger.getAttribute("aria-expanded") === "true";
    trigger.setAttribute("aria-expanded", String(!expanded));
  });
  document.addEventListener("click", function (e) {
    if (!trigger.closest(".nav-dropdown-wrap").contains(e.target)) {
      trigger.setAttribute("aria-expanded", "false");
    }
  });
}
function initMobileNav() {
  var burger = document.querySelector(".nav-hamburger");
  var drawer = document.getElementById("mob-nav");
  if (!burger || !drawer) return;
  var overlay = drawer.querySelector(".mob-nav-overlay");
  var closeBtn = drawer.querySelector(".mob-nav-close");
  function open() {
    burger.classList.add("is-open");
    burger.setAttribute("aria-expanded", "true");
    drawer.classList.add("is-open");
    drawer.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
  }
  function close() {
    burger.classList.remove("is-open");
    burger.setAttribute("aria-expanded", "false");
    drawer.classList.remove("is-open");
    drawer.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
  }
  burger.addEventListener("click", open);
  if (closeBtn) closeBtn.addEventListener("click", close);
  if (overlay) overlay.addEventListener("click", close);
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") close();
  });
  drawer.querySelectorAll("a").forEach(function (a) {
    a.addEventListener("click", close);
  });
}
function initNewsletter() {
  document.querySelectorAll("[data-newsletter]").forEach(function (form) {
    if (form.dataset.bound) return;
    form.dataset.bound = "1";
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      const fields = Object.fromEntries(new FormData(form).entries());
      const btn = form.querySelector("button, [type=submit]");
      if (btn) btn.disabled = true;
      try {
        const res = await fetch("/api/forms/newsletter/", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ page: location.pathname, fields }),
        });
        form.innerHTML = res.ok
          ? '<p class="mono" style="color:var(--accent)">You’re on the list. Thanks!</p>'
          : '<p class="mono">Something went wrong — please try again.</p>';
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  });
}

// Site forms → POST /api/forms/<name>/ (stored as leads in the admin, studio is emailed).
// Markup: <form data-kyyba-form="contact"> … <input name="website" hidden> (honeypot) …
async function submitSiteForm(form) {
  var name = form.getAttribute("data-kyyba-form");
  var btn = form.querySelector("[type=submit]");
  var status = form.querySelector("[data-form-status]");
  var data = new FormData(form);
  var website = String(data.get("website") || "");
  data.delete("website");
  var fields = {};
  data.forEach(function (v, k) {
    v = String(v).trim();
    if (v) fields[k] = v;
  });
  if (btn) btn.disabled = true;
  if (status) status.textContent = "Sending…";
  try {
    var res = await fetch("/api/forms/" + encodeURIComponent(name) + "/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ page: location.pathname, fields: fields, website: website }),
    });
    if (!res.ok) throw new Error(String(res.status));
    var done = form.getAttribute("data-done") || "Thanks — we got your message and will get back to you shortly.";
    form.innerHTML = '<p class="kf-done" role="status">' + done.replace(/</g, "&lt;") + "</p>";
    if (window.dataLayer) window.dataLayer.push({ event: "form_submit", form_name: name });
  } catch {
    if (status) status.textContent = "Something went wrong — please try again, or call +1 404-623-5439.";
    if (btn) btn.disabled = false;
  }
}
function initSiteForms() {
  document.querySelectorAll("form[data-kyyba-form]").forEach(function (form) {
    if (form.dataset.bound) return;
    form.dataset.bound = "1";
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (form.reportValidity && !form.reportValidity()) return;
      submitSiteForm(form);
    });
  });
}

// "Book the Podcast Lounge" popup (was Popup Maker + Fluent Forms on WordPress),
// opened by any .kms-open-booking link.
var PODCAST_FORM =
  '<form data-kyyba-form="podcast-booking" class="kf" data-done="Thanks! Your podcast session request is in — we’ll confirm availability shortly.">' +
  '<div class="kf-grid">' +
  '<label>Full Name<input name="name" required maxlength="120" autocomplete="name"></label>' +
  '<label>Phone Number<input name="phone" type="tel" required maxlength="40" autocomplete="tel"></label>' +
  '<label>Recording Format<select name="format" required><option value="">Select…</option><option>Audio only</option><option>Video podcast</option><option>Livestream</option><option>Not sure yet</option></select></label>' +
  '<label>Session Duration<select name="duration" required><option value="">Select…</option><option>1 hour</option><option>2 hours</option><option>3 hours</option><option>4+ hours</option></select></label>' +
  '<label>Email<input name="email" type="email" required maxlength="200" autocomplete="email"></label>' +
  '<label>Podcast / Brand Name<input name="brand" maxlength="200"></label>' +
  '<label>Preferred Date<input name="date" type="date"></label>' +
  '<label>Number of Guests<input name="guests" type="number" min="1" max="20"></label>' +
  "</div>" +
  '<input name="website" tabindex="-1" autocomplete="off" class="kf-hp" aria-hidden="true">' +
  '<button type="submit" class="btn btn-primary">Request my session</button>' +
  '<p class="kf-status" data-form-status aria-live="polite"></p>' +
  "</form>";
function openPodcastPopup() {
  var dlg = document.getElementById("kf-podcast");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "kf-podcast";
    dlg.className = "kf-dialog";
    dlg.setAttribute("aria-labelledby", "kf-podcast-title");
    dlg.innerHTML =
      '<button type="button" class="kf-close" aria-label="Close">×</button>' +
      '<h2 id="kf-podcast-title">Book the Podcast Lounge</h2>' +
      "<p>Tell us about your show and we’ll lock in your session.</p>" +
      PODCAST_FORM;
    dlg.querySelector(".kf-close").addEventListener("click", function () {
      dlg.close();
    });
    dlg.addEventListener("click", function (e) {
      if (e.target === dlg) dlg.close();
    });
    document.body.appendChild(dlg);
    initSiteForms();
  }
  dlg.showModal();
}
function initPodcastPopup() {
  document.querySelectorAll(".kms-open-booking").forEach(function (a) {
    if (a.dataset.bound) return;
    a.dataset.bound = "1";
    a.addEventListener("click", function (e) {
      e.preventDefault();
      openPodcastPopup();
    });
  });
}

/** Re-runnable per page; global (document/window) listeners bind once. */
export function bootLegacyTheme() {
  initReveal();
  initParallax();
  initScrolly();
  initFaq();
  initGallery();
  initJournalFilter();
  initNewsletter();
  initContact();
  initSiteForms();
  initPodcastPopup();
  if (!globalsBound) {
    globalsBound = true;
    initThemeToggle();
    initNavDropdown();
    initMobileNav();
  }
}
