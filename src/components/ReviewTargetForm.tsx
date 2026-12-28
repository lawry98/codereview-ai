'use client';

import { useId, useState, type FormEvent } from 'react';
import { FolderGit2, GitPullRequest, Loader2, Search, Square } from 'lucide-react';

import type { ReviewMode } from '@/core/events';
import { MAX_GITHUB_URL_LENGTH, parseGitHubUrl } from '@/core/github/url';
import type { ReviewTarget } from '@/core/source/types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * The GitHub URL input of the home page. Validates locally with core `parseGitHubUrl` (the same rules the server
 * applies), so invalid input shows an inline message and never reaches the network. The review mode is the page's
 * (its "Multi-agent review" switch); the form only notes it under Review and keeps no mode of its own.
 */

export const REVIEW_URL_PLACEHOLDER = 'https://github.com/owner/repo/pull/123';

/** Shown under the Review button (and read as its description) while the page's multi-agent switch is on. */
export const MULTI_AGENT_FORM_NOTE = 'Runs as a multi-agent review.';

export const EXAMPLE_TARGETS = [
  { label: 'Example PR', url: 'https://github.com/lawry98/codereview-ai/pull/1', icon: GitPullRequest },
  { label: 'Example repo', url: 'https://github.com/lawry98/codereview-ai', icon: FolderGit2 },
] as const;

export interface ReviewTargetFormProps {
  /** A run is in progress: Review is disabled and Cancel is shown. */
  running: boolean;
  /** Called with the trimmed URL and its parsed target, only for valid input. */
  onSubmit: (url: string, target: ReviewTarget) => void;
  onCancel: () => void;
  /** The page's review mode for the next run; defaults to single-agent. */
  reviewMode?: ReviewMode;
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

export default function ReviewTargetForm({
  running,
  onSubmit,
  onCancel,
  reviewMode = 'single-agent',
}: ReviewTargetFormProps) {
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState<{ message: string; reason: string | null } | null>(null);
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;
  const modeId = `${inputId}-mode`;
  const multiAgent = reviewMode === 'multi-agent';

  const submit = (raw: string) => {
    if (running) return;
    const result = validate(raw);
    if (!result.ok) {
      setInvalid({ message: result.message, reason: result.reason });
      return;
    }
    setInvalid(null);
    onSubmit(result.url, result.target);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submit(value);
  };

  const handleChange = (next: string) => {
    setValue(next);
    // Once a message is showing, keep it in step with the input so it clears as soon as the URL is valid.
    if (invalid) {
      const result = validate(next);
      setInvalid(result.ok ? null : { message: result.message, reason: result.reason });
    }
  };

  const handleBlur = () => {
    if (value.trim() === '') return;
    const result = validate(value);
    setInvalid(result.ok ? null : { message: result.message, reason: result.reason });
  };

  const runExample = (url: string) => {
    setValue(url);
    submit(url);
  };

  return (
    <form onSubmit={handleSubmit} noValidate aria-label="Review a GitHub URL" className="space-y-3">
      <label htmlFor={inputId} className="text-sm font-medium">
        GitHub pull request or repository URL
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          id={inputId}
          name="url"
          type="text"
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
          aria-invalid={invalid !== null}
          aria-describedby={invalid ? `${errorId} ${hintId}` : hintId}
          className={cn(
            'h-9 max-md:h-11 pointer-coarse:h-11 w-full min-w-0 flex-1 rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm shadow-xs',
            'placeholder:text-muted-foreground outline-none transition-[color,box-shadow] dark:bg-input/30',
            'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
            'aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40',
          )}
        />
        <div className="flex gap-2">
          <Button
            type="submit"
            disabled={running}
            aria-describedby={multiAgent ? modeId : undefined}
            size="field"
            className="flex-1 sm:flex-none sm:min-w-[140px]"
          >
            {running ? <Loader2 aria-hidden className="animate-spin" /> : <Search aria-hidden />}
            {running ? 'Reviewing…' : 'Review'}
          </Button>
          {running && (
            <Button type="button" variant="outline" onClick={onCancel}>
              <Square aria-hidden />
              Cancel
            </Button>
          )}
        </div>
      </div>

      {multiAgent && (
        <p id={modeId} className="text-xs text-muted-foreground">
          {MULTI_AGENT_FORM_NOTE}
        </p>
      )}

      {invalid && (
        <div id={errorId} role="alert" className="space-y-0.5 text-sm text-destructive">
          <p>{invalid.message}</p>
          {invalid.reason && <p className="text-xs opacity-90">{invalid.reason}</p>}
        </div>
      )}

      <div id={hintId} className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span>Public github.com PRs and repos. Try:</span>
        {EXAMPLE_TARGETS.map((example) => (
          <Button
            key={example.url}
            type="button"
            variant="outline"
            size="sm"
            disabled={running}
            onClick={() => runExample(example.url)}
            title={example.url}
            aria-label={`${example.label}: ${example.url}`}
            className="font-normal"
          >
            <example.icon aria-hidden />
            {example.label}
          </Button>
        ))}
      </div>
    </form>
  );
}
