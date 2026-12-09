/* Spam protection for the quote forms (contact, contacto, landing, mockup,
 * model-home, controller-upgrade). Real people see no difference.
 *
 *  - caught(honeypotInput, source): true for a bot (the hidden honeypot field
 *    is filled, or the form was sent under 3 seconds after the page opened).
 *    The page then shows a fake success. The catch is logged server-side
 *    (contact_spam) by POST /api/lead; nothing is saved or sent as a lead.
 *  - add(db, doc): saves a lead. With no Turnstile key (today) this is exactly
 *    db.collection('contact_submissions').add(doc), as before. With a key, it
 *    posts to /api/lead with a Turnstile token (same document, same emails),
 *    and falls back to the direct write if that call fails.
 *
 * TO TURN ON CLOUDFLARE TURNSTILE: put the site key below (one place), set the
 * TURNSTILE_SECRET Firebase secret, flip TURNSTILE_SECRET_SET in
 * functions/src/submitLead.ts, and deploy hosting + functions.
 */
(function () {
  'use strict';

  // Cloudflare Turnstile site key (public, not a secret). Empty = Turnstile off.
  var TURNSTILE_SITE_KEY = '0x4AAAAAAGnGn3joRcCAgQaC';

  var MIN_FILL_MS = 3000;
  var TOKEN_WAIT_MS = 6000;

  // When this page was first opened in this tab. Kept across reloads, so a
  // person who reloads a filled-in form and sends it at once is not caught.
  var t0 = Date.now();
  try {
    var k = 'ag-lead-t0:' + location.pathname;
    var seen = Number(sessionStorage.getItem(k));
    if (seen && seen < t0 && t0 - seen < 6 * 3600 * 1000) t0 = seen;
    else sessionStorage.setItem(k, String(t0));
  } catch (e) { /* storage blocked: use page load time */ }

  function elapsed() { return Date.now() - t0; }

  function post(body) {
    return fetch('/api/lead', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true
    });
  }

  function caught(hp, source) {
    var reason = '';
    if (hp && hp.value && String(hp.value).trim()) reason = 'honeypot';
    else if (elapsed() < MIN_FILL_MS) reason = 'too-fast';
    if (!reason) return false;
    try {
      post({ kind: 'bot', reason: reason, source: source || '', page: location.pathname, elapsedMs: elapsed() })
        .catch(function () {});
    } catch (e) { /* logging only */ }
    return true;
  }

  // ---- Turnstile (only when a site key is set) ----
  var token = '';
  var widgetId = null;

  function mountTurnstile() {
    var form = document.querySelector('form[data-lead-form]');
    if (!form || !window.turnstile) return;
    var box = document.createElement('div');
    box.className = 'ag-turnstile';
    box.style.margin = '8px 0';
    var btn = form.querySelector('[type="submit"]');
    var row = btn ? (btn.parentNode === form ? btn : btn.parentNode) : null;
    if (row && row.parentNode === form) form.insertBefore(box, row);
    else form.appendChild(box);
    widgetId = window.turnstile.render(box, {
      sitekey: TURNSTILE_SITE_KEY,
      appearance: 'interaction-only', // invisible unless Cloudflare needs a click
      size: 'flexible',
      callback: function (t) { token = t; },
      'expired-callback': function () { token = ''; },
      'error-callback': function () { token = ''; }
    });
  }

  if (TURNSTILE_SITE_KEY) {
    window.agTurnstileReady = function () {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountTurnstile);
      else mountTurnstile();
    };
    var s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=agTurnstileReady';
    s.async = true;
    s.defer = true;
    document.head.appendChild(s);
  }

  function waitForToken() {
    return new Promise(function (resolve) {
      var start = Date.now();
      (function check() {
        if (token || !window.turnstile || Date.now() - start > TOKEN_WAIT_MS) resolve(token);
        else setTimeout(check, 200);
      })();
    });
  }

  function add(db, doc) {
    var direct = function () { return db.collection('contact_submissions').add(doc); };
    // Turnstile script blocked or not loaded: the direct write, as today.
    // (Revisit if firestore.rules ever closes direct creates.)
    if (!TURNSTILE_SITE_KEY || !window.turnstile) return direct();
    var body = {};
    Object.keys(doc).forEach(function (k) { if (k !== 'submittedAt') body[k] = doc[k]; });
    return waitForToken().then(function (t) {
      return post({ doc: body, token: t, hp: '', elapsedMs: elapsed() });
    }).then(function (r) {
      if (!r.ok) throw new Error('lead ' + r.status);
      return r.json();
    }).then(function (j) {
      if (!j || !j.id) throw new Error('no id');
      token = '';
      try { if (widgetId !== null) window.turnstile.reset(widgetId); } catch (e) {}
      return { id: j.id };
    }).catch(function () {
      // The function is down or rejected the lead: the old path still works.
      return direct();
    });
  }

  window.AGLeadGuard = { caught: caught, add: add };
})();
