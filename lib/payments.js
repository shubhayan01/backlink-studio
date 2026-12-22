'use strict';

/*
 * Vendor-payment ledger helpers.
 *
 * The source is a hand-kept Google Sheet ("Justwords Guest Blogger Payment")
 * exported to CSV: 25 columns, dates in a mix of formats (14-Sep-22, 24.09.22,
 * "4 June 2026", Excel serials like 45687), amounts tagged with a currency sign
 * ("$50", "Rs. 7,000.00"), and contact cells that pack an email and a mobile
 * into one "a@b.com/9876543210" string. Everything funnels through here so the
 * database holds clean, sortable values while the original strings are never
 * thrown away (amountChargedRaw keeps what the sheet actually said).
 */

/** RFC-4180-ish CSV parser: handles quoted fields, embedded commas & newlines. */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\r') { /* ignore */ }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9,
  sept: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, june: 6, july: 7,
  august: 8, september: 9, october: 10, november: 11, december: 12
};

function pad(n) { return String(n).padStart(2, '0'); }
function iso(y, m, d) {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return '';
  return y + '-' + pad(m) + '-' + pad(d);
}

/**
 * Parse the many date shapes in the sheet into ISO (YYYY-MM-DD). Day-first is
 * assumed (Indian sheet). If nothing matches, the original string is returned
 * untouched — so a stray note in a date cell is preserved rather than lost.
 */
function parseFlexDate(s) {
  if (s == null) return '';
  let t = String(s).trim();
  if (!t) return '';

  // already ISO
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);

  // Excel serial number (days since 1899-12-30), e.g. 45687
  if (/^\d{4,6}$/.test(t)) {
    const n = +t;
    if (n >= 30000 && n <= 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + n * 86400000);
      return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
  }

  // 14-Sep-22 / 14-Sep-2022
  m = t.match(/^(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s](\d{2,4})$/);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (mon) return iso(+m[3], mon, +m[1]);
  }

  // "4 June 2026" / "11 May-2026"
  m = t.match(/^(\d{1,2})\s+([A-Za-z]{3,9})[-\s]+(\d{2,4})$/);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (mon) return iso(+m[3], mon, +m[1]);
  }

  // 24.09.22 / 12.4.23 / 24/09/2022  (day-first)
  m = t.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2,4})$/);
  if (m) return iso(+m[3], +m[2], +m[1]);

  // Mon-YY only, or anything else → keep raw
  return t;
}

const CUR_SIGN = { '$': 'USD', '£': 'GBP', '€': 'EUR', '₹': 'INR' };

/** "$50", "Rs. 7,000.00", "£120", "2,800" → { value, currency, raw }. */
function parseMoney(s) {
  const raw = s == null ? '' : String(s).trim();
  if (!raw) return { value: null, currency: '', raw: '' };
  let currency = '';
  if (/rs\.?/i.test(raw) || /₹/.test(raw)) currency = 'INR';
  else {
    for (const sign in CUR_SIGN) { if (raw.indexOf(sign) >= 0) { currency = CUR_SIGN[sign]; break; } }
  }
  const num = raw.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  return { value: num ? parseFloat(num[1]) : null, currency, raw };
}

/** Indian-formatted number string → float. "7,000.00" → 7000, "" → null. */
function parseNum(s) {
  if (s == null) return null;
  const t = String(s).replace(/,/g, '').trim();
  if (!t) return null;
  const m = t.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = parseFloat(m[0]);
  return isNaN(n) ? null : n;
}

/** Canonicalise the free-text payment mode. */
function normMode(s) {
  const t = String(s == null ? '' : s).trim();
  if (!t) return '';
  const k = t.toLowerCase().replace(/\s+/g, '');
  if (k === 'paypal') return 'Paypal';
  if (k === 'payoneer') return 'Payoneer';
  if (k === 'upi') return 'UPI';
  if (k === 'stripe') return 'Stripe';
  if (k.indexOf('netb') === 0) return 'Netbanking';          // netbanking / netbaking
  if (k.indexOf('icici') >= 0) return 'ICICI Debit card';
  return t.replace(/\b\w/g, c => c.toUpperCase());
}

/** Split "email@x.com/9876543210" (either order, either part optional). */
function splitContact(s) {
  const t = String(s == null ? '' : s).trim();
  if (!t) return { email: '', mobile: '' };
  const parts = t.split(/[/|]/).map(p => p.trim()).filter(Boolean);
  let email = '', mobile = '';
  for (const p of parts) {
    if (p.indexOf('@') >= 0 && !email) email = p;
    else if (/\d/.test(p) && !mobile) mobile = p;
    else if (!email && p.indexOf('@') >= 0) email = p;
  }
  if (!email && !mobile) { if (t.indexOf('@') >= 0) email = t; else mobile = t; }
  return { email, mobile };
}

/** Drop obvious "no PAN" placeholders; keep anything real (incl. GST ids). */
function cleanTaxId(s) {
  const t = String(s == null ? '' : s).trim();
  if (!t) return '';
  if (/^(not\s*giving|not\s*given|na|n\/?a|-+|nil|none|no\s*pan)$/i.test(t)) return '';
  return t;
}

