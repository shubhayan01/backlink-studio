'use strict';

/*
 * Normalisation helpers. The legacy export was entered by hand over a long time,
 * so the same concept appears in many spellings ("Do Follow", "Do-follow",
 * "DoFollow"...), and metrics are stored as fuzzy strings ("2.2M", "3.6k",
 * "30$", "$149 Normal"). Everything funnels through here so the database holds
 * clean, exact, machine-sortable values. Numbers are kept as full integers —
 * never "500k" — and formatted with commas only at display time.
 */

/** Parse a traffic string like "2.2M", "3.6k", "1,234", "471" into an exact integer. */
function parseTraffic(s) {
  if (s == null) return null;
  s = String(s).trim();
  if (!s) return null;
  const m = s.match(/([\d.,]+)\s*([mMkKbB]?)/);
  if (!m) return null;
  let v = parseFloat(m[1].replace(/,/g, ''));
  if (isNaN(v)) return null;
  const u = (m[2] || '').toLowerCase();
  if (u === 'b') v *= 1e9;
  else if (u === 'm') v *= 1e6;
  else if (u === 'k') v *= 1e3;
  return Math.round(v);
}

/** Parse a price string like "30$", "$50", "$149 Normal", "1,200" into an exact number. */
function parsePrice(s) {
  if (s == null) return null;
  const cleaned = String(s).replace(/,/g, '');
  const m = cleaned.match(/(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : null;
}

/** Collapse the many follow-attribute spellings into a canonical value. */
function normDofollow(s) {
  if (s == null) return '';
  const t = String(s).toLowerCase().replace(/[^a-z]/g, '');
  if (!t) return '';
  if (t.includes('no') && t.includes('follow')) return 'No-Follow';
  if (t.includes('dofollow') || (t.includes('do') && t.includes('follow')) || t.includes('dfollow')) return 'Do-Follow';
  return '';
}
// Legacy alias kept for any older callers.
const normLinkType = normDofollow;

/** Canonicalise the common country spellings; leave anything unusual untouched. */
function normCountry(s) {
  if (s == null) return '';
  let t = String(s).trim();
  if (!t) return '';
  const map = {
    us: 'USA', usa: 'USA', 'united states': 'USA', 'u.s.': 'USA', 'u.s.a.': 'USA',
    uk: 'UK', 'u.k.': 'UK', 'united kingdom': 'UK',
    uae: 'UAE', 'u.a.e.': 'UAE', india: 'India', canada: 'Canada', australia: 'Australia'
  };
  const key = t.toLowerCase();
  if (map[key]) return map[key];
  return t.replace(/\b\w/g, c => c.toUpperCase());
}

/** Spam score to an integer percentage (handles "3", "3%", "11%"). */
function normSpam(s) {
  if (s == null) return null;
  const m = String(s).match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return Math.round(parseFloat(m[1]));
}

/** Free / Paid canonicalisation. */
function normFreePaid(s) {
  if (s == null) return '';
  const t = String(s).trim().toLowerCase();
  if (t === 'free' || t === 'f' || t === '0') return 'Free';
  if (t === 'paid' || t === 'p') return 'Paid';
  return '';
}

/** Direct / Broker canonicalisation. */
function normDealType(s) {
  if (s == null) return '';
  const t = String(s).trim().toLowerCase();
  if (t.startsWith('dir')) return 'Direct';
  if (t.startsWith('bro')) return 'Broker';
  return '';
}

function toInt(v) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return isNaN(n) ? null : Math.round(n);
}

/** Map one legacy record into the unified schema row. */
function fromLegacy(r) {
  const price = parsePrice(r.priceQuoted);
  return {
    name: (r.website || '').toString().trim(),
    website: (r.website || '').toString().trim(),
    category: (r.category || '').toString().trim() || 'General',
    da: toInt(r.da),
    dr: toInt(r.dr),
    authorityScore: null,
    spamScore: normSpam(r.ss),
    placementType: '',                       // new field — filled in going forward
    freePaid: price != null && price > 0 ? 'Paid' : '',
    semrushTraffic: parseTraffic(r.semrush),
    ahrefsTraffic: parseTraffic(r.ahrefs),
    country: normCountry(r.country),
    dofollow: normDofollow(r.linkType),
    priceValue: price,
    priceCurrency: 'USD',
    priceQuoteDate: '',                      // new field
    source: '',                              // new field
    dealType: '',                            // new field
    email: (r.email || '').toString().trim(),
    contact: (r.contact || '').toString().trim(),
    addedBy: (r.associate || 'Legacy import').toString().trim()
  };
}

module.exports = {
  parseTraffic, parsePrice, normDofollow, normLinkType, normCountry, normSpam,
  normFreePaid, normDealType, toInt, fromLegacy
};
