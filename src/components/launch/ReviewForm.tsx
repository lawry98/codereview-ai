'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';

import FieldError from '@/components/launch/FieldError';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MAX_GITHUB_URL_LENGTH, parseGitHubUrl } from '@/core/github/url';
import type { ReviewTarget } from '@/core/source/types';
import { cn } from '@/lib/utils';

export const REVIEW_URL_PLACEHOLDER = 'github.com/owner/repo/pull/123';

/** "Try a pull request or a repository": both fill the field and start at once. */
export const EXAMPLE_TARGETS = {
  pullRequest: 'https://github.com/lawry98/codereview-ai/pull/1',
  repository: 'https://github.com/lawry98/codereview-ai',
} as const;

/** What the start buttons of a form do right now. */
export type StartState =
  | 'ready'
  /** This form's own review is starting: the button says so, with Stop beside it. */
  | 'starting'
  /** Another review is starting or running. */
  | 'blocked';

export interface ReviewFormProps {
  value: string;
  onChange: (value: string) => void;
  /** Called with the trimmed URL and its parsed target, only for valid input. */
  onSubmit: (url: string, target: ReviewTarget) => void;
  onStop: () => void;
  state: StartState;
  /** What is starting from here: `owner/repo#12`. The field may be too narrow to show it. */
  starting?: string | null;
  /** Below the field, instead of addresses to try. */
  hint?: ReactNode;
  /** Why the review of this URL was refused, until the URL changes. */
  refusal?: string | null;
  /** Id of the text that describes Review: the multi-agent note while that is on, or why Review is blocked. */
  describedBy?: string;
}

type Validation = { ok: true; url: string; target: ReviewTarget } | { ok: false; message: string; reason: string | null };

function validate(value: string): Validation {
  try {
    return { ok: true, url: value.trim(), target: parseGitHubUrl(value) };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Enter a valid GitHub URL.';
    // InputError carries one fixed, user-facing reason as `url: <reason>` (the input itself is never echoed).
    const issues = (error as { issues?: unknown }).issues;
    const first = Array.isArray(issues) && typeof issues[0] === 'string' ? issues[0] : null;
    return { ok: false, message, reason: first ? first.replace(/^url:\s*/, '') : null };
  }
}

/**
 * The GitHub URL field. It is checked in the browser with the rules the server applies (`parseGitHubUrl`): on submit,
 * on leaving the field, and while typing once a message shows, so invalid input never reaches the network.
 */
export default function ReviewForm({
  value,
  onChange,
  onSubmit,
  onStop,
  state,
  starting = null,
  hint = null,
  refusal = null,
  describedBy,
}: ReviewFormProps) {
  const [checked, setChecked] = useState(false);
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const afterPress = useAfterPress();

  const validation = checked ? validate(value) : null;
  const invalid = validation !== null && !validation.ok ? validation : null;
  const hasError = invalid !== null || refusal !== null;

  const submit = (raw: string) => {
    if (state !== 'ready') return;
    const result = validate(raw);
    setChecked(!result.ok);
    if (result.ok) onSubmit(result.url, result.target);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submit(value);
    if (!validate(value).ok) event.currentTarget.querySelector('input')?.focus();
  };

  const handleChange = (next: string) => {
    // A message that shows stays in step with the input; otherwise typing is left alone until the field is left.
    if (invalid === null || validate(next).ok) setChecked(false);
    onChange(next);
  };

  const handleBlur = () => {
    if (value.trim() !== '') afterPress(() => setChecked(true));
  };

  const runExample = (url: string) => {
    onChange(url);
    submit(url);
  };

  return (
    <form onSubmit={handleSubmit} noValidate aria-label="Review a GitHub URL">
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        GitHub pull request or repository URL
      </label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          name="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={MAX_GITHUB_URL_LENGTH}
          placeholder={REVIEW_URL_PLACEHOLDER}
          value={value}
          onChange={(event) => handleChange(event.target.value)}
          onBlur={handleBlur}
          data-launch-control="url"
          aria-invalid={invalid !== null}
          aria-describedby={hasError ? `${errorId} ${hintId}` : hintId}
          className="min-w-[min(11rem,100%)] flex-1 font-mono text-code max-md:basis-full"
        />
        <Button
          type="submit"
          size="field"
          loading={state === 'starting'}
          disabled={state === 'blocked'}
          aria-describedby={describedBy}
          className="max-md:flex-1"
        >
          {state === 'starting' ? 'Starting' : 'Review'}
        </Button>
        {state === 'starting' && (
          <Button type="button" variant="outline" size="field" onClick={onStop}>
            Stop
          </Button>
        )}
      </div>

      {hasError && (
        <FieldError id={errorId} reason={invalid?.reason} className="mt-2">
          {invalid?.message ?? refusal}
        </FieldError>
      )}

      {/* Both in one place, so nothing below them moves. */}
      <div className="mt-2 grid text-sm *:[grid-area:1/1]">
        {starting !== null && <p className="[overflow-wrap:anywhere]">Starting the review of {starting}.</p>}
        <p id={hintId} className={cn('text-muted-foreground', starting !== null && 'invisible')}>
          {hint ?? (
            <>
              Public repositories on github.com. Try{' '}
              <ExampleTarget url={EXAMPLE_TARGETS.pullRequest} disabled={state !== 'ready'} onRun={runExample}>
                a pull request
              </ExampleTarget>{' '}
              or{' '}
              <ExampleTarget url={EXAMPLE_TARGETS.repository} disabled={state !== 'ready'} onRun={runExample}>
                a repository
              </ExampleTarget>
              .
            </>
          )}
        </p>
      </div>
    </form>
  );
}

function ExampleTarget({
  url,
  disabled,
  onRun,
  children,
}: {
  url: string;
  disabled: boolean;
  onRun: (url: string) => void;
  children: string;
}) {
  return (
    <Button
      type="button"
      variant="link"
      disabled={disabled}
      title={url}
      aria-label={`Try ${children}: ${url}`}
      onClick={() => onRun(url)}
    >
      {children}
    </Button>
  );
}

/**
 * Runs an action now, or right after the click that is under way. A message that appears between press and release
 * pushes the pressed control away, and the click is lost.
 */
function useAfterPress(): (action: () => void) => void {
  const pressed = useRef(false);

  useEffect(() => {
    const press = () => {
      pressed.current = true;
    };
    const release = () => {
      pressed.current = false;
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    return () => {
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
    };
  }, []);

  return useCallback((action) => {
    if (!pressed.current) {
      action();
      return;
    }
    // `click` follows `pointerup`, so the action waits for the task after it.
    window.addEventListener('pointerup', () => setTimeout(action), { once: true });
  }, []);
}
