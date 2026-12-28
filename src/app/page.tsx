'use client';

import { useEffect, useId, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { SupportedLanguage, AnalyzeResponse, MAX_CODE_LENGTH, SUPPORTED_LANGUAGES } from '@/types';
import type { Byok } from '@/core/byok';
import type { DemoExampleSummary } from '@/core/demo/schema';
import type { ReviewMode } from '@/core/events';
import { formatTargetLabel } from '@/core/github/url';
import type { ReviewTarget } from '@/core/source/types';
import LanguageSelector from '@/components/LanguageSelector';
import AnalyzeButton from '@/components/AnalyzeButton';
import AnalysisResults from '@/components/AnalysisResults';
import ByokPanel from '@/components/ByokPanel';
import CreditsNotice, { useCredits } from '@/components/CreditsNotice';
import { DemoExamples, useDemoExamples } from '@/components/DemoExamples';
import LoadingState from '@/components/LoadingState';
import ReviewTargetForm from '@/components/ReviewTargetForm';
import RunTimeline from '@/components/RunTimeline';
import FooterNote from '@/components/shell/FooterNote';
import ShareLinkButton from '@/components/ShareLinkButton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AlertCircle, Code2, FastForward, FlaskConical, GitPullRequest, Square } from 'lucide-react';
import { toast } from 'sonner';
import { Skeleton } from '@/components/ui/skeleton';
import { ANALYZE_ENDPOINT, type CreditsErrorBody } from '@/lib/run-protocol';
import { useReviewRun } from '@/lib/use-review-run';
import { cn } from '@/lib/utils';

// Dynamically import CodeEditor to avoid SSR issues with Prism
const CodeEditor = dynamic(() => import('@/components/CodeEditor'), {
  ssr: false,
  loading: () => <Skeleton className="min-h-[300px] w-full rounded-lg" />,
});

type InputMode = 'examples' | 'github' | 'snippet';

const INPUT_MODES: { value: InputMode; label: string; icon: typeof Code2 }[] = [
  { value: 'examples', label: 'Try an example', icon: FlaskConical },
  { value: 'github', label: 'GitHub PR or repo', icon: GitPullRequest },
  { value: 'snippet', label: 'Paste code', icon: Code2 },
];

const CREDITS_EXHAUSTED_CODE: CreditsErrorBody['code'] = 'credits_exhausted';

const SIMULATED_NOTE = 'Produced by the deterministic Mock provider, not a real AI model.';

/** Label and one-line explanation of the "Multi-agent review" switch (no measured claims: evals are pending). */
const MULTI_AGENT_LABEL = 'Multi-agent review';
const MULTI_AGENT_NOTE =
  'For live runs: four specialists review in parallel, then a verifier checks each finding. More thorough, but it ' +
  'takes longer; same limits and still one free run. Sandbox proofs only when the server has a sandbox.';

/** The body of a snippet review: the code and, only when the visitor applied one, their own key. */
function analyzeRequestBody(code: string, language: SupportedLanguage, byok: Byok | null) {
  return byok
    ? { code, language, byok: { provider: byok.provider, apiKey: byok.apiKey } }
    : { code, language };
}

function isCreditsExhaustedReply(data: unknown): data is CreditsErrorBody {
  return typeof data === 'object' && data !== null && (data as { code?: unknown }).code === CREDITS_EXHAUSTED_CODE;
}

/**
 * Home page: "Try an example" (default: bundled demo pull requests with planted bugs, replayed from their recordings or
 * run live), a GitHub PR/repo URL, or a pasted snippet. Live runs and replays share one `useReviewRun` and one timeline.
 *
 * The visitor's own API key (BYOK) lives only in this page's state: it is passed to each live run or snippet review and
 * never written to storage, the URL or the DOM. `CreditsNotice` shows the free live runs left and is refreshed after
 * every live run or analysis.
 *
 * The "Multi-agent review" switch (off by default, page state only, never persisted) picks the review mode of the next
 * live run, from a URL or a gallery "Run live"; replays and snippet analyses are unaffected.
 */
export default function Home() {
  const [mode, setMode] = useState<InputMode>('examples');
  const run = useReviewRun();
  const demo = useDemoExamples();
  const { credits, refresh: refreshCredits } = useCredits();
  const [byok, setByok] = useState<Byok | null>(null);
  const [reviewMode, setReviewMode] = useState<ReviewMode>('single-agent');
  const multiAgentId = useId();
  const multiAgentNoteId = `${multiAgentId}-note`;
  const multiAgent = reviewMode === 'multi-agent';
  const [runLabel, setRunLabel] = useState<string | undefined>(undefined);
  // Bumped on every start so the timeline scrolls into view once it has rendered.
  const [runStarts, setRunStarts] = useState(0);
  const timelineRef = useRef<HTMLDivElement>(null);

  const [code, setCode] = useState('');
  const [language, setLanguage] = useState<SupportedLanguage>('javascript');
  const [loading, setLoading] = useState(false);
  const [analysis, setAnalysis] = useState<AnalyzeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [snippetCreditsExhausted, setSnippetCreditsExhausted] = useState(false);
  const resultsRef = useRef<HTMLDivElement>(null);

  const languageLabel = SUPPORTED_LANGUAGES.find((l) => l.value === language)?.label ?? language;
  const creditsExhausted = run.creditsExhausted || snippetCreditsExhausted;

  useEffect(() => {
    if (analysis) {
      resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [analysis]);

  useEffect(() => {
    if (runStarts > 0) {
      timelineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [runStarts]);

  // A live run (finished, failed, refused or cancelled) may have used a free run: re-read the credits once it settles.
  const liveRunInFlight = run.mode === 'live' && run.status === 'running';
  const liveRunWasInFlight = useRef(false);
  useEffect(() => {
    if (liveRunWasInFlight.current && !liveRunInFlight) void refreshCredits();
    liveRunWasInFlight.current = liveRunInFlight;
  }, [liveRunInFlight, refreshCredits]);

  const beginRun = (label: string) => {
    setRunLabel(label);
    setRunStarts((count) => count + 1);
  };

  const handleStartRun = (url: string, target: ReviewTarget) => {
    beginRun(formatTargetLabel(target));
    run.start(url, { byok, mode: reviewMode });
  };

  const handleReplayExample = (example: DemoExampleSummary) => {
    if (!example.recordingId) return;
    beginRun(example.title);
    run.replayById(example.recordingId);
  };

  const handleRunExampleLive = (example: DemoExampleSummary) => {
    beginRun(example.title);
    run.start({ demo: example.slug }, { byok, mode: reviewMode });
  };

  // With no events, RunTimeline renders nothing useful, so failures before the stream (400/413/429/500 JSON replies,
  // network errors, a missing recording, a stream with no events) are shown here. Once events exist, RunTimeline shows
  // its own "Run interrupted" alert, so the reason is added as plain text instead of a second alert.
  const hasRunEvents = run.events.length > 0;
  const runRunning = run.status === 'running';
  const showTimeline = hasRunEvents || runRunning;
  const isReplay = run.mode === 'replay';
  const showRunBar = showTimeline && (isReplay || run.shareId !== null || (mode === 'examples' && runRunning));

  const knownCredits = credits ?? run.credits;
  const noFreeRuns = creditsExhausted || knownCredits?.remaining === 0 || credits?.globalRemaining === 0;
  const liveActionHint = byok
    ? 'Uses your API key'
    : noFreeRuns
      ? 'No free runs left today: add your API key'
      : 'Uses 1 free run';

  const handleAnalyze = async () => {
    if (code.trim().length === 0) {
      toast.error('Please enter some code to analyze');
      return;
    }

    if (code.length > MAX_CODE_LENGTH) {
      toast.error(`Code must be ${MAX_CODE_LENGTH.toLocaleString()} characters or less`);
      return;
    }

    setError(null);
    setAnalysis(null);
    setSnippetCreditsExhausted(false);
    setLoading(true);

    try {
      const response = await fetch(ANALYZE_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        // The key (if any) goes into this one request body and nowhere else.
        body: JSON.stringify(analyzeRequestBody(code, language, byok)),
      });

      const data = await response.json();

      if (!response.ok) {
        if (response.status === 429) {
          setError(data.error);
          if (isCreditsExhaustedReply(data)) {
            setSnippetCreditsExhausted(true);
            toast.error('No free runs left today');
          } else {
            toast.error('Rate limit reached');
          }
          return;
        }

        setError(data.error || 'Failed to analyze code');
        toast.error(data.error || 'Something went wrong');
        return;
      }

      setAnalysis(data);
      toast.success('Analysis complete!');

      const remaining = data.rateLimit?.remaining;
      if (typeof remaining === 'number' && remaining <= 2) {
        toast.info(`${remaining} free ${remaining === 1 ? 'run' : 'runs'} left today`);
      }
    } catch (err) {
      console.error('Analysis error:', err);
      setError('Failed to connect to the server. Please try again.');
      toast.error('Connection error');
    } finally {
      setLoading(false);
      void refreshCredits();
    }
  };

  // A native button with role="switch": Space and Enter toggle it, and the label names it.
  const reviewModeSwitch = (
    <div className="flex items-start gap-3 rounded-lg border border-border bg-muted/20 p-4">
      <button
        id={multiAgentId}
        type="button"
        role="switch"
        aria-checked={multiAgent}
        aria-describedby={multiAgentNoteId}
        onClick={() => setReviewMode(multiAgent ? 'single-agent' : 'multi-agent')}
        className={cn(
          'mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent p-0.5 transition-colors',
          'outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
          multiAgent ? 'bg-primary' : 'bg-input dark:bg-input/80'
        )}
      >
        <span
          aria-hidden
          className={cn(
            'pointer-events-none block h-3.5 w-3.5 rounded-full bg-background shadow-sm transition-transform',
            multiAgent ? 'translate-x-4 dark:bg-primary-foreground' : 'translate-x-0 dark:bg-foreground'
          )}
        />
      </button>
      <div className="space-y-0.5">
        <label htmlFor={multiAgentId} className="text-sm font-medium">
          {MULTI_AGENT_LABEL}
        </label>
        <p id={multiAgentNoteId} className="text-sm text-muted-foreground">
          {MULTI_AGENT_NOTE}
        </p>
      </div>
    </div>
  );

  const runPanel = (
    <>
      {run.error && !hasRunEvents && (
        <Alert variant="destructive" className="animate-in fade-in slide-in-from-top-2">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{run.error}</AlertDescription>
        </Alert>
      )}

      <div ref={timelineRef} className="scroll-mt-24 space-y-3">
        {showRunBar && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {isReplay && <Badge variant="outline">Recorded run</Badge>}
              {isReplay && run.simulated && (
                <>
                  <Badge variant="outline" className="border-amber-500/20 bg-amber-500/10 text-amber-500">
                    Simulated
                  </Badge>
                  <span>{SIMULATED_NOTE}</span>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {isReplay && (
                <Button type="button" variant="outline" size="sm" onClick={run.skipToEnd} disabled={!runRunning}>
                  <FastForward aria-hidden />
                  Show full run
                </Button>
              )}
              {mode === 'examples' && runRunning && (
                <Button type="button" variant="outline" size="sm" onClick={run.cancel}>
                  <Square aria-hidden />
                  Stop run
                </Button>
              )}
              {run.shareId && <ShareLinkButton shareId={run.shareId} />}
            </div>
          </div>
        )}
        {showTimeline && <RunTimeline events={run.events} status={run.status} label={runLabel} />}
        {run.error && hasRunEvents && <p className="text-sm text-muted-foreground">Details: {run.error}</p>}
      </div>
    </>
  );

  return (
    <div className="bg-background">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        {/* Hero Section */}
        <div className="text-center mb-12">
          <h1 className="text-4xl md:text-5xl font-bold mb-4">
            CodeReview AI
          </h1>
          <p className="text-xl text-muted-foreground max-w-2xl mx-auto">
            Watch an AI agent review a pull request with planted bugs, point it at your own GitHub pull request or
            repository, or paste a snippet for instant feedback on bugs, security, performance, and best practices
          </p>
        </div>

        {/* Main Content */}
        <div className="max-w-5xl mx-auto space-y-8">
          {/* Input mode switch */}
          <div className="flex justify-center">
            <div
              role="group"
              aria-label="Review input"
              className="inline-flex flex-wrap justify-center rounded-lg border border-border bg-muted/40 p-1"
            >
              {INPUT_MODES.map(({ value, label, icon: Icon }) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => setMode(value)}
                  className={cn(
                    'inline-flex items-center gap-2 rounded-md px-4 py-1.5 text-sm font-medium transition-colors',
                    'outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    mode === value
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <Icon aria-hidden className="h-4 w-4" />
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Free runs and the visitor's own key apply to every live review */}
          <section
            aria-label="Free runs and API key"
            className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-4 sm:flex-row sm:items-start sm:justify-between"
          >
            <CreditsNotice
              credits={knownCredits}
              byokActive={byok !== null}
              exhausted={creditsExhausted}
              className="sm:pt-1.5"
            />
            <ByokPanel value={byok} onChange={setByok} className="sm:max-w-md" />
          </section>

          {/* Live runs only: snippet analyses have one review mode */}
          {mode !== 'snippet' && reviewModeSwitch}

          {mode === 'examples' && (
            <>
              <div className="space-y-4">
                <div className="space-y-1">
                  <h2 className="text-lg font-semibold">Example pull requests with planted bugs</h2>
                  <p className="text-sm text-muted-foreground">
                    Each example is a small pull request with hidden bugs and an answer key. Watch a recorded run (no
                    key or free runs needed) or run the agent live. Recordings made without an AI provider come from
                    the deterministic Mock provider and are labelled Simulated.
                  </p>
                </div>
                <DemoExamples
                  examples={demo.examples}
                  loading={demo.loading}
                  error={demo.error}
                  disabled={liveRunInFlight}
                  liveActionHint={liveActionHint}
                  onReplay={handleReplayExample}
                  onRunLive={handleRunExampleLive}
                />
              </div>
              {runPanel}
            </>
          )}

          {mode === 'github' && (
            <>
              <ReviewTargetForm
                running={runRunning}
                onSubmit={handleStartRun}
                onCancel={run.cancel}
                reviewMode={reviewMode}
              />
              {runPanel}
            </>
          )}

          {mode === 'snippet' && (
            <>
              {/* Editor Section */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-semibold">Your Code</h2>
                  <LanguageSelector value={language} onChange={setLanguage} />
                </div>

                <CodeEditor
                  value={code}
                  onChange={setCode}
                  language={language}
                  placeholder={`// Paste your ${languageLabel} code here...\n// The AI will analyze it for bugs, security issues, performance, and more!`}
                />

                <div className="flex justify-center">
                  <AnalyzeButton
                    onClick={handleAnalyze}
                    disabled={code.trim().length === 0 || code.length > MAX_CODE_LENGTH}
                    loading={loading}
                  />
                </div>
              </div>

              {/* Error Display */}
              {error && (
                <Alert variant="destructive" className="animate-in fade-in slide-in-from-top-2">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              {/* Loading State */}
              {loading && <LoadingState />}

              {/* Results */}
              {!loading && analysis && (
                <div ref={resultsRef} className="scroll-mt-24">
                  <AnalysisResults analysis={analysis} />
                </div>
              )}
            </>
          )}

          <FooterNote />
        </div>
      </div>
    </div>
  );
}
