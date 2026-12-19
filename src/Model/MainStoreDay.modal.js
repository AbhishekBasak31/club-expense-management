import mongoose from "mongoose";

// ─────────────────────────────────────────────────────────────────
// One document per Main Store day. While the day is OPEN it holds the DRAFT physical counts; CLOSING freezes the whole
// register into `lines` (opening, received, staff food, closing and the rate used), so a closed day's report never
// changes when a price or an allocation is edited later. REOPENING (the latest closed day only) throws the lines away.
// ─────────────────────────────────────────────────────────────────
const MainStoreDaySchema = new mongoose.Schema(
  {
    date   : { type: Date, required: true },                                   // the business date, UTC midnight
    status : { type: String, enum: ["open", "closed"], default: "open" },

    counts : { type: [{
      _id       : false,
      productId : { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
      qty       : { type: Number, required: true, min: 0 },                    // what was COUNTED at closing (0 is a real count)
    }], default: [] },

    lines : { type: [{
      _id              : false,
      productId        : { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
      name             : { type: String, default: "" },
      uom              : { type: String, default: "" },
      mainCategoryName : { type: String, default: "" },
      storeClass       : { type: String, default: "Non Food" },                // Food / Beverages / Non Food — the sheet of the closing report
      opening          : { type: Number, default: 0 },
      received         : { type: Number, default: 0 },                         // allocated to the Main Store since the last close
      staffFood        : { type: Number, default: 0 },                         // allocated to Staff Food since the last close (information)
      closing          : { type: Number, default: 0 },
      counted          : { type: Boolean, default: false },                    // false = not counted, carried forward as "no consumption"
      rate             : { type: Number, default: 0 },
    }], default: [] },

    remark       : { type: String, default: "" },
    closedAt     : { type: Date, default: null },
    closedBy     : { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    reopenedAt   : { type: Date, default: null },
    reopenedBy   : { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    reopenReason : { type: String, default: "" },
    updatedBy    : { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);
MainStoreDaySchema.index({ date: 1 }, { name: "uniq_main_store_day", unique: true });
MainStoreDaySchema.index({ status: 1, date: 1 });

export const MainStoreDay = mongoose.models.MainStoreDay || mongoose.model("MainStoreDay", MainStoreDaySchema);