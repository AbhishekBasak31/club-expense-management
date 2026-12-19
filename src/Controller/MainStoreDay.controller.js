import { MainStoreDay } from "../Model/MainStoreDay.modal.js";
import { StockEntry } from "../Model/Stock.model.js";
import { Product } from "../Model/product.model.js";
import { Category } from "../Model/catagory.model.js";
import { sendSuccess, sendError } from "../Utils/Apirespondse.js";
import { storeClassOf } from "../Utils/AuditReport.js";
import { stockListProductFilter, destOf } from "./Stock.controller.js";

// ─────────────────────────────────────────────────────────────────
// MAIN STORE — the daily closing and the consumption report.
//
//   opening     = the previous closed day's closing; before any day was closed, the Stock List's Opening Stock for the month
//   received    = quantity allocated to the Main Store (Stock List → Allocate) since the previous close, up to this date
//   staff food  = quantity allocated to Staff Food in the same period (it never reaches the Main Store shelf — information only)
//   closing     = the physical count entered for the day. An item that is not counted is carried forward as "no consumption"
//   consumption = opening + received − closing
//
// Days close in order: a day can only be closed after the last closed day, never in the future, and only the latest
// closed day can be reopened. Allocations to the Main Store dated on or before the last closed day are locked
// (see allocationAction in Stock.controller.js).
// ─────────────────────────────────────────────────────────────────
const uid = (req) => req.user?.userId ?? null;
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const isRealDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const dayStartOf = (key) => new Date(`${key}T00:00:00.000Z`);
const keyOf = (d) => new Date(d).toISOString().slice(0, 10);
const todayKey = () => new Date().toISOString().slice(0, 10);
const prevMonth = (m) => { let [y, mo] = m.split("-").map(Number); mo--; if (mo < 1) { mo = 12; y--; } return `${y}-${String(mo).padStart(2, "0")}`; };
const monthsBetween = (a, b) => { const out = []; let [y, m] = a.split("-").map(Number); const [ey, em] = b.split("-").map(Number); while (y < ey || (y === ey && m <= em)) { out.push(`${y}-${String(m).padStart(2, "0")}`); m++; if (m > 12) { m = 1; y++; } } return out; };
const rateOf = (p) => Number(p.currentPrice ?? p.purchasePrice ?? 0) || 0;
// Alcohol is out already; the few remaining "Bar" main-category items (soft drinks, syrups…) go to Beverages.
const classOf = (p, mainCat) => storeClassOf({ ...p, groupName: mainCat?.groupName || "", groupHeadName: mainCat?.groupHeadName || "" }) || "Beverages";

const lastClosedBefore = (key) => MainStoreDay.findOne({ status: "closed", date: { $lt: dayStartOf(key) } }).sort({ date: -1 }).lean();
export const lastClosedDay = async () => {
  const d = await MainStoreDay.findOne({ status: "closed" }).sort({ date: -1 }).select("date").lean();
  return d ? keyOf(d.date) : null;
};

