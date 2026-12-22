'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const db = require('./lib/db');
const { normDofollow, normCountry, normFreePaid, normDealType } = require('./lib/normalize');
const seed = require('./seed/seed');

// --- one-time setup ---------------------------------------------------------
seed();

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) {
  console.warn('[warn] JWT_SECRET not set — using a random secret; everyone is logged out on restart. Set JWT_SECRET in Railway for stable sessions.');
}
const COOKIE = 'os_token';
const PROD = process.env.NODE_ENV === 'production';

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// --- role capabilities ------------------------------------------------------
const CAP = {
  associate:  { view: true, create: true,  update: false, del: false, export: false },
  admin:      { view: true, create: true,  update: true,  del: false, export: false },
  superadmin: { view: true, create: true,  update: true,  del: true,  export: true },
  dev:        { view: true, create: false, update: false, del: false, export: true }
};

// --- auth helpers -----------------------------------------------------------
function signToken(user) {
  return jwt.sign({ id: user.id, username: user.username, name: user.name, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
}
function authUser(req) {
  const t = req.cookies[COOKIE];
  if (!t) return null;
  try { return jwt.verify(t, JWT_SECRET); } catch (e) { return null; }
}
function requireAuth(req, res, next) {
  const u = authUser(req);
  if (!u) return res.status(401).json({ error: 'not_authenticated' });
  req.user = u;
  req.cap = CAP[u.role] || {};
  next();
}
function requireCap(cap) {
  return (req, res, next) => {
    if (!req.cap || !req.cap[cap]) return res.status(403).json({ error: 'forbidden', need: cap });
    next();
  };
}

// --- record field handling --------------------------------------------------
const NUM_FIELDS = ['da', 'dr', 'authorityScore', 'spamScore', 'semrushTraffic', 'ahrefsTraffic', 'priceValue'];
const STR_FIELDS = ['name', 'website', 'category', 'placementType', 'freePaid', 'country', 'dofollow',
  'priceCurrency', 'priceQuoteDate', 'source', 'dealType', 'email', 'contact'];
const EDITABLE = [...STR_FIELDS, ...NUM_FIELDS];

// Only the keys present in the body are coerced, so a one-field inline edit
// (PUT {da:50}) updates just that column. priceCurrency is defaulted to USD
// only on create — never injected into a partial update, which would otherwise
// clobber a stored EUR/GBP price when some unrelated field is edited.
function coerce(body, { forCreate } = {}) {
  const out = {};
  for (const k of STR_FIELDS) {
    if (body[k] !== undefined && body[k] !== null) out[k] = String(body[k]).trim();
  }
  for (const k of NUM_FIELDS) {
    if (body[k] !== undefined && body[k] !== null && body[k] !== '') {
      const n = Number(body[k]);
      out[k] = isNaN(n) ? null : n;
    } else if (body[k] === '' || body[k] === null) {
      out[k] = null;
    }
  }
  if (out.dofollow !== undefined) out.dofollow = normDofollow(out.dofollow);
  if (out.country !== undefined) out.country = normCountry(out.country);
  if (out.freePaid !== undefined) out.freePaid = normFreePaid(out.freePaid) || out.freePaid;
  if (out.dealType !== undefined) out.dealType = normDealType(out.dealType) || out.dealType;
  if (forCreate && (out.priceCurrency === undefined || out.priceCurrency === '')) out.priceCurrency = 'USD';
  if (out.priceCurrency === '') out.priceCurrency = 'USD';
  return out;
}

function coerceUsage(body) {
  const str = (v) => (v == null ? '' : String(v).trim());
  const cost = body.cost === '' || body.cost == null ? null : Number(body.cost);
  return {
    client: str(body.client),
    cost: isNaN(cost) ? null : cost,
    costCurrency: str(body.costCurrency) || 'USD',
    usedBy: str(body.usedBy),
    liveUrl: str(body.liveUrl),
    usedDate: str(body.usedDate)
  };
}

// ============================ AUTH ROUTES ==================================
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'missing_credentials' });
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username).trim().toLowerCase());
  if (!u || !bcrypt.compareSync(String(password), u.passhash)) {
    return res.status(401).json({ error: 'invalid_credentials' });
  }
  res.cookie(COOKIE, signToken(u), {
    httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 7 * 24 * 3600 * 1000
  });
  res.json({ user: { username: u.username, name: u.name, role: u.role }, cap: CAP[u.role] });
});

app.post('/api/logout', (req, res) => {
  res.clearCookie(COOKIE);
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: { username: req.user.username, name: req.user.name, role: req.user.role }, cap: req.cap });
});

// Public: tells the login screen whether to show the starter-account hint.
app.get('/api/config', (req, res) => {
  res.json({ demo: !PROD });
});

// ============================ LIVE CURRENCY RATES ==========================
const SUPPORTED_CUR = ['USD', 'EUR', 'GBP', 'INR', 'AED'];
const FALLBACK_RATES = { USD: 1, EUR: 0.92, GBP: 0.79, INR: 83.3, AED: 3.67 };
let ratesCache = { at: 0, data: null };

