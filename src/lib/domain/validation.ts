import { z } from "zod";
import { digitsOnly } from "./money.ts";
import { WEEKDAYS } from "./types.ts";

export const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;
export const AADHAAR_REGEX = /^\d{12}$/;

export function validateIndianPhone(raw: string): { ok: true; digits: string } | { ok: false; error: string } {
  const digits = digitsOnly(raw);
  if (!digits) {
    return { ok: false, error: "Phone number is required." };
  }
  if (!INDIAN_MOBILE_REGEX.test(digits)) {
    return { ok: false, error: "Enter a valid 10-digit Indian mobile number." };
  }
  return { ok: true, digits };
}

export function validateOptionalAadhaar(raw: string): { ok: true; digits: string } | { ok: false; error: string } {
  const digits = digitsOnly(raw);
  if (!digits) return { ok: true, digits: "" };
  if (!AADHAAR_REGEX.test(digits)) {
    return { ok: false, error: "Aadhaar must be exactly 12 digits." };
  }
  return { ok: true, digits };
}

export function positiveAmountSchema(label: string) {
  return z
    .number({ invalid_type_error: `${label} must be a positive number.` })
    .finite(`${label} must be a positive number.`)
    .gt(0, `${label} must be a positive number.`);
}

export const shiftSchema = z.enum(["Morning", "Evening"]);
export const modeSchema = z.enum(["CASH", "PHONE"]);
export const weekdaySchema = z.enum(WEEKDAYS);

export const villageCreateSchema = z.object({
  name: z.string().trim().min(1, "Village name is required.").max(120),
  dayOfWeek: z.string().trim().min(1).max(20),
  shift: shiftSchema,
});

export const villageUpdateSchema = z.object({
  name: z.string().trim().min(1, "Village name is required.").max(120).optional(),
  dayOfWeek: z.string().trim().min(1).max(20).optional(),
  shift: shiftSchema.optional(),
});

export const customRecommendedAmountSchema = z
  .number()
  .int("Must be a whole number of rupees.")
  .positive("Must be a positive whole number.")
  .max(50_000_000, "Must be at most 50,000,000.");

export const phoneFieldSchema = z.string().transform((val, ctx) => {
  const res = validateIndianPhone(val);
  if (!res.ok) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: res.error });
    return z.NEVER;
  }
  return res.digits;
});

export const optionalAadhaarSchema = z
  .string()
  .optional()
  .default("")
  .transform((val, ctx) => {
    const res = validateOptionalAadhaar(val);
    if (!res.ok) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: res.error });
      return z.NEVER;
    }
    return res.digits;
  });

export const customerWithLoanCreateSchema = z.object({
  villageId: z.string().trim().min(1).max(80),
  numericalId: z.number().int().positive().nullable().optional(),
  name: z.string().trim().min(1, "Customer name is required.").max(160),
  phone: phoneFieldSchema,
  altPhone: z.string().trim().max(24).optional().default(""),
  aadhaar: optionalAadhaarSchema,
  locationDesc: z.string().trim().max(300).optional().default(""),
  latitude: z.number().finite().min(-90).max(90).nullable().optional().default(null),
  longitude: z.number().finite().min(-180).max(180).nullable().optional().default(null),
  idDocSubmitted: z.boolean().optional().default(false),
  photoSubmitted: z.boolean().optional().default(false),
  chequeRequired: z.boolean().optional().default(false),
  chequeSubmitted: z.boolean().optional().default(false),
  coBorrowerName: z.string().trim().max(160).optional().default(""),
  coBorrowerId: z.number().finite().min(0).nullable().optional().default(null),
  principal: positiveAmountSchema("Loan amount"),
  startDate: z.number().finite().min(0),
  disbursementMode: modeSchema.optional().default("CASH"),
  processingFeeCharged: z.boolean().optional().default(true),
  processingFeeAmount: z.number().finite().min(0).nullable().optional().default(null),
}).refine(
  (data) => (data.latitude === null) === (data.longitude === null),
  { message: "Provide both latitude and longitude, or omit both." }
);

export const customerUpdateSchema = z.object({
  numericalId: z.number().int().positive("Book number must be a positive integer.").optional(),
  name: z.string().trim().min(1, "Customer name is required.").max(160).optional(),
  phone: phoneFieldSchema.optional(),
  altPhone: z.string().trim().max(24).optional(),
  aadhaar: optionalAadhaarSchema.optional(),
  locationDesc: z.string().trim().max(300).optional(),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  idDocSubmitted: z.boolean().optional(),
  photoSubmitted: z.boolean().optional(),
  chequeRequired: z.boolean().optional(),
  chequeSubmitted: z.boolean().optional(),
  coBorrowerName: z.string().trim().max(160).optional(),
  coBorrowerId: z.number().finite().min(0).nullable().optional(),
  active: z.boolean().optional(),
  customRecommendedAmount: customRecommendedAmountSchema.nullable().optional(),
  // Optional active loan edits
  loanId: z.string().trim().max(80).optional(),
  principal: positiveAmountSchema("Loan amount").optional(),
  startDate: z.number().finite().min(0).optional(),
  disbursementMode: modeSchema.optional(),
});

export const paymentCreateSchema = z.object({
  loanId: z.string().trim().min(1).max(80),
  customerId: z.string().trim().min(1).max(80),
  amount: positiveAmountSchema("Payment amount"),
  date: z.number().finite().min(0),
  mode: modeSchema,
  notes: z.string().max(500).optional().default(""),
});

export const paymentUpdateSchema = z.object({
  amount: positiveAmountSchema("Payment amount"),
  date: z.number().finite().min(0),
  mode: modeSchema,
  notes: z.string().max(500).optional().default(""),
});

export const dueCreateSchema = z.object({
  loanId: z.string().trim().min(1).max(80),
  customerId: z.string().trim().min(1).max(80),
  date: z.number().finite().min(0),
  notes: z.string().max(500).optional().default(""),
});

export const renewLoanSchema = z.object({
  customerId: z.string().trim().min(1).max(80),
  loanId: z.string().trim().min(1).max(80),
  expectedRevision: z.number().int().min(0),
  newPrincipal: positiveAmountSchema("Renewal amount"),
  date: z.number().finite().min(0),
  mode: modeSchema,
  processingFeeCharged: z.boolean().optional().default(true),
  processingFeeAmount: z.number().finite().min(0).nullable().optional().default(null),
  chequeSubmitted: z.boolean().optional(),
});

export const expenseSchema = z.object({
  amount: positiveAmountSchema("Expense amount"),
  date: z.number().finite().min(0),
  description: z.string().trim().min(1, "Description is required.").max(500),
  mode: modeSchema.optional().default("CASH"),
});

export const investmentSchema = z.object({
  amount: positiveAmountSchema("Investment amount"),
  date: z.number().finite().min(0),
  investorName: z.string().trim().max(160).optional().default(""),
  mode: modeSchema.optional().default("CASH"),
});

export const walletSettingsSchema = z.object({
  cashOpeningBalance: z.number().finite().min(0),
  phonepeOpeningBalance: z.number().finite().min(0),
  walletOpeningDate: z.number().finite().min(0).nullable(),
});

export const blockedIdentitySchema = z.object({
  aadhaar: z.string().transform((val, ctx) => {
    const digits = digitsOnly(val);
    if (!AADHAAR_REGEX.test(digits)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Aadhaar must be exactly 12 digits." });
      return z.NEVER;
    }
    return digits;
  }),
  reason: z.string().trim().max(500).optional().default(""),
});
