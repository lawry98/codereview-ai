import { cn } from "@/lib/utils"

/** The one looping motion in the app: something is running. Decorative, so text beside it must say what. */
function RunningDot({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      aria-hidden
      data-slot="running-dot"
      className={cn("inline-block size-2 shrink-0 animate-running rounded-full bg-primary forced-colors:bg-[CanvasText]", className)}
      {...props}
    />
  )
}

export { RunningDot }
