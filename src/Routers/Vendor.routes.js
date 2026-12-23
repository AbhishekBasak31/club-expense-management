import express from "express";
import {
  createVendor, getVendors, getVendorById, updateVendor, deleteVendor,
} from "../Controller/Vendor.controller.js";
import {
  getVendorCategories, createVendorCategory, renameVendorCategory, deleteVendorCategory,
} from "../Controller/VendorCategory.controller.js";
import { authenticate } from "../../src/Middleware/auth.middleware.js";
import { asyncHandler } from "../../src/Utils/Asynchandeler.js";

const router = express.Router();
router.use(authenticate); // all vendor routes require login

// Category master — must stay ABOVE "/:id" or "categories" would be read as a vendor id.
router.get   ("/categories",     asyncHandler(getVendorCategories));
router.post  ("/categories",     asyncHandler(createVendorCategory));
router.put   ("/categories/:id", asyncHandler(renameVendorCategory));
router.delete("/categories/:id", asyncHandler(deleteVendorCategory));

router.post  ("/",    asyncHandler(createVendor));
router.get   ("/",    asyncHandler(getVendors));
router.get   ("/:id", asyncHandler(getVendorById));
router.put   ("/:id", asyncHandler(updateVendor));
router.delete("/:id", asyncHandler(deleteVendor));

export default router;