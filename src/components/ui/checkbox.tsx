import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * The browser's own checkbox, which takes the theme's colour (`accent-color`). It is for choosing things and for filters;
 * a setting that applies at once is a `Switch`. Put it in its `<label>`, or use `CheckboxField`.
 */
function Checkbox({ className, ...props }: Omit<React.ComponentProps<"input">, "type">) {
  return (
    <input
      type="checkbox"
      data-slot="checkbox"
      className={cn("size-4 shrink-0 not-disabled:cursor-pointer disabled:cursor-not-allowed", className)}
      {...props}
    />
  )
}

/** A checkbox with its text; both can be pressed, and on touch the row is 44px high. `className` is for the row. */
function CheckboxField({ className, children, ...props }: React.ComponentProps<typeof Checkbox>) {
  return (
    <label
      className={cn(
        "flex w-fit items-center gap-2 text-sm max-md:min-h-11 pointer-coarse:min-h-11",
        "has-disabled:cursor-not-allowed has-disabled:opacity-50 not-has-disabled:cursor-pointer",
        className
      )}
    >
      <Checkbox {...props} />
      {children}
    </label>
  )
}

export { Checkbox, CheckboxField }
