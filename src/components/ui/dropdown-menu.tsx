"use client"

import * as React from "react"
import { Check } from "lucide-react"
import { DropdownMenu as MenuPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

/**
 * Menus: actions, checkbox filters and radio choices. Radix gives them their keyboard behaviour (arrows, Home, End,
 * typing a letter, Esc) and returns focus to the trigger.
 */
function DropdownMenu(props: React.ComponentProps<typeof MenuPrimitive.Root>) {
  return <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />
}

function DropdownMenuTrigger(props: React.ComponentProps<typeof MenuPrimitive.Trigger>) {
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />
}

function DropdownMenuContent({
  className,
  sideOffset = 4,
  align = "start",
  collisionPadding = 8,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.Content>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        align={align}
        collisionPadding={collisionPadding}
        className={cn(
          "z-(--z-popover) max-h-(--radix-dropdown-menu-content-available-height) max-w-[min(24rem,calc(100vw-1rem))] min-w-40",
          "scrollbar-thin overflow-x-hidden overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-popover",
          popoverMotion,
          className
        )}
        {...props}
      />
    </MenuPrimitive.Portal>
  )
}

/** Opacity and 4px of travel from the trigger, 160ms in and 100ms out. Shared by menus, selects and tooltips. */
const popoverMotion = cn(
  "duration-(--dur-2) ease-out data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-(--dur-out)",
  "data-[state=open]:animate-in data-[state=open]:fade-in-0",
  "data-[side=bottom]:slide-in-from-top-1 data-[side=left]:slide-in-from-right-1 data-[side=right]:slide-in-from-left-1 data-[side=top]:slide-in-from-bottom-1"
)

const itemClasses = cn(
  "relative flex min-h-8 cursor-default items-center gap-2 rounded-sm px-2 py-1 text-sm outline-offset-[-2px] select-none",
  "max-md:min-h-11 pointer-coarse:min-h-11",
  "data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground active:bg-surface-selected",
  "data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
  "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0"
)

function DropdownMenuItem({ className, ...props }: React.ComponentProps<typeof MenuPrimitive.Item>) {
  return <MenuPrimitive.Item data-slot="dropdown-menu-item" className={cn(itemClasses, className)} {...props} />
}

/** Shows the tick, in a fixed column so labels line up whether or not they are ticked. */
function ItemMark() {
  return (
    <span className="flex size-4 shrink-0 items-center justify-center">
      <MenuPrimitive.ItemIndicator>
        <Check aria-hidden />
      </MenuPrimitive.ItemIndicator>
    </span>
  )
}

/** Right-aligned secondary text of an item: a count. Part of the item's accessible name. */
function ItemMeta({ children }: { children: React.ReactNode }) {
  return <span className="ml-auto pl-4 text-muted-foreground">{children}</span>
}

/** One choice of several. The menu stays open, so more than one can be changed at a time. */
function DropdownMenuCheckboxItem({
  className,
  children,
  meta,
  onSelect,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.CheckboxItem> & {
  /** Secondary text at the right edge, e.g. how many findings the choice matches. */
  meta?: React.ReactNode
}) {
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(itemClasses, className)}
      onSelect={(event) => {
        event.preventDefault()
        onSelect?.(event)
      }}
      {...props}
    >
      <ItemMark />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
      {meta !== undefined && (
        <>
          {/* The space keeps the two apart in the accessible name; a flex row does not show it. */}{" "}
          <ItemMeta>{meta}</ItemMeta>
        </>
      )}
    </MenuPrimitive.CheckboxItem>
  )
}

function DropdownMenuRadioGroup(props: React.ComponentProps<typeof MenuPrimitive.RadioGroup>) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.RadioItem>) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(itemClasses, className)}
      {...props}
    >
      <ItemMark />
      <span className="min-w-0">{children}</span>
    </MenuPrimitive.RadioItem>
  )
}

function DropdownMenuLabel({ className, ...props }: React.ComponentProps<typeof MenuPrimitive.Label>) {
  return (
    <MenuPrimitive.Label
      data-slot="dropdown-menu-label"
      className={cn("px-2 py-1.5 text-xs text-muted-foreground", className)}
      {...props}
    />
  )
}

function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof MenuPrimitive.Separator>) {
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  popoverMotion,
}
