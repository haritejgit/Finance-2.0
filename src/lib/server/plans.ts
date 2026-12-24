import { z } from "zod";
import type { InvestmentPlan } from "@/lib/domain/analytics";

export const PLAN_INVALID_MSG =
  "Review the plan fields. Amounts must be valid and the annual return must be between −99% and 100%.";

export const investmentPlanSchema = z.object({
  name: z.string().trim().min(1, PLAN_INVALID_MSG).max(120, PLAN_INVALID_MSG),
  currentBalance: z.number().finite().min(0, PLAN_INVALID_MSG).max(1e12, PLAN_INVALID_MSG),
  monthlyContribution: z.number().finite().min(0, PLAN_INVALID_MSG).max(1e12, PLAN_INVALID_MSG),
  annualReturnPercent: z.number().finite().min(-99, PLAN_INVALID_MSG).max(100, PLAN_INVALID_MSG),
  withdrawalStart: z.number().finite().gt(0, PLAN_INVALID_MSG),
  monthlyWithdrawal: z.number().finite().gt(0, PLAN_INVALID_MSG).max(1e12, PLAN_INVALID_MSG),
  endDate: z.number().finite().nullable().optional().default(null),
  minimumBalance: z.number().finite().min(0, PLAN_INVALID_MSG).max(1e12, PLAN_INVALID_MSG),
  notes: z.string().max(1000, PLAN_INVALID_MSG).optional().default(""),
  status: z.enum(["active", "paused"]).optional().default("active"),
});

export function mapPlanRow(row: Record<string, unknown>): InvestmentPlan {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    name: String(row.name),
    currentBalance: Number(row.current_balance),
    monthlyContribution: Number(row.monthly_contribution),
    annualReturnPercent: Number(row.annual_return_percent),
    withdrawalStart: Number(row.withdrawal_start),
    monthlyWithdrawal: Number(row.monthly_withdrawal),
    endDate: row.end_date !== null && row.end_date !== undefined ? Number(row.end_date) : null,
    minimumBalance: Number(row.minimum_balance),
    notes: String(row.notes ?? ""),
    status: row.status === "paused" ? "paused" : "active",
    updatedAt: Number(row.updated_at),
  };
}
