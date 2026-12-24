import * as React from "react";
import { cn } from "@/lib/utils";

export const inputClass =
  "min-h-[44px] w-full min-w-0 rounded-xl border border-input bg-background px-3.5 py-2.5 text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 disabled:cursor-not-allowed disabled:opacity-50";

const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, type, ...props }, ref) => {
  return (
    <input
      type={type}
      className={cn(inputClass, className)}
      ref={ref}
      {...props}
    />
  );
});
Input.displayName = "Input";

export { Input };
