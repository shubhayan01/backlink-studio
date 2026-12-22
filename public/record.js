(function () {
"use strict";

function $(s, r) { return (r || document).querySelector(s); }
function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
function fmtInt(n) { return (n === null || n === undefined || n === '' || isNaN(n)) ? '—' : Number(n).toLocaleString('en-US'); }
function fmtDate(s) { return s ? String(s).slice(0, 10) : '—'; }
var CUR = { USD: '$', EUR: '€', GBP: '£', INR: '₹', AED: 'AED ' };

function toast(msg, kind) {
  var t = el('div', 'toast ' + (kind || 'ok'), msg); $('#toasts').appendChild(t);
  setTimeout(function () { t.style.transition = 'opacity .3s'; t.style.opacity = '0'; setTimeout(function () { t.remove(); }, 320); }, 2300);
}

async function api(path, opts) {
  var res = await fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin' }, opts || {}));
  if (res.status === 401) { location.href = '/'; throw new Error('unauth'); }
  var data = null; try { data = await res.json(); } catch (e) {}
  if (!res.ok) { var err = new Error((data && data.error) || ('http_' + res.status)); err.status = res.status; throw err; }
  return data;
}

var ID = new URLSearchParams(location.search).get('id');
var CAP = {}, REC = null;

function metricItem(k, v) { var d = el('div', 'rm'); d.appendChild(el('div', 'rm-k', k)); d.appendChild(el('div', 'rm-v', v)); return d; }

function cost(u) {
  if (u.cost == null) return '—';
  return (CUR[u.costCurrency] || (u.costCurrency + ' ')) + fmtInt(u.cost);
}

function renderRecord(r) {
  REC = r;
  var label = String(r.name || r.website || 'Link').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
  $('#rTitle').textContent = label;
  document.title = label + ' · Link detail';

  var w = String(r.website || r.name || '');
  var visit = $('#rVisit');
  if (/^https?:\/\//i.test(w)) { visit.href = w; visit.hidden = false; } else { visit.hidden = true; }
  var editLink = $('#rEditLink');
  if (editLink) { editLink.href = '/?edit=' + r.id; editLink.hidden = !CAP.update; }
  $('#rMeta').textContent = [r.category, r.placementType, r.dofollow].filter(Boolean).join(' · ') || '';

  var m = $('#rMetrics'); m.innerHTML = '';
  m.appendChild(metricItem('DA', r.da == null ? '—' : r.da));
  m.appendChild(metricItem('DR', r.dr == null ? '—' : r.dr));
  m.appendChild(metricItem('Auth Score', r.authorityScore == null ? '—' : r.authorityScore));
  m.appendChild(metricItem('Spam', r.spamScore == null ? '—' : r.spamScore + '%'));
  m.appendChild(metricItem('Semrush', fmtInt(r.semrushTraffic)));
  m.appendChild(metricItem('Ahrefs', fmtInt(r.ahrefsTraffic)));
  m.appendChild(metricItem('Top country', r.country || '—'));
  m.appendChild(metricItem('Free / Paid', r.freePaid || '—'));
  m.appendChild(metricItem('Direct / Broker', r.dealType || '—'));
  m.appendChild(metricItem('Vendor price', r.priceValue == null ? '—' : (CUR[r.priceCurrency] || (r.priceCurrency + ' ')) + fmtInt(r.priceValue)));
  m.appendChild(metricItem('Quoted on', fmtDate(r.priceQuoteDate)));
  m.appendChild(metricItem('Source', r.source || '—'));
  m.appendChild(metricItem('Contact', r.email || r.contact || '—'));
  m.appendChild(metricItem('Added by', r.addedBy || '—'));

  renderUsages(r.usages || []);
}

var ALL_USAGES = [];

function renderUsages(list) {
  ALL_USAGES = list || [];
  var totalClients = {};
  ALL_USAGES.forEach(function (u) { if (u.client) totalClients[u.client] = 1; });
  var n = Object.keys(totalClients).length;
  $('#rUsageLead').textContent = ALL_USAGES.length
    ? (ALL_USAGES.length + (ALL_USAGES.length === 1 ? ' use' : ' uses') + ' across ' + n + (n === 1 ? ' client' : ' clients') + '.')
    : 'Every time this backlink was sold to a client — who, how much, placed by whom, and the live URL.';
  $('#rUseSearchWrap').hidden = ALL_USAGES.length === 0;
  applyUsageFilter();
}

function applyUsageFilter() {
  var box = $('#rUseSearch');
  var q = (box && box.value ? box.value : '').trim().toLowerCase();
  var list = !q ? ALL_USAGES : ALL_USAGES.filter(function (u) {
    return [u.client, u.usedBy, u.liveUrl, u.costCurrency].some(function (x) {
      return String(x == null ? '' : x).toLowerCase().indexOf(q) >= 0;
    });
  });
  drawUsages(list);
}

function drawUsages(list) {
  var tb = $('#rUseRows'); tb.innerHTML = '';
  $('#rUseEmpty').hidden = list.length > 0;
  list.forEach(function (u) {
    var tr = el('tr');
    tr.appendChild(td(u.client || '—', 'strong'));
    tr.appendChild(td(cost(u), 'num'));
    tr.appendChild(td(u.usedBy || '—'));
    var tdUrl = el('td');
    if (/^https?:\/\//i.test(u.liveUrl || '')) {
      var a = el('a', 'wlink'); a.href = u.liveUrl; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = u.liveUrl.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''); a.style.maxWidth = '280px';
      tdUrl.appendChild(a);
    } else tdUrl.textContent = u.liveUrl || '—';
    tr.appendChild(tdUrl);
    tr.appendChild(td(fmtDate(u.usedDate)));
    var tdX = el('td', 'num');
    if (CAP.del) { var b = el('button', 'row-edit', 'Remove'); b.addEventListener('click', function () { removeUsage(u.id); }); tdX.appendChild(b); }
    tr.appendChild(tdX);
    tb.appendChild(tr);
  });
}
function td(text, cls) { var e = el('td', cls === 'num' ? 'num' : null); if (cls === 'strong') e.style.fontWeight = '600'; e.textContent = text; return e; }

async function load() {
  try {
    var me = await api('/api/me'); CAP = me.cap || {};
  } catch (e) { return; }
  try {
    var r = await api('/api/records/' + encodeURIComponent(ID));
    $('#rLoading').hidden = true; $('#rpage').hidden = false;
    $('#rAddBtn').hidden = !CAP.create;
    renderRecord(r);
  } catch (e) {
    $('#rLoading').textContent = e.status === 404 ? 'Link not found.' : 'Could not load this link.';
  }
}

async function addUsage(e) {
  e.preventDefault();
  var body = {
    client: $('#u_client').value.trim(),
    cost: $('#u_cost').value,
    costCurrency: $('#u_cur').value,
    usedBy: $('#u_by').value.trim(),
    liveUrl: $('#u_url').value.trim(),
    usedDate: $('#u_date').value
  };
  if (!body.client) { toast('Client is required', 'bad'); return; }
  try {
    await api('/api/records/' + encodeURIComponent(ID) + '/usages', { method: 'POST', body: JSON.stringify(body) });
    toast('Use recorded');
    $('#rUseForm').hidden = true; $('#rUseForm').reset();
    var r = await api('/api/records/' + encodeURIComponent(ID)); renderRecord(r);
  } catch (err) { toast(err.status === 403 ? 'Your role cannot add uses' : 'Could not save', 'bad'); }
}

async function removeUsage(uid) {
  if (!confirm('Remove this client-usage record?')) return;
  try {
    await api('/api/usages/' + uid, { method: 'DELETE' });
    toast('Removed');
    var r = await api('/api/records/' + encodeURIComponent(ID)); renderRecord(r);
  } catch (e) { toast('Could not remove', 'bad'); }
}

function wire() {
  $('#rAddBtn').addEventListener('click', function () { var f = $('#rUseForm'); f.hidden = !f.hidden; if (!f.hidden) $('#u_client').focus(); });
  $('#rUseCancel').addEventListener('click', function () { $('#rUseForm').hidden = true; });
  $('#rUseForm').addEventListener('submit', addUsage);
  $('#rUseSearch').addEventListener('input', applyUsageFilter);
}

if (!ID) { $('#rLoading').textContent = 'No link specified.'; }
else { wire(); load(); }

})();
