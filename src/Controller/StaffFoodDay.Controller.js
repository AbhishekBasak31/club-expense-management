import { StaffFoodDay } from "../Model/StaffFoodDay.modal.js";
import { StockEntry } from "../Model/Stock.model.js";
import { Product } from "../Model/product.model.js";
import { sendSuccess, sendError } from "../Utils/Apirespondse.js";

// ─────────────────────────────────────────────────────────────────
// STAFF FOOD — the daily closing and the staff meal consumption report.
//
// What is issued to Staff Food is entered on the Stock List (Allocate → Staff Food, per date). Closing a day freezes
// that day's issues with their rate; the report lists the closed days, each with its items and amount (qty × rate).
// Days close in order: closing a date also closes every earlier open day after the last closed one (a day with no
// issues closes as an empty day). Only the latest closed day can be reopened. Staff Food allocations dated on or
// before the last closed day are locked (see allocationAction in Stock.controller.js).
// ─────────────────────────────────────────────────────────────────
const uid = (req) => req.user?.userId ?? null;
const MAX_CLOSE_SPAN = 62;
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const isRealDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const dayStartOf = (key) => new Date(`${key}T00:00:00.000Z`);
const keyOf = (d) => new Date(d).toISOString().slice(0, 10);
const todayKey = () => new Date().toISOString().slice(0, 10);
const addDays = (key, n) => { const d = dayStartOf(key); d.setUTCDate(d.getUTCDate() + n); return keyOf(d); };
const rateOf = (p) => Number(p.currentPrice ?? p.purchasePrice ?? 0) || 0;

export const lastClosedStaffDay = async () => {
  const d = await StaffFoodDay.findOne({ status: "closed" }).sort({ date: -1 }).select("date").lean();
  return d ? keyOf(d.date) : null;
};

