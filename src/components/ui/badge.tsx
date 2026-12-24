import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        neutral: "bg-muted text-muted-foreground",
        secondary: "bg-secondary text-secondary-foreground",
        outline: "border border-border text-foreground",
        destructive:
          "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300",
        cash: "bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300",
        phonepe:
          "bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
        due: "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300",
        positive:
          "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
        warning:
          "bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
      },
    },
    defaultVariants: {
      variant: "neutral",
    },
  }
);

export type BadgeTone =
  | "neutral"
  | "cash"
  | "phonepe"
  | "due"
  | "positive"
  | "warning";

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {
  tone?: BadgeTone;
}

function Badge({ className, variant, tone, ...props }: BadgeProps) {
  return (
    <span
      className={cn(badgeVariants({ variant: variant ?? tone ?? "neutral" }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
