import { ExpenseEntry } from "../Model/Expense.modal.js";
import { StockEntry } from "../Model/Stock.model.js";
import { Product } from "../Model/product.model.js";
import { Category } from "../Model/catagory.model.js";
import { AlcoholStockMovement } from "../Model/AlcoholStockMovement.model.js";
import { AlcoholSaleLine } from "../Model/AlcoholSalesLine.modal.js";
import { sendSuccess, sendError } from "../Utils/Apirespondse.js";
import { dayStartOf, costPerMl, buildConsumptionGrid } from "../Utils/AlcoholBar.js";
import {
  AUDIT_VIEWS, MAX_AUDIT_MONTHS, isRealDate, monthKeys,
  buildExpenseReport, buildBarAuditReport, buildVendorSummary, buildStoreClosing,
} from "../Utils/AuditReport.js";
import { loadContext } from "./AlcoholStock.controller.js";

// ─────────────────────────────────────────────────────────────────
// AUDIT REPORTS — one endpoint per report; every one takes ?view=month|year&from=YYYY-MM-DD&to=YYYY-MM-DD.
// A month is one calendar month; a year is up to 24 months (the page sends a financial or calendar year).
// Dates follow the same rule as the rest of the app: the INCURRED date, falling back to the invoice date.
// ─────────────────────────────────────────────────────────────────
const DAY = 24 * 3600 * 1000;
const normName = (s) => String(s || "").trim().toLowerCase();

function parseRange(req, res) {
  const view = String(req.query.view || "");
  if (!AUDIT_VIEWS.includes(view)) { sendError(res, `view must be one of: ${AUDIT_VIEWS.join(", ")}.`); return null; }
  const from = String(req.query.from || ""), to = String(req.query.to || "");
  if (!isRealDate(from) || !isRealDate(to)) { sendError(res, "'from' and 'to' dates (YYYY-MM-DD) are required."); return null; }
  if (from > to) { sendError(res, "'from' must not be after 'to'."); return null; }
  const months = monthKeys(from, to);
  if (months.length > MAX_AUDIT_MONTHS) { sendError(res, `A report covers at most ${MAX_AUDIT_MONTHS} months.`); return null; }
  if (view === "month" && months.length > 1) { sendError(res, "The monthly view covers one calendar month."); return null; }
  return { view, from, to, months, d0: dayStartOf(from), d1: new Date(dayStartOf(to).getTime() + DAY) };
}

const matchStage = (r) => [
  { $match: { status: "final" } },
  { $addFields: { eff: { $ifNull: ["$incurredDate", "$date"] } } },
  { $match: { eff: { $gte: r.d0, $lt: r.d1 } } },
  { $unwind: "$items" },
];
const monthOf = { $dateToString: { format: "%Y-%m", date: "$eff" } };

// ── 1. Total Expenses ──────────────────────────────────────────────────────────────────────────────────────
// ?gst=incl|excl (default incl)   ?exclude=COGS,CAPEX (group heads left out; default: COGS — this is an operating-expense report)
export const getExpensesReport = async (req, res) => {
  const r = parseRange(req, res); if (!r) return;
  const incl = String(req.query.gst || "incl") !== "excl";
  const exclude = req.query.exclude === undefined ? ["COGS"] : String(req.query.exclude).split(",").map((s) => s.trim()).filter(Boolean);
  const rows = await ExpenseEntry.aggregate([
    ...matchStage(r),
    { $group: {
        _id: { head: "$items.groupHeadName", group: "$items.groupName", main: "$items.categoryName", sub: "$items.subCategoryName", month: monthOf },
        amount: { $sum: { $ifNull: [incl ? "$items.netAmount" : "$items.amount", 0] } },
    } },
  ]).allowDiskUse(true);
  const data = buildExpenseReport(rows.map((x) => ({ ...x._id, amount: x.amount })), { excludeHeads: exclude, months: r.months });
  return sendSuccess(res, { report: "expenses", view: r.view, from: r.from, to: r.to, gst: incl ? "incl" : "excl", excluded: exclude, ...data });
};

