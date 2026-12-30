'use client';

import { useEffect, useState } from 'react';

import type { SandboxKind } from '@/core/sandbox/types';

/** Up, down and what runs: the route that monitors read as well. */
export const HEALTH_ENDPOINT = '/api/health';

const TIMEOUT_MS = 5_000;

/** Said wherever a review can start on a server without an AI provider, so nobody takes its results for real ones. */
export const SIMULATED_SERVER_TEXT = 'Without your own key, results here are simulated.';

/** What a review without the visitor's own key runs on. */
export interface ServerInfo {
  /** Results are made up by the Mock provider. */
  simulated: boolean;
  model: string;
  /** Where proofs run. `unknown`: the server has not found out yet. */
  sandbox: SandboxKind | 'none' | 'unknown';
}

/** Null when it is not known. Nothing on the page depends on it. */
async function readServerInfo(): Promise<ServerInfo | null> {
  try {
    const response = await fetch(HEALTH_ENDPOINT, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return response.ok ? serverInfoOf(await response.json()) : null;
  } catch {
    return null;
  }
}

/** From the body of the route; null for a server that is not set up right, and for any other body. */
function serverInfoOf(body: unknown): ServerInfo | null {
  if (typeof body !== 'object' || body === null) return null;
  const { status, simulated, model, sandbox } = body as Record<string, unknown>;
  if (status !== 'ok' || typeof simulated !== 'boolean' || typeof model !== 'string' || model.trim() === '') return null;
  return { simulated, model, sandbox: sandboxOf(sandbox) };
}

function sandboxOf(sandbox: unknown): ServerInfo['sandbox'] {
  const { available, kind } = (sandbox ?? {}) as { available?: unknown; kind?: unknown };
  if (available === false) return 'none';
  return available === true && (kind === 'docker' || kind === 'vercel') ? kind : 'unknown';
}

/** One request per page load, whoever asks: the answer does not change while the server runs. */
let request: Promise<ServerInfo | null> | null = null;
let known: ServerInfo | null = null;

/** What the server runs; null until it has answered, and when it cannot be read. */
export function useServerInfo(): ServerInfo | null {
  const [info, setInfo] = useState(known);

  useEffect(() => {
    if (known !== null) return;
    let current = true;
    request ??= readServerInfo().then((read) => (known = read));
    void request.then((read) => {
      if (current) setInfo(read);
    });
    return () => {
      current = false;
    };
  }, []);

  return info;
}

/** For tests: as after a reload. */
export function forgetServerInfo(): void {
  request = null;
  known = null;
}
