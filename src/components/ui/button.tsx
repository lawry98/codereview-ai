import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { RunningDot } from "@/components/ui/running-dot"
import { cn } from "@/lib/utils"

/**
 * - `primary`: the one filled action of a view. `outline`: other actions. `quiet`: actions in a bar or a row.
 * - `link`: reads as text and takes the size and weight of the text around it. One that stands by itself gets
 *   `size="sm"`, for its touch area; one inside a sentence does not, or it would cover the lines around it.
 * - `icon`: a square, icon only; give it an `aria-label`.
 *
 * Sizes are 32px and 28px (`sm`), full 44px on phones; small ones take touches on 44px on any touch screen. `field`
 * is as tall as an `Input`, for the button beside one.
 */
const buttonVariants = cva(
  [
    "relative inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-transparent font-medium whitespace-nowrap",
    "transition-colors duration-(--dur-1) ease-out select-none",
    "disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-progress",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      variant: {
        primary:
          "border-primary bg-primary text-primary-foreground not-disabled:hover:border-primary-hover not-disabled:hover:bg-primary-hover not-disabled:active:border-primary-active not-disabled:active:bg-primary-active",
        outline:
          "border-border-strong text-foreground not-disabled:hover:bg-surface-hover not-disabled:active:bg-surface-selected",
        quiet: "text-foreground not-disabled:hover:bg-surface-hover not-disabled:active:bg-surface-selected",
        link: "text-foreground underline decoration-border-strong underline-offset-3 not-disabled:hover:decoration-current not-disabled:active:text-foreground-soft",
        // Pressed is a fill and an edge: another shade of the icon alone does not show.
        icon: "text-muted-foreground not-disabled:hover:bg-surface-hover not-disabled:hover:text-foreground not-disabled:active:bg-surface-selected aria-pressed:border-border-strong aria-pressed:bg-surface-hover aria-pressed:text-foreground",
      },
      size: {
        default: "h-(--control-h) px-3 text-sm",
        sm: "touch-target h-(--control-h-sm) px-3 text-sm",
        field: "h-9 px-4 text-sm max-md:h-11 pointer-coarse:h-11",
      },
    },
    compoundVariants: [
      { variant: "primary", size: "default", class: "px-4" },
      { variant: "quiet", class: "px-2" },
      {
        variant: "link",
        class:
          "h-auto gap-1 rounded-sm border-0 px-0 text-[length:inherit] leading-[inherit] font-[number:inherit] [&_svg:not([class*='size-'])]:size-3.5",
      },
      { variant: "icon", size: "default", class: "size-(--control-h) px-0" },
      { variant: "icon", size: "sm", class: "size-7 px-0" },
    ],
    defaultVariants: {
      variant: "primary",
      size: "default",
    },
  }
)

type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    /** Renders the only child (a link, say) with the button's styles instead of a `<button>`. */
    asChild?: boolean
    /**
     * The action is under way: clicks and form submits through this button do nothing, but it keeps its focus. Change
     * the label too ("Starting"), because the dot is decorative.
     */
    loading?: boolean
  }

function Button({
  className,
  variant = "primary",
  size = "default",
  asChild = false,
  loading = false,
  onClick,
  children,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
      {...(loading ? { "aria-busy": true, "aria-disabled": true } : null)}
      onClick={loading ? (event: React.MouseEvent) => event.preventDefault() : onClick}
    >
      {loading && !asChild ? (
        <>
          <RunningDot className="bg-current" />
          {children}
        </>
      ) : (
        children
      )}
    </Comp>
  )
}

export { Button, buttonVariants, type ButtonProps }
