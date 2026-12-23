import { Vendor } from "../Model/vendor.model.js";
import { VendorCategory } from "../Model/VendorCategory.modal.js";
import { sendSuccess, sendError } from "../Utils/Apirespondse.js";

const DEFAULTS = ["alcohol", "food", "supplies", "services", "equipment", "other"];
const norm = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const catsOf = (v) =>
  v.vendorCategories?.length ? v.vendorCategories : v.vendorCategory ? [v.vendorCategory] : [];
const uniq = (arr) => [...new Set(arr)];

// Vendors that carry a category (any casing).
const vendorsWith = (name) =>
  Vendor.find({}).select("vendorCategory vendorCategories").lean()
    .then((all) => all.filter((v) => catsOf(v).some((c) => norm(c) === name)));

// Brings the collection up to date: the six starter categories the very first time,
// and always any category a vendor already uses. Returns how many vendors use each.
async function syncAndCount() {
  const vendors = await Vendor.find({}).select("vendorCategory vendorCategories").lean();
  const usage = new Map();
  vendors.forEach((v) =>
    new Set(catsOf(v).map(norm).filter(Boolean)).forEach((c) => usage.set(c, (usage.get(c) || 0) + 1))
  );
  const existing = await VendorCategory.find({}).select("name").lean();
  const have = new Set(existing.map((c) => c.name));
  const wanted = uniq([...(existing.length ? [] : DEFAULTS), ...usage.keys()]);
  const missing = wanted.filter((n) => !have.has(n));
  if (missing.length) {
    await VendorCategory.insertMany(missing.map((name) => ({ name })), { ordered: false }).catch(() => {});
  }
  return usage;
}

// LIST — [{ _id, name, vendorCount }]
export const getVendorCategories = async (req, res) => {
  const usage = await syncAndCount();
  const rows = await VendorCategory.find({}).sort({ name: 1 }).lean();
  return sendSuccess(res, rows.map((r) => ({ _id: r._id, name: r.name, vendorCount: usage.get(r.name) || 0 })));
};

// CREATE
export const createVendorCategory = async (req, res) => {
  const name = norm(req.body?.name);
  if (!name) return sendError(res, "Category name is required.");
  if (await VendorCategory.findOne({ name })) return sendError(res, `Category "${name}" already exists.`, 409);
  const doc = await VendorCategory.create({ name });
  return sendSuccess(res, { _id: doc._id, name: doc.name, vendorCount: 0 }, "Category added.", 201);
};

// RENAME — every vendor using the old name is switched to the new one.
export const renameVendorCategory = async (req, res) => {
  const doc = await VendorCategory.findById(req.params.id);
  if (!doc) return sendError(res, "Category not found.", 404);
  const name = norm(req.body?.name);
  if (!name) return sendError(res, "Category name is required.");
  if (name === doc.name) return sendSuccess(res, { _id: doc._id, name: doc.name, updatedVendors: 0 });
  if (await VendorCategory.findOne({ name, _id: { $ne: doc._id } }))
    return sendError(res, `Category "${name}" already exists.`, 409);

  const old = doc.name;
  const vendors = await vendorsWith(old);
  if (vendors.length) {
    await Vendor.bulkWrite(vendors.map((v) => {
      const cats = uniq(catsOf(v).map((c) => (norm(c) === old ? name : c)));
      return { updateOne: { filter: { _id: v._id }, update: { $set: { vendorCategories: cats, vendorCategory: cats[0] || "" } } } };
    }));
  }
  doc.name = name;
  await doc.save();
  return sendSuccess(res, { _id: doc._id, name: doc.name, updatedVendors: vendors.length }, "Category renamed.");
};

// DELETE — the category is taken off every vendor that has it.
export const deleteVendorCategory = async (req, res) => {
  const doc = await VendorCategory.findById(req.params.id);
  if (!doc) return sendError(res, "Category not found.", 404);
  const vendors = await vendorsWith(doc.name);
  if (vendors.length) {
    await Vendor.bulkWrite(vendors.map((v) => {
      const cats = catsOf(v).filter((c) => norm(c) !== doc.name);
      return { updateOne: { filter: { _id: v._id }, update: { $set: { vendorCategories: cats, vendorCategory: cats[0] || "" } } } };
    }));
  }
  await doc.deleteOne();
  return sendSuccess(res, { removedFrom: vendors.length }, "Category deleted.");
};