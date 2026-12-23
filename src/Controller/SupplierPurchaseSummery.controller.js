import { Vendor } from "../Model/vendor.model.js";
import { ExpenseEntry } from "../Model/Expense.modal.js";
import { sendSuccess, sendError } from "../Utils/Apirespondse.js";

// ─────────────────────────────────────────────────────────────────
// SUPPLIER WISE PURCHASE (SUMMARY) — one row per supplier for a date range, straight from the final purchase entries.
//   GET /api/v1/vendor-purchase-report/summary?from=YYYY-MM-DD&to=YYYY-MM-DD
//
//   Trn Amt        qty × unit price of the bill's items (before discount)
//   Discount       item discounts
//   Other Charges  the bill's delivery charge + its final nearest-rupee round-off (so the columns add up to the bill total)
//   Tax Amt        item GST
//   Special Purpose Fee · Govt Round Off · Rebate · TCS   the alcohol-bill figures already saved on the purchase entry
//                  (specialPurposeFee · govtRoundOff · lessRebate · tcsAmount)
//   Excise Amt     not stored on purchase entries today — shows 0 until an excise field is added to the entry
//   Total Amt      Trn − Discount + Other + Tax + Excise + Special Purpose Fee + Govt Round Off − Rebate + TCS
//   PRODUCT        the supplier's category from the Vendor master only; a vendor with none tagged shows "Unknown"
//
// Only FINAL purchase entries count, dated by the incurred date (else the invoice date). Vouchers and allowances are not
// purchases. A bill belongs to the vendor of its items (one vendor per bill).
// ─────────────────────────────────────────────────────────────────
const MAX_DAYS = 366;
const DAY = 24 * 3600 * 1000;
const num = (v) => Number(v) || 0;
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const isRealDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
// ── Matching a bill's vendor name to the Vendor master ──────────────────────────────
// Bills keep the vendor name as it was typed (or the old name of a vendor that was later renamed / merged), so the same
// supplier shows up as "Bagrodia Supermarkets Pvt Ltd", "Bagrodia Supermarkets", ... Names are compared in a normalised form
// (case, punctuation, spaces, Pvt/Private, Ltd/Limited, M/s, Messrs, (brackets) ignored) and a close spelling still matches.
const squash = (raw) => String(raw || "").toLowerCase()
  .replace(/\bm\/s\b|\bmessrs\b/g, " ").replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ")
  .split(/\s+/).filter(Boolean).map((w) => (w === "pvt" ? "private" : w === "ltd" ? "limited" : w)).join("");
// the name without its (brackets), then each bracket on its own — "Kitchen Supplies (Meat Factory)" also tries "Meat Factory"
const nameKeys = (name) => {
  const s = String(name || "");
  const inner = [...s.matchAll(/\(([^)]*)\)/g)].map((m) => squash(m[1])).filter((k) => k.length >= 3 && !/^\d+$/.test(k));
  return [squash(s.replace(/\([^)]*\)/g, " ")), ...inner].filter((k) => k.length >= 3);
};
const lev = (a, b) => {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
};
const similarity = (a, b) => 1 - lev(a, b) / Math.max(a.length, b.length);

const FIELDS = ["trn", "discount", "other", "tax", "excise", "specialPurposeFee", "roundOff", "rebate", "tcs", "total"];

