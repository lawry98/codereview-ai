import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * The look of every text field, for native controls that are not an `<input>` (a `<select>`, say). Fields sit on the
 * clear plane. The text is at least 16px on touch screens, or iOS zooms the page when the field gets focus.
 */
const fieldClasses = cn(
  "h-9 w-full min-w-0 rounded-md border border-input bg-surface-code px-2.5 text-base text-foreground",
  "max-md:h-11 max-md:text-md pointer-coarse:h-11 pointer-coarse:text-[length:1rem]",
  "transition-colors duration-(--dur-1) ease-out not-disabled:hover:border-foreground",
  "disabled:cursor-not-allowed disabled:opacity-50",
  // Two pixels, not only a colour, tell an invalid field from a valid one; its message says why.
  "aria-invalid:border-destructive aria-invalid:shadow-[inset_0_0_0_1px_var(--destructive)] aria-invalid:not-disabled:hover:border-destructive"
)

/** Give it a `<label>`, and set `aria-invalid` with an `aria-describedby` message when the value is refused. */
function Input({ className, type = "text", ...props }: React.ComponentProps<"input">) {
  return <input type={type} data-slot="input" className={cn(fieldClasses, className)} {...props} />
}

export { Input, fieldClasses }
