"use client"

import * as React from "react"
import { Tabs as TabsPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

/**
 * Tabs with an underline, as tall as the bar they sit in. Arrow keys, Home and End move between them (Radix). A panel
 * is only in the page while it is selected; pass `forceMount` to `TabsContent` to keep it.
 */
function Tabs(props: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root data-slot="tabs" {...props} />
}

function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List data-slot="tabs-list" className={cn("flex h-full items-stretch gap-2", className)} {...props} />
}

/**
 * The look of one tab, for toggle buttons (`aria-pressed`) that switch views without being tabs too. The selected one
 * is semibold; give the element `data-label` with its text and the bold width is reserved, so nothing moves.
 */
const tabClasses = cn(
  "touch-target relative inline-flex h-full min-h-8 flex-col items-center justify-center border-y-2 border-transparent px-2 text-sm whitespace-nowrap text-muted-foreground",
  "transition-colors duration-(--dur-1) ease-out outline-offset-[-2px] hover:text-foreground active:text-foreground",
  "disabled:cursor-not-allowed disabled:opacity-50",
  "before:invisible before:h-0 before:overflow-hidden before:font-semibold before:content-[attr(data-label)]",
  "data-[state=active]:border-b-foreground data-[state=active]:font-semibold data-[state=active]:text-foreground",
  "aria-pressed:border-b-foreground aria-pressed:font-semibold aria-pressed:text-foreground",
  // Forced colours draw transparent borders too.
  "forced-colors:border-[Canvas]"
)

function TabsTrigger({ className, children, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      data-label={typeof children === "string" ? children : undefined}
      className={cn(tabClasses, className)}
      {...props}
    >
      {children}
    </TabsPrimitive.Trigger>
  )
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("min-w-0 outline-offset-[-2px] data-[state=inactive]:hidden", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabClasses }
