/*
 * Payments tab — vendor / guest-blogger payment ledger.
 *
 * Design goal (the "Zoho" ask): you can update a payment from anywhere.
 *   - Click any underlined cell to edit it in place (single-field PUT).
 *   - Click the vendor name or the row's Edit button to open the full record —
 *     the one "main update" form that holds every field.
 *   - Click a report card to drill the table down to that slice.
 * Everything funnels through the same record on the server, so edits made in
 * one place show up everywhere.
 */
(function () {
"use strict";

var OS = window.OS || {};
var $ = OS.$, $$ = OS.$$, el = OS.el, api = OS.api, toast = OS.toast;
var fmtInt = OS.fmtInt, fmtDate = OS.fmtDate;

function fmtInr(n) { return (n == null || isNaN(n)) ? '—' : '₹' + fmtInt(Math.round(n)); }
function money(r) {
  if (r.amountChargedRaw) return r.amountChargedRaw;
  if (r.amountValue == null) return '—';
  var c = (OS.CUR && OS.CUR[r.amountCurrency]) || (r.amountCurrency ? r.amountCurrency + ' ' : '');
  return c + fmtInt(r.amountValue);
}

/* ---- display-currency conversion for the INR totals (reads app.js state) ---- */
function convLabel(inr) {
  var cur = OS.cur ? OS.cur() : 'USD';
  if (cur === 'INR' || inr == null) return '';
  var v = OS.convDisplay ? OS.convDisplay(inr, 'INR') : null;
  if (v == null) return '';
  return '≈ ' + ((OS.CUR && OS.CUR[cur]) || '') + fmtInt(Math.round(v));
}

/* ========================= columns ========================= */
// A tight, readable set of columns — Vendor first. Every other field lives in
// the full record, opened by clicking the row. Keeping the table narrow (and
// not 20-plus columns wide) is the core UX fix.
var COLS = [
  { k: 'vendorName', label: 'Vendor', sortable: true },
  { k: 'customer', label: 'Client', sortable: true },
  { k: 'invoiceNo', label: 'Invoice', sortable: true },
  { k: 'invoiceDate', label: 'Inv date', sortable: true, date: true },
  { k: 'amountChargedRaw', label: 'Charged' },
  { k: 'payableInr', label: 'Payable ₹', sortable: true, num: true, inr: true },
  { k: 'paymentDate', label: 'Paid on', sortable: true, date: true },
  { k: 'paymentMode', label: 'Mode', sortable: true },
  { k: 'paymentStatus', label: 'Status', sortable: true, chip: true }
];

var CAP = {};
var F = { sort: 'updatedAt', dir: 'desc', page: 1, pageSize: 25 };
var LAST = null, META = null, READY = false, headBuilt = false, headCells = {};

/* ========================= params / load ========================= */
function gatherFilters() {
  F.q = $('#pKeyword').value.trim();
  F.customer = $('#pCustomer').value;
  F.paymentMode = $('#pMode').value;
  F.amountCurrency = $('#pCurrency').value;
  F.paymentStatus = $('#pStatus').value;
  F.settled = $('#pSettled').value;
  F.fromDate = $('#pFrom').value;
  F.toDate = $('#pTo').value;
}
function params() {
  var p = new URLSearchParams();
  Object.keys(F).forEach(function (k) { var v = F[k]; if (v !== '' && v != null) p.set(k, v); });
  return p.toString();
}

async function load() {
  var qs = params();
  var listP = api('/api/payments?' + qs);
  var sumP = api('/api/payments/summary?' + qs);
  var data, sum;
  try { data = await listP; sum = await sumP; }
  catch (e) { toast('Could not load payments', 'bad'); return; }
  LAST = data; READY = true;
  renderReports(sum);
  renderHead(); renderRows(data.rows); renderStats(data); renderPager(data); renderPageSize(data);
}
/* ========================= reports ========================= */
function kpi(k, val, sub, accent) {
  var d = el('div', 'kpi' + (accent ? ' lead' : ''));
  d.appendChild(el('div', 'kpi-k', k));
  d.appendChild(el('div', 'kpi-v', val));
  if (sub) d.appendChild(el('div', 'kpi-sub', sub));
  return d;
}

// Just the headline KPI row — the long stack of breakdown cards was the main
// thing making this tab feel endless. Drill-downs live in the filter toolbar.
function renderReports(s) {
  var kp = $('#payKpis'); if (!kp) return; kp.innerHTML = '';
  kp.appendChild(kpi('Total payable', fmtInr(s.sumPayable), convLabel(s.sumPayable) || 'net to vendors', true));
  kp.appendChild(kpi('Invoices', fmtInt(s.total)));
  kp.appendChild(kpi('Vendors', fmtInt(s.vendors)));
  kp.appendChild(kpi('Clients', fmtInt(s.customers)));
  kp.appendChild(kpi('Pending', fmtInt(s.pending), s.pending ? 'awaiting payment' : 'all paid'));
  kp.appendChild(kpi('Unsettled', fmtInt(s.unsettled), 'JWC / AM'));
}

/* ========================= table ========================= */
function canEdit() { return !!CAP.update; }

function buildHead() {
  var tr = $('#payHead'); tr.innerHTML = ''; headCells = {};
  COLS.forEach(function (c) {
    var th = el('th', c.sortable ? null : 'nosort');
    var lab = el('div', 'th-lab'); lab.textContent = c.label;
    if (c.sortable) lab.appendChild(el('span', 'ar', '▼'));
    th.appendChild(lab);
    if (c.sortable) th.addEventListener('click', function () {
      if (F.sort === c.k) F.dir = F.dir === 'asc' ? 'desc' : 'asc';
      else { F.sort = c.k; F.dir = c.num ? 'desc' : 'asc'; }
      F.page = 1; load();
    });
    var inp = el('input', 'colfilter'); inp.type = 'text'; inp.placeholder = 'Filter';
    inp.value = F['col_' + c.k] || '';
    inp.addEventListener('click', function (e) { e.stopPropagation(); });
    var t; inp.addEventListener('input', function () {
      clearTimeout(t); t = setTimeout(function () {
        var v = inp.value.trim(); if (v) F['col_' + c.k] = v; else delete F['col_' + c.k];
        F.page = 1; load();
      }, 300);
    });
    th.appendChild(inp);
    tr.appendChild(th); headCells[c.k] = th;
  });
  var th2 = el('th', 'nosort'); th2.textContent = ''; tr.appendChild(th2);
  headBuilt = true; updateHeadSort();
}
function updateHeadSort() {
  COLS.forEach(function (c) {
    if (!c.sortable) return; var th = headCells[c.k]; if (!th) return;
    var ar = th.querySelector('.ar');
    if (c.k === F.sort) { th.classList.add('act'); if (ar) ar.textContent = F.dir === 'asc' ? '▲' : '▼'; }
    else { th.classList.remove('act'); if (ar) ar.textContent = '▼'; }
  });
}
function renderHead() { if (!headBuilt) buildHead(); else updateHeadSort(); }

function statusChip(v) {
  if (/paid/i.test(v || '')) return el('span', 'chip free', 'Paid');
  if (/pending/i.test(v || '')) return el('span', 'chip paid', 'Pending');
  return el('span', 'chip mut', v || '—');
}

// Fill a <td> with plain, read-only content. Editing is done by clicking the
// row to open the full record — no inline per-cell editing.
function paintCell(td, c, r) {
  td.innerHTML = '';
  td.className = c.num ? 'num' : '';
  if (c.chip) { td.appendChild(statusChip(r[c.k])); return; }
  var val;
  if (c.inr) val = r[c.k] == null ? '—' : fmtInr(r[c.k]);
  else if (c.date) val = fmtDate(r[c.k]);
  else if (c.num) val = r[c.k] == null ? '—' : fmtInt(r[c.k]);
  else val = (r[c.k] == null || r[c.k] === '') ? '—' : String(r[c.k]);
  td.appendChild(document.createTextNode(val));
}

function renderRows(rows) {
  var tb = $('#payRows'); tb.innerHTML = '';
  $('#payEmpty').hidden = rows.length > 0;
  $('#payEditHint').hidden = !rows.length;
  rows.forEach(function (r) {
    var tr = el('tr', 'clickrow');
    COLS.forEach(function (c) { var td = el('td'); paintCell(td, c, r); tr.appendChild(td); });
    var tdE = el('td', 'num');
    var b = el('button', 'row-edit', canEdit() ? 'Edit' : 'View');
    b.addEventListener('click', function (e) { e.stopPropagation(); openModal(r.id); });
    tdE.appendChild(b); tr.appendChild(tdE);
    // Click anywhere on the row to open the full record.
    tr.addEventListener('click', function (e) { if (e.target.closest('a,button,input,select')) return; openModal(r.id); });
    tb.appendChild(tr);
  });
}

function tileStat(k, v, y) { var d = el('div', 'stat glass'); d.appendChild(el('div', 'k', k)); d.appendChild(el('div', 'v' + (y ? ' y' : ''), v)); return d; }
function renderStats(data) {
  var box = $('#payStats'); box.innerHTML = '';
  var from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  var to = Math.min(data.page * data.pageSize, data.total);
  var pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  box.appendChild(tileStat('Rows', fmtInt(data.total), true));
  box.appendChild(tileStat('Showing', data.total ? (from + '–' + to) : '0'));
  box.appendChild(tileStat('Page', data.page + ' / ' + pages));
}
function renderPager(data) {
  var p = $('#payPager'); p.innerHTML = '';
  var pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  if (pages <= 1) return;
  function pg(label, target, opts) {
    var b = el('button', 'pg' + (opts && opts.act ? ' act' : ''), label);
    if (opts && opts.dis) b.disabled = true;
    b.addEventListener('click', function () { F.page = target; load(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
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
var PAGE_SIZES = [10, 25, 50, 100, 200];
function renderPageSize(data) {
  var host = $('#payPageSize'); host.innerHTML = '';
  host.appendChild(el('span', 'ps-k', 'Rows per page'));
  var sel = el('select', 'sel ps-sel');
  PAGE_SIZES.forEach(function (n) { var o = new Option(String(n), String(n)); if (n === F.pageSize) o.selected = true; sel.appendChild(o); });
  sel.addEventListener('change', function () { F.pageSize = parseInt(sel.value, 10) || 25; F.page = 1; load(); });
  host.appendChild(sel);
}

/* ========================= filters ========================= */
function applyFilters() { gatherFilters(); F.page = 1; load(); }
function clearFilters() {
  ['#pKeyword', '#pCustomer', '#pMode', '#pCurrency', '#pStatus', '#pSettled', '#pFrom', '#pTo'].forEach(function (s) { $(s).value = ''; });
  if (headCells) Object.keys(headCells).forEach(function (k) { var i = headCells[k].querySelector('.colfilter'); if (i) i.value = ''; });
  F = { sort: 'updatedAt', dir: 'desc', page: 1, pageSize: F.pageSize };
  load();
}

async function loadMeta() {
  try { META = await api('/api/payments/meta'); } catch (e) { return; }
  function fill(sel, items, all) { var s = $(sel), cur = s.value; s.innerHTML = ''; s.appendChild(new Option(all, '')); items.forEach(function (it) { s.appendChild(new Option(it.v + ' (' + it.n + ')', it.v)); }); s.value = cur; }
  fill('#pCustomer', META.customers, 'All clients');
  fill('#pMode', META.modes, 'All modes');
  fill('#pCurrency', META.currencies, 'All currencies');
  function dl(sel, items) { var d = $(sel); d.innerHTML = ''; items.forEach(function (it) { d.appendChild(new Option(it.v)); }); }
  dl('#dl_customer', META.customers); dl('#dl_paymode', META.modes);
}

/* ========================= modal (the "main update") ========================= */
var modal = { id: null };
function fillForm(r) {
  $$('#payForm [data-k]').forEach(function (inp) {
    var k = inp.getAttribute('data-k'); var v = r[k];
    inp.value = (v == null) ? '' : v;
  });
}
function collectForm() { var o = {}; $$('#payForm [data-k]').forEach(function (inp) { o[inp.getAttribute('data-k')] = inp.value; }); return o; }
function setDisabled(dis) { $$('#payForm [data-k]').forEach(function (inp) { inp.disabled = dis; }); }

function openAdd() {
  if (!CAP.create) { toast('Your role cannot add payments', 'bad'); return; }
  modal.id = null;
  $('#payMTitle').textContent = 'Add payment';
  $('#payMSub').textContent = 'New vendor invoice — fill what you have, update the rest any time.';
  fillForm({ paymentStatus: 'Pending' });
  setDisabled(false);
  $('#payDelete').hidden = true; $('#payRoNote').hidden = true;
  $('#paySave').hidden = false; $('#paySave').textContent = 'Save payment';
  show();
}
async function openModal(id) {
  var r;
  try { r = await api('/api/payments/' + id); } catch (e) { toast('Could not open record', 'bad'); return; }
  modal.id = id;
  var editable = !!CAP.update;
  $('#payMTitle').textContent = editable ? 'Edit payment' : 'Payment';
  $('#payMSub').textContent = (r.vendorName || 'Record ' + id) + (r.invoiceNo ? ' · ' + r.invoiceNo : '');
  fillForm(r);
  setDisabled(!editable);
  $('#payDelete').hidden = !CAP.del;
  $('#payRoNote').hidden = editable;
  $('#paySave').hidden = !editable;
  $('#paySave').textContent = 'Save changes';
  show();
}
function show() { $('#payOverlay').hidden = false; }
function hide() { $('#payOverlay').hidden = true; }

async function save(e) {
  e.preventDefault();
  if (!(CAP.create || CAP.update)) { toast('Your role cannot save', 'bad'); return; }
  var body = collectForm();
  if (!String(body.vendorName || '').trim()) { toast('Vendor name is required', 'bad'); return; }
  try {
    if (modal.id == null) { await api('/api/payments', { method: 'POST', body: JSON.stringify(body) }); toast('Payment added'); }
    else { await api('/api/payments/' + modal.id, { method: 'PUT', body: JSON.stringify(body) }); toast('Changes saved'); }
    hide(); await loadMeta(); await load();
  } catch (err) { toast(err.status === 403 ? 'Not allowed' : 'Could not save', 'bad'); }
}
async function del() {
  if (!CAP.del) { toast('Only superadmin can delete', 'bad'); return; }
  if (!confirm('Delete this payment record permanently?')) return;
  try { await api('/api/payments/' + modal.id, { method: 'DELETE' }); toast('Deleted'); hide(); await loadMeta(); await load(); }
  catch (e) { toast('Could not delete', 'bad'); }
}

/* ========================= update-data facility (import / rectify) ======== */
var sync = { fileText: null, fileName: '' };

function syncSource() { var r = document.querySelector('input[name="syncSrc"]:checked'); return r ? r.value : 'bundled'; }
function syncMode() { var r = document.querySelector('input[name="syncMode"]:checked'); return r ? r.value : 'upsert'; }
function syncBusy(on) { $('#syncBusy').hidden = !on; }

// Raw POST of CSV text — Content-Type text/csv so the global JSON body parser
// skips it and the route's text parser (which accepts any type) reads it whole.
async function postCsv(qs, text) {
  var res = await fetch('/api/payments/import?' + qs, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'text/csv' }, body: text || ''
  });
  var data = null; try { data = await res.json(); } catch (e) {}
  if (res.status === 401) { location.reload(); throw new Error('unauth'); }
  if (!res.ok) { var err = new Error((data && data.error) || ('http_' + res.status)); err.status = res.status; err.data = data; throw err; }
  return data;
}

function showSyncResult(host, html, kind) {
  var box = $(host); box.hidden = false; box.className = 'syncresult ' + (kind || 'info'); box.innerHTML = html;
}
function importBody() { return syncSource() === 'upload' ? (sync.fileText || '') : ''; }

function importQs(dry) {
  var p = new URLSearchParams();
  p.set('source', syncSource());
  p.set('mode', syncMode());
  if (dry) p.set('dryRun', '1');
  return p.toString();
}
function countsLine(d) {
  return '<b>' + fmtInt(d.parsed) + '</b> rows read · ' +
    '<span class="sc g">' + fmtInt(d.created) + ' new</span> · ' +
    '<span class="sc a">' + fmtInt(d.updated) + ' updated</span> · ' +
    '<span class="sc mut">' + fmtInt(d.unchanged) + ' unchanged</span> · ledger → <b>' + fmtInt(d.total) + '</b>';
}

async function doImport(dry) {
  if (syncSource() === 'upload' && !sync.fileText) { toast('Choose a CSV file first', 'bad'); return; }
  syncBusy(true);
  try {
    var d = await postCsv(importQs(dry), importBody());
    if (dry) {
      showSyncResult('#syncImportResult',
        'Preview — nothing saved yet:<br>' + countsLine(d) +
        (d.mode === 'replace' ? '<br><span class="sc r">Replace mode will delete the current ' + fmtInt(db_total()) + ' rows.</span>' : ''),
        'info');
      $('#syncApply').disabled = false;
    } else {
      showSyncResult('#syncImportResult', 'Done — ' + countsLine(d), 'ok');
      $('#syncApply').disabled = true;
      toast('Ledger updated (' + fmtInt(d.created) + ' new, ' + fmtInt(d.updated) + ' updated)');
      await loadMeta(); await load();
    }
  } catch (e) {
    showSyncResult('#syncImportResult', 'Could not import: ' + (e.data && e.data.error || e.message), 'bad');
    if (e.status === 403) toast('Your role cannot import', 'bad');
  } finally { syncBusy(false); }
}
function db_total() { return (LAST && LAST.total) || 0; }

async function doRectify(dry) {
  syncBusy(true);
  try {
    var d = await (OS.api('/api/payments/rectify' + (dry ? '?dryRun=1' : ''), { method: 'POST' }));
    var fieldBits = Object.keys(d.fields || {}).map(function (k) { return k + ' (' + d.fields[k] + ')'; }).join(', ') || 'none';
    if (dry) {
      showSyncResult('#syncRectResult', 'Preview — <b>' + fmtInt(d.changed) + '</b> of ' + fmtInt(d.scanned) + ' rows would change. Fields: ' + fieldBits, 'info');
    } else {
      showSyncResult('#syncRectResult', 'Rectified <b>' + fmtInt(d.changed) + '</b> of ' + fmtInt(d.scanned) + ' rows. Fields: ' + fieldBits, 'ok');
      if (d.changed) { toast('Cleaned ' + fmtInt(d.changed) + ' rows'); await load(); }
      else toast('Already clean — nothing to fix');
    }
  } catch (e) {
    showSyncResult('#syncRectResult', 'Could not rectify: ' + (e.data && e.data.error || e.message), 'bad');
    if (e.status === 403) toast('Your role cannot rectify', 'bad');
  } finally { syncBusy(false); }
}

function openSync() {
  if (!CAP.update) { toast('Your role cannot update data', 'bad'); return; }
  sync.fileText = null; sync.fileName = '';
  $('#syncFile').value = ''; $('#syncFileMeta').textContent = '';
  $('#syncImportResult').hidden = true; $('#syncRectResult').hidden = true;
  $('#syncApply').disabled = true;
  $('#syncSrcBundled').checked = true; $('#syncModeUpsert').checked = true;
  $('#syncUploadRow').hidden = true;
  if (META && META.range && META.range.maxDate) {
    $('#syncBundledName').textContent = 'Bundled accounts sheet · current ledger ' + fmtInt(db_total()) + ' rows';
  }
  $('#paySyncOverlay').hidden = false;
}
function closeSync() { $('#paySyncOverlay').hidden = true; }

function wireSync() {
  $$('input[name="syncSrc"]').forEach(function (r) {
    r.addEventListener('change', function () {
      $('#syncUploadRow').hidden = syncSource() !== 'upload';
      $('#syncApply').disabled = true; $('#syncImportResult').hidden = true;
    });
  });
  $$('input[name="syncMode"]').forEach(function (r) {
    r.addEventListener('change', function () { $('#syncApply').disabled = true; $('#syncImportResult').hidden = true; });
  });
  $('#syncFile').addEventListener('change', function () {
    var f = this.files && this.files[0];
    $('#syncApply').disabled = true; $('#syncImportResult').hidden = true;
    if (!f) { sync.fileText = null; $('#syncFileMeta').textContent = ''; return; }
    var reader = new FileReader();
    reader.onload = function () { sync.fileText = String(reader.result || ''); $('#syncFileMeta').textContent = f.name + ' · ' + fmtInt(Math.round(f.size / 1024)) + ' KB'; };
    reader.onerror = function () { toast('Could not read file', 'bad'); };
    reader.readAsText(f);
  });
  $('#syncPreview').addEventListener('click', function () { doImport(true); });
  $('#syncApply').addEventListener('click', function () { doImport(false); });
  $('#rectPreview').addEventListener('click', function () { doRectify(true); });
  $('#rectApply').addEventListener('click', function () { doRectify(false); });
  $('#syncClose').addEventListener('click', closeSync);
  $('#paySyncOverlay').addEventListener('click', function (e) { if (e.target === this) closeSync(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('#paySyncOverlay').hidden) closeSync(); });
}

/* ========================= wiring + lifecycle ========================= */
var wired = false;
function wire() {
  if (wired) return; wired = true;
  wireSync();
  $('#paySyncBtn').addEventListener('click', openSync);
  var t; $('#pKeyword').addEventListener('input', function () { clearTimeout(t); t = setTimeout(applyFilters, 280); });
  ['#pCustomer', '#pMode', '#pCurrency', '#pStatus', '#pSettled', '#pFrom', '#pTo'].forEach(function (s) { $(s).addEventListener('change', applyFilters); });
  $('#pClear').addEventListener('click', clearFilters);
  $('#payAddBtn').addEventListener('click', openAdd);
  $('#payExportBtn').addEventListener('click', function () {
    var a = document.createElement('a'); a.href = '/api/export?type=payments&format=csv'; a.download = ''; document.body.appendChild(a); a.click(); a.remove();
    toast('Downloading ledger…');
  });
  $('#payForm').addEventListener('submit', save);
  $('#payCancel').addEventListener('click', hide);
  $('#payDelete').addEventListener('click', del);
  $('#payOverlay').addEventListener('click', function (e) { if (e.target === this) hide(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('#payOverlay').hidden) hide(); });
}

window.Payments = {
  show: function () {
    CAP = (OS.cap && OS.cap()) || {};
    wire();
    headBuilt = false; // role may have changed → rebuild (edit affordances)
    $('#payAddBtn').hidden = !CAP.create;
    $('#paySyncBtn').hidden = !CAP.update;
    $('#payExportBtn').hidden = !CAP.export;
    if (!META) loadMeta();
    load();
  },
  onCurrency: function () { if (READY) { /* re-label conv KPI + INR already native */ api('/api/payments/summary?' + params()).then(renderReports).catch(function () {}); } }
};

})();