// The open-day register: every Main Store item with its opening, receipts, staff food and (if counted) closing.
async function buildRegister(key, draftCounts) {
  const last = await lastClosedBefore(key);
  const lastKey = last ? keyOf(last.date) : null;
  const month = key.slice(0, 7);
  const fromMonth = lastKey ? lastKey.slice(0, 7) : month;
  const fromKey = lastKey ?? `${month}-00`;                          // exclusive lower bound of the allocation window

  const [products, mainCats, entries, prevEntries] = await Promise.all([
    Product.find(stockListProductFilter()).sort({ name: 1 }).lean(),
    Category.find({ level: "main" }).lean(),
    StockEntry.find({ month: { $in: monthsBetween(fromMonth, month) } }).lean(),
    last ? [] : StockEntry.find({ month: prevMonth(month) }).lean(),
  ]);
  const catMap = new Map(mainCats.map((c) => [String(c._id), c]));
  const lastLines = new Map((last?.lines || []).map((l) => [String(l.productId), l]));
  const monthEntry = new Map(entries.filter((e) => e.month === month).map((e) => [String(e.productId), e]));
  const prevEntry = new Map(prevEntries.map((e) => [String(e.productId), e]));
  const recv = new Map(), staff = new Map();
  for (const e of entries) {
    for (const a of e.dailyAllocations || []) {
      const k = `${e.month}-${String(a.day).padStart(2, "0")}`;
      if (k <= fromKey || k > key) continue;
      const m = destOf(a) === "staff-food" ? staff : recv;
      m.set(String(e.productId), round3((m.get(String(e.productId)) || 0) + (a.qty || 0)));
    }
  }
  const counted = new Map((draftCounts || []).map((c) => [String(c.productId), c.qty]));

  return products.map((p) => {
    const id = String(p._id);
    const opening = last ? (lastLines.get(id)?.closing ?? 0) : (monthEntry.get(id)?.openingStock ?? prevEntry.get(id)?.closingStock ?? 0);
    const received = recv.get(id) || 0, staffFood = staff.get(id) || 0;
    const closing = counted.has(id) ? counted.get(id) : null;
    return {
      productId: id, productCode: p.productCode || "", name: p.name, uom: p.uomName || "",
      mainCategoryName: p.mainCategoryName || "", storeClass: classOf(p, catMap.get(String(p.mainCategoryId))),
      opening: round3(opening), received, staffFood, closing,
      consumption: closing === null ? null : round3(opening + received - closing),
      rate: rateOf(p),
    };
  });
}

const withValues = (rows) => rows.map((r) => ({ ...r, value: r.closing === null ? null : round2(r.closing * r.rate), consumptionValue: r.consumption === null ? null : round2(r.consumption * r.rate) }));

// GET /main-store/register?date=YYYY-MM-DD
export const getRegister = async (req, res) => {
  const { date } = req.query;
  if (!isRealDate(date)) return sendError(res, "A valid date (YYYY-MM-DD) is required.");
  const doc = await MainStoreDay.findOne({ date: dayStartOf(date) }).lean();
  const lastKey = await lastClosedDay();
  const base = { date, lastClosed: lastKey, today: todayKey(), remark: doc?.remark || "" };

  if (doc?.status === "closed") {
    const rows = doc.lines.map((l) => ({
      productId: String(l.productId), productCode: "", name: l.name, uom: l.uom, mainCategoryName: l.mainCategoryName, storeClass: l.storeClass,
      opening: l.opening, received: l.received, staffFood: l.staffFood, closing: l.closing, consumption: round3(l.opening + l.received - l.closing), rate: l.rate,
    }));
    return sendSuccess(res, { ...base, status: "closed", closedAt: doc.closedAt, rows: withValues(rows) });
  }
  const rows = await buildRegister(date, doc?.counts);
  const canClose = (!lastKey || date > lastKey) && date <= todayKey();
  return sendSuccess(res, { ...base, status: "open", canClose, rows: withValues(rows) });
};

