import * as React from "react"

import { cn } from "@/lib/utils"

const Progress = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & {
    value?: number
    max?: number
  }
>(({ className, value = 0, max = 100, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("relative w-full overflow-hidden rounded-full bg-secondary", className)}
    role="progressbar"
    aria-valuemin={0}
    aria-valuemax={max}
    aria-valuenow={value}
    {...props}
  >
    <div
      className="flex h-full w-full items-center justify-center bg-primary text-xs font-medium text-primary-foreground transition-all"
      style={{ width: `${Math.round((value / max) * 100)}%` }}
    />
  </div>
))
Progress.displayName = "Progress"

export { Progress }