/* AFTERGLO community library — browse page (docs/community.html).
 * Read-only on the web: browsing, reviews and reporting. Posting, reviewing
 * and applying a look happen in the app. API: Cloud Functions communityList,
 * communityGet, communityReport (functions/src/community/api.ts).
 */
(function () {
  'use strict';

  var API = 'https://us-central1-afterglo-website-fbb89.cloudfunctions.net/';
  var CAT_LABEL = {
    christmas: 'Christmas', halloween: 'Halloween', holidays: 'Holidays', patriotic: 'Patriotic',
    sports: 'Sports', everyday: 'Everyday', party: 'Party', other: 'Other',
  };
  var REASONS = [
    ['hate', 'Hate or slurs'], ['harassment', 'Harassment or bullying'], ['sexual', 'Sexual content'],
    ['violence', 'Violence or threats'], ['spam', 'Spam or ads'], ['personal', 'Personal information'],
    ['impersonation', 'Pretending to be someone else'], ['copyright', 'Copyright or trademark'],
    ['illegal', 'Something illegal'], ['other', 'Something else'],
  ];
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var $ = function (id) { return document.getElementById(id); };
  var grid = $('grid'), statusEl = $('status'), moreBtn = $('moreBtn');

  var state = { sort: 'top', kind: '', category: '', q: '', next: null, loading: false, items: [] };
  var reqSeq = 0;

  // ── URL state ─────────────────────────────────────────────────────────────
  function readUrl() {
    var p = new URLSearchParams(location.search);
    if (['top', 'new', 'trending'].indexOf(p.get('sort')) >= 0) state.sort = p.get('sort');
    if (['look', 'sequence'].indexOf(p.get('kind')) >= 0) state.kind = p.get('kind');
    if (CAT_LABEL[p.get('cat')]) state.category = p.get('cat');
    state.q = (p.get('q') || '').slice(0, 60);
    return p.get('id');
  }
  function writeUrl(id) {
    var p = new URLSearchParams();
    if (state.sort !== 'top') p.set('sort', state.sort);
    if (state.kind) p.set('kind', state.kind);
    if (state.category) p.set('cat', state.category);
    if (state.q) p.set('q', state.q);
    if (id) p.set('id', id);
    var s = p.toString();
    history.replaceState(null, '', location.pathname + (s ? '?' + s : ''));
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'class') n.className = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  function starsEl(avg, count) {
    var wrap = el('span', { class: 'stars' });
    if (!count) { wrap.appendChild(el('span', { text: 'No ratings yet' })); wrap.style.color = 'var(--muted)'; wrap.style.fontWeight = '400'; return wrap; }
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', avg.toFixed(1) + ' out of 5 stars from ' + count + (count === 1 ? ' rating' : ' ratings'));
    var s = el('span', { class: 's', 'aria-hidden': 'true' });
    var full = Math.round(avg);
    for (var i = 1; i <= 5; i++) {
      var star = el('span', { text: '★' });
      if (i > full) star.className = 'off';
      s.appendChild(star);
    }
    wrap.appendChild(s);
    wrap.appendChild(el('span', { 'aria-hidden': 'true', text: avg.toFixed(1) }));
    wrap.appendChild(el('span', { 'aria-hidden': 'true', text: '(' + count + ')', style: 'color:var(--muted);font-weight:400' }));
    return wrap;
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function fmtDate(ms) {
    if (!ms) return '';
    return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function fmtSecs(s) {
    if (s < 60) return s + ' s';
    var m = Math.floor(s / 60), r = s % 60;
    return m + ' min' + (r ? ' ' + r + ' s' : '');
  }

  async function api(path, opts) {
    var res = await fetch(API + path, opts);
    var body = null;
    try { body = await res.json(); } catch (_) { body = null; }
    if (!res.ok) throw new Error((body && body.error) || 'The community library is not reachable right now.');
    return body;
  }

  // ── LED animation (one loop for every visible strip) ─────────────────────
  var strips = new Map();   // canvas -> {look, steps}
  var visible = new Set();
  var t0 = performance.now();
  var lastDraw = 0;

  var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) visible.add(e.target); else visible.delete(e.target); });
    kick();
  }, { rootMargin: '100px' }) : null;

  function lookAt(entry, now) {
    if (entry.steps && entry.steps.length) {
      var idx = Math.floor(now / 4000) % entry.steps.length;
      return { look: entry.steps[idx].look, step: idx };
    }
    return { look: entry.look, step: -1 };
  }

  function paint(canvas, now) {
    var entry = strips.get(canvas);
    if (!entry) return;
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var cur = lookAt(entry, now);
    if (!cur.look) return;
    var n = entry.leds || Math.max(16, Math.min(60, Math.round(w / 9)));
    var frame = window.AGLed.computeFrame(cur.look, n, now);
    window.AGLed.drawStrip(ctx, frame, w, h);
    if (entry.onStep && entry.lastStep !== cur.step) { entry.lastStep = cur.step; entry.onStep(cur.step); }
  }

  var rafId = 0;
  function loop(ts) {
    rafId = 0;
    if (ts - lastDraw >= 33) {           // ~30 fps is plenty for a preview
      lastDraw = ts;
      var now = ts - t0;
      visible.forEach(function (c) { paint(c, now); });
    }
    if (visible.size && !reduceMotion) rafId = requestAnimationFrame(loop);
  }
  function kick() {
    if (reduceMotion) { visible.forEach(function (c) { paint(c, 1500); }); return; }
    if (!rafId && visible.size) rafId = requestAnimationFrame(loop);
  }
  function addStrip(canvas, entry) {
    strips.set(canvas, entry);
    if (io) io.observe(canvas); else visible.add(canvas);
    kick();
  }
  function removeStrip(canvas) {
    strips.delete(canvas); visible.delete(canvas);
    if (io) io.unobserve(canvas);
  }

  // ── Cards ─────────────────────────────────────────────────────────────────
  function card(it) {
    var strip = el('canvas', { class: 'strip', 'aria-hidden': 'true' });
    var link = el('a', { href: '?id=' + encodeURIComponent(it.id), text: it.title });
    link.addEventListener('click', function (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
      e.preventDefault();
      openDetail(it.id, it, link);
    });
    var meta = el('div', { class: 'meta' }, [
      el('span', { class: 'tag', text: (it.kind === 'sequence' ? 'Sequence' : 'Look') }),
      el('span', { text: CAT_LABEL[it.category] || 'Other' }),
      it.authorName ? el('span', { text: 'by ' + it.authorName }) : null,
    ]);
    var body = el('div', { class: 'body' }, [
      el('h3', null, [link]),
      meta,
      el('p', { class: 'sr-only', text: describeItem(it) }),
      el('div', { class: 'meta' }, [
        starsEl(it.ratingAvg || 0, it.ratingCount || 0),
        it.reviewCount ? el('span', { text: plural(it.reviewCount, 'review', 'reviews') }) : null,
        it.applyCount ? el('span', { text: plural(it.applyCount, 'use', 'uses') }) : null,
      ]),
      it.description ? el('p', { class: 'desc', text: it.description }) : null,
      it.aiSummary ? el('p', { class: 'say' }, [el('b', { text: 'What people say' }), document.createTextNode(it.aiSummary)]) : null,
    ]);
    var c = el('article', { class: 'card' }, [strip, body]);
    addStrip(strip, { look: it.look, steps: it.kind === 'sequence' ? it.steps : null });
    return c;
  }

  function describeItem(it) {
    if (it.kind === 'sequence' && it.steps && it.steps.length) {
      return 'Sequence of ' + it.steps.length + ' looks: ' + it.steps.map(function (s) { return window.AGLed.describe(s.look); }).join(' ');
    }
    return window.AGLed.describe(it.look);
  }

  function skeletons(n) {
    for (var i = 0; i < n; i++) {
      grid.appendChild(el('div', { class: 'card skeleton', 'aria-hidden': 'true' }, [
        el('div', { class: 'strip' }),
        el('div', { class: 'body' }, [el('div', { style: 'width:60%' }), el('div', { style: 'width:40%' }), el('div', { style: 'width:80%' })]),
      ]));
    }
  }

  function clearGrid() {
    Array.prototype.forEach.call(grid.querySelectorAll('canvas'), removeStrip);
    grid.innerHTML = '';
  }

  // ── Loading ───────────────────────────────────────────────────────────────
  async function load(reset) {
    var my = ++reqSeq;
    state.loading = true;
    moreBtn.disabled = true;
    if (reset) {
      state.next = null; state.items = [];
      clearGrid(); skeletons(6);
      statusEl.textContent = 'Loading looks.';
    }
    var p = new URLSearchParams({ sort: state.sort, limit: '24' });
    if (state.kind) p.set('kind', state.kind);
    if (state.category) p.set('category', state.category);
    if (state.q) p.set('q', state.q);
    if (!reset && state.next) p.set('cursor', state.next);
    try {
      var data = await api('communityList?' + p.toString());
      if (my !== reqSeq) return;
      if (reset) clearGrid();
      var items = (data && data.items) || [];
      items.forEach(function (it) { state.items.push(it); grid.appendChild(card(it)); });
      state.next = data && data.next;
      moreBtn.hidden = !state.next;
      if (!state.items.length) {
        grid.appendChild(el('div', { class: 'empty' }, [
          el('p', { text: state.q || state.category || state.kind ? 'Nothing matches that yet.' : 'No looks have been shared yet.' }),
          el('p', { text: 'Share the first one from the Community tab in the AFTERGLO app.' }),
        ]));
        statusEl.textContent = 'No looks found.';
      } else {
        statusEl.textContent = plural(state.items.length, 'look', 'looks') + ' shown' + (state.next ? '. More below.' : '.');
      }
    } catch (e) {
      if (my !== reqSeq) return;
      if (reset) clearGrid();
      statusEl.textContent = '';
      grid.appendChild(el('div', { class: 'empty' }, [
        el('p', { text: e.message || 'The community library is not reachable right now.' }),
        el('p', { text: 'Please try again in a minute.' }),
      ]));
    } finally {
      if (my === reqSeq) { state.loading = false; moreBtn.disabled = false; }
    }
  }

  // ── Controls ──────────────────────────────────────────────────────────────
  function setPressed(selector, attr, value) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute(attr) === value));
    });
  }
  function syncControls() {
    setPressed('[data-sort]', 'data-sort', state.sort);
    setPressed('[data-kind]', 'data-kind', state.kind);
    setPressed('[data-cat]', 'data-cat', state.category);
    $('q').value = state.q;
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-sort],[data-kind],[data-cat]');
    if (!b) return;
    if (b.hasAttribute('data-sort')) state.sort = b.getAttribute('data-sort');
    if (b.hasAttribute('data-kind')) state.kind = b.getAttribute('data-kind');
    if (b.hasAttribute('data-cat')) state.category = b.getAttribute('data-cat');
    syncControls(); writeUrl(); load(true);
  });
  var qTimer = 0;
  $('q').addEventListener('input', function () {
    clearTimeout(qTimer);
    qTimer = setTimeout(function () {
      var v = $('q').value.trim().slice(0, 60);
      if (v === state.q) return;
      state.q = v; writeUrl(); load(true);
    }, 350);
  });
  $('searchForm').addEventListener('submit', function (e) {
    e.preventDefault();
    clearTimeout(qTimer);
    state.q = $('q').value.trim().slice(0, 60); writeUrl(); load(true);
  });
  moreBtn.addEventListener('click', function () { if (!state.loading) load(false); });

  // ── Detail ────────────────────────────────────────────────────────────────
  var dlg = $('detail'), dStrip = $('dStrip');
  var openId = null, returnFocus = null;

  function fact(label, valueNode) {
    return el('div', { class: 'fact' }, [el('small', { text: label }), valueNode]);
  }
  function swatches(colors) {
    var w = el('div', { class: 'swatches' });
    (colors || []).slice(0, 16).forEach(function (h) { w.appendChild(el('span', { class: 'sw', style: 'background:' + h, title: h })); });
    return w;
  }

  function fillDetail(it, reviews) {
    $('dTitle').textContent = it.title;
    var meta = $('dMeta'); meta.innerHTML = '';
    meta.appendChild(el('span', { class: 'tag', text: it.kind === 'sequence' ? 'Sequence' : 'Look' }));
    meta.appendChild(el('span', { text: CAT_LABEL[it.category] || 'Other' }));
    if (it.authorName) meta.appendChild(el('span', { text: 'by ' + it.authorName }));
    if (it.createdAt) meta.appendChild(el('span', { text: fmtDate(it.createdAt) }));
    $('dDesc').textContent = describeItem(it);
    $('dLead').textContent = it.description || '';
    $('dLead').hidden = !it.description;

    var look = it.look || {};
    var facts = $('dFacts'); facts.innerHTML = '';
    facts.appendChild(fact('Rating', starsEl(it.ratingAvg || 0, it.ratingCount || 0)));
    facts.appendChild(fact('Effect', el('span', { text: window.AGLed.NAMES[look.effect] || 'Light' })));
    facts.appendChild(fact('Colors', swatches(look.colors)));
    facts.appendChild(fact('Used', el('span', { text: plural(it.applyCount || 0, 'time', 'times') })));

    var stepsEl = $('dSteps');
    Array.prototype.forEach.call(stepsEl.querySelectorAll('canvas'), removeStrip);
    stepsEl.innerHTML = '';
    if (it.kind === 'sequence' && it.steps && it.steps.length) {
      stepsEl.hidden = false;
      it.steps.forEach(function (s, i) {
        var cv = el('canvas', { 'aria-hidden': 'true' });
        var li = el('li', null, [
          el('span', { text: (i + 1) + '. ' + (s.look && s.look.name ? s.look.name : 'Look ' + (i + 1)) }),
          el('span', { class: 'note', text: fmtSecs(s.seconds) }),
          cv,
        ]);
        stepsEl.appendChild(li);
        addStrip(cv, { look: s.look, leds: 40 });
      });
    } else {
      stepsEl.hidden = true;
    }

    var say = $('dSay');
    say.innerHTML = '';
    if (it.aiSummary) {
      say.appendChild(el('b', { text: 'What people say' }));
      say.appendChild(document.createTextNode(it.aiSummary));
      say.hidden = false;
    } else say.hidden = true;

    var list = $('dReviews'); list.innerHTML = '';
    (reviews || []).forEach(function (r) {
      var rep = el('button', { type: 'button', class: 'rep', text: 'Report review' });
      rep.addEventListener('click', function () { showReport(it.id, r.id, rep); });
      list.appendChild(el('li', null, [
        el('div', { class: 'who' }, [
          reviewStars(r.stars),
          el('span', { text: (r.authorName || 'Someone') + (r.createdAt ? ' · ' + fmtDate(r.createdAt) : '') }),
        ]),
        r.text ? el('p', { text: r.text }) : null,
        rep,
      ]));
    });
    $('dRevHead').textContent = reviews && reviews.length ? 'Reviews (' + reviews.length + ')' : 'Reviews';
    $('dNoReviews').hidden = !!(reviews && reviews.length);
    $('dReportBox').innerHTML = '';
    $('dReport').onclick = function () { showReport(it.id, null, $('dReport')); };
  }

  function reviewStars(n) {
    n = Math.max(0, Math.min(5, Math.round(n || 0)));
    var s = el('span', { class: 'stars', role: 'img', 'aria-label': n + ' out of 5 stars' });
    var inner = el('span', { class: 's' });
    for (var i = 1; i <= 5; i++) inner.appendChild(el('span', { class: i > n ? 'off' : '', text: '★' }));
    s.appendChild(inner);
    return s;
  }

  async function openDetail(id, preview, from) {
    openId = id;
    returnFocus = from || document.activeElement;
    writeUrl(id);
    if (preview) fillDetail(preview, []);
    else { $('dTitle').textContent = 'Loading.'; $('dDesc').textContent = ''; }
    strips.set(dStrip, { look: preview ? preview.look : null, steps: preview && preview.kind === 'sequence' ? preview.steps : null, leds: 60 });
    visible.add(dStrip);
    if (!dlg.open) { if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', ''); }
    kick();
    $('dNoReviews').hidden = true;
    $('dReviews').innerHTML = '<li class="note">Loading reviews.</li>';
    try {
      var data = await api('communityGet?id=' + encodeURIComponent(id));
      if (openId !== id) return;
      fillDetail(data.item, data.reviews);
      strips.set(dStrip, { look: data.item.look, steps: data.item.kind === 'sequence' ? data.item.steps : null, leds: 60, onStep: stepHighlight });
      kick();
    } catch (e) {
      if (openId !== id) return;
      $('dReviews').innerHTML = '';
      if (!preview) $('dTitle').textContent = 'Not available';
      $('dNoReviews').hidden = false;
      $('dNoReviews').textContent = e.message || 'This look is not available.';
    }
  }

  function stepHighlight(i) {
    Array.prototype.forEach.call($('dSteps').children, function (li, k) { li.classList.toggle('on', k === i); });
  }

  function closeDetail() {
    openId = null;
    strips.delete(dStrip); visible.delete(dStrip);
    Array.prototype.forEach.call(document.querySelectorAll('#dSteps canvas'), removeStrip);
    if (dlg.open) { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); }
    writeUrl();
    if (returnFocus && returnFocus.focus) returnFocus.focus();
  }
  $('dClose').addEventListener('click', closeDetail);
  dlg.addEventListener('cancel', function (e) { e.preventDefault(); closeDetail(); });
  dlg.addEventListener('click', function (e) { if (e.target === dlg) closeDetail(); });

  // ── Reporting ─────────────────────────────────────────────────────────────
  function showReport(itemId, reviewId, trigger) {
    var box = $('dReportBox');
    box.innerHTML = '';
    var form = el('form', { class: 'report' });
    var fs = el('fieldset', null, [el('legend', { text: reviewId ? 'What is wrong with this review?' : 'What is wrong with this look?' })]);
    REASONS.forEach(function (r, i) {
      var id = 'rr_' + r[0];
      var input = el('input', { type: 'radio', name: 'reason', id: id, value: r[0] });
      if (i === 0) input.required = true;
      fs.appendChild(el('label', { for: id }, [input, document.createTextNode(r[1])]));
    });
    form.appendChild(fs);
    var ta = el('textarea', { name: 'more', maxlength: '160', 'aria-label': 'Anything else (optional)', placeholder: 'Anything else (optional)' });
    form.appendChild(ta);
    var msg = el('p', { class: 'note', role: 'status' });
    var send = el('button', { type: 'submit', class: 'btn btn-gold', text: 'Send report' });
    var cancel = el('button', { type: 'button', class: 'btn btn-quiet', text: 'Cancel' });
    cancel.addEventListener('click', function () { box.innerHTML = ''; if (trigger) trigger.focus(); });
    form.appendChild(el('div', { class: 'row' }, [send, cancel]));
    form.appendChild(msg);
    form.appendChild(el('p', { class: 'note' }, [
      document.createTextNode('Reports are anonymous. A moderator reviews them. See the '),
      el('a', { href: 'community-guidelines.html', text: 'community guidelines' }),
      document.createTextNode('.'),
    ]));
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var picked = form.querySelector('input[name="reason"]:checked');
      if (!picked) { msg.className = 'note err'; msg.textContent = 'Pick a reason.'; return; }
      var reason = picked.value + (ta.value.trim() ? ': ' + ta.value.trim().slice(0, 160) : '');
      send.disabled = true;
      msg.className = 'note'; msg.textContent = 'Sending.';
      try {
        var body = { id: itemId, reason: reason };
        if (reviewId) body.reviewId = reviewId;
        await api('communityReport', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        box.innerHTML = '';
        box.appendChild(el('p', { class: 'note ok', role: 'status', tabindex: '-1', text: 'Thank you. A moderator will look at it.' }));
        box.firstChild.focus();
      } catch (err) {
        send.disabled = false;
        msg.className = 'note err'; msg.textContent = err.message;
      }
    });
    box.appendChild(form);
    var first = form.querySelector('input');
    if (first) first.focus();
  }

  // ── Start ─────────────────────────────────────────────────────────────────
  var deepId = readUrl();
  syncControls();
  load(true);
  if (deepId && /^[A-Za-z0-9]{10,40}$/.test(deepId)) openDetail(deepId, null, null);
  window.addEventListener('resize', function () { kick(); });
})();