// PUT /main-store/day  { date, counts:[{ productId, qty }], remark? } — saves the open day's draft counts
export const saveDay = async (req, res) => {
  const { date, counts, remark } = req.body;
  if (!isRealDate(date)) return sendError(res, "A valid date (YYYY-MM-DD) is required.");
  if (!Array.isArray(counts)) return sendError(res, "counts must be a list.");
  const lastKey = await lastClosedDay();
  if (lastKey && date <= lastKey) return sendError(res, `The Main Store day ${lastKey} is closed — ${date === lastKey ? "reopen it to change it" : "this date is before it"}.`, 409);
  const seen = new Set(), clean = [];
  for (const c of counts) {
    const q = Number(c.qty);
    if (!c.productId || c.qty === null || c.qty === "" || !Number.isFinite(q) || q < 0) return sendError(res, "Every counted quantity must be 0 or more.");
    if (seen.has(String(c.productId))) continue;
    seen.add(String(c.productId)); clean.push({ productId: c.productId, qty: round3(q) });
  }
  const doc = await MainStoreDay.findOneAndUpdate(
    { date: dayStartOf(date) },
    { $set: { counts: clean, remark: remark ?? "", updatedBy: uid(req), status: "open" } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  ).lean();
  return sendSuccess(res, { date, saved: doc.counts.length }, "Counts saved.");
};

// POST /main-store/close  { date } — freezes the day
export const closeDay = async (req, res) => {
  const { date } = req.body;
  if (!isRealDate(date)) return sendError(res, "A valid date (YYYY-MM-DD) is required.");
  if (date > todayKey()) return sendError(res, "A day in the future cannot be closed.");
  const lastKey = await lastClosedDay();
  if (lastKey && date <= lastKey) return sendError(res, `The Main Store day ${lastKey} is already closed.`, 409);
  const doc = await MainStoreDay.findOne({ date: dayStartOf(date) }).lean();
  const rows = await buildRegister(date, doc?.counts);
  const lines = rows
    .map((r) => ({ ...r, counted: r.closing !== null, closing: r.closing ?? round3(r.opening + r.received) }))   // not counted → no consumption
    .filter((r) => r.counted || r.opening || r.received || r.staffFood || r.closing)
    .map((r) => ({ productId: r.productId, name: r.name, uom: r.uom, mainCategoryName: r.mainCategoryName, storeClass: r.storeClass, opening: r.opening, received: r.received, staffFood: r.staffFood, closing: r.closing, counted: r.counted, rate: r.rate }));
  await MainStoreDay.findOneAndUpdate(
    { date: dayStartOf(date) },
    { $set: { status: "closed", lines, closedAt: new Date(), closedBy: uid(req), updatedBy: uid(req) } },
    { upsert: true, setDefaultsOnInsert: true }
  );
  return sendSuccess(res, { date, items: lines.length, notCounted: lines.filter((l) => !l.counted).length }, "Main Store day closed.");
};

// POST /main-store/reopen  { date, reason } — the latest closed day only
export const reopenDay = async (req, res) => {
  const { date, reason } = req.body;
  if (!isRealDate(date)) return sendError(res, "A valid date (YYYY-MM-DD) is required.");
  if (!String(reason || "").trim()) return sendError(res, "A reason is required to reopen a day.");
  const lastKey = await lastClosedDay();
  if (lastKey !== date) return sendError(res, lastKey ? `Only the latest closed day (${lastKey}) can be reopened.` : "That day is not closed.", 409);
  await MainStoreDay.findOneAndUpdate({ date: dayStartOf(date) }, { $set: { status: "open", lines: [], reopenedAt: new Date(), reopenedBy: uid(req), reopenReason: String(reason).trim() } });
  return sendSuccess(res, { date }, "Day reopened.");
};

// GET /main-store/report?from=YYYY-MM-DD&to=YYYY-MM-DD — consumption over the CLOSED days in the range
export const getReport = async (req, res) => {
  const { from, to } = req.query;
  if (!isRealDate(from) || !isRealDate(to) || from > to) return sendError(res, "A valid from / to date range is required.");
  const days = await MainStoreDay.find({ status: "closed", date: { $gte: dayStartOf(from), $lte: dayStartOf(to) } }).sort({ date: 1 }).lean();
  const byProduct = new Map();
  const dayRows = [];
  for (const d of days) {
    let closingValue = 0, consumptionValue = 0;
    for (const l of d.lines) {
      const id = String(l.productId);
      const r = byProduct.get(id) || { productId: id, name: l.name, uom: l.uom, mainCategoryName: l.mainCategoryName, storeClass: l.storeClass, opening: l.opening, received: 0, staffFood: 0, closing: 0, consumption: 0, rate: l.rate, consumptionValue: 0 };
      const cons = l.opening + l.received - l.closing;
      r.received += l.received; r.staffFood += l.staffFood; r.closing = l.closing; r.consumption += cons; r.rate = l.rate; r.consumptionValue += cons * l.rate;
      byProduct.set(id, r);
      closingValue += l.closing * l.rate; consumptionValue += cons * l.rate;
    }
    dayRows.push({ date: keyOf(d.date), closingValue: round2(closingValue), consumptionValue: round2(consumptionValue) });
  }
  const rows = [...byProduct.values()].map((r) => ({ ...r, received: round3(r.received), staffFood: round3(r.staffFood), closing: round3(r.closing), consumption: round3(r.consumption), consumptionValue: round2(r.consumptionValue), closingValue: round2(r.closing * r.rate) }));
  return sendSuccess(res, { from, to, days: dayRows, rows });
};