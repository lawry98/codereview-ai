'use client';

import { useId, useState, type KeyboardEvent } from 'react';
import { ChevronDown, KeyRound, ShieldCheck, X } from 'lucide-react';

import {
  BYOK_INVALID_MESSAGE,
  BYOK_KEY_MAX_LENGTH,
  BYOK_PROVIDERS,
  ByokSchema,
  type Byok,
  type ByokProvider,
} from '@/core/byok';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * "Use your own API key" (BYOK) panel. Controlled: the parent owns the applied key as React state and passes it to each
 * review request body (ARCHITECTURE.md, "BYOK").
 *
 * The key exists only in memory: the draft lives in this component's state until "Use key", the applied value in the
 * parent's state until "Forget key" or the tab closes. Nothing here writes Web Storage, cookies or the URL, logs, or
 * renders the key once applied. The input is a password field outside any `<form>` (no submit, so browsers have no
 * form to offer saving), with autocomplete, spellcheck and password-manager autofill turned off. Validation uses the
 * server's `ByokSchema`, whose messages are fixed strings that never echo the value.
 */

export const BYOK_PROVIDER_LABELS: Record<ByokProvider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
};

const KEY_PLACEHOLDERS: Record<ByokProvider, string> = {
  anthropic: 'sk-ant-…',
  openai: 'sk-…',
};

export interface ByokPanelProps {
  /** The applied key, or `null` when demo credits apply. */
  value: Byok | null;
  /** Called with a validated key on "Use key" and with `null` on "Forget key". */
  onChange: (value: Byok | null) => void;
  /** Disables every control (e.g. while a run is starting). */
  disabled?: boolean;
  className?: string;
}

type Invalid = { message: string; reason: string | null };

function validate(provider: ByokProvider, apiKey: string): { ok: true; value: Byok } | ({ ok: false } & Invalid) {
  if (apiKey.trim() === '') {
    return { ok: false, message: 'Enter your API key.', reason: null };
  }
  const result = ByokSchema.safeParse({ provider, apiKey });
  if (result.success) return { ok: true, value: result.data };
  // Schema messages are fixed strings (byok.ts); the received value is never part of them.
  return { ok: false, message: BYOK_INVALID_MESSAGE, reason: result.error.issues[0]?.message ?? null };
}

const fieldClass = cn(
  'h-9 rounded-md border border-input bg-transparent px-3 py-1.5 text-sm shadow-xs outline-none',
  'transition-[color,box-shadow] dark:bg-input/30 disabled:cursor-not-allowed disabled:opacity-50',
  'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
);

export default function ByokPanel({ value, onChange, disabled = false, className }: ByokPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [provider, setProvider] = useState<ByokProvider>('anthropic');
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState<Invalid | null>(null);

  const id = useId();
  const contentId = `${id}-content`;
  const providerId = `${id}-provider`;
  const keyId = `${id}-key`;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;

  const toggle = () => {
    if (expanded) {
      // Collapsing drops the draft, so an unapplied key does not linger in memory.
      setDraft('');
      setInvalid(null);
    }
    setExpanded(!expanded);
  };

  const apply = () => {
    if (disabled) return;
    const result = validate(provider, draft);
    if (!result.ok) {
      setInvalid({ message: result.message, reason: result.reason });
      return;
    }
    setInvalid(null);
    setDraft('');
    onChange(result.value);
  };

  const forget = () => {
    setDraft('');
    setInvalid(null);
    onChange(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      apply();
    }
  };

  if (value) {
    const label = BYOK_PROVIDER_LABELS[value.provider];
    return (
      <section aria-label="Your API key" className={cn('rounded-lg border bg-muted/40 p-3 text-sm', className)}>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p role="status" className="flex items-start gap-2">
            <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              <span className="font-medium">Using your {label} key:</span> kept in this tab&apos;s memory only, sent
              with each review, never stored or shared.
            </span>
          </p>
          <Button type="button" variant="outline" size="sm" onClick={forget} disabled={disabled} className="shrink-0">
            <X aria-hidden />
            Forget key
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="Your API key" className={cn('rounded-lg border p-3 text-sm', className)}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={toggle}
        className={cn(
          'flex w-full items-center justify-between gap-2 rounded-md text-left font-medium outline-none',
          'focus-visible:ring-[3px] focus-visible:ring-ring/50',
        )}
      >
        <span className="flex items-center gap-2">
          <KeyRound aria-hidden className="size-4 text-muted-foreground" />
          Use your own API key
        </span>
        <ChevronDown
          aria-hidden
          className={cn('size-4 text-muted-foreground transition-transform', expanded && 'rotate-180')}
        />
      </button>

      {expanded && (
        <div id={contentId} className="mt-3 space-y-3">
          <p id={hintId} className="text-muted-foreground">
            Runs on your key skip the free daily limit. The key stays in this tab&apos;s memory, is sent only with your
            review requests, and is never saved, logged or included in share links.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex flex-col gap-1">
              <label htmlFor={providerId} className="text-xs font-medium text-muted-foreground">
                Provider
              </label>
              <select
                id={providerId}
                value={provider}
                disabled={disabled}
                onChange={(event) => {
                  setProvider(event.target.value as ByokProvider);
                  setInvalid(null);
                }}
                className={cn(fieldClass, 'sm:w-36')}
              >
                {BYOK_PROVIDERS.map((option) => (
                  <option key={option} value={option}>
                    {BYOK_PROVIDER_LABELS[option]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <label htmlFor={keyId} className="text-xs font-medium text-muted-foreground">
                API key
              </label>
              <input
                id={keyId}
                type="password"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                data-1p-ignore="true"
                data-lpignore="true"
                data-bwignore="true"
                // Bounds pasted text without silently cutting a too-long key down to a valid length.
                maxLength={BYOK_KEY_MAX_LENGTH * 2}
                placeholder={KEY_PLACEHOLDERS[provider]}
                value={draft}
                disabled={disabled}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setInvalid(null);
                }}
                onKeyDown={handleKeyDown}
                aria-invalid={invalid !== null}
                aria-describedby={invalid ? `${errorId} ${hintId}` : hintId}
                className={cn(
                  fieldClass,
                  'w-full min-w-0 font-mono placeholder:text-muted-foreground',
                  'aria-invalid:border-destructive aria-invalid:ring-destructive/20',
                  'dark:aria-invalid:ring-destructive/40',
                )}
              />
            </div>
            <Button type="button" onClick={apply} disabled={disabled} className="sm:min-w-[96px]">
              Use key
            </Button>
          </div>
          {invalid && (
            <div id={errorId} role="alert" className="space-y-0.5 text-destructive">
              <p>{invalid.message}</p>
              {invalid.reason && <p className="text-xs opacity-90">{invalid.reason}</p>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
