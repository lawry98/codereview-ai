'use client';

import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { SupportedLanguage, AnalysisResponse, MAX_CODE_LENGTH, SUPPORTED_LANGUAGES } from '@/types';
import { formatTargetLabel } from '@/core/github/url';
import type { ReviewTarget } from '@/core/source/types';
import LanguageSelector from '@/components/LanguageSelector';
import AnalyzeButton from '@/components/AnalyzeButton';
import AnalysisResults from '@/components/AnalysisResults';
import LoadingState from '@/components/LoadingState';
import ReviewTargetForm from '@/components/ReviewTargetForm';
import RunTimeline from '@/components/RunTimeline';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AlertCircle, Code2, GitPullRequest } from 'lucide-react';
import { toast } from 'sonner';
import { Skeleton } from '@/components/ui/skeleton';
import { useReviewRun } from '@/lib/use-review-run';
import { cn } from '@/lib/utils';

// Dynamically import CodeEditor to avoid SSR issues with Prism
const CodeEditor = dynamic(() => import('@/components/CodeEditor'), {
  ssr: false,
  loading: () => <Skeleton className="min-h-[300px] w-full rounded-lg" />,
});

type InputMode = 'github' | 'snippet';

const INPUT_MODES: { value: InputMode; label: string; icon: typeof Code2 }[] = [
  { value: 'github', label: 'GitHub PR or repo', icon: GitPullRequest },
  { value: 'snippet', label: 'Paste code', icon: Code2 },
];

export default function Home() {
  const [mode, setMode] = useState<InputMode>('github');
  const run = useReviewRun();
  const [runLabel, setRunLabel] = useState<string | undefined>(undefined);
  // Bumped on every start so the timeline scrolls into view once it has rendered.
  const [runStarts, setRunStarts] = useState(0);
  const timelineRef = useRef<HTMLDivElement>(null);

  const [code, setCode] = useState('');
  const [language, setLanguage] = useState<SupportedLanguage>('javascript');
  const [loading, setLoading] = useState(false);
  const [analysis, setAnalysis] = useState<AnalysisResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const languageLabel = SUPPORTED_LANGUAGES.find((l) => l.value === language)?.label ?? language;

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

  const handleStartRun = (url: string, target: ReviewTarget) => {
    setRunLabel(formatTargetLabel(target));
    run.start(url);
    setRunStarts((count) => count + 1);
  };

  // With no events, RunTimeline renders nothing useful, so failures before the stream (400/413/429/500 JSON replies,
  // network errors, a stream with no events) are shown here. Once events exist, RunTimeline shows its own
  // "Run interrupted" alert, so the reason is added as plain text instead of a second alert.
  const hasRunEvents = run.events.length > 0;
  const showTimeline = hasRunEvents || run.status === 'running';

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
    setLoading(true);

    try {
      const response = await fetch('/api/analyze', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ code, language }),
      });

      const data = await response.json();

      if (!response.ok) {
        if (response.status === 429) {
          setError(data.error);
          toast.error('Rate limit reached');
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
        toast.info(`${remaining} ${remaining === 1 ? 'analysis' : 'analyses'} remaining today`);
      }
    } catch (err) {
      console.error('Analysis error:', err);
      setError('Failed to connect to the server. Please try again.');
      toast.error('Connection error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-background">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        {/* Hero Section */}
        <div className="text-center mb-12">
          <h1 className="text-4xl md:text-5xl font-bold mb-4 bg-gradient-to-r from-primary to-blue-400 bg-clip-text text-transparent">
            CodeReview AI
          </h1>
          <p className="text-xl text-muted-foreground max-w-2xl mx-auto">
            Point an AI agent at a GitHub pull request or repository and watch it review the code live, or
            paste a snippet for instant feedback on bugs, security, performance, and best practices
          </p>
        </div>

        {/* Main Content */}
        <div className="max-w-5xl mx-auto space-y-8">
          {/* Input mode switch */}
          <div className="flex justify-center">
            <div
              role="group"
              aria-label="Review input"
              className="inline-flex rounded-lg border border-border bg-muted/40 p-1"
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

          {mode === 'github' && (
            <>
              <ReviewTargetForm
                running={run.status === 'running'}
                onSubmit={handleStartRun}
                onCancel={run.cancel}
              />

              {run.error && !hasRunEvents && (
                <Alert variant="destructive" className="animate-in fade-in slide-in-from-top-2">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{run.error}</AlertDescription>
                </Alert>
              )}

              <div ref={timelineRef} className="scroll-mt-24 space-y-2">
                {showTimeline && <RunTimeline events={run.events} status={run.status} label={runLabel} />}
                {run.error && hasRunEvents && (
                  <p className="text-sm text-muted-foreground">Details: {run.error}</p>
                )}
              </div>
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
        </div>
      </div>
    </div>
  );
}
