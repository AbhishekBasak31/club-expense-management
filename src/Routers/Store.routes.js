import express from "express";
import { getStockList, upsertStockEntry, getStockSummary, getConsumptionList, allocateStock, allocationAction, getCapexStockList } from "../Controller/Stock.controller.js";
import { getRegister, saveDay, closeDay, reopenDay, getReport } from "../Controller/MainStoreDay.controller.js";
import { getRegister as getStaffRegister, closeDay as closeStaffDay, reopenDay as reopenStaffDay, getReport as getStaffReport } from "../Controller/StaffFoodDay.Controller.js";
import { authenticate } from "../../src/Middleware/auth.middleware.js";
import { asyncHandler } from "../../src/Utils/Asynchandeler.js";

const router = express.Router();
router.use(authenticate);

router.get ("/main-store/register", asyncHandler(getRegister));  // ?date=YYYY-MM-DD — the day's register (open draft, or the frozen closed day)
router.put ("/main-store/day",      asyncHandler(saveDay));      // { date, counts:[{productId, qty}], remark? }
router.post("/main-store/close",    asyncHandler(closeDay));     // { date }
router.post("/main-store/reopen",   asyncHandler(reopenDay));    // { date, reason } — the latest closed day only
router.get ("/main-store/report",   asyncHandler(getReport));    // ?from&to — consumption over the closed days
router.get ("/staff-food/register", asyncHandler(getStaffRegister));  // ?date=YYYY-MM-DD — the day's Staff Food issues
router.post("/staff-food/close",    asyncHandler(closeStaffDay));     // { date, remark? } — closes the date (and any open days before it)
router.post("/staff-food/reopen",   asyncHandler(reopenStaffDay));    // { date, reason } — the latest closed day only
router.get ("/staff-food/report",   asyncHandler(getStaffReport));    // ?from&to — staff meal consumption over the closed days
router.get ("/summary",     asyncHandler(getStockSummary));    // before "/" so it isn't shadowed
router.get ("/consumption", asyncHandler(getConsumptionList)); // before "/" so it isn't shadowed
router.post("/allocate",    asyncHandler(allocateStock));      // before "/" so it isn't shadowed
router.post("/allocation",  asyncHandler(allocationAction));   // before "/" — one allocate / un-allocate action for the Main Store or Staff Food
router.get ("/capex-list",  asyncHandler(getCapexStockList));  // before "/" so it isn't shadowed — same StockEntry save endpoint (POST "/") is reused for CAPEX items too, only the listing GET is separate
router.get ("/",  asyncHandler(getStockList));
router.post("/",  asyncHandler(upsertStockEntry));

export default router;