'use strict';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const db = require('../lib/db');
const { fromLegacy } = require('../lib/normalize');

/*
 * Idempotent seeding. Runs automatically at server start.
 *  - Creates the four starter accounts (one per role) only if they don't exist.
 *  - Imports the legacy records only if the records table is empty.
 * Change the starter passwords after first login (or set SEED_* env vars).
 */

const DEFAULT_USERS = [
  { username: 'associate', name: 'Associate',  role: 'associate',  pass: process.env.SEED_ASSOCIATE_PASS || 'associate123' },
  { username: 'admin',     name: 'Admin',      role: 'admin',      pass: process.env.SEED_ADMIN_PASS     || 'admin123' },
  { username: 'superadmin',name: 'Super Admin',role: 'superadmin', pass: process.env.SEED_SUPERADMIN_PASS|| 'super123' },
  { username: 'dev',       name: 'Developer',  role: 'dev',        pass: process.env.SEED_DEV_PASS       || 'dev123' }
];

function seedUsers() {
  const exists = db.prepare('SELECT 1 FROM users WHERE username = ?');
  const insert = db.prepare(
    'INSERT INTO users (username, name, passhash, role) VALUES (?, ?, ?, ?)'
  );
  let created = 0;
  for (const u of DEFAULT_USERS) {
    if (exists.get(u.username)) continue;
    insert.run(u.username, u.name, bcrypt.hashSync(u.pass, 10), u.role);
    created++;
  }
  return created;
}

function seedRecords() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM records').get().n;
  if (count > 0) return 0;

  const file = path.join(__dirname, 'legacy-records.json');
  if (!fs.existsSync(file)) {
    console.warn('[seed] legacy-records.json not found — starting with an empty records table.');
    return 0;
  }
  const legacy = JSON.parse(fs.readFileSync(file, 'utf8'));

  const cols = [
    'name','website','category','da','dr','authorityScore','spamScore',
    'placementType','freePaid','semrushTraffic','ahrefsTraffic','country','dofollow',
    'priceValue','priceCurrency','priceQuoteDate','source','dealType',
    'email','contact','addedBy'
  ];
  const insert = db.prepare(
    `INSERT INTO records (${cols.join(',')}) VALUES (${cols.map(c => '@' + c).join(',')})`
  );
  const tx = db.transaction(rows => {
    for (const raw of rows) {
      const r = fromLegacy(raw);
      if (!r.name) continue;
      insert.run(r);
    }
  });
  tx(legacy);
  return db.prepare('SELECT COUNT(*) AS n FROM records').get().n;
}

const PAYMENT_COLS = [
  'serial', 'vendorName', 'email', 'mobile', 'website', 'taxId', 'upiId', 'paypalId',
  'bankAccount', 'bankIfsc', 'invoiceNo', 'invoiceDate', 'amountChargedRaw', 'amountValue',
  'amountCurrency', 'basicInr', 'gstInr', 'totalInr', 'tdsInr', 'payableInr', 'paymentDate',
  'paymentMode', 'paymentStatus', 'comments', 'customer', 'chargedToCustomer',
  'customerInvoiceDate', 'settledJwcAm', 'tdsPaidOn', 'addedBy'
];

/*
 * Import the vendor-payment ledger — only when the payments table is empty.
 * Prefers the pre-built JSON seed (portable, deterministic); if that is missing
 * it falls back to parsing the raw CSV export sitting in the project root (or a
 * path given in PAYMENTS_CSV).
 */
function seedPayments() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM payments').get().n;
  if (count > 0) return 0;

  let rows = null;
  const jsonFile = path.join(__dirname, 'payments-seed.json');
  if (fs.existsSync(jsonFile)) {
    rows = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  } else {
    const csvFile = process.env.PAYMENTS_CSV ||
      path.join(__dirname, '..', 'Justwords Guest Blogger Payment - 2022 - Guest Post.csv');
    if (fs.existsSync(csvFile)) {
      const { fromCsvText } = require('../lib/payments');
      rows = fromCsvText(fs.readFileSync(csvFile, 'utf8'));
    }
  }
  if (!rows || !rows.length) {
    console.warn('[seed] no payments seed found — payments table starts empty.');
    return 0;
  }

  const insert = db.prepare(
    `INSERT INTO payments (${PAYMENT_COLS.join(',')})
     VALUES (${PAYMENT_COLS.map(c => '@' + c).join(',')})`
  );
  const tx = db.transaction(list => {
    for (const r of list) {
      const row = {};
      for (const c of PAYMENT_COLS) row[c] = r[c] === undefined ? null : r[c];
      if (row.addedBy == null || row.addedBy === '') row.addedBy = 'Sheet import';
      insert.run(row);
    }
  });
  tx(rows);
  return db.prepare('SELECT COUNT(*) AS n FROM payments').get().n;
}

function run() {
  const u = seedUsers();
  const r = seedRecords();
  const p = seedPayments();
  console.log(`[seed] users created: ${u}; records imported: ${r}; payments imported: ${p}`);
}

if (require.main === module) {
  run();
}

module.exports = run;