async function getRates() {
  const now = Date.now();
  if (ratesCache.data && now - ratesCache.at < 3600 * 1000) return ratesCache.data;
  try {
    const r = await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    if (j && j.rates) {
      const rates = {};
      SUPPORTED_CUR.forEach(cur => { if (j.rates[cur] != null) rates[cur] = j.rates[cur]; });
      rates.USD = 1;
      ratesCache = { at: now, data: { base: 'USD', rates, fetchedAt: new Date().toISOString(), live: true } };
      return ratesCache.data;
    }
  } catch (e) { /* fall through to fallback */ }
  const data = { base: 'USD', rates: { ...FALLBACK_RATES }, fetchedAt: ratesCache.data ? ratesCache.data.fetchedAt : null, live: false };
  if (!ratesCache.data) ratesCache = { at: now, data };
  return ratesCache.data;
}
/** amount in currency `cur` -> USD (rates are units-of-cur per 1 USD). */
function toUsd(amount, cur, rates) {
  if (amount == null) return 0;
  const rate = rates[cur] || 1;
  return amount / rate;
}

app.get('/api/rates', requireAuth, async (req, res) => {
  res.json(await getRates());
});

// ============================ SUMMARY (home dashboard) =====================
app.get('/api/summary', requireAuth, async (req, res) => {
  const r = db.prepare(`
    SELECT COUNT(*) AS totalSites,
           ROUND(AVG(da)) AS avgDa,
           ROUND(AVG(dr)) AS avgDr,
           ROUND(AVG(authorityScore)) AS avgAs,
           SUM(CASE WHEN dofollow = 'Do-Follow' THEN 1 ELSE 0 END) AS dofollowCount,
           SUM(CASE WHEN dofollow = 'No-Follow' THEN 1 ELSE 0 END) AS nofollowCount,
           SUM(CASE WHEN lower(freePaid) = 'paid' THEN 1 ELSE 0 END) AS paidCount,
           SUM(CASE WHEN lower(freePaid) = 'free' THEN 1 ELSE 0 END) AS freeCount,
           SUM(CASE WHEN lower(dealType) = 'direct' THEN 1 ELSE 0 END) AS directCount,
           SUM(CASE WHEN lower(dealType) = 'broker' THEN 1 ELSE 0 END) AS brokerCount
    FROM records`).get();
  const clients = db.prepare("SELECT COUNT(DISTINCT client) AS n FROM usages WHERE client IS NOT NULL AND client <> ''").get().n;
  const usageCount = db.prepare('SELECT COUNT(*) AS n FROM usages').get().n;
  const topCategories = db.prepare(
    "SELECT category AS v, COUNT(*) AS n FROM records WHERE category IS NOT NULL AND category <> '' GROUP BY category ORDER BY n DESC LIMIT 6"
  ).all();
  const topCountries = db.prepare(
    "SELECT country AS v, COUNT(*) AS n FROM records WHERE country IS NOT NULL AND country <> '' GROUP BY country ORDER BY n DESC LIMIT 6"
  ).all();

  const rates = (await getRates()).rates;
  let spendUsd = 0;
  for (const row of db.prepare('SELECT cost, costCurrency FROM usages WHERE cost IS NOT NULL').all()) {
    spendUsd += toUsd(row.cost, row.costCurrency, rates);
  }
  const prices = db.prepare('SELECT priceValue, priceCurrency FROM records WHERE priceValue IS NOT NULL AND priceValue > 0').all();
  let priceSum = 0;
  for (const p of prices) priceSum += toUsd(p.priceValue, p.priceCurrency, rates);
  const avgPriceUsd = prices.length ? Math.round(priceSum / prices.length) : 0;

  res.json({
    totalSites: r.totalSites || 0,
    avgDa: r.avgDa || 0,
    avgDr: r.avgDr || 0,
    avgAs: r.avgAs || 0,
    dofollowCount: r.dofollowCount || 0,
    nofollowCount: r.nofollowCount || 0,
    paidCount: r.paidCount || 0,
    freeCount: r.freeCount || 0,
    directCount: r.directCount || 0,
    brokerCount: r.brokerCount || 0,
    clients, usageCount,
    spendUsd: Math.round(spendUsd),
    avgPriceUsd,
    pricedCount: prices.length,
    topCategories, topCountries
  });
});

// ============================ META (filter options) ========================
app.get('/api/meta', requireAuth, (req, res) => {
  const distinct = (col) => db.prepare(
    `SELECT ${col} AS v, COUNT(*) AS n FROM records WHERE ${col} IS NOT NULL AND ${col} <> '' GROUP BY ${col} ORDER BY n DESC`
  ).all();
  const range = db.prepare(
    `SELECT MIN(priceValue) AS minP, MAX(priceValue) AS maxP, MIN(da) AS minDa, MAX(da) AS maxDa,
            MAX(ahrefsTraffic) AS maxA, MAX(semrushTraffic) AS maxS, COUNT(*) AS total FROM records`
  ).get();
  res.json({
    categories: distinct('category'),
    countries: distinct('country'),
    placementTypes: distinct('placementType'),
    sources: distinct('source'),
    dealTypes: distinct('dealType'),
    range
  });
});

