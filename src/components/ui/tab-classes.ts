import { cn } from "@/lib/utils"

/**
 * The look of one tab, for toggle buttons (`aria-pressed`) that switch views without being tabs too. The selected one
 * is semibold; give the element `data-label` with its text and the bold width is reserved, so nothing moves.
 */
export const tabClasses = cn(
  "touch-target relative inline-flex h-full min-h-8 flex-col items-center justify-center border-y-2 border-transparent px-2 text-sm whitespace-nowrap text-muted-foreground",
  "transition-colors duration-(--dur-1) ease-out outline-offset-[-2px] hover:text-foreground active:text-foreground",
  "disabled:cursor-not-allowed disabled:opacity-50",
  "before:invisible before:h-0 before:overflow-hidden before:font-semibold before:content-[attr(data-label)]",
  "data-[state=active]:border-b-foreground data-[state=active]:font-semibold data-[state=active]:text-foreground",
  "aria-pressed:border-b-foreground aria-pressed:font-semibold aria-pressed:text-foreground",
  // Forced colours draw transparent borders too.
  "forced-colors:border-[Canvas]"
)
