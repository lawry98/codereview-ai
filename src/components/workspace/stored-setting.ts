'use client';

import { useSyncExternalStore } from 'react';

/** One small preference of this browser, kept in `localStorage`: the sheet width, the shortcuts switch. */
export interface StoredSetting<T> {
  get: () => T;
  /** Written only by something the visitor did (a drag, a switch), never by a run. */
  set: (value: T) => void;
  subscribe: (listener: () => void) => () => void;
  fallback: T;
}

/** `parse` returns null for text that is no valid value; the fallback applies then. */
export function storedSetting<T extends string | number | boolean>(
  key: string,
  fallback: T,
  parse: (text: string) => T | null,
): StoredSetting<T> {
  const listeners = new Set<() => void>();
  // The current value where the browser refuses storage (private windows, blocked site data).
  let unsaved: T | null = null;
  const notify = () => listeners.forEach((listener) => listener());
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) notify();
  };

  return {
    fallback,
    get: () => {
      if (unsaved !== null) return unsaved;
      try {
        const text = window.localStorage.getItem(key);
        return text === null ? fallback : (parse(text) ?? fallback);
      } catch {
        return fallback;
      }
    },
    set: (value) => {
      try {
        window.localStorage.setItem(key, String(value));
        unsaved = null;
      } catch {
        unsaved = value;
      }
      notify();
    },
    subscribe: (listener) => {
      if (listeners.size === 0) window.addEventListener('storage', onStorage);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) window.removeEventListener('storage', onStorage);
      };
    },
  };
}

/** The setting's value: the fallback on the server and while hydrating, the visitor's own right after. */
export function useStoredSetting<T>(setting: StoredSetting<T>): T {
  return useSyncExternalStore(setting.subscribe, setting.get, () => setting.fallback);
}
