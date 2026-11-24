// ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// AUDIT REPORTS — pure rules (no database). The controller loads rows; these functions shape them into the
// layouts of the audit workbooks: Total Expenses, Bar Opening/Purchase/Consumption/Closing, Vendor-wise
// Purchase Summary and Main Store Closing (Food / Beverages / Non-Food).
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

export const isRealDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export const AUDIT_VIEWS = ["month", "year"];
export const MAX_AUDIT_MONTHS = 24;

// "YYYY-MM" for every month from..to (inclusive) — built from the strings, never from a local-time Date.
export function monthKeys(from, to) {
  const out = [];
  let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7));
  const endY = Number(to.slice(0, 4)), endM = Number(to.slice(5, 7));
  while (y < endY || (y === endY && m <= endM)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

const textKey = (s) => String(s ?? "").trim().replace(/\s+/g, " ");
const upper = (s) => textKey(s).toUpperCase();
const addTo = (obj, k, v) => { obj[k] = round2((obj[k] || 0) + v); };

// ═════════════ 1. TOTAL EXPENSES ═════════════
// rows: [{ head, group, main, sub, month, amount }]   (one per head / group / category / sub-category / month)
// Layout of the workbook: numbered sections (the Group), a line per category, the sub-category beneath it, a total per section.
export function buildExpenseReport(rows, { excludeHeads = [], months = [] } = {}) {
  const skip = new Set(excludeHeads.map(upper));
  const heads = new Set();
  const groups = new Map();
  for (const r of rows) {
    const head = textKey(r.head) || "Unclassified";
    heads.add(head);
    if (skip.has(upper(head))) continue;
    const amt = Number(r.amount) || 0;
    if (Math.abs(amt) < 0.005) continue;
    const gName = textKey(r.group) || "Unclassified";
    const g = groups.get(gName) || { group: gName, head, lines: new Map(), amount: 0, months: {} };
    groups.set(gName, g);
    const mName = textKey(r.main) || "Unclassified", sName = textKey(r.sub);
    const l = g.lines.get(mName) || { name: mName, amount: 0, months: {}, children: new Map() };
    g.lines.set(mName, l);
    l.amount += amt; addTo(l.months, r.month, amt);
    g.amount += amt; addTo(g.months, r.month, amt);
    if (sName && upper(sName) !== upper(mName)) {
      const c = l.children.get(sName) || { name: sName, amount: 0, months: {} };
      l.children.set(sName, c); c.amount += amt; addTo(c.months, r.month, amt);
    }
  }
  const sections = [...groups.values()].map((g) => ({
    group: g.group, head: g.head, amount: round2(g.amount), months: g.months,
    lines: [...g.lines.values()].map((l) => ({
      name: l.name, amount: round2(l.amount), months: l.months,
      children: [...l.children.values()].map((c) => ({ name: c.name, amount: round2(c.amount), months: c.months })).sort((a, b) => b.amount - a.amount),
    })).sort((a, b) => b.amount - a.amount),
  })).sort((a, b) => b.amount - a.amount);
  const monthTotals = {};
  for (const s of sections) for (const [k, v] of Object.entries(s.months)) addTo(monthTotals, k, v);
  return { heads: [...heads].sort(), sections, total: round2(sections.reduce((t, s) => t + s.amount, 0)), monthTotals, months };
}

// ═════════════ 2. BAR — OPENING / PURCHASE / CONSUMPTION / CLOSING ═════════════
// rows: the rows of AlcoholBar.buildConsumptionGrid (month/year view — whole stock). Quantities are bottles, values are qty x rate.
// Closing as per books = closing less the stock-count variance the ledger already booked; physical = the ledger closing.
export function buildBarAuditReport(gridRows) {
  const sections = new Map();
  const tot = () => ({ openingValue: 0, purchaseValue: 0, consumptionValue: 0, bookValue: 0, physicalValue: 0, varianceValue: 0 });
  const grand = tot();
  for (const r of gridRows) {
    const u = Number(r.unitMl) || 0; if (u <= 0) continue;
    const rate = round2((Number(r.costPerMl) || 0) * u);
    const b = (ml) => round3(ml / u), v = (ml) => round2(ml * (Number(r.costPerMl) || 0));
    const bookMl = round3(r.closingMl - (r.countMl || 0));
    const line = {
      productId: r.productId, name: r.productName, unitMl: u, rate,
      openingQty: b(r.openingMl), openingValue: v(r.openingMl),
      purchaseQty: b(r.purchasesMl), purchaseValue: v(r.purchasesMl),
      totalQty: b(r.openingMl + r.purchasesMl),
      consumptionQty: b(r.consumptionMl), consumptionValue: v(r.consumptionMl),
      bookQty: b(bookMl), bookValue: v(bookMl),
      physicalQty: b(r.closingMl), physicalValue: v(r.closingMl),
      varianceQty: b(r.countMl || 0), varianceValue: v(r.countMl || 0),
    };
    const key = textKey(r.alcoholType) || "Other";
    const s = sections.get(key) || { type: key, lines: [], ...tot() };
    sections.set(key, s); s.lines.push(line);
    for (const t of [s, grand]) for (const k of Object.keys(tot())) t[k] = round2(t[k] + line[k]);
  }
  const out = [...sections.values()].sort((a, b) => a.type.localeCompare(b.type));
  out.forEach((s) => s.lines.sort((a, b) => a.name.localeCompare(b.name)));
  return { sections: out, totals: grand };
}

// ═════════════ 4. VENDOR-WISE PURCHASE SUMMARY ═════════════
// rows: [{ vendor, category, month, gross, discount, taxable, gst, total }]
export function buildVendorSummary(rows) {
  const vendors = new Map();
  for (const r of rows) {
    const name = textKey(r.vendor) || "Unknown vendor";
    const v = vendors.get(name) || { vendor: name, cats: {}, gross: 0, discount: 0, taxable: 0, gst: 0, total: 0, months: {} };
    vendors.set(name, v);
    const cat = textKey(r.category) || "Unclassified";
    v.cats[cat] = (v.cats[cat] || 0) + (Number(r.total) || 0);
    for (const k of ["gross", "discount", "taxable", "gst", "total"]) v[k] += Number(r[k]) || 0;
    addTo(v.months, r.month, Number(r.total) || 0);
  }
  const list = [...vendors.values()].map((v) => ({
    vendor: v.vendor,
    product: Object.entries(v.cats).sort((a, b) => b[1] - a[1]).map(([k]) => k).join(", "),
    gross: round2(v.gross), discount: round2(v.discount), taxable: round2(v.taxable), gst: round2(v.gst), total: round2(v.total), months: v.months,
  })).sort((a, b) => b.total - a.total);
  const totals = { gross: 0, discount: 0, taxable: 0, gst: 0, total: 0 }, monthTotals = {};
  for (const v of list) { for (const k of Object.keys(totals)) totals[k] = round2(totals[k] + v[k]); for (const [m, a] of Object.entries(v.months)) addTo(monthTotals, m, a); }
  return { rows: list, totals, monthTotals };
}

// ═════════════ 5. MAIN STORE CLOSING — FOOD / BEVERAGES / NON-FOOD ═════════════
export const STORE_CLASSES = ["Food", "Beverages", "Non Food"];
const ALCOHOL_RX = /alcohol|liquor|spirit|whisk|vodka|\brum\b|\bgin\b|tequila|brandy|\bbeer\b|\bwine\b|champagne/i;
const BEVERAGE_RX = /beverage/i;
const FOOD_RX = /\bfood\b/i;

// Which of the three closing sheets a product belongs to — alcohol is NOT part of the main store (Report 2 covers it).
// Tune these three patterns if your category names differ.
export function storeClassOf(p) {
  const main = textKey(p.mainCategoryName);
  if (upper(main) === "BAR") return null;
  if (ALCOHOL_RX.test(`${p.subCategoryName || ""} ${p.baseCategoryName || ""}`)) return null;
  const chain = `${p.groupName || ""} ${main} ${p.subCategoryName || ""} ${p.baseCategoryName || ""}`;
  if (BEVERAGE_RX.test(chain)) return "Beverages";
  if (FOOD_RX.test(`${p.groupName || ""} ${p.groupHeadName || ""}`) || FOOD_RX.test(main)) return "Food";
  return "Non Food";
}

// products: [{ productId, name, uom, rate, mainCategoryName, subCategoryName, baseCategoryName, groupName, groupHeadName }]
// closingByMonth: { "YYYY-MM": Map(productId -> closingQty) }
export function buildStoreClosing(products, closingByMonth, months) {
  const last = months[months.length - 1];
  const classes = new Map(STORE_CLASSES.map((c) => [c, { name: c, sections: new Map(), amount: 0, months: {} }]));
  for (const p of products) {
    const cls = storeClassOf(p); if (!cls) continue;
    const c = classes.get(cls);
    const sec = textKey(p.mainCategoryName) || "Other";
    const s = c.sections.get(sec) || { name: sec, items: [], amount: 0, months: {} };
    c.sections.set(sec, s);
    const rate = Number(p.rate) || 0;
    const qtyLast = Number(closingByMonth[last]?.get(p.productId)) || 0;
    for (const m of months) {
      const val = round2((Number(closingByMonth[m]?.get(p.productId)) || 0) * rate);
      if (val) { addTo(s.months, m, val); addTo(c.months, m, val); }
    }
    if (Math.abs(qtyLast) > 1e-9) {
      const amount = round2(qtyLast * rate);
      s.items.push({ productId: p.productId, name: p.name, uom: p.uom || "", qty: round3(qtyLast), rate: round2(rate), amount });
      s.amount = round2(s.amount + amount); c.amount = round2(c.amount + amount);
    }
  }
  const out = [...classes.values()].map((c) => ({
    name: c.name, amount: c.amount, months: c.months,
    sections: [...c.sections.values()].map((s) => ({ ...s, items: s.items.sort((a, b) => a.name.localeCompare(b.name)) })).filter((s) => s.items.length > 0 || Object.keys(s.months).length > 0).sort((a, b) => a.name.localeCompare(b.name)),
  }));
  const monthTotals = {};
  for (const c of out) for (const [m, v] of Object.entries(c.months)) addTo(monthTotals, m, v);
  return { classes: out, total: round2(out.reduce((t, c) => t + c.amount, 0)), monthTotals };
}