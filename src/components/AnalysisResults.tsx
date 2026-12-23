'use client';

import { useState } from 'react';
import { ChevronDown, ChevronRight, Copy, Check } from 'lucide-react';
import { groupFindingsByCategory, type FindingCategory } from '@/core/review/schema';
import type { AnalysisResponse } from '@/types';
import { ScoreBar } from '@/components/ScoreBadge';
import CategoryCard from '@/components/CategoryCard';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { copyToClipboard } from '@/lib/utils';
import { toast } from 'sonner';

interface AnalysisResultsProps {
  analysis: AnalysisResponse;
}

/** The five category cards, in display order. Keyed by core's finding categories. */
const CATEGORY_CONFIG: Record<FindingCategory, { title: string; icon: string }> = {
  bug: { title: 'Bugs', icon: '🐛' },
  security: { title: 'Security', icon: '🔒' },
  performance: { title: 'Performance', icon: '⚡' },
  best_practice: { title: 'Best Practices', icon: '📝' },
  refactoring: { title: 'Refactoring', icon: '♻️' },
};
const CATEGORY_ORDER = Object.keys(CATEGORY_CONFIG) as FindingCategory[];

export default function AnalysisResults({ analysis }: AnalysisResultsProps) {
  const [improvedCodeOpen, setImprovedCodeOpen] = useState(false);
  const [copiedImproved, setCopiedImproved] = useState(false);
  const findingsByCategory = groupFindingsByCategory(analysis.findings);

  const handleCopyImproved = async () => {
    if (!analysis.improvedCode) return;

    const success = await copyToClipboard(analysis.improvedCode);
    if (success) {
      setCopiedImproved(true);
      toast.success('Improved code copied!');
      setTimeout(() => setCopiedImproved(false), 2000);
    } else {
      toast.error('Failed to copy');
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Review source: simulated (Mock provider) results are always labelled as such */}
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground">
        {analysis.simulated && (
          <Badge
            variant="outline"
            className="bg-amber-500/10 text-amber-500 border-amber-500/20"
            title="Produced by the built-in mock reviewer because no AI provider is in use. Illustrative only, not a real AI review."
          >
            Simulated
          </Badge>
        )}
        {analysis.simulated ? (
          <span>Mock reviewer, no AI provider in use: results are illustrative only.</span>
        ) : (
          <span>
            Reviewed by {analysis.provider} <span className="font-mono">{analysis.model}</span>
          </span>
        )}
      </div>

      {/* Overall Score */}
      <ScoreBar score={analysis.overallScore} summary={analysis.summary} />

      {/* Category Cards */}
      <div className="grid gap-4">
        {CATEGORY_ORDER.map((category) => {
          const config = CATEGORY_CONFIG[category];
          const items = findingsByCategory[category];
          return (
            <CategoryCard
              key={category}
              title={config.title}
              icon={config.icon}
              items={items}
              defaultOpen={items.length > 0}
            />
          );
        })}
      </div>

      {/* Improved Code */}
      {analysis.improvedCode && (
        <Card className="bg-card border-border">
          <CardHeader
            className="cursor-pointer hover:bg-muted/50 transition-colors"
            onClick={() => setImprovedCodeOpen(!improvedCodeOpen)}
          >
            <CardTitle className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {improvedCodeOpen ? (
                  <ChevronDown className="h-5 w-5 text-muted-foreground" />
                ) : (
                  <ChevronRight className="h-5 w-5 text-muted-foreground" />
                )}
                <span className="text-2xl">✨</span>
                <span>Improved Code</span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCopyImproved();
                }}
                className="h-8 px-3"
              >
                {copiedImproved ? (
                  <>
                    <Check className="h-4 w-4 mr-2 text-green-500" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4 mr-2" />
                    Copy
                  </>
                )}
              </Button>
            </CardTitle>
          </CardHeader>

          {improvedCodeOpen && (
            <CardContent className="pt-0">
              <pre className="text-sm bg-muted p-4 rounded-md overflow-x-auto border border-border custom-scrollbar max-h-[500px]">
                <code>{analysis.improvedCode}</code>
              </pre>
            </CardContent>
          )}
        </Card>
      )}
    </div>
  );
}
