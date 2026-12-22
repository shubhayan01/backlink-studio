# Outreach Studio

A backlink / guest-post outreach database with role-based access, a guided
"ask-questions-first" discovery flow, a layered record-entry wizard, and a
developer export. Single Node + Express service, SQLite storage, static
frontend — built to deploy on **Railway**.

---

## Roles & permissions

| Role         | View | Add records | Update records | Delete | Export all |
|--------------|:----:|:-----------:|:--------------:|:------:|:----------:|
| `associate`  |  ✅  |     ✅      |       ❌       |   ❌   |     ❌     |
| `admin`      |  ✅  |     ✅      |       ✅       |   ❌   |     ❌     |
| `superadmin` |  ✅  |     ✅      |       ✅       |   ✅   |     ✅     |
| `dev`        |  ✅  |     ❌      |       ❌       |   ❌   |     ✅     |

Permissions are enforced on the **server**, not just hidden in the UI. The same
capabilities govern the **Payments** ledger (add / inline-edit / delete / export).

### Starter accounts (change after first login)

| Username     | Password       |
|--------------|----------------|
| `associate`  | `associate123` |
| `admin`      | `admin123`     |
| `superadmin` | `super123`     |
| `dev`        | `dev123`       |

Override the seeded passwords with env vars: `SEED_ASSOCIATE_PASS`,
`SEED_ADMIN_PASS`, `SEED_SUPERADMIN_PASS`, `SEED_DEV_PASS` (only applied the
first time each account is created).

---

## Key features

- **Home dashboard.** Summary blocks (total websites, links placed, clients
  served, total spend, avg DA/DR, do-follow, paid sites) over a full search
  panel: keyword, category, placement type, follow attribute, free/paid,
  direct/broker, source, country, min DA/DR/traffic, and a **budget range**.
- **Detailed data tab.** The complete table with every field, sortable, with
  **fixed column headers** over a scrollable body. Admins can **click an
  underlined cell to edit it in place** (the same "Zoho" flow as Payments);
  single-field saves write to the same record the full wizard edits. The
  per-link detail page has an **Edit all fields** button that opens that record
  straight in the main editor (`/?edit=…`).
- **Per-link detail page.** Click any link to open `/record.html?id=…` in a new
  tab showing which **clients used it**, at what cost, placed by whom, and the
  **live URL** where it went live. Add or remove uses from that page.
- **Live currency toggle.** Pick USD / EUR / GBP / INR / AED in the top bar;
  prices and total spend convert at live rates (fetched hourly, offline
  fallback).
- **Layered entry.** The "+ Add link" wizard asks a handful of fields across 3
  steps (Essentials → Metrics → Pricing & contact). No outreach-workflow step.
- **Standardised numbers.** Traffic and price are stored as exact integers and
  shown with commas (e.g. `2,200,000`) — never `2.2M`.
- **Dev export.** `dev` and `superadmin` download the full dataset as CSV
  (`/api/export?format=csv`) or JSON (`?format=json`). The payment ledger
  exports from the same endpoint with `?type=payments`.
- Legacy messy values (`Do Follow`, `DoFollow`, `US`/`Usa`, `30$`, `$149 Normal`)
  are normalised on import.

### Payments tab — vendor / guest-blogger ledger

A third tab, **Payments**, holds the accounts sheet
("Justwords Guest Blogger Payment") — one row per invoice paid to a vendor for a
published post. It is designed so you can **update a payment from anywhere**:

- **Reports.** Six KPIs (total payable, invoices, vendors, clients, pending,
  unsettled) plus breakdown cards: amounts (basic / GST / TDS / total), Paid vs
  Pending, Settled vs Unsettled, **TDS deposited vs pending**, spend by payment
  mode, top clients, top vendors, **payable by invoice year**, payable by month,
  and **unpaid-aging** (outstanding ₹ bucketed 0–30 / 31–60 / 61–90 / 90+ days
  from the invoice date). Every report respects the active filters, and the
  mode / client bars are **clickable** to drill the table down to that slice.