// ── 2. Bar opening / purchase / consumption / closing (whole stock, store + bar) ─────────────────────────────
export const getBarReport = async (req, res) => {
  const r = parseRange(req, res); if (!r) return;
  const ctx = await loadContext();
  const [movements, lines] = await Promise.all([
    AlcoholStockMovement.find({ date: { $lt: r.d1 } }).lean(),
    AlcoholSaleLine.find({ day: { $gte: r.from, $lte: r.to } }).lean(),
  ]);
  const products = ctx.items.filter((i) => i.unitMl != null).map(({ product: p, unitMl }) => ({
    productId: String(p._id), productName: p.name, alcoholType: p.baseCategoryName || "", unitMl,
    costPerMl: costPerMl(Number(p.currentPrice ?? p.purchasePrice) || 0, unitMl),
  }));
  const grid = buildConsumptionGrid({ view: r.view, from: r.from, to: r.to, products, barMovements: movements, lines });
  return sendSuccess(res, { report: "bar", view: r.view, from: r.from, to: r.to, ...buildBarAuditReport(grid.rows) });
};

// ── 3. Staff food consumption — needs the stock-transfer records (destination "Staff") ──────────────────────
export const getStaffMeal = async (req, res) => {
  const r = parseRange(req, res); if (!r) return;
  return sendSuccess(res, {
    report: "staff-meal", view: r.view, from: r.from, to: r.to, available: false,
    message: "Staff food consumption is read from the stock issues made to the Staff location. That source is not connected yet.",
  });
};

// ── 4. Vendor-wise purchase summary ──────────────────────────────────────────────────────────────────────────
export const getVendorSummary = async (req, res) => {
  const r = parseRange(req, res); if (!r) return;
  const rows = await ExpenseEntry.aggregate([
    ...matchStage(r),
    { $match: { "items.isVoucher": { $ne: true } } },
    { $group: {
        _id: { vendor: { $ifNull: ["$items.vendorName", ""] }, category: "$items.categoryName", month: monthOf },
        gross: { $sum: { $multiply: [{ $ifNull: ["$items.qty", 0] }, { $ifNull: ["$items.unitPrice", 0] }] } },
        discount: { $sum: { $ifNull: ["$items.discount", 0] } },
        taxable: { $sum: { $ifNull: ["$items.amount", 0] } },
        gst: { $sum: { $ifNull: ["$items.gstAmount", 0] } },
        total: { $sum: { $ifNull: ["$items.netAmount", 0] } },
    } },
  ]).allowDiskUse(true);
  const data = buildVendorSummary(rows.map((x) => ({ ...x._id, gross: x.gross, discount: x.discount, taxable: x.taxable, gst: x.gst, total: x.total })));
  return sendSuccess(res, { report: "vendors", view: r.view, from: r.from, to: r.to, months: r.months, ...data });
};

// ── 5. Main store closing — Food / Beverages / Non Food ──────────────────────────────────────────────────────
export const getStoreClosing = async (req, res) => {
  const r = parseRange(req, res); if (!r) return;
  const [products, mainCats, entries] = await Promise.all([
    Product.find({ isActive: true, expenseType: { $ne: "capital" } }).lean(),
    Category.find({ level: "main" }).lean(),
    StockEntry.find({ month: { $in: r.months } }).lean(),
  ]);
  const mainMap = new Map(mainCats.map((c) => [String(c._id), c]));
  const closingByMonth = Object.fromEntries(r.months.map((m) => [m, new Map()]));
  for (const e of entries) closingByMonth[e.month]?.set(String(e.productId), Number(e.closingStock) || 0);
  const list = products.map((p) => {
    const mc = p.mainCategoryId ? mainMap.get(String(p.mainCategoryId)) : null;
    return {
      productId: String(p._id), name: p.name, uom: p.uomName || "", rate: Number(p.currentPrice ?? p.purchasePrice) || 0,
      mainCategoryName: p.mainCategoryName || "", subCategoryName: p.subCategoryName || "", baseCategoryName: p.baseCategoryName || "",
      groupName: mc?.groupName || "", groupHeadName: mc?.groupHeadName || "",
    };
  });
  return sendSuccess(res, { report: "store-closing", view: r.view, from: r.from, to: r.to, months: r.months, ...buildStoreClosing(list, closingByMonth, r.months) });
};