/** Column order in the exported sheet. */
const CSV_INDEX = {
  serial: 0, vendorName: 1, contact: 2, website: 3, taxId: 4, upiId: 5,
  paypalId: 6, bankAccount: 7, bankIfsc: 8, invoiceNo: 9, invoiceDate: 10,
  amountCharged: 11, basicInr: 12, gstInr: 13, totalInr: 14, tdsInr: 15,
  payableInr: 16, paymentDate: 17, paymentMode: 18, comments: 19,
  customer: 20, chargedToCustomer: 21, customerInvoiceDate: 22,
  settledJwcAm: 23, tdsPaidOn: 24
};

/** Map one raw CSV row (array of cells) to a clean payments row object. */
function mapCsvRow(c) {
  const cell = (k) => (c[CSV_INDEX[k]] == null ? '' : String(c[CSV_INDEX[k]]).trim());
  const money = parseMoney(cell('amountCharged'));
  const contact = splitContact(cell('contact'));
  const payDate = parseFlexDate(cell('paymentDate'));
  const payMode = normMode(cell('paymentMode'));
  const serial = parseInt(cell('serial'), 10);

  return {
    serial: isNaN(serial) ? null : serial,
    vendorName: cell('vendorName'),
    email: contact.email,
    mobile: contact.mobile,
    website: cell('website'),
    taxId: cleanTaxId(cell('taxId')),
    upiId: cell('upiId'),
    paypalId: cell('paypalId'),
    bankAccount: cell('bankAccount'),
    bankIfsc: cell('bankIfsc'),
    invoiceNo: cell('invoiceNo'),
    invoiceDate: parseFlexDate(cell('invoiceDate')),
    amountChargedRaw: money.raw,
    amountValue: money.value,
    amountCurrency: money.currency,
    basicInr: parseNum(cell('basicInr')),
    gstInr: parseNum(cell('gstInr')),
    totalInr: parseNum(cell('totalInr')),
    tdsInr: parseNum(cell('tdsInr')),
    payableInr: parseNum(cell('payableInr')),
    paymentDate: payDate,
    paymentMode: payMode,
    paymentStatus: payDate ? 'Paid' : 'Pending',
    comments: cell('comments'),
    customer: cell('customer'),
    chargedToCustomer: cell('chargedToCustomer'),
    customerInvoiceDate: parseFlexDate(cell('customerInvoiceDate')),
    settledJwcAm: cell('settledJwcAm'),
    tdsPaidOn: parseFlexDate(cell('tdsPaidOn'))
  };
}

/** Parse a whole CSV export into clean rows (header + spacer rows skipped). */
function fromCsvText(text) {
  const rows = parseCsv(text);
  const out = [];
  for (const r of rows) {
    if (!/^\d+$/.test((r[0] || '').trim())) continue; // data rows carry a numeric serial
    const m = mapCsvRow(r);
    if (!m.vendorName && !m.website && !m.invoiceNo && m.amountValue == null) continue;
    out.push(m);
  }
  return out;
}

/**
 * Re-clean an already-stored payments row, returning ONLY the fields whose
 * canonical form can be re-derived (money, dates, mode, tax id, contact split).
 * Every function used here is idempotent, so running it over clean data is a
 * no-op — which is what makes the "Rectify" button safe to press repeatedly.
 */
function rectifyRow(r) {
  const out = {};
  // Money: re-derive value + currency from the original "as billed" string.
  if (r.amountChargedRaw != null && String(r.amountChargedRaw).trim() !== '') {
    const m = parseMoney(r.amountChargedRaw);
    out.amountValue = m.value;
    out.amountCurrency = m.currency;
  }
  // Dates → ISO (non-date notes are preserved untouched by parseFlexDate).
  out.invoiceDate = parseFlexDate(r.invoiceDate);
  out.paymentDate = parseFlexDate(r.paymentDate);
  out.customerInvoiceDate = parseFlexDate(r.customerInvoiceDate);
  out.tdsPaidOn = parseFlexDate(r.tdsPaidOn);
  // Payment mode → canonical label.
  out.paymentMode = normMode(r.paymentMode);
  // PAN/GST: drop placeholders like "Not giving".
  out.taxId = cleanTaxId(r.taxId);
  // Contact: if a mobile got stuck in the email cell (or vice-versa), split it.
  if ((!r.email || !r.mobile) && (String(r.email || '').indexOf('/') >= 0 || String(r.mobile || '').indexOf('/') >= 0)) {
    const c = splitContact([r.email, r.mobile].filter(Boolean).join('/'));
    out.email = c.email;
    out.mobile = c.mobile;
  }
  return out;
}

module.exports = {
  parseCsv, parseFlexDate, parseMoney, parseNum, normMode, splitContact,
  cleanTaxId, mapCsvRow, fromCsvText, rectifyRow, CSV_INDEX
};
