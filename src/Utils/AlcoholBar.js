// ─────────────────────────────────────────────────────────────────────────────
// Alcohol BAR and SALES — pure rules (no DB, no Express), so they are tested on their own.
//
// A bar day, per product, in ML:
//     Opening  (the bar's balance at the end of the previous day = its last PHYSICAL count)
//   + Received (stock issued from the store that day)
//   − Sold     (from the Daily Sales entry: pegs × 30 ml + large pegs × 60 ml + bottles × bottle ml)
//   − Other    (breakage, complimentary, party)
//   = Expected closing
//   Physical closing is COUNTED; Variance = Physical − Expected  (negative = short, positive = excess).
//
// Closing the day writes the day's rows to the ledger (sale / breakage / complimentary / party, plus ONE
// 'bar-count' row holding the variance), so the ledger balance after the day equals the physical count — and
// that count is the next day's opening.
// ─────────────────────────────────────────────────────────────────────────────
import { round3, EPS } from "./AlcoholStock.js";

export const OUTFLOW_TYPES = ["breakage", "complimentary", "party"];
export const DEFAULT_PEG_ML = 30;
export const DEFAULT_LARGE_PEG_ML = 60;
export const DEFAULT_TOLERANCE_ML = 30;      // within one peg either way counts as "OK"

export const round2 = (n) => Math.round(Number(n) * 100) / 100;
export const dayKey = (d) => new Date(d).toISOString().slice(0, 10);
export const dayStartOf = (s) => new Date(`${s}T00:00:00.000Z`);
export const costPerMl = (price, unitMl) => (unitMl > 0 && Number(price) > 0 ? Number(price) / unitMl : 0);

// pegs and bottles are whole numbers a person counted; nothing can be negative
export function validateSaleLine({ pegs = 0, largePegs = 0, bottles = 0 }) {
  for (const [label, v] of [["Pegs", pegs], ["Large pegs", largePegs], ["Bottles", bottles]]) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return `${label} must be a number of 0 or more.`;
    if (!Number.isInteger(n)) return `${label} must be a whole number.`;
  }
  return null;
}

export const saleMl = ({ pegs = 0, largePegs = 0, bottles = 0 }, { pegMl = DEFAULT_PEG_ML, largePegMl = DEFAULT_LARGE_PEG_ML, unitMl }) =>
  round3(Number(pegs || 0) * pegMl + Number(largePegs || 0) * largePegMl + Number(bottles || 0) * unitMl);

export const saleAmount = ({ pegs = 0, largePegs = 0, bottles = 0 }, { pegPrice = 0, largePegPrice = 0, bottlePrice = 0 }) =>
  round2(Number(pegs || 0) * pegPrice + Number(largePegs || 0) * largePegPrice + Number(bottles || 0) * bottlePrice);

// Sum one product's BAR ledger rows into the columns of the day [d0, d1).
//   opening   = every bar row before the day
//   received  = transfers in            sold = sale rows (shown positive)
//   breakage / complimentary / party    = those rows (shown positive)
//   countAdj  = the day's 'bar-count' (variance) rows, signed
//   balanceEnd= opening + received − sold − other + countAdj
export function summariseBarDay(movements, d0, d1) {
  let opening = 0, received = 0, sold = 0, breakage = 0, complimentary = 0, party = 0, countAdj = 0;
  for (const m of movements) {
    if (m.location !== "bar") continue;
    const t = new Date(m.date).getTime();
    if (t >= d1.getTime()) continue;
    const q = Number(m.qtyMl) || 0;
    if (t < d0.getTime()) { opening += q; continue; }
    if (m.type === "transfer-in") received += q;
    else if (m.type === "sale") sold += -q;
    else if (m.type === "breakage") breakage += -q;
    else if (m.type === "complimentary") complimentary += -q;
    else if (m.type === "party") party += -q;
    else if (m.type === "bar-count") countAdj += q;
  }
  const o = round3(opening), r = round3(received), s = round3(sold), b = round3(breakage), c = round3(complimentary), p = round3(party), a = round3(countAdj);
  return { openingMl: o, receivedMl: r, soldMl: s, breakageMl: b, complimentaryMl: c, partyMl: p, countAdjMl: a, balanceEndMl: round3(o + r - s - b - c - p + a) };
}

export const expectedClosing = ({ openingMl, receivedMl, soldMl, breakageMl = 0, complimentaryMl = 0, partyMl = 0 }) =>
  round3(openingMl + receivedMl - soldMl - breakageMl - complimentaryMl - partyMl);

// uncounted → ok (within tolerance) → short / excess
export function varianceStatus(varianceMl, tolerance = DEFAULT_TOLERANCE_ML) {
  if (varianceMl === null || varianceMl === undefined) return "uncounted";
  if (Math.abs(varianceMl) <= tolerance + EPS) return "ok";
  return varianceMl < 0 ? "short" : "excess";
}

