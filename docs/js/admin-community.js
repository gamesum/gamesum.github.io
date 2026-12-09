/* Admin > Community tab (docs/admin.html). Uses admin.html's globals:
 * call(name, payload), esc(), toast(), fmtDate(). All reads and changes go
 * through the adminCommunity* callables (functions/src/community/admin.ts);
 * the community collections are not readable from the browser.
 */
(function () {
  'use strict';

  var view = 'reports';
  var rows = [];
  var $ = function (id) { return document.getElementById(id); };

  function when(ms) { return ms ? fmtDate(new Date(ms).toISOString()) : '.'; }
  function stars(n) { n = Number(n) || 0; return '★'.repeat(n) + '<span style="opacity:.3">' + '★'.repeat(Math.max(0, 5 - n)) + '</span>'; }
  function pill(status) {
    var cls = status === 'live' ? 'pill-approved' : status === 'hidden' ? 'pill-pending' : status === 'removed' ? 'pill-rejected' : 'pill-user';
    return '<span class="pill ' + cls + '">' + esc(status || '.') + '</span>';
  }
  function swatch(look) {
    var cs = (look && look.colors) || [];
    return cs.slice(0, 8).map(function (c) {
      return '<span title="' + esc(c) + '" style="display:inline-block;width:12px;height:12px;border-radius:50%;margin-right:2px;background:' + esc(c) + '"></span>';
    }).join('');
  }
  function effectName(look) { return look && window.AGLed ? (window.AGLed.NAMES[look.effect] || '') : ''; }
  function actions(type, id, status) {
    var b = [];
    if (status !== 'live') b.push('<button class="btn btn-sm btn-success" data-act="live" data-type="' + type + '" data-id="' + esc(id) + '">Restore</button>');
    if (status !== 'hidden') b.push('<button class="btn btn-sm" data-act="hidden" data-type="' + type + '" data-id="' + esc(id) + '">Hide</button>');
    if (status !== 'removed') b.push('<button class="btn btn-sm btn-danger" data-act="removed" data-type="' + type + '" data-id="' + esc(id) + '">Remove</button>');
    return b.join(' ');
  }
  function banBtn(installId) {
    return installId ? '<button class="btn btn-sm btn-danger" data-ban="' + esc(installId) + '">Ban</button>' : '';
  }

  // ── Stats ─────────────────────────────────────────────────────────────────
  async function loadStats() {
    try {
      var s = await call('adminCommunityStats', {});
      var card = function (label, v, gold) { return '<div class="stat-card"><div class="label">' + label + '</div><div class="value' + (gold ? ' gold' : '') + '">' + esc(v) + '</div></div>'; };
      $('cmStats').innerHTML =
        card('Live posts', s.items.live, true) + card('Hidden posts', s.items.hidden) + card('Open reports', s.openReports, s.openReports > 0) +
        card('Reviews', s.reviews) + card('New posts, 7 days', s.newItemsWeek) + card('People', s.installs) + card('Banned', s.banned);
      setBadge(s.openReports);
    } catch (e) {
      $('cmStats').innerHTML = '<div class="cell-sub">Stats unavailable: ' + esc(e.message) + '</div>';
    }
  }
  function setBadge(n) {
    var el = $('countCommunity');
    if (!el) return;
    el.textContent = n > 0 ? String(n) : '';
    el.classList.toggle('alert', n > 0);
  }
  window.communityBadge = function () {
    call('adminCommunityStats', {}).then(function (s) { setBadge(s.openReports); }).catch(function () {});
  };

  // ── Lists ─────────────────────────────────────────────────────────────────
  var HEADS = {
    reports: ['Reported', 'Content', 'Author', 'Reports', 'Status', ''],
    items: ['Posted', 'Post', 'Author', 'Rating', 'Uses', 'Reports', 'Status', ''],
    reviews: ['Written', 'Review', 'Post', 'Author', 'Reports', 'Status', ''],
    installs: ['Joined', 'Name', 'Install', 'Status', ''],
  };

  function render() {
    var kind = view.split(':')[0];
    $('cmHead').innerHTML = '<tr>' + HEADS[kind].map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr>';
    var q = ($('cmSearch').value || '').toLowerCase().trim();
    var list = rows.filter(function (r) { return !q || JSON.stringify(r).toLowerCase().indexOf(q) >= 0; });
    var body = $('cmBody');
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="' + HEADS[kind].length + '" class="empty-row">' + (kind === 'reports' ? 'No open reports.' : 'Nothing here.') + '</td></tr>';
      return;
    }
    body.innerHTML = list.map(function (r) {
      if (kind === 'reports') {
        var first = r.reports[r.reports.length - 1] || {};
        var reasons = r.reports.map(function (x) { return esc(x.reason) + ' <span class="cell-sub">(' + esc(x.via) + ')</span>'; }).join('<br>');
        var content = r.missing ? '<em>deleted</em>' : r.type === 'review'
          ? '<div>' + stars(r.stars) + '</div><div>' + esc(r.text) + '</div><div class="cell-sub">Review on: ' + esc(r.itemTitle) + '</div>'
          : '<div><strong>' + esc(r.title) + '</strong></div><div class="cell-sub">' + esc(r.text) + '</div>';
        return '<tr><td>' + when(first.createdAt) + '</td><td>' + content + '<div class="cell-sub" style="margin-top:6px">' + reasons + '</div></td>' +
          '<td>' + esc(r.authorName) + '<div class="cell-sub">' + esc((r.authorId || '').slice(0, 8)) + '</div></td>' +
          '<td>' + (r.reportCount || r.reports.length) + '</td><td>' + pill(r.status) + '</td>' +
          '<td style="white-space:nowrap">' + (r.missing ? '' : actions(r.type, r.reviewId || r.itemId, r.status)) + ' ' + banBtn(r.authorId) + '</td></tr>';
      }
      if (kind === 'items') {
        return '<tr><td>' + when(r.createdAt) + '</td><td><strong>' + esc(r.title) + '</strong> <span class="pill pill-user">' + esc(r.kind) + '</span>' +
          '<div class="cell-sub">' + esc(r.category) + ' &middot; ' + esc(effectName(r.look)) + ' ' + swatch(r.look) + '</div>' +
          (r.description ? '<div class="cell-sub">' + esc(r.description) + '</div>' : '') +
          (r.aiSummary ? '<div class="cell-sub">AI: ' + esc(r.aiSummary) + '</div>' : '') + '</td>' +
          '<td>' + esc(r.authorName) + '<div class="cell-sub"><a href="#" data-person="' + esc(r.authorId) + '">' + esc((r.authorId || '').slice(0, 8)) + '</a></div></td>' +
          '<td>' + (r.ratingCount ? (r.ratingSum / r.ratingCount).toFixed(1) + ' (' + r.ratingCount + ')' : '.') + '<div class="cell-sub">score ' + esc(r.score) + '</div></td>' +
          '<td>' + (r.applyCount || 0) + '</td><td>' + (r.reportCount || 0) + '</td><td>' + pill(r.status) + '</td>' +
          '<td style="white-space:nowrap">' + actions('item', r.id, r.status) + ' ' + banBtn(r.authorId) + '</td></tr>';
      }
      if (kind === 'reviews') {
        return '<tr><td>' + when(r.updatedAt || r.createdAt) + '</td><td>' + stars(r.stars) + '<div>' + esc(r.text || '') + '</div></td>' +
          '<td>' + esc(r.itemTitle) + '</td><td>' + esc(r.authorName) + '<div class="cell-sub"><a href="#" data-person="' + esc(r.installId) + '">' + esc((r.installId || '').slice(0, 8)) + '</a></div></td>' +
          '<td>' + (r.reportCount || 0) + '</td><td>' + pill(r.status) + '</td>' +
          '<td style="white-space:nowrap">' + actions('review', r.id, r.status) + ' ' + banBtn(r.installId) + '</td></tr>';
      }
      var banned = r.banned && (!r.bannedUntil || r.bannedUntil > Date.now());
      var st = banned ? '<span class="pill pill-rejected">banned' + (r.bannedUntil ? ' until ' + esc(when(r.bannedUntil)) : '') + '</span><div class="cell-sub">' + esc(r.bannedReason || '') + '</div>' : '<span class="pill pill-approved">ok</span>';
      return '<tr><td>' + when(r.createdAt) + '</td><td>' + esc(r.name) + '</td><td class="cell-sub"><a href="#" data-person="' + esc(r.id) + '">' + esc(r.id) + '</a></td><td>' + st + '</td>' +
        '<td style="white-space:nowrap">' + (banned ? '<button class="btn btn-sm btn-success" data-unban="' + esc(r.id) + '">Unban</button>' : banBtn(r.id)) + '</td></tr>';
    }).join('');
  }

  async function loadList(extra) {
    var parts = view.split(':');
    var kind = parts[0], status = parts[1];
    var titles = { reports: 'Reports queue', items: 'Posts', reviews: 'Reviews', installs: 'People' };
    $('cmTitle').textContent = titles[kind] + (status && status !== 'banned' ? ' (' + status + ')' : status === 'banned' ? ' (banned)' : '') + (extra && extra.installId ? ' by ' + extra.installId.slice(0, 8) : '');
    $('cmBody').innerHTML = '<tr><td class="empty-row">Loading.</td></tr>';
    var payload = Object.assign({ type: kind, limit: 300 }, extra || {});
    if (kind === 'installs') { if (status === 'banned') payload.banned = true; }
    else if (status && !(extra && extra.installId)) payload.status = status;
    try {
      var res = await call('adminCommunityList', payload);
      rows = res.rows || [];
      render();
    } catch (e) {
      rows = [];
      $('cmBody').innerHTML = '<tr><td class="empty-row">Could not load: ' + esc(e.message) + '</td></tr>';
    }
  }

  function setView(v, extra) {
    view = v;
    Array.prototype.forEach.call(document.querySelectorAll('[data-cm]'), function (b) { b.classList.toggle('active', b.getAttribute('data-cm') === v); });
    return loadList(extra);
  }

  // ── Actions ───────────────────────────────────────────────────────────────
  document.addEventListener('click', async function (e) {
    var t = e.target.closest && e.target.closest('[data-cm],[data-act],[data-ban],[data-unban],[data-person],#cmRefresh');
    if (!t || !t.closest('#section-community')) return;
    e.preventDefault();
    if (t.id === 'cmRefresh') { loadStats(); loadList(); return; }
    if (t.hasAttribute('data-cm')) { setView(t.getAttribute('data-cm')); return; }
    if (t.hasAttribute('data-person')) {
      var who = t.getAttribute('data-person');
      setView('items:live', { installId: who });
      return;
    }
    if (t.hasAttribute('data-act')) {
      var status = t.getAttribute('data-act');
      var note = '';
      if (status === 'removed') {
        note = prompt('Remove for good. Reason (kept in the audit log):', '');
        if (note === null) return;
      }
      t.disabled = true;
      try {
        await call('adminCommunitySetStatus', { type: t.getAttribute('data-type'), id: t.getAttribute('data-id'), status: status, note: note || '' });
        toast(status === 'live' ? 'Restored.' : status === 'hidden' ? 'Hidden.' : 'Removed.', 'success');
        loadStats(); loadList();
      } catch (err) { t.disabled = false; toast(err.message, 'error'); }
      return;
    }
    if (t.hasAttribute('data-ban')) {
      var id = t.getAttribute('data-ban');
      var reason = prompt('Ban ' + id.slice(0, 8) + '. Reason (shown in the audit log):', '');
      if (reason === null) return;
      var daysTxt = prompt('Days (7, 30, ... or 0 for permanent):', '7');
      if (daysTxt === null) return;
      var hide = confirm('Also hide everything this person has posted and reviewed?');
      try {
        var r = await call('adminCommunityBan', { installId: id, reason: reason, days: Number(daysTxt) || 0, hideContent: hide });
        toast('Banned' + (r.hidden ? ', ' + r.hidden + ' hidden' : '') + '.', 'success');
        loadStats(); loadList();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (t.hasAttribute('data-unban')) {
      try {
        await call('adminCommunityUnban', { installId: t.getAttribute('data-unban') });
        toast('Unbanned.', 'success');
        loadStats(); loadList();
      } catch (err) { toast(err.message, 'error'); }
    }
  });

  document.addEventListener('input', function (e) { if (e.target && e.target.id === 'cmSearch') render(); });

  window.loadCommunityAdmin = function () { return Promise.all([loadStats(), setView(view)]); };
})();
