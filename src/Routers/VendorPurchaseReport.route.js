import express from "express";
import { getVendorPurchaseReport } from "../Controller/VendorPurchaseReport.controller.js";
import { getSupplierPurchaseSummary } from "../Controller/SupplierPurchaseSummery.controller.js";
import { authenticate } from "../../src/Middleware/auth.middleware.js";
import { asyncHandler } from "../../src/Utils/Asynchandeler.js";

const router = express.Router();
router.use(authenticate);

router.get("/summary", asyncHandler(getSupplierPurchaseSummary));   // ?from&to — Supplier Wise Purchase (Summary); before "/" so it is not shadowed
router.get("/", asyncHandler(getVendorPurchaseReport));   // ?vendorId&view=month|year&from&to

export default router;