"use client"

import * as React from "react"
import { Tabs as TabsPrimitive } from "radix-ui"

import { tabClasses } from "@/components/ui/tab-classes"
import { cn } from "@/lib/utils"

/**
 * Tabs with an underline, as tall as the bar they sit in. Arrow keys, Home and End move between them (Radix). A panel
 * is only in the page while it is selected; pass `forceMount` to `TabsContent` to keep it.
 */
function Tabs({ value, defaultValue, onValueChange, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  const [own, setOwn] = React.useState(defaultValue)
  const select = (next: string) => {
    setOwn(next)
    onValueChange?.(next)
  }
  return (
    <SelectTab value={select}>
      <TabsPrimitive.Root data-slot="tabs" value={value ?? own} onValueChange={select} {...props} />
    </SelectTab>
  )
}

const SelectTab = React.createContext<(value: string) => void>(() => {})

function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List data-slot="tabs-list" className={cn("flex h-full items-stretch gap-2", className)} {...props} />
}

/** Radix changes the tab when the mouse goes down. Here a click does it, so a press can be called off by moving away. */
function TabsTrigger({ className, children, onClick, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const select = React.useContext(SelectTab)
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      data-label={typeof children === "string" ? children : undefined}
      className={cn(tabClasses, className)}
      {...props}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        // The focus selects the tab, as it does for the arrow keys. A tab that has it already can be another one's.
        if (document.activeElement === event.currentTarget) select(props.value)
        else event.currentTarget.focus()
        onClick?.(event)
      }}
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
