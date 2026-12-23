import mongoose from "mongoose";

// Master list of vendor categories. Vendors keep storing the category NAME
// (vendorCategory / vendorCategories) so nothing existing breaks; this
// collection is the source of the picker/filter options and the place where
// a category is added, renamed or removed.
const VendorCategorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, lowercase: true, unique: true },
  },
  { timestamps: true }
);

export const VendorCategory = mongoose.model("VendorCategory", VendorCategorySchema);
export default VendorCategory;