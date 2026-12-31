"use client"

import { CircleCheckIcon, InfoIcon, OctagonXIcon, TriangleAlertIcon } from "lucide-react"
import { useTheme } from "next-themes"
import { useEffect, useRef } from "react"
import { Toaster as Sonner, type ToasterProps } from "sonner"

import { RunningDot } from "@/components/ui/running-dot"

/**
 * Toasts, in the theme the visitor chose. They confirm things done elsewhere on screen; errors stay inline.
 *
 * They hold nothing to press and close by themselves, so they are no tab stops: Tab from the last control of the page
 * would go to one and back for as long as it is there. Sonner speaks them through its live region all the same.
 */
const Toaster = ({ style, ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = root.current
    if (element === null) return
    // Sonner has no option for it, and never writes the attribute again.
    const observer = new MutationObserver(() => {
      for (const toast of element.querySelectorAll('[data-sonner-toast][tabindex="0"]')) toast.setAttribute("tabindex", "-1")
    })
    observer.observe(element, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={root} className="contents">
      <Sonner
        theme={theme as ToasterProps["theme"]}
        className="toaster group"
        // At the bottom, because the actions are at the top: a toast at the start of a review must not cover Stop. On small
        // screens it stands above the bar that walks the findings.
        offset={{ bottom: "var(--toast-bottom)", right: 16 }}
        mobileOffset={{ bottom: "var(--toast-bottom)", left: 8, right: 8 }}
        icons={{
          success: <CircleCheckIcon className="size-4" />,
          info: <InfoIcon className="size-4" />,
          warning: <TriangleAlertIcon className="size-4" />,
          error: <OctagonXIcon className="size-4" />,
          loading: <RunningDot />,
        }}
        style={
          {
            "--normal-bg": "var(--popover)",
            "--normal-text": "var(--popover-foreground)",
            "--normal-border": "var(--border)",
            "--border-radius": "var(--radius)",
            fontFamily: "inherit",
            zIndex: "var(--z-toast)",
            ...style,
          } as React.CSSProperties
        }
        {...props}
      />
    </div>
  )
}

export { Toaster }
