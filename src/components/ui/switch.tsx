"use client"

import * as React from "react"
import { Switch as SwitchPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

/** An on/off setting that applies at once. Space and Enter toggle it; name it with a `<label htmlFor>`. */
function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "touch-target relative inline-flex h-5 w-[2.125rem] shrink-0 items-center rounded-full border border-border-strong bg-surface-code p-0.5",
        "transition-colors duration-(--dur-1) ease-out disabled:cursor-not-allowed disabled:opacity-50",
        "not-disabled:hover:border-foreground not-disabled:active:bg-surface-selected",
        "data-[state=checked]:border-primary data-[state=checked]:bg-primary",
        "data-[state=checked]:not-disabled:hover:border-primary-hover data-[state=checked]:not-disabled:hover:bg-primary-hover",
        "data-[state=checked]:not-disabled:active:bg-primary-active",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none block size-3.5 rounded-full bg-muted-foreground transition-transform duration-(--dur-1) ease-out",
          "data-[state=checked]:translate-x-3.5 data-[state=checked]:bg-primary-foreground",
          "forced-colors:bg-[ButtonText] forced-colors:data-[state=checked]:bg-[Highlight]"
        )}
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
