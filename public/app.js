(function () {
"use strict";

/* ========================= tiny helpers ========================= */
function $(s, r) { return (r || document).querySelector(s); }
function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

function fmtInt(n) { return (n === null || n === undefined || n === '' || isNaN(n)) ? '—' : Number(n).toLocaleString('en-US'); }
function fmtDate(s) { if (!s) return '—'; return String(s).slice(0, 10); }
var CUR = { USD: '$', EUR: '€', GBP: '£', INR: '₹', AED: 'AED ' };
function daColor(d) { if (d == null) return 'var(--ink-3)'; if (d >= 70) return 'var(--ok)'; if (d >= 45) return 'var(--amber-deep)'; if (d >= 25) return '#d98a1a'; return 'var(--ink-3)'; }

function toast(msg, kind) {
  var t = el('div', 'toast ' + (kind || 'ok'), msg); $('#toasts').appendChild(t);
  setTimeout(function () { t.style.transition = 'opacity .3s,transform .3s'; t.style.opacity = '0'; t.style.transform = 'translateY(10px)'; setTimeout(function () { t.remove(); }, 320); }, 2300);
}

/* ========================= API ========================= */
async function api(path, opts) {
  var res = await fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin' }, opts || {}));
  if (res.status === 401) { showLogin(); throw new Error('unauthenticated'); }
  var data = null; try { data = await res.json(); } catch (e) {}
  if (!res.ok) { var err = new Error((data && data.error) || ('http_' + res.status)); err.data = data; err.status = res.status; throw err; }
  return data;
}

/* ========================= session + currency state ========================= */
var ME = null, CAP = {};
var RATES = { USD: 1, EUR: 0.92, GBP: 0.79, INR: 83.3, AED: 3.67 };
var DISPLAY_CUR = 'USD';
var RATE_INFO = { live: false, fetchedAt: null };

function toUsd(v, cur) { if (v == null) return null; var r = RATES[cur] || 1; return v / r; }
function fromUsd(v) { if (v == null) return null; var r = RATES[DISPLAY_CUR] || 1; return v * r; }
function convDisplay(v, cur) { var u = toUsd(v, cur || 'USD'); return u == null ? null : fromUsd(u); }
function budgetToUsd(val) { if (val === '' || val == null) return ''; var n = Number(val); if (isNaN(n)) return ''; return Math.round(toUsd(n, DISPLAY_CUR)); }

/* ========================= cell renderers ========================= */
function nameCell(r) {
  var a = el('a', 'wlink'); a.href = '/record.html?id=' + r.id; a.target = '_blank'; a.rel = 'noopener';
  a.title = 'Open detail — which clients used this link';
  a.textContent = String(r.name || r.website || '—').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
  return a;
}
function usageCell(r) {
  var n = r.clientCount || 0;
  var a = el('a', 'usage-pill' + (n ? '' : ' zero')); a.href = '/record.html?id=' + r.id; a.target = '_blank'; a.rel = 'noopener';
  a.textContent = n ? (n + (n === 1 ? ' client' : ' clients')) : 'Add use';
  return a;
}
function daCell(r) {
  var wrap = el('span', 'da-dot'); var dot = el('i'); dot.style.background = daColor(r.da);
  wrap.appendChild(dot); wrap.appendChild(el('span', null, r.da == null ? '—' : String(r.da))); return wrap;
}
function linkCell(r) {
  if (r.dofollow === 'Do-Follow') return el('span', 'chip df', 'Do-Follow');
  if (r.dofollow === 'No-Follow') return el('span', 'chip nf', 'No-Follow');
  return el('span', 'chip mut', '—');
}
function freePaidCell(r) {
  if (/paid/i.test(r.freePaid || '')) return el('span', 'chip paid', 'Paid');
  if (/free/i.test(r.freePaid || '')) return el('span', 'chip free', 'Free');
  return el('span', 'chip mut', '—');
}
function priceCell(r) {
  if (r.priceValue == null) return document.createTextNode('—');
  var disp = convDisplay(r.priceValue, r.priceCurrency || 'USD');
  return document.createTextNode((CUR[DISPLAY_CUR] || '') + fmtInt(Math.round(disp)));
}
function emailCell(r) {
  if (!r.email) return document.createTextNode('—');
  var a = el('a', 'wlink'); a.href = 'mailto:' + r.email; a.textContent = r.email; a.style.maxWidth = '200px'; return a;
}

// `edit`: inline-editor type for the Detailed table ('text' | 'num' | 'select').
// `opts`: choices for a 'select' editor. Columns without `edit` stay read-only
// inline (they're still editable in the full "main update" wizard).
var COLS = [
  { k: 'name', label: 'Website / Link', sortable: true, cell: nameCell },
  { k: 'usage', label: 'Used by', sortable: false, cell: usageCell },
  { k: 'category', label: 'Category', sortable: true, edit: 'text', text: function (r) { return r.category || '—'; } },
  { k: 'da', label: 'DA', sortable: true, num: true, edit: 'num', cell: daCell },
  { k: 'dr', label: 'DR', sortable: true, num: true, edit: 'num', text: function (r) { return r.dr == null ? '—' : String(r.dr); } },
  { k: 'authorityScore', label: 'Auth Score', sortable: true, num: true, edit: 'num', text: function (r) { return r.authorityScore == null ? '—' : String(r.authorityScore); } },
  { k: 'spamScore', label: 'Spam', sortable: true, num: true, edit: 'num', text: function (r) { return r.spamScore == null ? '—' : (r.spamScore + '%'); } },
  { k: 'placementType', label: 'Link Type', sortable: true, edit: 'text', text: function (r) { return r.placementType || '—'; } },
  { k: 'freePaid', label: 'Free/Paid', sortable: true, edit: 'select', opts: ['', 'Free', 'Paid'], cell: freePaidCell },
  { k: 'semrushTraffic', label: 'Semrush', sortable: true, num: true, edit: 'num', text: function (r) { return fmtInt(r.semrushTraffic); } },
  { k: 'ahrefsTraffic', label: 'Ahrefs', sortable: true, num: true, edit: 'num', text: function (r) { return fmtInt(r.ahrefsTraffic); } },
  { k: 'country', label: 'Top Country', sortable: true, edit: 'text', text: function (r) { return r.country || '—'; } },
  { k: 'dofollow', label: 'Follow', sortable: true, edit: 'select', opts: ['', 'Do-Follow', 'No-Follow'], cell: linkCell },
  { k: 'priceValue', label: 'Vendor Price', sortable: true, num: true, edit: 'num', cell: priceCell },
  { k: 'priceQuoteDate', label: 'Quoted', sortable: true, text: function (r) { return fmtDate(r.priceQuoteDate); } },
  { k: 'source', label: 'Source', sortable: true, edit: 'text', text: function (r) { return r.source || '—'; } },
  { k: 'dealType', label: 'Direct/Broker', sortable: true, edit: 'select', opts: ['', 'Direct', 'Broker'], text: function (r) { return r.dealType || '—'; } },
  { k: 'email', label: 'Contact Email', sortable: false, cell: emailCell },
  { k: 'contact', label: 'Contact No.', sortable: false, edit: 'text', text: function (r) { return r.contact || '—'; } },
  { k: 'addedBy', label: 'Added By', sortable: true, text: function (r) { return r.addedBy || '—'; } },
  { k: 'createdAt', label: 'Added On', sortable: true, text: function (r) { return fmtDate(r.createdAt); } },
  { k: 'updatedAt', label: 'Last Edit', sortable: true, text: function (r) { return fmtDate(r.updatedAt); } }
];

/* ========================= views (find / all) ========================= */
function newFilters() { return { sort: 'updatedAt', dir: 'desc', page: 1, pageSize: 25 }; }

var views = {
  find: { filters: newFilters(), head: '#findHead', rows: '#findRows', pager: '#findPager', pageSizeSel: '#findPageSize', stats: '#findStats', empty: '#findEmpty', ready: false, last: null },
  all:  { filters: newFilters(), head: '#allHead',  rows: '#allRows',  pager: '#allPager',  stats: '#allStats',  empty: '#allEmpty',  ready: false, last: null }
};

var PAGE_SIZES = [5, 10, 25, 50, 100];
function renderPageSize(v) {
  if (!v.pageSizeSel) return;
  var host = $(v.pageSizeSel); if (!host) return;
  host.innerHTML = '';
  host.appendChild(el('span', 'ps-k', 'Rows per page'));
  var sel = el('select', 'sel ps-sel');
  PAGE_SIZES.forEach(function (n) { var o = new Option(String(n), String(n)); if (n === v.filters.pageSize) o.selected = true; sel.appendChild(o); });
  sel.addEventListener('change', function () {
    v.filters.pageSize = parseInt(sel.value, 10) || 25;
    v.filters.page = 1;
    loadView(v);
  });
  host.appendChild(sel);
}

function canEditRows() { return CAP.update || CAP.del; }

/* Header is built ONCE per view (label + sort + per-column filter input).
   Rebuilding on every load would steal focus while someone is typing a filter,
   so later loads only refresh the sort indicator. */
function buildHead(v) {
  var tr = $(v.head); tr.innerHTML = '';
  v.headCells = {};
  COLS.forEach(function (c) {
    var th = el('th', c.sortable ? null : 'nosort');
    var lab = el('div', 'th-lab'); lab.textContent = c.label;
    if (c.sortable) lab.appendChild(el('span', 'ar', '▼'));
    th.appendChild(lab);
    if (c.sortable) {
      th.addEventListener('click', function () {
        if (v.filters.sort === c.k) v.filters.dir = v.filters.dir === 'asc' ? 'desc' : 'asc';
        else { v.filters.sort = c.k; v.filters.dir = (c.num ? 'desc' : 'asc'); }
        v.filters.page = 1; loadView(v);
      });
    }
    if (c.k !== 'usage') {
      var inp = el('input', 'colfilter'); inp.type = 'text'; inp.placeholder = 'Filter';
      inp.value = v.filters['col_' + c.k] || '';
      inp.addEventListener('click', function (e) { e.stopPropagation(); });
      var t;
      inp.addEventListener('input', function () {
        clearTimeout(t);
        t = setTimeout(function () {
          var val = inp.value.trim();
          if (val) v.filters['col_' + c.k] = val; else delete v.filters['col_' + c.k];
          v.filters.page = 1; loadView(v);
        }, 300);
      });
      th.appendChild(inp);
    }
    tr.appendChild(th);
    v.headCells[c.k] = th;
  });
  if (canEditRows()) { var th2 = el('th', 'nosort'); tr.appendChild(th2); }
  v.headBuilt = true;
  updateHeadSort(v);
}

function updateHeadSort(v) {
  COLS.forEach(function (c) {
    if (!c.sortable) return;
    var th = v.headCells[c.k]; if (!th) return;
    var ar = th.querySelector('.ar');
    if (c.k === v.filters.sort) { th.classList.add('act'); if (ar) ar.textContent = v.filters.dir === 'asc' ? '▲' : '▼'; }
    else { th.classList.remove('act'); if (ar) ar.textContent = '▼'; }
  });
}

function renderHead(v) {
  if (!v.headBuilt) buildHead(v);
  else updateHeadSort(v);
}

function clearColFilters(v) {
  if (!v.headCells) return;
  Object.keys(v.headCells).forEach(function (k) {
    var inp = v.headCells[k].querySelector('.colfilter'); if (inp) inp.value = '';
  });
}

// Paint one <td> with its normal (non-editing) content, then — for an editable
// column when the role allows — make it click-to-edit in place. This is the
// records-side of the "update from any point" flow: a quick single-field save
// that writes to the same record the full wizard opens.
function paintRecCell(td, c, r, v) {
  td.innerHTML = '';
  td.className = c.num ? 'num' : '';
  if (c.cell) td.appendChild(c.cell(r));
  else td.appendChild(document.createTextNode(c.text ? c.text(r) : (r[c.k] == null ? '—' : String(r[c.k]))));
  if (c.edit && CAP.update) {
    td.classList.add('editable');
    td.title = 'Click to edit';
    td.addEventListener('click', function () {
      if (td.querySelector('input,select')) return;
      enterRecEdit(td, c, r, v);
    });
  }
}

function enterRecEdit(td, c, r, v) {
  var orig = r[c.k] == null ? '' : String(r[c.k]);
  var field;
  if (c.edit === 'select') {
    field = el('select', 'inp celledit');
    (c.opts || ['']).forEach(function (o) { field.appendChild(new Option(o || '—', o)); });
    field.value = orig;
  } else if (c.edit === 'num') {
    field = el('input', 'inp celledit'); field.type = 'number'; field.value = orig;
  } else {
    field = el('input', 'inp celledit'); field.value = orig;
  }
  td.innerHTML = ''; td.appendChild(field);
  field.focus(); if (field.select) field.select();
  var done = false;
  function finish(save) {
    if (done) return; done = true;
    if (save && field.value !== orig) commitRec(c, r, field.value, td, v);
    else paintRecCell(td, c, r, v);
  }
  field.addEventListener('blur', function () { finish(true); });
  field.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
}

var recRefreshT;
function scheduleSummaryRefresh() {
  clearTimeout(recRefreshT);
  recRefreshT = setTimeout(function () { loadSummary(); loadMeta().catch(function () {}); }, 600);
}

function commitRec(c, r, val, td, v) {
  var body = {}; body[c.k] = val;
  api('/api/records/' + r.id, { method: 'PUT', body: JSON.stringify(body) })
    .then(function (upd) { for (var k in upd) r[k] = upd[k]; paintRecCell(td, c, r, v); toast('Saved'); scheduleSummaryRefresh(); })
    .catch(function (e) { toast(e.status === 403 ? 'Your role cannot edit' : 'Could not save', 'bad'); paintRecCell(td, c, r, v); });
}

function renderRows(v, rows) {
  var tb = $(v.rows); tb.innerHTML = '';
  $(v.empty).hidden = rows.length > 0;
  rows.forEach(function (r) {
    var tr = el('tr');
    COLS.forEach(function (c) {
      var td = el('td');
      paintRecCell(td, c, r, v);
      tr.appendChild(td);
    });
    if (canEditRows()) {
      var tdE = el('td', 'num'); var b = el('button', 'row-edit', CAP.update ? 'Edit' : 'View');
      b.addEventListener('click', function () { openEdit(r); });
      tdE.appendChild(b); tr.appendChild(tdE);
    }
    tb.appendChild(tr);
  });
}

function renderStats(v, data) {
  var box = $(v.stats); box.innerHTML = '';
  var from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  var to = Math.min(data.page * data.pageSize, data.total);
  var pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  box.appendChild(tile('Matches', fmtInt(data.total), true));
  box.appendChild(tile('Showing', data.total ? (from + '–' + to) : '0'));
  box.appendChild(tile('Page', data.page + ' / ' + pages));
}

function tile(k, val, y) { var d = el('div', 'stat glass'); d.appendChild(el('div', 'k', k)); d.appendChild(el('div', 'v' + (y ? ' y' : ''), val)); return d; }

function renderPager(v, data) {
  var p = $(v.pager); p.innerHTML = '';
  var pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  if (pages <= 1) return;
  function pg(label, target, opts) {
    var b = el('button', 'pg' + (opts && opts.act ? ' act' : ''), label);
    if (opts && opts.dis) b.disabled = true;
    b.addEventListener('click', function () { v.filters.page = target; loadView(v); window.scrollTo({ top: 0, behavior: 'smooth' }); });
    return b;
  }
  p.appendChild(pg('‹', Math.max(1, data.page - 1), { dis: data.page === 1 }));
  var from = Math.max(1, data.page - 2), to = Math.min(pages, data.page + 2), win = [];
  if (from > 1) { win.push(1); if (from > 2) win.push('…'); }
  for (var i = from; i <= to; i++) win.push(i);
  if (to < pages) { if (to < pages - 1) win.push('…'); win.push(pages); }
  win.forEach(function (n) { if (n === '…') p.appendChild(el('span', 'pinfo', '…')); else p.appendChild(pg(String(n), n, { act: n === data.page })); });
  p.appendChild(pg('›', Math.min(pages, data.page + 1), { dis: data.page === pages }));
}

async function loadView(v) {
  var params = new URLSearchParams();
  Object.keys(v.filters).forEach(function (k) { var val = v.filters[k]; if (val !== '' && val != null) params.set(k, val); });
  var data = await api('/api/records?' + params.toString());
  v.ready = true; v.last = data;
  renderHead(v); renderRows(v, data.rows); renderStats(v, data); renderPager(v, data); renderPageSize(v);
  return data;
}
function rerender(v) { if (v.last) { renderRows(v, v.last.rows); } }

/* ========================= HOME: dashboard ========================= */
var LAST_SUMMARY = null;

function kpiCard(k, val, sub, accent) {
  var d = el('div', 'kpi' + (accent ? ' lead' : ''));
  d.appendChild(el('div', 'kpi-k', k));
  d.appendChild(el('div', 'kpi-v', val));
  if (sub) d.appendChild(el('div', 'kpi-sub', sub));
  return d;
}

function splitBar(title, segs) {
  // segs: [{label, n, cls}] — renders a proportional two/three-part bar + legend
  var total = segs.reduce(function (a, s) { return a + (s.n || 0); }, 0) || 1;
  var card = el('div', 'bd');
  card.appendChild(el('div', 'bd-t', title));
  var bar = el('div', 'bar');
  segs.forEach(function (s) {
    var seg = el('span', 'barseg ' + s.cls); seg.style.width = ((s.n || 0) / total * 100) + '%';
    seg.title = s.label + ': ' + fmtInt(s.n);
    bar.appendChild(seg);
  });
  card.appendChild(bar);
  var leg = el('div', 'legend');
  segs.forEach(function (s) {
    var it = el('span', 'leg'); it.appendChild(el('i', 'dot ' + s.cls));
    it.appendChild(el('span', 'leg-l', s.label));
    it.appendChild(el('span', 'leg-n', fmtInt(s.n) + ' · ' + Math.round((s.n || 0) / total * 100) + '%'));
    leg.appendChild(it);
  });
  card.appendChild(leg);
  return card;
}

function trioCard(title, items) {
  var card = el('div', 'bd');
  card.appendChild(el('div', 'bd-t', title));
  var row = el('div', 'trio');
  items.forEach(function (it) {
    var c = el('div', 'trio-c');
    c.appendChild(el('div', 'trio-v', it.v));
    c.appendChild(el('div', 'trio-k', it.k));
    row.appendChild(c);
  });
  card.appendChild(row);
  return card;
}

function listCard(title, items) {
  var card = el('div', 'bd');
  card.appendChild(el('div', 'bd-t', title));
  var max = items.reduce(function (a, it) { return Math.max(a, it.n || 0); }, 1);
  var wrap = el('div', 'toplist');
  if (!items.length) { wrap.appendChild(el('div', 'toplist-empty', 'No data yet')); }
  items.forEach(function (it) {
    var row = el('div', 'tl-row');
    row.appendChild(el('span', 'tl-l', it.v));
    var track = el('span', 'tl-track'); var fill = el('span', 'tl-fill'); fill.style.width = ((it.n || 0) / max * 100) + '%';
    track.appendChild(fill); row.appendChild(track);
    row.appendChild(el('span', 'tl-n', fmtInt(it.n)));
    wrap.appendChild(row);
  });
  card.appendChild(wrap);
  return card;
}

function renderDashboard(s) {
  var kpis = $('#kpis'); kpis.innerHTML = ''; kpis.hidden = true;

  var bd = $('#breakdowns'); bd.innerHTML = '';
  bd.appendChild(kpiCard('Total links', fmtInt(s.totalSites), 'websites on file', true));
  bd.appendChild(trioCard('Authority (average)', [
    { k: 'DA', v: s.avgDa || '—' }, { k: 'DR', v: s.avgDr || '—' }, { k: 'Auth Score', v: s.avgAs || '—' }
  ]));
  bd.appendChild(listCard('Top categories', s.topCategories || []));
  bd.appendChild(listCard('Top countries', s.topCountries || []));
}

async function loadSummary() {
  try {
    LAST_SUMMARY = await api('/api/summary');
    renderDashboard(LAST_SUMMARY);
  } catch (e) {}
}

/* ========================= HOME: search ========================= */
function gatherFind() {
  var f = views.find.filters;
  f.q = $('#qKeyword').value.trim();
  f.category = $('#qCategory').value;
  f.dofollow = $('#qDofollow .chipbtn.act').getAttribute('data-v');
  f.source = $('#qSource').value;
  f.country = $('#qCountry').value;
  f.minDa = $('#qMinDa').value;
  f.maxDa = $('#qMaxDa').value;
  f.minDr = $('#qMinDr').value;
  f.maxDr = $('#qMaxDr').value;
  f.minAs = $('#qMinAs').value;
  f.maxAs = $('#qMaxAs').value;
  f.minTraffic = $('#qMinTraffic').value;
  f.minPrice = budgetToUsd($('#qMinPrice').value);
  f.maxPrice = budgetToUsd($('#qMaxPrice').value);
  f.freeOnly = $('#qFreeOnly').getAttribute('data-on') === '1' ? '1' : '';
  f.page = 1;
}

async function runFind() {
  gatherFind();
  $('#findResults').hidden = false;
  try {
    var data = await loadView(views.find);
    $('#qCount').textContent = fmtInt(data.total) + ' matching ' + (data.total === 1 ? 'link' : 'links');
    $('#findResults').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) { toast('Could not load results', 'bad'); }
}

function resetFind() {
  ['#qKeyword', '#qCategory', '#qSource', '#qCountry',
   '#qMinDa', '#qMaxDa', '#qMinDr', '#qMaxDr', '#qMinAs', '#qMaxAs',
   '#qMinTraffic', '#qMinPrice', '#qMaxPrice'].forEach(function (s) { $(s).value = ''; });
  $$('#qDofollow .chipbtn').forEach(function (b, i) { b.classList.toggle('act', i === 0); });
  var fo = $('#qFreeOnly'); fo.setAttribute('data-on', '0'); fo.classList.remove('act');
  clearColFilters(views.find);
  views.find.filters = newFilters();
  $('#findResults').hidden = true; $('#qCount').textContent = '';
}

/* ========================= DETAILED tab ========================= */
function gatherAll() {
  var f = views.all.filters;
  f.q = $('#aKeyword').value.trim();
  f.category = $('#aCategory').value;
  f.placementType = $('#aPlacement').value;
  f.dofollow = $('#aDofollow').value;
  f.freePaid = $('#aFreePaid').value;
  f.dealType = $('#aDeal').value;
  f.country = $('#aCountry').value;
  f.page = 1;
}
function reloadAll() { gatherAll(); loadView(views.all).catch(function () { toast('Could not load data', 'bad'); }); }

function clearAll() {
  ['#aKeyword', '#aCategory', '#aPlacement', '#aDofollow', '#aFreePaid', '#aDeal', '#aCountry'].forEach(function (s) { $(s).value = ''; });
  clearColFilters(views.all);
  views.all.filters = newFilters(); reloadAll();
}

/* ========================= tabs ========================= */
function switchTab(name) {
  $$('.tab').forEach(function (t) { t.classList.toggle('act', t.getAttribute('data-tab') === name); });
  $('#viewHome').hidden = name !== 'home';
  $('#viewAll').hidden = name !== 'all';
  $('#viewPay').hidden = name !== 'pay';
  if (name === 'all' && !views.all.ready) reloadAll();
  if (name === 'pay' && window.Payments) window.Payments.show();
}

/* ========================= currency ========================= */
async function loadRates() {
  try {
    var d = await api('/api/rates');
    if (d && d.rates) { RATES = d.rates; RATE_INFO = { live: d.live, fetchedAt: d.fetchedAt }; }
  } catch (e) {}
  updateRateLabel();
}
function updateRateLabel() {
  var lbl = $('#curRate');
  if (DISPLAY_CUR === 'USD') { lbl.textContent = RATE_INFO.live ? 'live' : 'offline rates'; return; }
  var r = RATES[DISPLAY_CUR] || 1;
  lbl.textContent = '1 USD = ' + (CUR[DISPLAY_CUR] || '') + (Math.round(r * 100) / 100) + (RATE_INFO.live ? '' : ' (offline)');
}
function onCurrencyChange() {
  DISPLAY_CUR = $('#curSel').value;
  $('#budgetCur').textContent = DISPLAY_CUR;
  updateRateLabel();
  if (LAST_SUMMARY) renderDashboard(LAST_SUMMARY); else loadSummary();
  rerender(views.find); rerender(views.all);
  if (window.Payments) window.Payments.onCurrency();
}

/* ========================= meta / options ========================= */
async function loadMeta() {
  var meta = await api('/api/meta');
  function fill(sel, items, allLabel) {
    var s = $(sel); var cur = s.value; s.innerHTML = '';
    s.appendChild(new Option(allLabel, ''));
    items.forEach(function (it) { s.appendChild(new Option(it.v + ' (' + it.n + ')', it.v)); });
    s.value = cur;
  }
  fill('#qCategory', meta.categories, 'Any category');
  fill('#qCountry', meta.countries, 'Any country');
  fill('#qSource', meta.sources, 'Any source');
  fill('#aCategory', meta.categories, 'All categories');
  fill('#aCountry', meta.countries, 'All countries');
  fill('#aPlacement', meta.placementTypes, 'All placements');
  function dl(sel, items) { var d = $(sel); d.innerHTML = ''; items.forEach(function (it) { d.appendChild(new Option(it.v)); }); }
  dl('#dl_category', meta.categories); dl('#dl_country', meta.countries);
  dl('#dl_placement', meta.placementTypes); dl('#dl_source', meta.sources);
}

/* ========================= wizard (add / edit) ========================= */
var wiz = { mode: 'add', id: null, step: 0, max: 3 };

function setStep(n) {
  wiz.step = Math.max(0, Math.min(wiz.max - 1, n));
  $$('.wizstep').forEach(function (s) { s.classList.toggle('act', Number(s.getAttribute('data-step')) === wiz.step); });
  $$('#steps .step').forEach(function (s, i) { s.classList.toggle('done', i < wiz.step); s.classList.toggle('cur', i === wiz.step); });
  $$('#stepLabels span').forEach(function (s, i) { s.classList.toggle('cur', i === wiz.step); });
  $('#wizBack').hidden = wiz.step === 0;
  var last = wiz.step === wiz.max - 1;
  $('#wizNext').hidden = last;
  $('#wizSave').hidden = !last || !(CAP.create || CAP.update);
}

function fillForm(r) {
  $$('#recForm [data-k]').forEach(function (inp) {
    var k = inp.getAttribute('data-k');
    var v = r[k];
    if (k === 'priceCurrency' && (v == null || v === '')) v = 'USD';
    inp.value = (v == null) ? '' : v;
  });
}
function collectForm() {
  var o = {};
  $$('#recForm [data-k]').forEach(function (inp) { o[inp.getAttribute('data-k')] = inp.value; });
  return o;
}
function setFormDisabled(disabled) {
  $$('#recForm [data-k]').forEach(function (inp) { inp.disabled = disabled; });
}

function openAdd() {
  if (!CAP.create) { toast('Your role cannot add links', 'bad'); return; }
  wiz.mode = 'add'; wiz.id = null;
  $('#mTitle').textContent = 'Add link';
  $('#mSub').textContent = 'Fill a few fields — we reveal the rest step by step.';
  fillForm({ priceCurrency: 'USD' });
  setFormDisabled(false);
  $('#wizDelete').hidden = true; $('#roNote').hidden = true; $('#wizOpen').hidden = true;
  $('#wizSave').textContent = 'Save link';
  setStep(0); showModal();
}
function openEdit(r) {
  wiz.mode = 'edit'; wiz.id = r.id;
  var editable = !!CAP.update;
  $('#mTitle').textContent = editable ? 'Edit link' : 'View link';
  $('#mSub').textContent = r.name || ('Record ' + r.id);
  fillForm(r);
  setFormDisabled(!editable);
  $('#wizDelete').hidden = !CAP.del;
  $('#roNote').hidden = editable;
  var open = $('#wizOpen'); open.hidden = false; open.href = '/record.html?id=' + r.id;
  $('#wizSave').textContent = 'Save changes';
  setStep(0); showModal();
}

async function saveRec() {
  if (!(CAP.create || CAP.update)) { toast('Your role cannot save changes', 'bad'); return; }
  var body = collectForm();
  if (!String(body.name || '').trim()) { setStep(0); toast('Name / Website is required', 'bad'); return; }
  try {
    if (wiz.mode === 'add') { await api('/api/records', { method: 'POST', body: JSON.stringify(body) }); toast('Link added'); }
    else { await api('/api/records/' + wiz.id, { method: 'PUT', body: JSON.stringify(body) }); toast('Changes saved'); }
    hideModal();
    await refreshAll();
  } catch (e) {
    toast(e.status === 403 ? 'Your role is not allowed to do that' : 'Could not save', 'bad');
  }
}
async function deleteRec() {
  if (!CAP.del) { toast('Only superadmin can delete', 'bad'); return; }
  if (!confirm('Delete this link and all its client-usage records permanently?')) return;
  try { await api('/api/records/' + wiz.id, { method: 'DELETE' }); toast('Link deleted'); hideModal(); await refreshAll(); }
  catch (e) { toast('Could not delete', 'bad'); }
}

function showModal() { $('#overlay').hidden = false; }
function hideModal() { $('#overlay').hidden = true; }

async function refreshAll() {
  await loadMeta().catch(function () {});
  await loadSummary();
  if (views.find.ready && !$('#findResults').hidden) await loadView(views.find).catch(function () {});
  if (views.all.ready && !$('#viewAll').hidden) await loadView(views.all).catch(function () {});
}

/* ========================= auth / boot ========================= */
function showLogin() { $('#app').hidden = true; $('#login').style.display = 'flex'; }

function startApp(me, cap) {
  ME = me; CAP = cap || {};
  // Rebuild table headers on (re)login — the edit column depends on role.
  views.find.headBuilt = false; views.all.headBuilt = false;
  $('#login').style.display = 'none';
  $('#app').hidden = false;
  $('#whoami').textContent = me.name;
  var rb = $('#roleBadge'); rb.textContent = me.role; rb.className = 'rolebadge ' + me.role;
  $('#addBtn').hidden = !CAP.create;
  $('#exportBtn').hidden = !CAP.export;
  loadRates();
  loadMeta().catch(function () {});
  loadSummary();
  switchTab('home');
  maybeOpenEditParam();
}

// Deep link from the record detail page (/record.html → "Edit all fields").
// Opens the main update wizard for that record, then cleans the URL.
async function maybeOpenEditParam() {
  var id = new URLSearchParams(location.search).get('edit');
  if (!id) return;
  try { var r = await api('/api/records/' + encodeURIComponent(id)); openEdit(r); }
  catch (e) { /* not found / not allowed — ignore */ }
  try { history.replaceState({}, '', location.pathname); } catch (e) {}
}

function wire() {
  // login
  $('#loginForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var u = $('#u').value.trim(), p = $('#p').value;
    try {
      var r = await api('/api/login', { method: 'POST', body: JSON.stringify({ username: u, password: p }) });
      startApp(r.user, r.cap);
    } catch (err) {
      $('#loginErr').textContent = 'Incorrect user ID or password.'; $('#p').value = '';
      var c = $('.login-card'); c.style.animation = 'none'; void c.offsetWidth; c.style.animation = 'pop .4s var(--spring)';
    }
  });
  $('#logoutBtn').addEventListener('click', async function () { try { await api('/api/logout', { method: 'POST' }); } catch (e) {} showLogin(); });

  // tabs
  $$('.tab').forEach(function (t) { t.addEventListener('click', function () { switchTab(t.getAttribute('data-tab')); }); });

  // currency
  $('#curSel').addEventListener('change', onCurrencyChange);

  // home search
  $('#qRun').addEventListener('click', runFind);
  $('#qReset').addEventListener('click', resetFind);
  $('#qKeyword').addEventListener('keydown', function (e) { if (e.key === 'Enter') runFind(); });
  $$('#qDofollow .chipbtn').forEach(function (b) {
    b.addEventListener('click', function () { $$('#qDofollow .chipbtn').forEach(function (x) { x.classList.remove('act'); }); b.classList.add('act'); });
  });
  var fo = $('#qFreeOnly');
  fo.addEventListener('click', function () { var on = fo.getAttribute('data-on') === '1'; fo.setAttribute('data-on', on ? '0' : '1'); fo.classList.toggle('act', !on); if (!on) { $('#qMinPrice').value = ''; $('#qMaxPrice').value = ''; } });

  // detailed
  ['#aCategory', '#aPlacement', '#aDofollow', '#aFreePaid', '#aDeal', '#aCountry'].forEach(function (s) { $(s).addEventListener('change', reloadAll); });
  var searchT; $('#aKeyword').addEventListener('input', function () { clearTimeout(searchT); searchT = setTimeout(reloadAll, 280); });
  $('#aClear').addEventListener('click', clearAll);

  // add/export
  $('#addBtn').addEventListener('click', openAdd);
  $('#exportBtn').addEventListener('click', function () {
    var a = document.createElement('a'); a.href = '/api/export?format=csv'; a.download = ''; document.body.appendChild(a); a.click(); a.remove();
    toast('Downloading full dataset…');
  });

  // wizard
  $('#wizNext').addEventListener('click', function () { setStep(wiz.step + 1); });
  $('#wizBack').addEventListener('click', function () { setStep(wiz.step - 1); });
  $$('#stepLabels span').forEach(function (s, i) { s.addEventListener('click', function () { setStep(i); }); });
  $('#wizCancel').addEventListener('click', hideModal);
  $('#wizDelete').addEventListener('click', deleteRec);
  $('#recForm').addEventListener('submit', function (e) { e.preventDefault(); saveRec(); });
  $('#overlay').addEventListener('click', function (e) { if (e.target === this) hideModal(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('#overlay').hidden) hideModal(); });
}

/* ========================= shared bridge for payments.js ========================= */
window.OS = {
  api: api, toast: toast, el: el, $: $, $$: $$,
  fmtInt: fmtInt, fmtDate: fmtDate, CUR: CUR, convDisplay: convDisplay,
  cur: function () { return DISPLAY_CUR; },
  rates: function () { return RATES; },
  cap: function () { return CAP; },
  me: function () { return ME; }
};

async function boot() {
  wire();
  try { var cfg = await fetch('/api/config', { credentials: 'same-origin' }).then(function (r) { return r.json(); }); $('#loginHint').hidden = !(cfg && cfg.demo); }
  catch (e) { $('#loginHint').hidden = true; }
  try { var r = await api('/api/me'); startApp(r.user, r.cap); }
  catch (e) { showLogin(); }
}
boot();

})();
