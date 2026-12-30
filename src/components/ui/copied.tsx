"use client"

import { type ReactNode, useEffect, useState } from "react"
import { createPortal } from "react-dom"

/**
 * The label of a copy button: "Copied" for a moment, in the room of the label it replaces, so nothing beside the button
 * moves. `copied` is that of `useCopy`.
 */
function CopyLabel({ copied, children }: { copied: boolean; children: ReactNode }) {
  return (
    <span className="grid *:[grid-area:1/1]">
      <span className={copied ? "invisible" : undefined}>{children}</span>
      {copied && <span>Copied</span>}
    </span>
  )
}

/** The layout holds one live region for all of these: one beside each of them would be a crowd of empty ones. */
const COPY_STATUS_ID = "copy-status"

function CopyStatusRegion() {
  return <div id={COPY_STATUS_ID} role="status" className="sr-only" />
}

/** Says it to a screen reader, whose focus is on a button that only changed its label or its icon. */
function CopiedStatus({ copied, children }: { copied: boolean; children: ReactNode }) {
  const region = copied ? document.getElementById(COPY_STATUS_ID) : null
  return region && createPortal(children, region)
}

/**
 * Says it once, when it comes onto the page: what is there in place of what was loading. A live region that arrives together
 * with its words stays silent in many screen readers, so this uses the one of the layout.
 */
function Announce({ children }: { children: ReactNode }) {
  const [there, setThere] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setThere(true), 100)
    return () => clearTimeout(timer)
  }, [])
  return <CopiedStatus copied={there}>{children}</CopiedStatus>
}

export { Announce, CopiedStatus, CopyLabel, CopyStatusRegion }
