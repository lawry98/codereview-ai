"use client"

import * as React from "react"
import { Tooltip as TooltipPrimitive } from "radix-ui"

import { popoverMotion } from "@/components/ui/popover-motion"
import { cn } from "@/lib/utils"

/**
 * A short hint on hover and keyboard focus. Touch screens never show it, so nothing a visitor needs may live only
 * here. An icon button still needs its own `aria-label`.
 */
function Tooltip({ delayDuration = 400, ...props }: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return (
    <TooltipPrimitive.Provider delayDuration={delayDuration} skipDelayDuration={200}>
      <TooltipPrimitive.Root data-slot="tooltip" {...props} />
    </TooltipPrimitive.Provider>
  )
}

function TooltipTrigger(props: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  sideOffset = 6,
  collisionPadding = 8,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "z-(--z-popover) max-w-80 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-popover [overflow-wrap:anywhere]",
          popoverMotion,
          "data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0",
          className
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent }
