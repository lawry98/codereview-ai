'use client';

import { useEffect, useEffectEvent, useState } from 'react';

/**
 * A module that a page loads the first time it is `wanted`, for what most visitors never open. Null until it is there.
 * `load` is the same function every time. A failure ends the wait: `onFailed` says so, and wanting it again tries again.
 */
export function useModule<T extends object>(
  wanted: boolean,
  load: () => Promise<T>,
  onFailed: (error: unknown) => void,
): T | null {
  const [loaded, setLoaded] = useState<T | null>(null);
  const failed = useEffectEvent(onFailed);
  const missing = wanted && loaded === null;
  useEffect(() => {
    if (!missing) return;
    let current = true;
    load().then(
      (module) => {
        if (current) setLoaded(module);
      },
      (error: unknown) => {
        if (current) failed(error);
      },
    );
    return () => {
      current = false;
    };
  }, [missing, load]);
  return loaded;
}
