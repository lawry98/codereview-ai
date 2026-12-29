'use client';

import { useCallback, useState } from 'react';

/** A finding that was asked for by hand. A new object is a new request, even for the same finding. */
export interface OpenRequest {
  id: string;
}

const NONE: ReadonlyMap<string, boolean> = new Map();

/**
 * Which files the reader opened or closed. A choice holds until a finding in the file is selected, or asked for again:
 * whoever asks for a finding wants to see it, also when it is the one that was selected all along.
 */
export function useFileChoices(
  selectedId: string | null,
  openRequest: OpenRequest | null,
  /** The path of the file a finding is in, if it is here. */
  fileOf: (id: string) => string | null | undefined,
): { choices: ReadonlyMap<string, boolean>; choose: (path: string, open: boolean) => void } {
  const [choices, setChoices] = useState(NONE);
  const [seen, setSeen] = useState({ selectedId, openRequest });

  if (seen.selectedId !== selectedId || seen.openRequest !== openRequest) {
    setSeen({ selectedId, openRequest });
    const asked = [
      seen.selectedId === selectedId ? null : selectedId,
      seen.openRequest === openRequest ? null : (openRequest?.id ?? null),
    ];
    const paths = asked.flatMap((id) => (id === null ? [] : (fileOf(id) ?? []))).filter((path) => choices.has(path));
    if (paths.length > 0) setChoices(new Map([...choices].filter(([path]) => !paths.includes(path))));
  }

  const choose = useCallback((path: string, open: boolean) => setChoices((current) => new Map(current).set(path, open)), []);
  return { choices, choose };
}
