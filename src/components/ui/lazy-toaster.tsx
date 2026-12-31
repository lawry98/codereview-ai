"use client"

import { useEffect, useRef, useState, type ComponentType } from "react"
import type { ToasterProps } from "sonner"

import { registerToaster } from "@/lib/notify"

/** A live region has to be in the page for a moment before the words that go into it, or they are not spoken. */
const REGION_HEAD_START_MS = 100

/** The place for the `Toaster`, which comes with the first toast. Use `notify` to show one. */
export function LazyToaster(props: ToasterProps) {
  const [Toaster, setToaster] = useState<ComponentType<ToasterProps> | null>(null)
  const ready = useRef<(() => void) | null>(null)

  useEffect(() => {
    let mounted: Promise<void> | null = null
    const mount = async () => {
      const { Toaster: Loaded } = await import("@/components/ui/sonner")
      await new Promise<void>((resolve) => {
        ready.current = resolve
        setToaster(() => Loaded)
      })
    }
    return registerToaster(() => {
      mounted ??= mount().catch((error: unknown) => {
        mounted = null // the next toast tries again
        throw error
      })
      return mounted
    })
  }, [])

  useEffect(() => {
    if (Toaster === null) return
    const timer = setTimeout(() => ready.current?.(), REGION_HEAD_START_MS)
    return () => clearTimeout(timer)
  }, [Toaster])

  return Toaster && <Toaster {...props} />
}
