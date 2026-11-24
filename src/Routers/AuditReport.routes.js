import express from "express";
import { getExpensesReport, getBarReport, getStaffMeal, getVendorSummary, getStoreClosing } from "../Controller/AuditReport.controller.js";
import { authenticate } from "../../src/Middleware/auth.middleware.js";
import { asyncHandler } from "../../src/Utils/Asynchandeler.js";

const router = express.Router();
router.use(authenticate);

// every report: ?view=month|year&from=YYYY-MM-DD&to=YYYY-MM-DD
router.get("/expenses",      asyncHandler(getExpensesReport)); // [&gst=incl|excl][&exclude=COGS,CAPEX]
router.get("/bar",           asyncHandler(getBarReport));
router.get("/staff-meal",    asyncHandler(getStaffMeal));
router.get("/vendors",       asyncHandler(getVendorSummary));
router.get("/store-closing", asyncHandler(getStoreClosing));

export default router;