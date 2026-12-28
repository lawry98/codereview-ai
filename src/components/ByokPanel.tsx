'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown } from 'lucide-react';

import {
  BYOK_INVALID_MESSAGE,
  BYOK_KEY_MAX_LENGTH,
  BYOK_PROVIDERS,
  ByokSchema,
  type Byok,
  type ByokProvider,
} from '@/core/byok';
import FieldError from '@/components/launch/FieldError';
import { Button } from '@/components/ui/button';
import { fieldClasses, Input } from '@/components/ui/input';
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
 *
 * Its parts are items of the flex row around it (`display: contents`): the link sits beside the credits, the form and
 * the applied state take a row of their own.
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
  /** Free runs are used up, so a key is the way on: the link becomes a button. */
  prominent?: boolean;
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

export default function ByokPanel({ value, onChange, disabled = false, prominent = false }: ByokPanelProps) {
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

  // Applying and forgetting a key both remove the button that was pressed, so focus moves to the one that took its place.
  const toggleRef = useRef<HTMLButtonElement>(null);
  const forgetRef = useRef<HTMLButtonElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const moveFocus = useRef(false);
  const applied = value !== null;
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (applied ? forgetRef : toggleRef).current?.focus();
  }, [applied]);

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
      keyRef.current?.focus();
      return;
    }
    setInvalid(null);
    setDraft('');
    setExpanded(false);
    moveFocus.current = true;
    onChange(result.value);
  };

  const forget = () => {
    setDraft('');
    setInvalid(null);
    moveFocus.current = true;
    onChange(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      apply();
    }
  };

  if (value) {
    return (
      <div role="group" aria-label="Your API key" className="contents">
        <div className="flex basis-full items-start justify-between gap-4 text-sm">
          <p role="status">
            Using your {BYOK_PROVIDER_LABELS[value.provider]} key.{' '}
            <span className="text-muted-foreground">It stays in this tab&apos;s memory and is never saved.</span>
          </p>
          <Button
            ref={forgetRef}
            type="button"
            variant="link"
            size="sm"
            onClick={forget}
            disabled={disabled}
          >
            Forget key
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div role="group" aria-label="Your API key" className="contents">
      <Button
        ref={toggleRef}
        type="button"
        variant={prominent ? 'outline' : 'link'}
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={toggle}
        size={prominent ? 'default' : 'sm'}
        className={cn(!prominent && 'text-sm')}
      >
        Use your own API key
        <ChevronDown aria-hidden className={cn('text-muted-foreground', expanded && 'rotate-180')} />
      </Button>

      {expanded && (
        <div id={contentId} className="basis-full animate-disclose space-y-3 pb-1 text-sm">
          <p id={hintId} className="text-muted-foreground">
            Runs on your key skip the free daily limit. The key stays in this tab&apos;s memory, is sent only with your
            review requests, and is never saved, logged or included in share links.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="max-md:basis-full">
              <label htmlFor={providerId} className="mb-1.5 block font-medium">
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
                className={fieldClasses}
              >
                {BYOK_PROVIDERS.map((option) => (
                  <option key={option} value={option}>
                    {BYOK_PROVIDER_LABELS[option]}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-32 flex-1">
              <label htmlFor={keyId} className="mb-1.5 block font-medium">
                API key
              </label>
              <Input
                ref={keyRef}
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
                className="font-mono text-code"
              />
            </div>
            <Button type="button" variant="outline" size="field" onClick={apply} disabled={disabled}>
              Use key
            </Button>
          </div>
          {invalid && (
            <FieldError id={errorId} reason={invalid.reason}>
              {invalid.message}
            </FieldError>
          )}
        </div>
      )}
    </div>
  );
}
