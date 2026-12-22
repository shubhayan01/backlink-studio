'use strict';

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

// On Railway, attach a volume and set DB_PATH=/data/outreach.db so data survives
// redeploys. Locally it falls back to ./data/outreach.db.
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'outreach.db');

// Ensure the directory exists (the volume mount point always does, but local runs need it).
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// --- base schema (fresh installs) ------------------------------------------
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  username   TEXT UNIQUE NOT NULL,
  name       TEXT NOT NULL,
  passhash   TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('associate','admin','superadmin','dev')),
  createdAt  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS records (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,
  website        TEXT,
  category       TEXT,
  da             INTEGER,
  dr             INTEGER,
  authorityScore INTEGER,
  spamScore      INTEGER,
  placementType  TEXT,                    -- "link type": Guest Post / Niche Edit / Homepage / ...
  freePaid       TEXT,                    -- Free / Paid
  semrushTraffic INTEGER,
  ahrefsTraffic  INTEGER,
  country        TEXT,                    -- top traffic country
  dofollow       TEXT,                    -- Do-Follow / No-Follow
  priceValue     REAL,                    -- price asked by vendor
  priceCurrency  TEXT DEFAULT 'USD',
  priceQuoteDate TEXT,                    -- date of price quote
  source         TEXT,                    -- where the lead came from
  dealType       TEXT,                    -- Direct / Broker
  email          TEXT,                    -- contact email
  contact        TEXT,                    -- contact number
  addedBy        TEXT,
  createdAt      TEXT NOT NULL DEFAULT (datetime('now')),  -- added on
  updatedAt      TEXT NOT NULL DEFAULT (datetime('now'))   -- last edit
);

-- Which client used a given backlink, how much it cost, who placed it, where it went live.
CREATE TABLE IF NOT EXISTS usages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  recordId     INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  client       TEXT,
  cost         REAL,
  costCurrency TEXT DEFAULT 'USD',
  usedBy       TEXT,
  liveUrl      TEXT,
  usedDate     TEXT,
  createdAt    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Vendor / guest-blogger payment ledger (imported from the accounts sheet).
-- One row = one invoice/payment for a published guest post.
CREATE TABLE IF NOT EXISTS payments (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  serial              INTEGER,                 -- original sheet row number
  vendorName          TEXT,
  email               TEXT,
  mobile              TEXT,
  website             TEXT,                    -- publishing / live post URL
  taxId               TEXT,                    -- PAN (or GST id)
  upiId               TEXT,
  paypalId            TEXT,
  bankAccount         TEXT,
  bankIfsc            TEXT,
  invoiceNo           TEXT,
  invoiceDate         TEXT,
  amountChargedRaw    TEXT,                    -- exactly what the sheet said, e.g. "$50"
  amountValue         REAL,                    -- parsed amount
  amountCurrency      TEXT,                    -- USD / INR / GBP / EUR / ''
  basicInr            REAL,
  gstInr              REAL,
  totalInr            REAL,
  tdsInr              REAL,                     -- TDS @ 2%
  payableInr          REAL,                    -- net payable to vendor
  paymentDate         TEXT,
  paymentMode         TEXT,                     -- UPI / Paypal / Netbanking / ...
  paymentStatus       TEXT,                     -- Paid / Pending
  comments            TEXT,                     -- "Comments by Amlan"
  customer            TEXT,                     -- "For Customer" (end client)
  chargedToCustomer   TEXT,                     -- whether charged to the customer
  customerInvoiceDate TEXT,                     -- invoicing date/month to the customer
  settledJwcAm        TEXT,                     -- settled between JWC and AM
  tdsPaidOn           TEXT,
  addedBy             TEXT,
  createdAt           TEXT NOT NULL DEFAULT (datetime('now')),
  updatedAt           TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// --- migration: bring an older `records` table up to the new schema ---------
function cols(table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
}

const WANT = {
  placementType: 'TEXT', freePaid: 'TEXT', semrushTraffic: 'INTEGER', ahrefsTraffic: 'INTEGER',
  dofollow: 'TEXT', priceQuoteDate: 'TEXT', source: 'TEXT', dealType: 'TEXT'
};
let c = cols('records');
for (const [name, type] of Object.entries(WANT)) {
  if (!c.has(name)) db.exec(`ALTER TABLE records ADD COLUMN ${name} ${type}`);
}
c = cols('records');

// One-time backfill from legacy columns (old single-traffic + follow attr + price).
if (db.pragma('user_version', { simple: true }) < 2) {
  if (c.has('linkType')) {
    db.exec(`UPDATE records SET dofollow = linkType
             WHERE (dofollow IS NULL OR dofollow = '') AND linkType IS NOT NULL AND linkType <> ''`);
  }
  if (c.has('trafficVolume') && c.has('trafficSource')) {
    db.exec(`UPDATE records SET ahrefsTraffic = trafficVolume
             WHERE ahrefsTraffic IS NULL AND trafficVolume IS NOT NULL
               AND (trafficSource IS NULL OR trafficSource <> 'Semrush')`);
    db.exec(`UPDATE records SET semrushTraffic = trafficVolume
             WHERE semrushTraffic IS NULL AND trafficVolume IS NOT NULL AND trafficSource = 'Semrush'`);
  } else if (c.has('trafficVolume')) {
    db.exec(`UPDATE records SET ahrefsTraffic = trafficVolume
             WHERE ahrefsTraffic IS NULL AND trafficVolume IS NOT NULL`);
  }
  db.exec(`UPDATE records SET freePaid = 'Paid'
           WHERE (freePaid IS NULL OR freePaid = '') AND priceValue IS NOT NULL AND priceValue > 0`);
  db.pragma('user_version = 2');
}

db.exec(`
CREATE INDEX IF NOT EXISTS idx_records_category   ON records(category);
CREATE INDEX IF NOT EXISTS idx_records_dofollow    ON records(dofollow);
CREATE INDEX IF NOT EXISTS idx_records_country     ON records(country);
CREATE INDEX IF NOT EXISTS idx_records_da          ON records(da);
CREATE INDEX IF NOT EXISTS idx_records_priceValue  ON records(priceValue);
CREATE INDEX IF NOT EXISTS idx_usages_recordId     ON usages(recordId);
CREATE INDEX IF NOT EXISTS idx_usages_client       ON usages(client);
CREATE INDEX IF NOT EXISTS idx_payments_customer   ON payments(customer);
CREATE INDEX IF NOT EXISTS idx_payments_vendor     ON payments(vendorName);
CREATE INDEX IF NOT EXISTS idx_payments_mode       ON payments(paymentMode);
CREATE INDEX IF NOT EXISTS idx_payments_status     ON payments(paymentStatus);
CREATE INDEX IF NOT EXISTS idx_payments_payDate    ON payments(paymentDate);
CREATE INDEX IF NOT EXISTS idx_payments_invDate    ON payments(invoiceDate);
`);

module.exports = db;
module.exports.DB_PATH = DB_PATH;
