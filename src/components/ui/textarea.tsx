import * as React from "react"

import { fieldClasses } from "@/components/ui/input"
import { cn } from "@/lib/utils"

/** Text of several lines, in the look of an `Input`. Name it and mark it invalid in the same way. */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(fieldClasses, "block h-auto min-h-20 resize-y py-2 max-md:h-auto pointer-coarse:h-auto", className)}
      {...props}
    />
  )
}

export { Textarea }
