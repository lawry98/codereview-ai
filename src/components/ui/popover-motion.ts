import { cn } from "@/lib/utils"

/** Opacity and 4px of travel from the trigger, 160ms in and 100ms out. Shared by menus, selects and tooltips. */
export const popoverMotion = cn(
  "duration-(--dur-2) ease-out data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-(--dur-out)",
  "data-[state=open]:animate-in data-[state=open]:fade-in-0",
  "data-[side=bottom]:slide-in-from-top-1 data-[side=left]:slide-in-from-right-1 data-[side=right]:slide-in-from-left-1 data-[side=top]:slide-in-from-bottom-1"
)
