"use client"

import * as React from "react"
import { Tabs as TabsPrimitive } from "radix-ui"

import { tabClasses } from "@/components/ui/tab-classes"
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

export { Tabs, TabsList, TabsTrigger, TabsContent }