// ============================ RECORDS: LIST ================================
const SORT_COLS = {
  name: 'name', category: 'category', da: 'da', dr: 'dr', authorityScore: 'authorityScore',
  spamScore: 'spamScore', placementType: 'placementType', freePaid: 'freePaid',
  semrushTraffic: 'semrushTraffic', ahrefsTraffic: 'ahrefsTraffic', country: 'country',
  dofollow: 'dofollow', priceValue: 'priceValue', priceQuoteDate: 'priceQuoteDate',
  source: 'source', dealType: 'dealType', addedBy: 'addedBy', createdAt: 'createdAt', updatedAt: 'updatedAt'
};

// Columns that the per-column header filters may target (whitelist).
const FILTERABLE_COLS = ['name', 'category', 'da', 'dr', 'authorityScore', 'spamScore',
  'placementType', 'freePaid', 'semrushTraffic', 'ahrefsTraffic', 'country', 'dofollow',
  'priceValue', 'priceQuoteDate', 'source', 'dealType', 'email', 'contact',
  'addedBy', 'createdAt', 'updatedAt'];

function buildWhere(q) {
  const where = [], params = {};
  const add = (sql, key, val) => { where.push(sql); params[key] = val; };

  if (q.category)      add('category = @category', 'category', q.category);
  if (q.country)       add('country = @country', 'country', q.country);
  if (q.placementType) add('placementType = @placementType', 'placementType', q.placementType);
  if (q.source)        add('source = @source', 'source', q.source);
  if (q.dealType) {
    const dt = normDealType(q.dealType) || q.dealType;
    add('dealType = @dealType', 'dealType', dt);
  }
  if (q.freePaid) {
    const fp = normFreePaid(q.freePaid) || q.freePaid;
    add('freePaid = @freePaid', 'freePaid', fp);
  }
  if (q.dofollow) {
    const df = normDofollow(q.dofollow);
    if (df) add('dofollow = @dofollow', 'dofollow', df);
  }
  if (q.minDa)      add('da >= @minDa', 'minDa', Number(q.minDa));
  if (q.maxDa)      add('da <= @maxDa', 'maxDa', Number(q.maxDa));
  if (q.minDr)      add('dr >= @minDr', 'minDr', Number(q.minDr));
  if (q.maxDr)      add('dr <= @maxDr', 'maxDr', Number(q.maxDr));
  if (q.minAs)      add('authorityScore >= @minAs', 'minAs', Number(q.minAs));
  if (q.maxAs)      add('authorityScore <= @maxAs', 'maxAs', Number(q.maxAs));
  if (q.minTraffic) add('(COALESCE(ahrefsTraffic,0) >= @minTraffic OR COALESCE(semrushTraffic,0) >= @minTraffic)', 'minTraffic', Number(q.minTraffic));

  // Per-column header filters: `col_<field>=text` → case-insensitive contains.
  // Column names are whitelisted, so interpolating them into SQL is safe.
  for (const col of FILTERABLE_COLS) {
    const key = 'col_' + col;
    const val = q[key];
    if (val != null && String(val).trim() !== '') {
      add(`CAST(${col} AS TEXT) LIKE @${key}`, key, '%' + String(val).trim() + '%');
    }
  }
  if (q.minPrice)   add('priceValue >= @minPrice', 'minPrice', Number(q.minPrice));
  if (q.maxPrice)   add('priceValue <= @maxPrice', 'maxPrice', Number(q.maxPrice));
  if (q.freeOnly === '1') where.push("(lower(freePaid) = 'free' OR priceValue IS NULL OR priceValue = 0)");
  if (q.q) {
    where.push(`(name LIKE @kw OR website LIKE @kw OR email LIKE @kw OR country LIKE @kw
                 OR category LIKE @kw OR source LIKE @kw
                 OR EXISTS (SELECT 1 FROM usages u WHERE u.recordId = records.id AND u.client LIKE @kw))`);
    params.kw = '%' + String(q.q).trim() + '%';
  }
  return { clause: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

function attachUsage(rows) {
  if (!rows.length) return rows;
  const ids = rows.map(r => r.id);
  const ph = ids.map(() => '?').join(',');
  const aggs = db.prepare(
    `SELECT recordId, COUNT(*) AS n, COUNT(DISTINCT client) AS clients FROM usages
     WHERE recordId IN (${ph}) GROUP BY recordId`
  ).all(...ids);
  const map = {};
  aggs.forEach(a => { map[a.recordId] = a; });
  rows.forEach(r => { const a = map[r.id]; r.usageCount = a ? a.n : 0; r.clientCount = a ? a.clients : 0; });
  return rows;
}

app.get('/api/records', requireAuth, (req, res) => {
  const q = req.query;
  const { clause, params } = buildWhere(q);

  const sortKey = SORT_COLS[q.sort] || 'updatedAt';
  const dir = String(q.dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  const total = db.prepare(`SELECT COUNT(*) AS n FROM records ${clause}`).get(params).n;

  const pageSize = Math.min(Math.max(parseInt(q.pageSize, 10) || 25, 1), 200);
  const page = Math.max(parseInt(q.page, 10) || 1, 1);
  const offset = (page - 1) * pageSize;

  const rows = db.prepare(
    `SELECT * FROM records ${clause}
     ORDER BY (${sortKey} IS NULL), ${sortKey} ${dir}, id DESC
     LIMIT @_limit OFFSET @_offset`
  ).all({ ...params, _limit: pageSize, _offset: offset });
  attachUsage(rows);

  res.json({ rows, total, page, pageSize });
});

app.get('/api/records/:id', requireAuth, (req, res) => {
  const r = db.prepare('SELECT * FROM records WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'not_found' });
  r.usages = db.prepare('SELECT * FROM usages WHERE recordId = ? ORDER BY id DESC').all(r.id);
  res.json(r);
});

// ============================ RECORDS: CREATE =============================
app.post('/api/records', requireAuth, requireCap('create'), (req, res) => {
  const data = coerce(req.body || {}, { forCreate: true });
  if (!data.name) return res.status(400).json({ error: 'name_required' });
  data.addedBy = req.user.name || req.user.username;

  const cols = Object.keys(data);
  const info = db.prepare(
    `INSERT INTO records (${cols.join(',')}) VALUES (${cols.map(c => '@' + c).join(',')})`
  ).run(data);
  const row = db.prepare('SELECT * FROM records WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(row);
});

// ============================ RECORDS: UPDATE =============================
app.put('/api/records/:id', requireAuth, requireCap('update'), (req, res) => {
  const existing = db.prepare('SELECT id FROM records WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'not_found' });

  const data = coerce(req.body || {});
  const cols = Object.keys(data).filter(k => EDITABLE.includes(k));
  if (!cols.length) return res.status(400).json({ error: 'no_fields' });

  db.prepare(
    `UPDATE records SET ${cols.map(c => c + ' = @' + c).join(', ')}, updatedAt = datetime('now') WHERE id = @id`
  ).run({ ...data, id: req.params.id });

  res.json(db.prepare('SELECT * FROM records WHERE id = ?').get(req.params.id));
});

// ============================ RECORDS: DELETE =============================
app.delete('/api/records/:id', requireAuth, requireCap('del'), (req, res) => {
  const info = db.prepare('DELETE FROM records WHERE id = ?').run(req.params.id);
  if (!info.changes) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true });
});

// ============================ USAGES (per link) ===========================
// Which client used this backlink, at what cost, by whom, and the live URL.
app.post('/api/records/:id/usages', requireAuth, requireCap('create'), (req, res) => {
  const rec = db.prepare('SELECT id FROM records WHERE id = ?').get(req.params.id);
  if (!rec) return res.status(404).json({ error: 'not_found' });
  const u = coerceUsage(req.body || {});
  if (!u.client) return res.status(400).json({ error: 'client_required' });
  if (!u.usedBy) u.usedBy = req.user.name || req.user.username;
  const info = db.prepare(
    `INSERT INTO usages (recordId, client, cost, costCurrency, usedBy, liveUrl, usedDate)
     VALUES (@recordId, @client, @cost, @costCurrency, @usedBy, @liveUrl, @usedDate)`
  ).run({ recordId: rec.id, ...u });
  res.status(201).json(db.prepare('SELECT * FROM usages WHERE id = ?').get(info.lastInsertRowid));
});

app.delete('/api/usages/:uid', requireAuth, requireCap('del'), (req, res) => {
  const info = db.prepare('DELETE FROM usages WHERE id = ?').run(req.params.uid);
  if (!info.changes) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true });
});

// ============================ PAYMENTS (vendor ledger) ====================
// Guest-blogger / vendor payment ledger imported from the accounts sheet.
const PAY_STR = ['vendorName', 'email', 'mobile', 'website', 'taxId', 'upiId', 'paypalId',
  'bankAccount', 'bankIfsc', 'invoiceNo', 'invoiceDate', 'amountChargedRaw', 'amountCurrency',
  'paymentDate', 'paymentMode', 'paymentStatus', 'comments', 'customer', 'chargedToCustomer',
  'customerInvoiceDate', 'settledJwcAm', 'tdsPaidOn'];
const PAY_NUM = ['serial', 'amountValue', 'basicInr', 'gstInr', 'totalInr', 'tdsInr', 'payableInr'];
const PAY_EDITABLE = [...PAY_STR, ...PAY_NUM];

// Only the keys actually present in the body are coerced — so a one-field
// inline edit (PUT {paymentStatus:'Paid'}) updates just that column.
function coercePayment(body, { forCreate } = {}) {
  const out = {};
  for (const k of PAY_STR) {
    if (body[k] !== undefined && body[k] !== null) out[k] = String(body[k]).trim();
  }
  for (const k of PAY_NUM) {
    if (body[k] !== undefined) {
      if (body[k] === '' || body[k] === null) out[k] = null;
      else { const n = Number(body[k]); out[k] = isNaN(n) ? null : n; }
    }
  }
  if (out.amountCurrency !== undefined) out.amountCurrency = out.amountCurrency.toUpperCase();
  // Derive Paid/Pending from the payment date when the caller didn't set it.
  if (forCreate && out.paymentStatus === undefined) {
    out.paymentStatus = out.paymentDate ? 'Paid' : 'Pending';
  }
  return out;
}

const PAY_SORT = {
  serial: 'serial', vendorName: 'vendorName', website: 'website', invoiceNo: 'invoiceNo',
  invoiceDate: 'invoiceDate', amountValue: 'amountValue', amountCurrency: 'amountCurrency',
  basicInr: 'basicInr', gstInr: 'gstInr', totalInr: 'totalInr', tdsInr: 'tdsInr',
  payableInr: 'payableInr', paymentDate: 'paymentDate', paymentMode: 'paymentMode',
  paymentStatus: 'paymentStatus', customer: 'customer', settledJwcAm: 'settledJwcAm',
  tdsPaidOn: 'tdsPaidOn', createdAt: 'createdAt', updatedAt: 'updatedAt'
};
const PAY_FILTER_COLS = ['serial', 'vendorName', 'email', 'mobile', 'website', 'taxId', 'upiId',
  'paypalId', 'bankAccount', 'bankIfsc', 'invoiceNo', 'invoiceDate', 'amountChargedRaw',
  'amountCurrency', 'basicInr', 'gstInr', 'totalInr', 'tdsInr', 'payableInr', 'paymentDate',
  'paymentMode', 'paymentStatus', 'comments', 'customer', 'customerInvoiceDate',
  'settledJwcAm', 'tdsPaidOn'];

function buildPayWhere(q) {
  const where = [], params = {};
  const add = (sql, key, val) => { where.push(sql); params[key] = val; };
  if (q.customer)      add('customer = @customer', 'customer', q.customer);
  if (q.vendor)        add('vendorName = @vendor', 'vendor', q.vendor);
  if (q.paymentMode)   add('paymentMode = @paymentMode', 'paymentMode', q.paymentMode);
  if (q.amountCurrency) add('amountCurrency = @amountCurrency', 'amountCurrency', String(q.amountCurrency).toUpperCase());
  if (q.paymentStatus) add('paymentStatus = @paymentStatus', 'paymentStatus', q.paymentStatus);
  if (q.settled === 'settled')   where.push("(settledJwcAm IS NOT NULL AND settledJwcAm <> '')");
  if (q.settled === 'unsettled') where.push("(settledJwcAm IS NULL OR settledJwcAm = '')");
  if (q.fromDate)      add('paymentDate >= @fromDate', 'fromDate', String(q.fromDate));
  if (q.toDate)        add('paymentDate <= @toDate', 'toDate', String(q.toDate));
  if (q.minPayable)    add('payableInr >= @minPayable', 'minPayable', Number(q.minPayable));
  if (q.maxPayable)    add('payableInr <= @maxPayable', 'maxPayable', Number(q.maxPayable));

  for (const col of PAY_FILTER_COLS) {
    const key = 'col_' + col;
    const val = q[key];
    if (val != null && String(val).trim() !== '') {
      add(`CAST(${col} AS TEXT) LIKE @${key}`, key, '%' + String(val).trim() + '%');
    }
  }
  if (q.q) {
    where.push(`(vendorName LIKE @kw OR website LIKE @kw OR email LIKE @kw OR invoiceNo LIKE @kw
                 OR customer LIKE @kw OR upiId LIKE @kw OR paypalId LIKE @kw OR taxId LIKE @kw
                 OR comments LIKE @kw)`);
    params.kw = '%' + String(q.q).trim() + '%';
  }
  return { clause: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

app.get('/api/payments/summary', requireAuth, (req, res) => {
  const { clause, params } = buildPayWhere(req.query);
  const base = db.prepare(`
    SELECT COUNT(*) AS total,
           COUNT(DISTINCT vendorName) AS vendors,
           COUNT(DISTINCT customer) AS customers,
           SUM(CASE WHEN lower(paymentStatus)='paid' THEN 1 ELSE 0 END) AS paid,
           SUM(CASE WHEN lower(paymentStatus)='paid' THEN 0 ELSE 1 END) AS pending,
           SUM(CASE WHEN settledJwcAm IS NOT NULL AND settledJwcAm<>'' THEN 1 ELSE 0 END) AS settled,
           SUM(CASE WHEN settledJwcAm IS NULL OR settledJwcAm='' THEN 1 ELSE 0 END) AS unsettled,
           COALESCE(SUM(payableInr),0) AS sumPayable,
           COALESCE(SUM(totalInr),0)   AS sumTotal,
           COALESCE(SUM(basicInr),0)   AS sumBasic,
           COALESCE(SUM(gstInr),0)     AS sumGst,
           COALESCE(SUM(tdsInr),0)     AS sumTds
    FROM payments ${clause}`).get(params);

  const grp = (col) => db.prepare(
    `SELECT ${col} AS v, COUNT(*) AS n, COALESCE(SUM(payableInr),0) AS sumInr
     FROM payments ${clause ? clause + ' AND' : 'WHERE'} ${col} IS NOT NULL AND ${col} <> ''
     GROUP BY ${col} ORDER BY sumInr DESC`
  ).all(params);

  const byMonth = db.prepare(
    `SELECT substr(paymentDate,1,7) AS v, COUNT(*) AS n, COALESCE(SUM(payableInr),0) AS sumInr
     FROM payments ${clause ? clause + ' AND' : 'WHERE'} paymentDate LIKE '____-__%'
     GROUP BY v ORDER BY v ASC`
  ).all(params);

  // Spend grouped by the invoice's calendar year — a quick year-over-year read.
  const byInvoiceYear = db.prepare(
    `SELECT substr(invoiceDate,1,4) AS v, COUNT(*) AS n, COALESCE(SUM(payableInr),0) AS sumInr
     FROM payments ${clause ? clause + ' AND' : 'WHERE'} invoiceDate LIKE '____-__%'
     GROUP BY v ORDER BY v ASC`
  ).all(params);

  // Aging of what is NOT yet paid, bucketed by days since the invoice date.
  const aging = db.prepare(
    `SELECT CASE
        WHEN julianday('now') - julianday(invoiceDate) <= 30 THEN '0–30 days'
        WHEN julianday('now') - julianday(invoiceDate) <= 60 THEN '31–60 days'
        WHEN julianday('now') - julianday(invoiceDate) <= 90 THEN '61–90 days'
        ELSE '90+ days' END AS v,
        COUNT(*) AS n, COALESCE(SUM(payableInr),0) AS sumInr
     FROM payments ${clause ? clause + ' AND' : 'WHERE'}
        lower(COALESCE(paymentStatus,'')) <> 'paid' AND invoiceDate LIKE '____-__-__'
     GROUP BY v ORDER BY MIN(julianday('now') - julianday(invoiceDate)) ASC`
  ).all(params);

  // Whether the TDS that was withheld has actually been deposited (tdsPaidOn set).
  const tds = db.prepare(
    `SELECT SUM(CASE WHEN tdsPaidOn IS NOT NULL AND tdsPaidOn <> '' THEN 1 ELSE 0 END) AS paid,
            SUM(CASE WHEN tdsPaidOn IS NULL OR tdsPaidOn = '' THEN 1 ELSE 0 END) AS pending
     FROM payments ${clause ? clause + ' AND' : 'WHERE'} tdsInr IS NOT NULL AND tdsInr > 0`
  ).get(params) || {};

  res.json({
    total: base.total || 0, vendors: base.vendors || 0, customers: base.customers || 0,
    paid: base.paid || 0, pending: base.pending || 0,
    settled: base.settled || 0, unsettled: base.unsettled || 0,
    sumPayable: Math.round(base.sumPayable), sumTotal: Math.round(base.sumTotal),
    sumBasic: Math.round(base.sumBasic), sumGst: Math.round(base.sumGst), sumTds: Math.round(base.sumTds),
    byMode: grp('paymentMode'),
    byCustomer: grp('customer').slice(0, 10),
    topVendors: grp('vendorName').slice(0, 10),
    byCurrency: db.prepare(
      `SELECT amountCurrency AS v, COUNT(*) AS n FROM payments ${clause ? clause + ' AND' : 'WHERE'} amountCurrency <> '' GROUP BY amountCurrency ORDER BY n DESC`
    ).all(params),
    byMonth,
    byInvoiceYear,
    aging,
    tdsPaid: tds.paid || 0,
    tdsPending: tds.pending || 0
  });
});

app.get('/api/payments/meta', requireAuth, (req, res) => {
  const distinct = (col) => db.prepare(
    `SELECT ${col} AS v, COUNT(*) AS n FROM payments WHERE ${col} IS NOT NULL AND ${col} <> '' GROUP BY ${col} ORDER BY n DESC`
  ).all();
  const range = db.prepare(
    `SELECT MIN(NULLIF(paymentDate,'')) AS minDate, MAX(paymentDate) AS maxDate,
            MIN(payableInr) AS minPay, MAX(payableInr) AS maxPay FROM payments`
  ).get();
  res.json({
    customers: distinct('customer'),
    vendors: distinct('vendorName'),
    modes: distinct('paymentMode'),
    currencies: distinct('amountCurrency'),
    statuses: distinct('paymentStatus'),
    range
  });
});

app.get('/api/payments', requireAuth, (req, res) => {
  const q = req.query;
  const { clause, params } = buildPayWhere(q);
  const sortKey = PAY_SORT[q.sort] || 'updatedAt';
  const dir = String(q.dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const total = db.prepare(`SELECT COUNT(*) AS n FROM payments ${clause}`).get(params).n;
  const pageSize = Math.min(Math.max(parseInt(q.pageSize, 10) || 25, 1), 200);
  const page = Math.max(parseInt(q.page, 10) || 1, 1);
  const rows = db.prepare(
    `SELECT * FROM payments ${clause}
     ORDER BY (${sortKey} IS NULL), ${sortKey} ${dir}, id DESC
     LIMIT @_limit OFFSET @_offset`
  ).all({ ...params, _limit: pageSize, _offset: (page - 1) * pageSize });
  res.json({ rows, total, page, pageSize });
});

app.get('/api/payments/:id', requireAuth, (req, res) => {
  const r = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'not_found' });
  res.json(r);
});

app.post('/api/payments', requireAuth, requireCap('create'), (req, res) => {
  const data = coercePayment(req.body || {}, { forCreate: true });
  if (!data.vendorName) return res.status(400).json({ error: 'vendor_required' });
  data.addedBy = req.user.name || req.user.username;
  const cols = Object.keys(data);
  const info = db.prepare(
    `INSERT INTO payments (${cols.join(',')}) VALUES (${cols.map(c => '@' + c).join(',')})`
  ).run(data);
  res.status(201).json(db.prepare('SELECT * FROM payments WHERE id = ?').get(info.lastInsertRowid));
});

// Full edit or single-field inline edit — both land here.
app.put('/api/payments/:id', requireAuth, requireCap('update'), (req, res) => {
  const existing = db.prepare('SELECT id FROM payments WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const data = coercePayment(req.body || {});
  const cols = Object.keys(data).filter(k => PAY_EDITABLE.includes(k));
  if (!cols.length) return res.status(400).json({ error: 'no_fields' });
  db.prepare(
    `UPDATE payments SET ${cols.map(c => c + ' = @' + c).join(', ')}, updatedAt = datetime('now') WHERE id = @id`
  ).run({ ...data, id: req.params.id });
  res.json(db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id));
});

app.delete('/api/payments/:id', requireAuth, requireCap('del'), (req, res) => {
  const info = db.prepare('DELETE FROM payments WHERE id = ?').run(req.params.id);
  if (!info.changes) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true });
});

// ---- Import / sync the ledger from the accounts sheet (the "update facility") --
// The sheet's row number (serial) is the natural key: on re-import, a row whose
// serial already exists is updated in place (file wins — this is how stale data
// gets rectified), a new serial is inserted, and rows you added inside the portal
// (serial = NULL) are left alone. "replace" wipes the table first (destructive).
const PAY_IMPORT_COLS = ['serial', 'vendorName', 'email', 'mobile', 'website', 'taxId',
  'upiId', 'paypalId', 'bankAccount', 'bankIfsc', 'invoiceNo', 'invoiceDate',
  'amountChargedRaw', 'amountValue', 'amountCurrency', 'basicInr', 'gstInr', 'totalInr',
  'tdsInr', 'payableInr', 'paymentDate', 'paymentMode', 'paymentStatus', 'comments',
  'customer', 'chargedToCustomer', 'customerInvoiceDate', 'settledJwcAm', 'tdsPaidOn'];

const eqCell = (a, b) => String(a == null ? '' : a) === String(b == null ? '' : b);

function normalizeImportRow(r) {
  const row = {};
  for (const c of PAY_IMPORT_COLS) row[c] = r[c] === undefined ? null : r[c];
  return row;
}

// The sheet's serial (row number) is the match key, but the sheet contains a
// handful of duplicate serials (two different invoices sharing a number). So we
// pair the Nth CSV row carrying a serial with the Nth stored row carrying that
// same serial (both in stable CSV/insert order). This makes re-importing the
// same file a true no-op and never cross-links two distinct invoices. Rows added
// inside the portal have no serial and are therefore never touched by an import.
function buildSerialIndex() {
  const index = {};
  for (const row of db.prepare('SELECT * FROM payments WHERE serial IS NOT NULL ORDER BY id ASC').all()) {
    (index[row.serial] = index[row.serial] || []).push(row);
  }
  return index;
}

function importCounts(rows, mode) {
  const index = mode === 'replace' ? {} : buildSerialIndex();
  const seen = {};
  let created = 0, updated = 0, unchanged = 0;
  for (const raw of rows) {
    const row = normalizeImportRow(raw);
    let existing = null;
    if (mode !== 'replace' && row.serial != null && index[row.serial]) {
      const i = seen[row.serial] || 0;
      existing = index[row.serial][i] || null;
      seen[row.serial] = i + 1;
    }
    if (!existing) { created++; continue; }
    if (PAY_IMPORT_COLS.some(c => !eqCell(existing[c], row[c]))) updated++; else unchanged++;
  }
  const curTotal = db.prepare('SELECT COUNT(*) AS n FROM payments').get().n;
  const total = mode === 'replace' ? rows.length : curTotal + created;
  return { parsed: rows.length, created, updated, unchanged, total };
}

function applyPaymentImport(rows, mode, user) {
  const addedBy = (user && (user.name || user.username)) || 'Sheet import';
  const insert = db.prepare(
    `INSERT INTO payments (${PAY_IMPORT_COLS.join(',')}, addedBy)
     VALUES (${PAY_IMPORT_COLS.map(c => '@' + c).join(',')}, @addedBy)`
  );
  let created = 0, updated = 0, unchanged = 0;
  const tx = db.transaction(() => {
    if (mode === 'replace') db.prepare('DELETE FROM payments').run();
    const index = mode === 'replace' ? {} : buildSerialIndex();
    const seen = {};
    for (const raw of rows) {
      const row = normalizeImportRow(raw);
      let existing = null;
      if (mode !== 'replace' && row.serial != null && index[row.serial]) {
        const i = seen[row.serial] || 0;
        existing = index[row.serial][i] || null;
        seen[row.serial] = i + 1;
      }
      if (existing) {
        const changed = PAY_IMPORT_COLS.filter(c => !eqCell(existing[c], row[c]));
        if (!changed.length) { unchanged++; continue; }
        db.prepare(
          `UPDATE payments SET ${changed.map(c => c + ' = @' + c).join(', ')}, updatedAt = datetime('now') WHERE id = @id`
        ).run({ ...row, id: existing.id });
        updated++;
      } else {
        insert.run({ ...row, addedBy });
        created++;
      }
    }
  });
  tx();
  const total = db.prepare('SELECT COUNT(*) AS n FROM payments').get().n;
  return { parsed: rows.length, created, updated, unchanged, total };
}

app.post('/api/payments/import', requireAuth, requireCap('update'),
  express.text({ type: () => true, limit: '25mb' }), (req, res) => {
    const { fromCsvText } = require('./lib/payments');
    const mode = String(req.query.mode || 'upsert').toLowerCase() === 'replace' ? 'replace' : 'upsert';
    const dryRun = String(req.query.dryRun || '') === '1';

    let text = '';
    if (String(req.query.source || '') === 'bundled') {
      const p = process.env.PAYMENTS_CSV ||
        path.join(__dirname, 'Justwords Guest Blogger Payment - 2022 - Guest Post.csv');
      if (!fs.existsSync(p)) return res.status(404).json({ error: 'bundled_csv_missing' });
      text = fs.readFileSync(p, 'utf8');
    } else {
      text = typeof req.body === 'string' ? req.body : '';
    }
    if (!text.trim()) return res.status(400).json({ error: 'empty_csv' });

    let rows;
    try { rows = fromCsvText(text); } catch (e) { return res.status(400).json({ error: 'parse_failed' }); }
    if (!rows.length) return res.status(400).json({ error: 'no_data_rows' });

    const result = dryRun ? importCounts(rows, mode) : applyPaymentImport(rows, mode, req.user);
    res.json({ ok: true, dryRun, mode, ...result });
  });

// ---- Rectify / clean the stored ledger in place (re-run normalisation) --------
app.post('/api/payments/rectify', requireAuth, requireCap('update'), (req, res) => {
  const { rectifyRow } = require('./lib/payments');
  const dryRun = String(req.query.dryRun || '') === '1';
  const rows = db.prepare('SELECT * FROM payments').all();
  const fields = {};
  let changed = 0;

  const scan = () => {
    for (const r of rows) {
      const clean = rectifyRow(r);
      const diff = Object.keys(clean).filter(k => !eqCell(r[k], clean[k]));
      if (!diff.length) continue;
      diff.forEach(k => { fields[k] = (fields[k] || 0) + 1; });
      changed++;
      if (!dryRun) {
        db.prepare(
          `UPDATE payments SET ${diff.map(k => k + ' = @' + k).join(', ')}, updatedAt = datetime('now') WHERE id = @id`
        ).run({ ...clean, id: r.id });
      }
    }
  };
  if (dryRun) scan(); else db.transaction(scan)();
  res.json({ ok: true, dryRun, scanned: rows.length, changed, fields });
});

// ============================ EXPORT (dev) ================================
const EXPORT_COLS = ['id', 'name', 'website', 'category', 'da', 'dr', 'authorityScore', 'spamScore',
  'placementType', 'freePaid', 'semrushTraffic', 'ahrefsTraffic', 'country', 'dofollow',
  'priceValue', 'priceCurrency', 'priceQuoteDate', 'source', 'dealType', 'email', 'contact',
  'addedBy', 'createdAt', 'updatedAt'];

const PAY_EXPORT_COLS = ['id', 'serial', 'vendorName', 'email', 'mobile', 'website', 'taxId',
  'upiId', 'paypalId', 'bankAccount', 'bankIfsc', 'invoiceNo', 'invoiceDate', 'amountChargedRaw',
  'amountValue', 'amountCurrency', 'basicInr', 'gstInr', 'totalInr', 'tdsInr', 'payableInr',
  'paymentDate', 'paymentMode', 'paymentStatus', 'comments', 'customer', 'chargedToCustomer',
  'customerInvoiceDate', 'settledJwcAm', 'tdsPaidOn', 'addedBy', 'createdAt', 'updatedAt'];

function toCsv(rows, cols) {
  const esc = (v) => {
    if (v == null) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const head = cols.join(',');
  const body = rows.map(r => cols.map(c => esc(r[c])).join(',')).join('\n');
  return head + '\n' + body;
}

app.get('/api/export', requireAuth, requireCap('export'), (req, res) => {
  const stamp = new Date().toISOString().slice(0, 10);
  const isPay = String(req.query.type).toLowerCase() === 'payments';
  const rows = isPay
    ? db.prepare('SELECT * FROM payments ORDER BY id ASC').all()
    : db.prepare('SELECT * FROM records ORDER BY id ASC').all();
  const cols = isPay ? PAY_EXPORT_COLS : EXPORT_COLS;
  const name = isPay ? 'payments' : 'outreach-full';
  if (String(req.query.format).toLowerCase() === 'json') {
    res.setHeader('Content-Disposition', `attachment; filename="${name}-${stamp}.json"`);
    res.setHeader('Content-Type', 'application/json');
    return res.send(JSON.stringify(rows, null, 2));
  }
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${stamp}.csv"`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.send(toCsv(rows, cols));
});

// --- health check -----------------------------------------------------------
// A cheap, unauthenticated endpoint so the host (Render/Railway) can confirm the
// service is live without hitting the SPA or the DB-backed routes.
app.get('/healthz', (req, res) => res.json({ ok: true }));

// --- static frontend --------------------------------------------------------
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// Bind explicitly to 0.0.0.0 so the platform proxy (Render/Railway) can reach
// the service. Node's default bind can resolve to an IPv6-only address that the
// proxy cannot connect to, which leaves requests hanging on the loading screen.
const HOST = process.env.HOST || '0.0.0.0';
app.listen(PORT, HOST, () => {
  console.log(`Outreach Studio running on http://${HOST}:${PORT}  (db: ${db.DB_PATH})`);
});
