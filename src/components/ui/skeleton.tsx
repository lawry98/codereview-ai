import { cn } from "@/lib/utils"

/** The place of something that is loading. It stands still: no shimmer. Say "Loading ..." in `sr-only` text beside it. */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return <div aria-hidden data-slot="skeleton" className={cn("rounded-md bg-muted", className)} {...props} />
}

export { Skeleton }
