'use client';

import { useId, useState, type FormEvent } from 'react';

import FieldError from '@/components/launch/FieldError';
import type { StartState } from '@/components/launch/ReviewForm';
import SnippetEditor, { SNIPPET_EDITOR_ID } from '@/components/launch/SnippetEditor';
import { SNIPPET_SAMPLE } from '@/components/launch/snippet-sample';
import LanguageSelector from '@/components/LanguageSelector';
import { Button } from '@/components/ui/button';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { MAX_CODE_LENGTH, type SupportedLanguage } from '@/types';

export const EMPTY_CODE_MESSAGE = 'Paste some code to review.';

/** Id of the message under the form, which also describes the editor in the pane. */
export const SNIPPET_ERROR_ID = 'snippet-error';

export interface SnippetFormProps {
  code: string;
  onCodeChange: (code: string) => void;
  language: SupportedLanguage;
  onLanguageChange: (language: SupportedLanguage) => void;
  onSubmit: () => void;
  onStop: () => void;
  state: StartState;
  refusal?: string | null;
  describedBy?: string;
  /** Review was pressed with nothing to review; kept by the parent because the editor may be in the other column. */
  empty: boolean;
  onEmpty: () => void;
  /** One column: the editor belongs between the language and Review. */
  inlineEditor: boolean;
}

/** The paste-code half of the launch sheet. On wide screens the editor itself fills the source pane beside it. */
export default function SnippetForm({
  code,
  onCodeChange,
  language,
  onLanguageChange,
  onSubmit,
  onStop,
  state,
  refusal = null,
  describedBy,
  empty,
  onEmpty,
  inlineEditor,
}: SnippetFormProps) {
  const languageId = useId();
  // Only the sample itself can be cleared from here: a button that empties the visitor's own code would be a trap.
  const [sampled, setSampled] = useState(false);
  const isSample = sampled && code === SNIPPET_SAMPLE.code;
  const message = empty ? EMPTY_CODE_MESSAGE : refusal;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state !== 'ready') return;
    if (code.trim() === '') {
      onEmpty();
      document.getElementById(SNIPPET_EDITOR_ID)?.focus();
      return;
    }
    onSubmit();
  };

  const toggleSample = () => {
    if (isSample) {
      onCodeChange('');
      setSampled(false);
      return;
    }
    onLanguageChange(SNIPPET_SAMPLE.language);
    onCodeChange(SNIPPET_SAMPLE.code);
    setSampled(true);
  };

  const buttons = (
    <>
      <Button
        type="submit"
        size="field"
        loading={state === 'starting'}
        disabled={state === 'blocked'}
        aria-describedby={describedBy}
        data-launch-control="snippet"
        className="max-md:flex-1"
      >
        {state === 'starting' ? 'Starting' : 'Review'}
      </Button>
      {state === 'starting' && (
        <Button type="button" variant="outline" size="field" onClick={onStop}>
          Stop
        </Button>
      )}
    </>
  );
  const count = (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm">
      <CharacterCount count={code.length} />
      {(code === '' || isSample) && (
        <Button type="button" variant="link" onClick={toggleSample} className="touch-target">
          {isSample ? 'Clear the sample' : 'Try a sample'}
        </Button>
      )}
    </div>
  );
  const error = message !== null && <FieldError id={SNIPPET_ERROR_ID}>{message}</FieldError>;

  return (
    <form onSubmit={handleSubmit} noValidate aria-label="Review pasted code">
      <label htmlFor={languageId} className="mb-1.5 block text-sm font-medium">
        Language
      </label>
      {inlineEditor ? (
        <>
          <LanguageSelector id={languageId} value={language} onChange={onLanguageChange} className="w-full md:w-52" />
          <div className="-mx-5 mt-4 max-md:-mx-4">
            <SnippetEditor
              layout="inline"
              value={code}
              onChange={onCodeChange}
              language={language}
              invalid={empty}
              describedBy={message === null ? undefined : SNIPPET_ERROR_ID}
            />
          </div>
          <div className="mt-2">{count}</div>
          <div className="mt-3 flex flex-wrap gap-2">{buttons}</div>
          {error && <div className="mt-2">{error}</div>}
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <LanguageSelector id={languageId} value={language} onChange={onLanguageChange} className="min-w-36 flex-1" />
            {buttons}
          </div>
          {error && <div className="mt-2">{error}</div>}
          <div className="mt-2">{count}</div>
        </>
      )}
    </form>
  );
}

/** Quiet until the limit is near; once it is reached, it says what happened to the rest. */
function CharacterCount({ count }: { count: number }) {
  const atLimit = count >= MAX_CODE_LENGTH;
  return (
    <p className={cn('text-muted-foreground', count > MAX_CODE_LENGTH * 0.9 && 'font-medium text-foreground')}>
      {formatNumber(count)} of {formatNumber(MAX_CODE_LENGTH)} characters
      {/* Always mounted, so reaching the limit is announced. */}
      <span role="status" className="block font-normal">
        {atLimit && 'That is the limit. Anything after it is left out.'}
      </span>
    </p>
  );
}
