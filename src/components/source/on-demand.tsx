'use client';

import { useSyncExternalStore, type ComponentType } from 'react';

import { Button } from '@/components/ui/button';

/**
 * A component whose code comes after the first view of a page. Once it is there it renders at once, without a
 * placeholder in between, so whoever calls `preload` ahead of time shows it like any other component.
 */
export function onDemand<Props extends object>(
  /** Imports the module, so that the bundler gives it a chunk of its own. */
  load: () => Promise<{ default: ComponentType<Props> }>,
  /** For the message when the chunk does not load: "The activity". */
  name: string,
) {
  let state: ComponentType<Props> | 'loading' | 'failed' | null = null;
  const listeners = new Set<() => void>();
  const set = (next: typeof state) => {
    state = next;
    for (const notify of listeners) notify();
  };

  const preload = async (): Promise<void> => {
    if (state !== null && state !== 'failed') return;
    set('loading');
    try {
      set((await load()).default);
    } catch (error) {
      console.error(`${name} could not be loaded:`, error);
      set('failed');
    }
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    if (state === null) void preload();
    return () => listeners.delete(listener);
  };

  function OnDemand(props: Props) {
    const Loaded = useSyncExternalStore(
      subscribe,
      () => state,
      () => null,
    );
    if (Loaded === 'failed') {
      return (
        <div className="min-h-dvh py-4 pr-(--pane-end) pl-(--pane-text) text-sm max-md:pl-4">
          <p role="alert" className="text-destructive">
            {name} could not be loaded.
          </p>
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void preload()}>
            Try again
          </Button>
        </div>
      );
    }
    // As tall as the window, so the page keeps its height and its scroll position until the content is there.
    if (Loaded === null || Loaded === 'loading') return <div aria-busy="true" className="min-h-dvh" />;
    return <Loaded {...props} />;
  }

  /** Whether there is something to show at once: the component, or why it did not load. */
  function useIsThere(): boolean {
    return useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => state !== null && state !== 'loading',
      () => false,
    );
  }
  return { OnDemand, preload, useIsThere };
}
