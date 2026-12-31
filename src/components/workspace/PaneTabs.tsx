'use client';

import { WrapText } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { pluralise } from '@/lib/format';
import type { FindingView, OpenedFile } from '@/lib/review-model';
import { cn } from '@/lib/utils';
import { hasDiff, type WorkspaceSource } from '@/lib/workspace-source';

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
      return hasDiff(source) ? 'Changes' : 'Findings by file';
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
  if (source.kind === 'github' && source.reviewed !== null && hasDiff(source)) {
    const { files, moreFiles } = source.reviewed;
    return moreFiles ? `First ${pluralise(files.length, 'file')}` : pluralise(files.length, 'file');
  }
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
  onPress,
}: {
  tabs: { value: PaneTab; label: string }[];
  active: PaneTab;
  source: WorkspaceSource;
  findings: readonly FindingView[];
  openedFiles: readonly OpenedFile[];
  running: boolean;
  wrap: boolean;
  onWrapChange: (wrap: boolean) => void;
  /** A tab was pressed, also the one that is open: whoever does that wants to stay there. */
  onPress: (tab: PaneTab) => void;
}) {
  const size = active === 'source' ? sourceSize(source, findings, openedFiles, running) : null;
  const hasCode = active !== 'activity' && (source.kind === 'files' || source.kind === 'snippet' || hasDiff(source));

  return (
    <div
      className={cn(
        'stays-in-view sticky top-(--header-h) z-(--z-sticky) flex min-h-(--panebar-h) flex-wrap items-center justify-between gap-x-4 border-b border-border bg-surface-code short:static',
        // The icon of the wrap button ends at the pane's right edge, and the button goes a little past it.
        hasCode ? 'pr-[calc(var(--pane-end)-8px)]' : 'pr-(--pane-end)',
      )}
    >
      {/*
        The first label starts at the file paths below it. With larger text the rest goes below the tabs. Beside the sheet
        a tab has narrower sides, so that the splitter has 24px here.
      */}
      <TabsList
        aria-label="Source"
        className="h-auto self-stretch pl-[calc(var(--gutter-mark)-8px)] lg:gap-3.5 lg:pl-[calc(var(--gutter-mark)-5px)]"
      >
        {tabs.map(({ value, label }) => (
          <TabsTrigger key={value} value={value} className="lg:px-[5px]" onClick={() => onPress(value)}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      <div className="ml-auto flex min-w-0 items-center gap-2">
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
