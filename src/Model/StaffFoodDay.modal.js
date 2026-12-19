import mongoose from "mongoose";

// One document per Staff Food day. CLOSING freezes what was issued to Staff Food that day (the Stock List allocations
// with destination "staff-food"), with the rate used, so a closed day never changes when a price is edited later.
// REOPENING (the latest closed day only) removes the frozen lines. Open days have no document until they are closed.
const StaffFoodDaySchema = new mongoose.Schema(
  {
    date   : { type: Date, required: true },                                   // the business date, UTC midnight
    status : { type: String, enum: ["open", "closed"], default: "closed" },
    lines  : { type: [{
      _id              : false,
      productId        : { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
      name             : { type: String, default: "" },
      uom              : { type: String, default: "" },
      mainCategoryName : { type: String, default: "" },
      qty              : { type: Number, default: 0 },
      rate             : { type: Number, default: 0 },
      amount           : { type: Number, default: 0 },
      remark           : { type: String, default: "" },
    }], default: [] },
    remark       : { type: String, default: "" },
    closedAt     : { type: Date, default: null },
    closedBy     : { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    reopenedAt   : { type: Date, default: null },
    reopenedBy   : { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    reopenReason : { type: String, default: "" },
  },
  { timestamps: true }
);
StaffFoodDaySchema.index({ date: 1 }, { name: "uniq_staff_food_day", unique: true });
StaffFoodDaySchema.index({ status: 1, date: 1 });

export const StaffFoodDay = mongoose.models.StaffFoodDay || mongoose.model("StaffFoodDay", StaffFoodDaySchema);