import * as React from "react"
import { ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * A native `<details>`, so it opens from the keyboard, with find-in-page and without JavaScript. `summary` is the
 * button text, `meta` a short right-aligned note ("1 dropped, 1 merged"). Pass `open` to open it at first.
 */
function Disclosure({
  summary,
  meta,
  children,
  className,
  summaryClassName,
  contentClassName,
  ...props
}: Omit<React.ComponentProps<"details">, "children"> & {
  summary: React.ReactNode
  meta?: React.ReactNode
  children: React.ReactNode
  summaryClassName?: string
  contentClassName?: string
}) {
  return (
    <details data-slot="disclosure" className={className} {...props}>
      <summary
        className={cn(
          "flex min-h-[30px] list-none items-center gap-1 rounded-md px-1.5 text-sm text-muted-foreground select-none",
          "transition-colors duration-(--dur-1) ease-out hover:bg-surface-hover hover:text-foreground active:bg-surface-selected",
          "max-md:min-h-11 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden",
          summaryClassName
        )}
      >
        {/* Only this disclosure's own state turns the arrow, not that of one around it. */}
        <ChevronRight aria-hidden className="size-4 shrink-0 [details[open]>summary>&]:rotate-90" />
        <span className="min-w-0">{summary}</span>
        {meta !== undefined && (
          <>
            {/* The space keeps the two apart in the accessible name; a flex row does not show it. */}{" "}
            <span className="ml-auto pl-3 text-right">{meta}</span>
          </>
        )}
      </summary>
      <div className={cn("animate-disclose", contentClassName)}>{children}</div>
    </details>
  )
}

export { Disclosure }