- **Update data (in-portal import / rectify).** Admins get an **⟳ Update data**
  button that opens one place to feed the sheet in and clean it — no file
  surgery or redeploy. *Feed in:* re-import the bundled accounts sheet or upload
  a fresh Google-Sheets CSV export; **Preview** shows new / updated / unchanged
  counts before you commit. Rows are matched by the sheet's row number (and the
  Nth duplicate of a number maps to the Nth stored row, so re-importing the same
  file is a true no-op); matched rows are refreshed from the file, new rows are
  added, and payments you created inside the portal are left untouched. *Replace
  everything* wipes and reloads (destructive). *Rectify:* re-runs the cleaners
  over every stored row (re-parse amounts, re-ISO dates, canonicalise modes,
  drop placeholder PANs) — idempotent, so clean rows are left alone.
- **Filters.** Keyword, client, payment mode, currency, status, settlement, a
  paid-on date range, plus a per-column filter in every table header.
- **Inline editing (the "Zoho" flow).** Click any underlined cell to edit it in
  place — it saves that one field immediately. Click the **vendor name** or a
  row's **Edit** button to open the full record: the single "main update" form,
  grouped into Vendor & contact · Payment methods · Invoice & amounts · Payment ·
  Customer & settlement. Inline edits and the full form write to the same server
  record, so a change in one place shows everywhere.
- **Import / rectify.** The CSV is normalised on import: dates in every shape
  (`14-Sep-22`, `24.09.22`, `4 June 2026`, Excel serials) become ISO, amounts
  like `$50` / `Rs. 7,000.00` are split into value + currency (the original
  string is kept), `email/mobile` cells are separated, payment modes are
  canonicalised, and placeholder PANs (`Not giving`) are cleared.

Payment fields: vendor, email, mobile, published URL, PAN/GST, UPI / PayPal /
bank account / IFSC, invoice no. & date, amount charged (+ parsed value &
currency), basic / GST / total / TDS / payable (₹), payment date, mode & status,
comments, for-customer, charged-to-customer, customer invoicing date, settled
(JWC & AM), TDS paid on, added by, timestamps.

### Record fields

Category, DA, DR, Authority Score, Spam Score, Link type (placement),
Free/Paid, Semrush traffic, Ahrefs traffic, Top traffic country,
Do-Follow/No-Follow, Price asked by vendor, Date of price quote, Source,
Direct/Broker, Contact email, Contact number, Added by, Added on, Last edit
(plus Name/Website URL). Each link also carries a list of **client usages**
(client, cost, placed by, live URL, date).

Existing databases are migrated in place on boot: the old single traffic value
moves to the Ahrefs column, the old link type becomes the follow attribute,
priced rows are marked Paid, and the new columns + `usages` table are added.

---

## Run locally

```bash
npm install
npm start
# http://localhost:3000
```

On first start it creates `data/outreach.db`, seeds the four accounts, imports
`seed/legacy-records.json` (~1,405 records), and imports the vendor payment
ledger from `seed/payments-seed.json` (~2,287 payments). Each import only runs
while its table is empty. To re-import payments from a fresh CSV instead, delete
`seed/payments-seed.json` and set `PAYMENTS_CSV=/path/to/export.csv` (it parses
and cleans the raw sheet via `lib/payments.js`).

---

## Deploy on Railway

1. **Push this folder to a Git repo** and create a new Railway project from it
   (or `railway up` with the CLI). Nixpacks detects Node and runs `npm start`.
2. **Add a Volume** to the service and set its mount path to `/data`.
3. **Set environment variables** on the service:
   - `DB_PATH=/data/outreach.db`  → keeps the database on the volume so it
     survives redeploys.
   - `JWT_SECRET=<a long random string>`  → stable logins across restarts.
   - `NODE_ENV=production`  → secure cookies.
   - *(optional)* the `SEED_*_PASS` vars above to set real passwords at first boot.
4. Railway provides `PORT` automatically; the server reads it.
5. Open the generated URL and sign in.

> Without a volume + `DB_PATH`, the SQLite file lives on the container's
> ephemeral disk and resets on every redeploy. The volume is what makes the
> shared data (associate adds → admin sees) persist.

---

## Project layout

```
server.js            Express app: auth, role-gated CRUD, filters, export
                       (records + usages + payments)
lib/db.js            SQLite connection + schema (records, usages, payments)
lib/normalize.js     Record value normalisation (traffic, price, follow, country)
lib/payments.js      Payment-ledger CSV parsing + normalisation (dates, money,
                       contact, modes)
seed/seed.js         Seeds accounts + imports legacy records + payments (idempotent)
seed/legacy-records.json  The ~1,405 imported records
seed/payments-seed.json   The ~2,287 imported vendor payments
public/              Frontend (index.html, app.js, payments.js, record.js, styles.css)
```