export const getSupplierPurchaseSummary = async (req, res) => {
  const from = String(req.query.from || ""), to = String(req.query.to || "");
  if (!isRealDate(from) || !isRealDate(to)) return sendError(res, "'from' and 'to' dates (YYYY-MM-DD) are required.");
  if (from > to) return sendError(res, "'from' must not be after 'to'.");
  const d0 = new Date(`${from}T00:00:00.000Z`), d1 = new Date(new Date(`${to}T00:00:00.000Z`).getTime() + DAY);
  if ((d1 - d0) / DAY > MAX_DAYS) return sendError(res, `A report covers at most ${MAX_DAYS} days.`);

  const entries = await ExpenseEntry.aggregate([
    { $match: { status: "final" } },
    { $addFields: { eff: { $ifNull: ["$incurredDate", "$date"] } } },
    { $match: { eff: { $gte: d0, $lt: d1 } } },
    { $project: {
        deliveryCharge: 1, roundOff: 1, exciseAmount: 1, specialPurposeFee: 1, govtRoundOff: 1, lessRebate: 1, tcsAmount: 1,
        "items.isVoucher": 1, "items.isAllowance": 1, "items.vendorId": 1, "items.vendorName": 1, "items.categoryName": 1,
        "items.qty": 1, "items.unitPrice": 1, "items.discount": 1, "items.gstAmount": 1,
    } },
  ]).allowDiskUse(true);

  // Vendor master — active vendors are what the person sees and maintains; inactive ones are only a last resort.
  const vendors = await Vendor.find({}).select("name isActive vendorCategory vendorCategories").lean();
  const byId = new Map(vendors.map((v) => [String(v._id), v]));
  const active = vendors.filter((v) => v.isActive !== false).map((v) => ({ v, keys: nameKeys(v.name) })).filter((x) => x.keys.length);
  const exactMap = new Map();
  active.forEach(({ v, keys }) => { if (!exactMap.has(keys[0])) exactMap.set(keys[0], v); });
  const matchName = (name) => {
    for (const key of nameKeys(name)) {
      if (exactMap.has(key)) return exactMap.get(key);
      // one name is the start of the other ("Diamond Beverages" / "Diamond Beverages Pvt Ltd") — only when it points to ONE vendor
      const near = active.filter(({ keys }) => Math.min(key.length, keys[0].length) >= 8 && (keys[0].startsWith(key) || key.startsWith(keys[0])));
      if (near.length === 1) return near[0].v;
      // a close spelling ("Enterprice" / "Enterprise") — the best one must clearly beat the next
      const scored = active.map(({ v, keys }) => ({ v, sc: similarity(key, keys[0]) })).sort((a, b) => b.sc - a.sc);
      if (scored[0] && scored[0].sc >= 0.88 && (!scored[1] || scored[0].sc - scored[1].sc >= 0.05)) return scored[0].v;
    }
    return null;
  };
  const cache = new Map();
  const resolveVendor = (item) => {
    const ck = `${item.vendorId || ""}|${item.vendorName || ""}`;
    if (cache.has(ck)) return cache.get(ck);
    const byIdV = item.vendorId ? byId.get(String(item.vendorId)) : null;
    let v = byIdV && byIdV.isActive !== false ? byIdV : null;
    if (!v) v = matchName(item.vendorName || byIdV?.name || "") || byIdV || null;
    cache.set(ck, v);
    return v;
  };

  const groups = new Map();
  for (const e of entries) {
    const items = (e.items || []).filter((i) => !i.isVoucher && !i.isAllowance);
    if (items.length === 0) continue;
    const first = items.find((i) => i.vendorId || i.vendorName) || items[0];
    const mv = resolveVendor(first);
    const billName = String(first.vendorName || "").trim();
    const key = mv ? `v:${mv._id}` : `n:${nameKeys(billName)[0] || billName.toLowerCase()}`;
    const g = groups.get(key) || { vendorId: mv ? String(mv._id) : "", supplier: mv ? mv.name : billName || "Unknown vendor", master: mv || null, bills: 0, ...Object.fromEntries(FIELDS.map((f) => [f, 0])) };
    groups.set(key, g);
    const trn = items.reduce((s, i) => s + num(i.qty || 1) * num(i.unitPrice), 0);
    const discount = items.reduce((s, i) => s + num(i.discount), 0);
    const tax = items.reduce((s, i) => s + num(i.gstAmount), 0);
    const other = num(e.deliveryCharge) + num(e.roundOff), excise = num(e.exciseAmount), spf = num(e.specialPurposeFee), govt = num(e.govtRoundOff), rebate = num(e.lessRebate), tcs = num(e.tcsAmount);
    g.trn += trn; g.discount += discount; g.tax += tax; g.other += other; g.excise += excise; g.specialPurposeFee += spf; g.roundOff += govt; g.rebate += rebate; g.tcs += tcs;
    g.total += trn - discount + tax + other + excise + spf + govt + tcs - rebate;
    g.bills += 1;
  }

  // PRODUCT = the categories tagged on the Vendor master; no vendor match or none tagged = Unknown.
  const catsOf = (v) => (v?.vendorCategories?.length ? v.vendorCategories : v?.vendorCategory ? [v.vendorCategory] : [])
    .map((c) => String(c).trim()).filter(Boolean);

  const rows = [...groups.values()].map((g) => {
    const own = catsOf(g.master);
    const cats = own.length ? own : ["Unknown"];   // only the Vendor master decides the category — no category tagged = Unknown
    const row = { vendorId: g.vendorId, supplier: g.supplier, product: cats.join(", "), bills: g.bills };
    FIELDS.forEach((f) => { row[f] = round2(g[f]); });
    return row;
  }).sort((a, b) => b.total - a.total || a.supplier.localeCompare(b.supplier));

  const totals = Object.fromEntries(FIELDS.map((f) => [f, round2(rows.reduce((s, r) => s + r[f], 0))]));
  return sendSuccess(res, { from, to, rows, totals, bills: rows.reduce((s, r) => s + r.bills, 0) });
};