// a day may only be closed after every earlier day that has any bar/sales paperwork has been closed
export function firstBlockingDay(openBarDays, salesDays, closedKeys, dateKey) {
  const earlier = [
    ...openBarDays.map((d) => dayKey(d)),
    ...salesDays.map((d) => dayKey(d)).filter((k) => !closedKeys.has(k)),
  ].filter((k) => k < dateKey).sort();
  return earlier[0] || null;
}

export function validateOutflow({ type, bottles, looseMl }) {
  if (!OUTFLOW_TYPES.includes(type)) return `Type must be one of: ${OUTFLOW_TYPES.join(", ")}.`;
  const b = Number(bottles || 0), l = Number(looseMl || 0);
  if (!Number.isFinite(b) || !Number.isFinite(l) || b < 0 || l < 0) return "Bottles and loose ml must be 0 or more.";
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// CONSUMPTION GRID — the bar's consumption laid out against time, one row per alcohol.
//   view "day"   : columns are the HOURS the day sold in; each hour lists what was sold (purchase type · price · qty · total)
//   view "month" : columns are the DAYS of the range;     each holds Opening · Sold ml · Closing · Consumption
//   view "year"  : columns are the MONTHS of the range;   same four figures
// Sold comes from the day's bill lines (so an open day shows too); everything else from the bar's ledger rows. Opening of
// a column is the closing of the one before it, so the columns chain, and the first opening is the ledger balance before the range.
//   closing = opening + received + other bar movement + count variance − sold − (breakage + complimentary + party)
//   consumption = sold + breakage + complimentary + party
// ─────────────────────────────────────────────────────────────────────────────
export const GRID_VIEWS = ["day", "month", "year"];
export const MAX_GRID_DAYS = 93;
export const MAX_GRID_MONTHS = 36;
const DAY_MS = 24 * 3600 * 1000;
const monthKeyOf = (key) => key.slice(0, 7);

export function gridBuckets(view, from, to) {
  const out = [];
  if (view === "month") {
    for (let t = dayStartOf(from).getTime(); t <= dayStartOf(to).getTime(); t += DAY_MS) out.push({ key: dayKey(new Date(t)), label: String(Number(dayKey(new Date(t)).slice(8))) });
  } else if (view === "year") {
    const [fy, fm] = from.split("-").map(Number), [ty, tm] = to.split("-").map(Number);
    for (let y = fy, m = fm; y < ty || (y === ty && m <= tm); m === 12 ? (y++, (m = 1)) : m++) {
      const key = `${y}-${String(m).padStart(2, "0")}`;
      out.push({ key, label: key });
    }
  }
  return out;
}

export function buildConsumptionGrid({ view, from, to, products, barMovements, lines }) {
  const start = dayStartOf(from), end = new Date(dayStartOf(to).getTime() + DAY_MS);
  const bucketOf = (iso) => (view === "year" ? iso.slice(0, 7) : iso.slice(0, 10));
  const buckets = view === "day" ? [{ key: from, label: from }] : gridBuckets(view, from, to);
  const moves = new Map(), sales = new Map();
  for (const m of barMovements) { const k = String(m.productId); if (!moves.has(k)) moves.set(k, []); moves.get(k).push(m); }
  for (const l of lines) { const k = String(l.productKey ?? l.productId); if (!sales.has(k)) sales.set(k, []); sales.get(k).push(l); }

  // the hours a single day sold in (a bill with no time goes to the last column)
  const hourSet = new Set();
  if (view === "day") for (const l of lines) hourSet.add(l.hour === null || l.hour === undefined ? "na" : String(l.hour).padStart(2, "0"));
  const columns = view === "day"
    ? [...hourSet].sort((a, b) => (a === "na" ? 1 : b === "na" ? -1 : a.localeCompare(b))).map((h) => ({ key: h, label: h === "na" ? "No time" : `${h}:00` }))
    : buckets;

  const rows = [];
  for (const p of products) {
    const id = String(p.productId);
    let opening = 0;
    const whole = view !== "day";   // month / year read the WHOLE stock (store + bar); the day view stays the bar
    const per = new Map(buckets.map((b) => [b.key, { received: 0, adj: 0, count: 0, other: 0, sold: 0, purchases: 0, openAdd: 0 }]));
    for (const m of moves.get(id) || []) {
      const t = new Date(m.date).getTime(), q = Number(m.qtyMl) || 0;
      if (t < start.getTime()) { opening += q; continue; }
      if (t >= end.getTime()) continue;
      const b = per.get(view === "day" ? from : bucketOf(new Date(m.date).toISOString()));
      if (!b) continue;
      if (whole && m.type === "receipt") b.purchases += q;          // goods bought
      else if (whole && m.type === "opening") b.openAdd += q;       // opening stock keyed in during the period
      else if (whole && (m.type === "transfer-in" || m.type === "transfer-out")) continue;   // store <-> bar nets to zero
      else if (m.type === "transfer-in") b.received += q;
      else if (m.type === "sale") continue;                       // sold comes from the bill lines
      else if (m.type === "bar-count") b.count += q;
      else if (m.type === "breakage" || m.type === "complimentary" || m.type === "party") b.other += -q;
      else b.adj += q;
    }
    const mine = sales.get(id) || [];
    for (const l of mine) { const b = per.get(view === "day" ? from : view === "year" ? String(l.day).slice(0, 7) : String(l.day)); if (b) b.sold += Number(l.ml) || 0; }

    let o = round3(opening), anyActivity = Math.abs(o) > EPS || mine.length > 0;
    const cells = {}; let first = null, last = 0, soldAll = 0, consAll = 0, purAll = 0, countAll = 0;
    for (const b of buckets) {
      const x = per.get(b.key);
      const sold = round3(x.sold), other = round3(x.other);
      o = round3(o + x.openAdd);
      const closing = round3(o + x.received + x.purchases + x.adj + x.count - sold - other);
      if ([x.received, x.adj, x.count, other, sold, x.purchases, x.openAdd].some((v) => Math.abs(v) > EPS)) anyActivity = true;
      cells[b.key] = { openingMl: o, purchasesMl: round3(x.purchases), soldMl: sold, closingMl: closing, consumptionMl: round3(sold + other) };
      purAll += x.purchases; countAll += x.count;
      if (first === null) first = o;
      last = closing; soldAll += sold; consAll += sold + other; o = closing;
    }
    if (!anyActivity) continue;

    const row = { productId: id, productName: p.productName, alcoholType: p.alcoholType || "", unitMl: p.unitMl, costPerMl: Number(p.costPerMl) || 0, openingMl: first ?? 0, purchasesMl: round3(purAll), countMl: round3(countAll), closingMl: last, soldMl: round3(soldAll), consumptionMl: round3(consAll) };
    if (view === "day") {
      const byHour = {};
      for (const l of mine) {
        const h = l.hour === null || l.hour === undefined ? "na" : String(l.hour).padStart(2, "0");
        const qty = Number(l.qty) || 0, price = qty > 0 ? round2((Number(l.amount) + Number(l.discAmt || 0)) / qty) : 0;
        const list = (byHour[h] = byHour[h] || []);
        const hit = list.find((e) => e.uom === (l.uomName || "") && e.price === price);
        if (hit) { hit.qty = round3(hit.qty + qty); hit.total = round2(hit.total + (Number(l.amount) || 0)); }
        else list.push({ uom: l.uomName || "", price, qty: round3(qty), total: round2(Number(l.amount) || 0) });
      }
      for (const h of Object.keys(byHour)) byHour[h].sort((a, b) => a.uom.localeCompare(b.uom) || a.price - b.price);
      row.hours = byHour;
    } else row.cells = cells;
    rows.push(row);
  }
  rows.sort((a, b) => a.productName.localeCompare(b.productName));

  const sum = (f) => round3(rows.reduce((t, r) => t + f(r), 0));
  const totals = { openingMl: sum((r) => r.openingMl), purchasesMl: sum((r) => r.purchasesMl || 0), soldMl: sum((r) => r.soldMl), closingMl: sum((r) => r.closingMl), consumptionMl: sum((r) => r.consumptionMl) };
  if (view === "day") {
    totals.hours = {};
    for (const c of columns) {
      const e = rows.flatMap((r) => r.hours?.[c.key] || []);
      totals.hours[c.key] = { qty: round3(e.reduce((t, x) => t + x.qty, 0)), total: round2(e.reduce((t, x) => t + x.total, 0)) };
    }
    totals.amount = round2(Object.values(totals.hours).reduce((t, x) => t + x.total, 0));
  } else {
    totals.cells = {};
    for (const c of columns) {
      const t = { openingMl: 0, purchasesMl: 0, soldMl: 0, closingMl: 0, consumptionMl: 0 };
      for (const r of rows) { const x = r.cells[c.key]; t.openingMl += x.openingMl; t.purchasesMl += x.purchasesMl; t.soldMl += x.soldMl; t.closingMl += x.closingMl; t.consumptionMl += x.consumptionMl; }
      totals.cells[c.key] = { openingMl: round3(t.openingMl), purchasesMl: round3(t.purchasesMl), soldMl: round3(t.soldMl), closingMl: round3(t.closingMl), consumptionMl: round3(t.consumptionMl) };
    }
  }
  return { columns, rows, totals };
}