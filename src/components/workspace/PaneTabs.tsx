'use client';

import { WrapText } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import { pluralise } from '@/lib/format';
import type { FindingView, OpenedFile } from '@/lib/review-model';
import { cn } from '@/lib/utils';

/** `--bars`: `scroll-padding-top` of the page (globals.css), the height of the header, this bar and a file header. */
export const BARS = '[--bars:calc(var(--header-h)+var(--panebar-h)+44px)]';

export type PaneTab = 'source' | 'improved' | 'activity';

/** The tabs a source has, in order. A snippet has no run events, so no Activity. */
export function paneTabs(source: WorkspaceSource, hasActivity: boolean): { value: PaneTab; label: string }[] {
  const tabs: { value: PaneTab; label: string }[] = [{ value: 'source', label: sourceLabel(source) }];
  if (source.kind === 'snippet' && source.improvedCode) tabs.push({ value: 'improved', label: 'Improved version' });
  if (hasActivity) tabs.push({ value: 'activity', label: 'Activity' });
  return tabs;
}

function sourceLabel(source: WorkspaceSource): string {
  switch (source.kind) {
    case 'files':
    case 'files-loading':
    case 'files-error':
      return 'Changes';
    case 'snippet':
      return 'Your code';
    case 'github':
    case 'none':
      return 'Findings by file';
  }
}

/** How much the source tab holds, in a few words; null when that is not known yet. */
function sourceSize(
  source: WorkspaceSource,
  findings: readonly FindingView[],
  openedFiles: readonly OpenedFile[],
  running: boolean,
): string | null {
  switch (source.kind) {
    case 'files': {
      const changed = source.files.filter((file) => file.status !== 'unchanged').length;
      return pluralise(changed || source.files.length, 'file');
    }
    case 'snippet':
      return pluralise(source.code.replace(/\r?\n$/, '').split('\n').length, 'line');
    case 'github':
    case 'none': {
      if (running && openedFiles.length > 0) return `${pluralise(openedFiles.length, 'file')} opened`;
      const files = new Set(findings.flatMap(({ finding }) => (finding.file === null ? [] : [finding.file])));
      return files.size === 0 ? null : `${pluralise(files.size, 'file')} with findings`;
    }
    default:
      return null;
  }
}

/** The bar on top of the source pane: its views on the left, their size and the wrap switch on the right. */
export default function PaneTabs({
  tabs,
  active,
  source,
  findings,
  openedFiles,
  running,
  wrap,
  onWrapChange,
}: {
  tabs: { value: PaneTab; label: string }[];
  active: PaneTab;
  source: WorkspaceSource;
  findings: readonly FindingView[];
  openedFiles: readonly OpenedFile[];
  running: boolean;
  wrap: boolean;
  onWrapChange: (wrap: boolean) => void;
}) {
  const size = active === 'source' ? sourceSize(source, findings, openedFiles, running) : null;
  const hasCode = active !== 'activity' && (source.kind === 'files' || source.kind === 'snippet');

  return (
    <div
      className={cn(
        'sticky top-(--header-h) z-(--z-sticky) flex h-(--panebar-h) items-center justify-between gap-4 border-b border-border bg-surface-code',
        // Always in view, so focus in it must not scroll the page.
        `**:-scroll-mt-(--bars) ${BARS}`,
        // Text ends where the counts in the file headers end; the wrap button brings its own space.
        hasCode ? 'pr-3' : 'pr-3 md:pr-5',
      )}
    >
      {/* The first label starts at the file paths below it. */}
      <TabsList aria-label="Source" className="pl-[calc(var(--gutter-mark)-8px)]">
        {tabs.map(({ value, label }) => (
          <TabsTrigger key={value} value={value}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      <div className="flex min-w-0 items-center gap-2">
        {size !== null && <span className="truncate text-xs text-muted-foreground md:text-sm">{size}</span>}
        {hasCode && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="icon"
                size="sm"
                aria-pressed={wrap}
                aria-label="Wrap long lines"
                className="-my-1 w-8"
                onClick={() => onWrapChange(!wrap)}
              >
                <WrapText aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{wrap ? 'Long lines wrap' : 'Long lines scroll sideways'}</TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );
}