// What was issued to Staff Food on each of the given dates: Map(dateKey -> lines[]).
async function issuesFor(dateKeys) {
  const out = new Map(dateKeys.map((k) => [k, []]));
  const months = [...new Set(dateKeys.map((k) => k.slice(0, 7)))];
  const entries = await StockEntry.find({ month: { $in: months }, "dailyAllocations.destination": "staff-food" }).lean();
  const per = new Map();                                                    // `${date}|${productId}` -> qty
  for (const e of entries) {
    for (const a of e.dailyAllocations || []) {
      if (a.destination !== "staff-food" || !(a.qty > 0)) continue;
      const k = `${e.month}-${String(a.day).padStart(2, "0")}`;
      if (!out.has(k)) continue;
      const key = `${k}|${e.productId}`;
      const cur = per.get(key) || { date: k, productId: String(e.productId), qty: 0, remark: "" };
      cur.qty = round3(cur.qty + a.qty); if (a.remark) cur.remark = a.remark;
      per.set(key, cur);
    }
  }
  const ids = [...new Set([...per.values()].map((p) => p.productId))];
  const products = ids.length ? await Product.find({ _id: { $in: ids } }).lean() : [];
  const pmap = new Map(products.map((p) => [String(p._id), p]));
  for (const p of per.values()) {
    const prod = pmap.get(p.productId);
    if (!prod) continue;
    const rate = rateOf(prod);
    out.get(p.date).push({ productId: p.productId, name: prod.name, uom: prod.uomName || "", mainCategoryName: prod.mainCategoryName || "", qty: p.qty, rate, amount: round2(p.qty * rate), remark: p.remark });
  }
  for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

// GET /staff-food/register?date=YYYY-MM-DD — the day's issues (frozen if closed, live if open)
export const getRegister = async (req, res) => {
  const { date } = req.query;
  if (!isRealDate(date)) return sendError(res, "A valid date (YYYY-MM-DD) is required.");
  const doc = await StaffFoodDay.findOne({ date: dayStartOf(date) }).lean();
  const lastKey = await lastClosedStaffDay();
  const base = { date, lastClosed: lastKey, today: todayKey() };
  if (doc?.status === "closed") {
    return sendSuccess(res, { ...base, status: "closed", closedAt: doc.closedAt, remark: doc.remark || "", rows: doc.lines.map((l) => ({ ...l, productId: String(l.productId) })) });
  }
  const rows = (await issuesFor([date])).get(date);
  const canClose = (!lastKey || date > lastKey) && date <= todayKey();
  return sendSuccess(res, { ...base, status: "open", canClose, remark: "", rows });
};

// POST /staff-food/close  { date, remark? } — closes this date and every open day between the last closed day and it
export const closeDay = async (req, res) => {
  const { date, remark } = req.body;
  if (!isRealDate(date)) return sendError(res, "A valid date (YYYY-MM-DD) is required.");
  if (date > todayKey()) return sendError(res, "A day in the future cannot be closed.");
  const lastKey = await lastClosedStaffDay();
  if (lastKey && date <= lastKey) return sendError(res, `The Staff Food day ${lastKey} is already closed.`, 409);
  const first = lastKey ? addDays(lastKey, 1) : date;
  const keys = []; for (let k = first; k <= date; k = addDays(k, 1)) keys.push(k);
  if (keys.length > MAX_CLOSE_SPAN) return sendError(res, `That would close ${keys.length} days at once — close in steps of ${MAX_CLOSE_SPAN} days or fewer.`);
  const issues = await issuesFor(keys);
  const now = new Date();
  await StaffFoodDay.bulkWrite(keys.map((k) => ({
    updateOne: {
      filter: { date: dayStartOf(k) },
      update: { $set: { status: "closed", lines: issues.get(k), remark: k === date ? (remark || "") : "", closedAt: now, closedBy: uid(req) } },
      upsert: true,
    },
  })));
  return sendSuccess(res, { date, daysClosed: keys.length, items: issues.get(date).length }, keys.length > 1 ? `${keys.length} days closed.` : "Staff Food day closed.");
};

// POST /staff-food/reopen  { date, reason } — the latest closed day only
export const reopenDay = async (req, res) => {
  const { date, reason } = req.body;
  if (!isRealDate(date)) return sendError(res, "A valid date (YYYY-MM-DD) is required.");
  if (!String(reason || "").trim()) return sendError(res, "A reason is required to reopen a day.");
  const lastKey = await lastClosedStaffDay();
  if (lastKey !== date) return sendError(res, lastKey ? `Only the latest closed day (${lastKey}) can be reopened.` : "That day is not closed.", 409);
  await StaffFoodDay.findOneAndUpdate({ date: dayStartOf(date) }, { $set: { status: "open", lines: [], reopenedAt: new Date(), reopenedBy: uid(req), reopenReason: String(reason).trim() } });
  return sendSuccess(res, { date }, "Day reopened.");
};

// GET /staff-food/report?from=YYYY-MM-DD&to=YYYY-MM-DD — the staff meal consumption: closed days, each with its items and amount
export const getReport = async (req, res) => {
  const { from, to } = req.query;
  if (!isRealDate(from) || !isRealDate(to) || from > to) return sendError(res, "A valid from / to date range is required.");
  const docs = await StaffFoodDay.find({ status: "closed", date: { $gte: dayStartOf(from), $lte: dayStartOf(to) } }).sort({ date: 1 }).lean();
  const days = docs.map((d) => ({
    date: keyOf(d.date),
    amount: round2(d.lines.reduce((s, l) => s + l.amount, 0)),
    items: d.lines.map((l) => ({ productId: String(l.productId), name: l.name, uom: l.uom, mainCategoryName: l.mainCategoryName, qty: l.qty, rate: l.rate, amount: l.amount })).sort((a, b) => a.name.localeCompare(b.name)),
  }));
  return sendSuccess(res, { from, to, days, total: round2(days.reduce((s, d) => s + d.amount, 0)) });
};