'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { Severity } from '@/core/review/schema';
import type { ReviewTarget } from '@/core/source/types';
import AccountReviewLoader from '@/components/account/review/AccountReviewLoader';
import ActivityView from '@/components/activity/LazyActivityView';
import FooterNote from '@/components/shell/FooterNote';
import { findingMarkdown } from '@/components/source/finding-markdown';
import ImprovedCode from '@/components/source/LazyImprovedCode';
import SourcePane from '@/components/source/SourcePane';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import Announcer from '@/components/workspace/Announcer';
import FilterBar, { hasFilters, type FilterName } from '@/components/workspace/FilterBar';
import FindingBar from '@/components/workspace/FindingBar';
import FindingsList from '@/components/workspace/FindingsList';
import LeftOutList from '@/components/workspace/LeftOutList';
import PaneTabs, { paneTabs, type PaneTab } from '@/components/workspace/PaneTabs';
import PlantedBugsList from '@/components/workspace/PlantedBugsList';
import Readout from '@/components/workspace/Readout';
import { EndNote, ReviewIdentity } from '@/components/workspace/ReviewSheet';
import RunDetails from '@/components/workspace/RunDetails';
import RunStatusBlock from '@/components/workspace/RunStatusBlock';
import SheetTools from '@/components/workspace/SheetTools';
import Splitter from '@/components/workspace/Splitter';
import type { Handled } from '@/components/workspace/handled';
import { useModule } from '@/components/workspace/use-module';
import { usePlantedBugs } from '@/components/workspace/use-planted-bugs';
import {
  clearHashFinding,
  resolveSelection,
  setHashFinding,
  useHashFinding,
} from '@/components/workspace/use-selection';
import { useSheetWidth } from '@/components/workspace/use-sheet-width';
import { useShortcuts, useShortcutsEnabled } from '@/components/workspace/use-shortcuts';
import type { ReviewOwnership, WorkspaceAccount } from '@/components/workspace/workspace-account';
import { DESKTOP_QUERY } from '@/hooks/use-media-query';
import { SEVERITY_LABELS } from '@/lib/categories';
import { formatShortLocation, pluralise } from '@/lib/format';
import { notify } from '@/lib/notify';
import type { PlantedBugs } from '@/lib/planted-bugs';
import {
  filterFindings,
  filterOptions,
  judgedScore,
  NO_FILTERS,
  type FindingFilters,
  type FindingView,
  type OpenedFile,
  type ReviewModel,
  type StatusOf,
} from '@/lib/review-model';
import { cn, copyToClipboard } from '@/lib/utils';
import type { WorkspaceSource } from '@/lib/workspace-source';

export type { WorkspaceSource };

export interface ReviewWorkspaceProps {
  model: ReviewModel;
  title: string;
  /** Null for a snippet, and for an old recording that did not save one. */
  target: ReviewTarget | null;
  source: WorkspaceSource;
  /** How the events on screen are being produced. */
  playback: 'live' | 'replay' | 'saved';
  replaySpeed?: number;
  /**
   * `Date.now()` in the browser when the live run or snippet request was started, for the elapsed time
   * (`useElapsed`). It comes from the page, so the clock goes on when the workspace is left and opened again. Absent or
   * null: no elapsed time (replays and saved runs).
   */
  startedAt?: number | null;
  shareId: string | null;
  /** A live run that ended without being saved, so there is no link to it. */
  notSaved?: boolean;
  /** A live run that was saved: whether it is in the reviews of the account that started it. */
  inHistory?: boolean;
  /** Why a replay did not start. */
  replayError?: string | null;
  /** Demo examples only: what was planted in the code. It is shown once the review is finished. */
  planted?: PlantedBugs | null;
  /** `/r/[id]` only. */
  saved?: { kind: 'demo' | 'shared'; createdAt: string; expiresAt: string | null };
  actions: {
    newReview: { label: string; onClick?: () => void; href?: string };
    /** A live run, or a snippet request that can be aborted. */
    onStop?: () => void;
    /** A replay. */
    onSkip?: () => void;
    onReplay?: () => void;
    /** The visitor is about to press Replay: time to load what it needs. */
    onReplaySoon?: () => void;
    onRunAgain?: () => void;
    /** A snippet. */
    onEditCode?: () => void;
  };
}

const SHEET_ID = 'review-summary';

const loadShortcutsDialog = () => import('@/components/workspace/ShortcutsDialog');

/** A selection that has to be brought into view. A new object is a new request, even for the same finding. */
interface Reveal {
  /** A finding, or a planted bug. */
  id: string;
  /** Scroll the source to it. Not when it was chosen there. */
  source: boolean;
  /** Where focus goes: its row, its note, or nowhere. */
  focus: 'row' | 'note' | null;
}

/**
 * A review, from its first event to its saved result: the marked-up listing. The left sheet lists the findings by
 * severity, the pane shows them where they are, and one selection moves both. The sheet scrolls by itself; the pane
 * scrolls with the window. Below 1024px the two stand in one column and a bar at the bottom walks the findings.
 */
export default function ReviewWorkspace({
  model,
  title,
  target,
  source,
  playback,
  replaySpeed,
  startedAt = null,
  shareId,
  notSaved = false,
  inHistory,
  replayError = null,
  planted = null,
  saved,
  actions,
}: ReviewWorkspaceProps) {
  const running = model.phase === 'running';

  // What the owner of this review sees besides it. Null for everybody else, and until it is there.
  const [account, setAccount] = useState<WorkspaceAccount | null>(null);
  const [ownership, setOwnership] = useState<ReviewOwnership | null>(null);

  const [filters, setFilters] = useState<FindingFilters>(NO_FILTERS);
  // The statuses as they were when a filter last changed: a finding that is resolved while only open ones are listed
  // stays where it is, or its note would close under the pointer.
  const [filteredBy, setFilteredBy] = useState<{ statusOf: StatusOf } | null>(null);
  if (account === null && filteredBy !== null) {
    // The notes went with the sign-in. Nothing of them stays behind, and a filter by them would hide findings for good.
    setFilteredBy(null);
    if (filters.handled.size > 0) setFilters({ ...filters, handled: NO_FILTERS.handled });
  }
  const filtered = hasFilters(filters);
  const visible = useStableList(
    useMemo(() => filterFindings(model, filters, filteredBy?.statusOf), [model, filters, filteredBy]),
    sameItem,
  );
  const openedFiles = useStableList(model.openedFiles, sameOpenedFile);
  // The numbers in a menu say what a choice would show, and that goes by the statuses of now.
  const options = useMemo(() => filterOptions(model, filters, account?.statusOf), [model, filters, account]);

  const hashId = useHashFinding();
  const selectedId = resolveSelection(model, visible, hashId, playback !== 'saved');
  const isVisible = (id: string) => visible.some((view) => view.finding.id === id);
  const isLeftOut = (id: string) => model.leftOut.some((view) => view.finding.id === id);

  const [wrap, setWrap] = useState(true);
  // Files stand in path order while a run goes on, and stay there when it ends: what is being read does not move.
  const [ranHere, setRanHere] = useState(running);
  if (running && !ranHere) setRanHere(true);

  // Null until the visitor picks a tab, or does something that needs one. A GitHub review starts without its diff, and may
  // have none, so until it has found something the steps of the run are what there is to see.
  const [chosenTab, setTab] = useState<PaneTab | null>(null);
  const tabs = paneTabs(source, model.timeline !== null);
  const firstTab: PaneTab = source.kind === 'github' && ranHere && model.tally.reported === 0 ? 'activity' : 'source';
  const wantedTab = chosenTab ?? firstTab;
  const tab = tabs.some(({ value }) => value === wantedTab) ? wantedTab : 'source';
  /** A new one closes nothing the reader opened by hand: Replay and Run again start with a pane of their own. */
  const [attempt, setAttempt] = useState(0);

  // A link to a dropped finding opens the list it is in, until the visitor opens or closes that list.
  const [leftOutChosen, setLeftOutOpen] = useState<boolean | null>(null);
  const leftOutOpen = leftOutChosen ?? (hashId !== null && isLeftOut(hashId) && !isVisible(hashId));

  const bugs = usePlantedBugs(planted, model);

  const [note, setNote] = useState<{ text: string } | null>(null);
  const say = useCallback((text: string) => setNote({ text }), []);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const shortcutsOpener = useRef<HTMLElement | null>(null);
  const showShortcuts = () => {
    shortcutsOpener.current = document.activeElement as HTMLElement | null;
    setShortcutsOpen(true);
  };
  const shortcuts = useModule(shortcutsOpen, loadShortcutsDialog, (error) => {
    console.error('The list of shortcuts could not be loaded:', error);
    setShortcutsOpen(false);
    void notify('error', 'The list of shortcuts could not be loaded. Try again.');
  });
  const shortcutsEnabled = useShortcutsEnabled();
  const { style: widthStyle } = useSheetWidth();

  const sheetRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const paneRef = useRef<HTMLElement>(null);

  /* ---- Selection ---- */

  const [reveal, setReveal] = useState<Reveal | null>(null);
  const focusInNote = useRef(false);
  /** The last address this component has dealt with: its own changes, and those of Back and links once handled. */
  const handledHash = useRef<string | null>(null);

  const select = useCallback((id: string, history: 'push' | 'replace', how: Omit<Reveal, 'id'>) => {
    handledHash.current = id;
    setHashFinding(id, history);
    setTab('source');
    setReveal({ id, ...how });
  }, []);

  const openRow = useCallback(
    (id: string, byKeyboard: boolean) => select(id, 'push', { source: true, focus: byKeyboard ? 'note' : null }),
    [select],
  );
  /** Where the finding pressed in the source stood in the window. */
  const pressed = useRef<{ id: string; top: number } | null>(null);
  // The line that was pressed gives way to the note, so a press of the keyboard goes along to it.
  const selectInSource = useCallback(
    (id: string, byKeyboard: boolean) => {
      const line = findSource(paneRef.current, id);
      pressed.current = line === null ? null : { id, top: line.getBoundingClientRect().top };
      select(id, 'push', { source: false, focus: byKeyboard ? 'note' : null });
    },
    [select],
  );

  /** Moves along the list, from the row that has focus if there is one. */
  const step = (by: 1 | -1, focus: Reveal['focus']) => {
    const from = rowId(listRef.current, document.activeElement) ?? selectedId;
    const index = visible.findIndex((view) => view.finding.id === from);
    const next = visible[index === -1 ? 0 : index + by];
    if (next !== undefined) select(next.finding.id, 'replace', { source: true, focus });
    return next;
  };

  const stepByKey = (by: 1 | -1) => step(by, paneRef.current?.contains(document.activeElement) ? 'note' : 'row');

  /** From the bar, where focus stays on the button: say where it went. */
  const stepByBar = (by: 1 | -1) => {
    const next = step(by, null);
    if (next === undefined) return;
    const { finding } = next;
    const place = finding.file === null ? null : formatShortLocation(finding.file, finding.line);
    const position = `${visible.indexOf(next) + 1} of ${visible.length}`;
    setNote({ text: [position, SEVERITY_LABELS[finding.severity], place].filter(Boolean).join(', ') });
  };

  /** Shows a finding named elsewhere (Activity, "Merged into f1"), wherever it is now. */
  const openFinding = (id: string) => {
    if (!isVisible(id)) {
      if (isLeftOut(id)) {
        setLeftOutOpen(true);
        setReveal({ id, source: false, focus: 'row' });
        return;
      }
      if (!model.kept.some((view) => view.finding.id === id)) return;
      setFilters(NO_FILTERS);
    }
    select(id, 'push', { source: true, focus: 'note' });
  };

  const showPlantedLines = (id: string) => {
    setTab('source');
    setReveal({ id, source: true, focus: null });
  };

  // The note that was open closes, and everything below it moves up: what was pressed stays under the pointer.
  useLayoutEffect(() => {
    const before = pressed.current;
    pressed.current = null;
    if (before === null) return;
    const line = findSource(paneRef.current, before.id);
    if (line === null) return;
    const moved = line.getBoundingClientRect().top - before.top;
    const scroll = moved + hiddenPart(findNote(paneRef.current, before.id), moved);
    if (Math.abs(scroll) >= 1) window.scrollBy(0, scroll);
  }, [reveal]);

  useEffect(() => {
    if (reveal === null) return;
    const { id, source: scrollSource, focus } = reveal;
    const row = findRow(listRef.current, id) ?? findLeftOutRow(sheetRef.current, id);
    if (row !== null) scrollSheetTo(sheetRef.current, row);
    if (scrollSource) scrollSourceTo(paneRef.current, id);
    if (focus === 'note' && focusNote(paneRef.current, id)) return;
    if (focus !== null && row !== null) focusRow(row, { show: !scrollSource });
  }, [reveal]);

  // The address changed without us: the page opened with a hash, or the visitor went Back.
  useEffect(() => {
    if (hashId === handledHash.current) return;
    handledHash.current = hashId;
    if (hashId === null || selectedId === null) return;
    const target = model.leftOut.find((view) => view.finding.id === hashId)?.mergedInto;
    if (selectedId !== hashId && selectedId !== target) {
      // A dropped finding is in "Left out", and the browser has gone there. It moves the window too, for nothing.
      if (isWide()) requestAnimationFrame(() => window.scrollTo(0, 0));
      return;
    }
    const row = findRow(listRef.current, selectedId);
    if (row !== null) scrollSheetTo(sheetRef.current, row);
    const had = document.activeElement;
    const wasInNote = focusInNote.current;
    // After the browser has restored the scroll position it kept for this entry. It also takes the focus away then,
    // because the finding in the address is nothing that can have it.
    requestAnimationFrame(() => {
      scrollSourceTo(paneRef.current, selectedId);
      // Whoever was in the note of the finding before goes on in this one.
      if (wasInNote && focusedNote(paneRef.current) !== selectedId) focusNote(paneRef.current, selectedId);
      else if (document.activeElement === document.body && had instanceof HTMLElement) had.focus({ preventScroll: true });
    });
  }, [hashId, selectedId, model.leftOut]);

  // Findings of a new run get the same ids: a selection from before must not pick one of them as it lands.
  useEffect(() => {
    if (running) clearHashFinding();
  }, [running]);

  // The first finding of a run opens in the pane, once, for a visitor who is still at the top. Nothing moves after that.
  const followed = useRef(false);
  useEffect(() => {
    if (!ranHere || selectedId === null || followed.current) return;
    followed.current = true;
    if (isWide() && window.scrollY === 0) scrollSourceTo(paneRef.current, selectedId);
  }, [ranHere, selectedId]);

  /* ---- Filters ---- */

  const applyFilters = (next: FindingFilters) => {
    const shown = filterFindings(model, next, account?.statusOf);
    setFilters(next);
    setFilteredBy(account && { statusOf: account.statusOf });
    setNote({ text: hasFilters(next) ? `${pluralise(shown.length, 'finding')} shown` : 'All findings shown' });
    // The address still names the finding that an empty list left without a row.
    if (shown.length === 0 || shown.some((view) => view.finding.id === (selectedId ?? hashId))) return;
    // On small screens the source is below the list, and the visitor is at the list.
    select(shown[0].finding.id, 'replace', { source: isWide(), focus: null });
  };
  const toggleFilter = (name: FilterName, value: string) => {
    const values = new Set<string>(filters[name]);
    if (!values.delete(value)) values.add(value);
    applyFilters({ ...filters, [name]: values });
  };
  const clearFilters = () => {
    applyFilters(NO_FILTERS);
    // The button that did this goes with the filters: the list takes its focus.
    const was = selectedId ?? hashId;
    const stays = model.kept.some((view) => view.finding.id === was);
    const back = stays ? was : model.kept[0]?.finding.id;
    if (back != null) setReveal({ id: back, source: !stays && isWide(), focus: 'row' });
  };

  /* ---- Pane ---- */

  const tabScroll = useRef<Partial<Record<PaneTab, number>>>({});
  const focusTab = useRef(false);
  const shownTab = useRef(tab);
  /** Set when the visitor asked for the tab, with where the window was: the shorter page of a new tab may move it. */
  const asked = useRef<number | null>(null);
  const changeTab = (next: PaneTab) => {
    asked.current = window.scrollY;
    tabScroll.current[tab] = window.scrollY;
    setTab(next);
  };
  useLayoutEffect(() => {
    const from = asked.current;
    asked.current = null;
    if (shownTab.current === tab) return;
    shownTab.current = tab;
    const pane = paneRef.current;
    if (pane === null) return;
    // Each tab keeps its place. One that is new starts with its first row, right under the bar with its name: beside the
    // sheet only when that is out of view, below the sheet always, because the pane is a screen of its own there.
    const paneTop = pane.getBoundingClientRect().top + window.scrollY - headerHeight(pane);
    const first = from !== null && !isWide() ? paneTop : Math.min(from ?? window.scrollY, paneTop);
    const place = tabScroll.current[tab] ?? first;
    if (Math.abs(place - window.scrollY) >= 1) window.scrollTo(0, place);
    if (focusTab.current) {
      pane.querySelector<HTMLElement>('[role="tab"][data-state="active"]')?.focus({ preventScroll: true });
    }
    focusTab.current = false;
  }, [tab]);

  const toggleActivity = () => {
    if (model.timeline === null) return;
    // What has focus in the pane is about to go: its tab takes over.
    focusTab.current = paneRef.current?.contains(document.activeElement) === true;
    changeTab(tab === 'activity' ? 'source' : 'activity');
  };

  const copySelected = async () => {
    const finding = visible.find((view) => view.finding.id === selectedId)?.finding;
    if (finding === undefined) return;
    const { fixedCode } = finding;
    if (await copyToClipboard(fixedCode || findingMarkdown(finding))) {
      void notify('success', fixedCode ? 'Code copied' : 'Finding copied');
    } else {
      void notify('error', 'Your browser blocked copying. Select the text and copy it by hand.');
    }
  };

  /** The finding that has the focus, in the list or in the source. It need not be the selected one. */
  const markCurrent = (status: Handled) => {
    const id = focusedFinding(listRef.current, paneRef.current) ?? selectedId;
    if (id !== null) account?.toggleStatus(id, status);
  };

  useShortcuts(shortcutsEnabled, {
    j: () => void stepByKey(1),
    k: () => void stepByKey(-1),
    c: () => void copySelected(),
    a: toggleActivity,
    '?': showShortcuts,
    ...(account !== null && { r: () => markCurrent('resolved'), d: () => markCurrent('dismissed') }),
  });

  /* ---- Focus ---- */

  // A control that disappears while it has focus (Stop when the review ends, Replay when it starts) leaves the keyboard
  // nowhere. The title takes over. Nothing moves for a visitor whose focus was elsewhere.
  const focusInSheet = useRef(false);
  useEffect(() => {
    if (!focusInSheet.current || document.activeElement !== document.body) return;
    sheetRef.current?.querySelector('h1')?.focus({ preventScroll: true });
  }, [model.phase]);

  /* ---- Actions that start over ---- */

  const startOver = (action: (() => void) | undefined) =>
    action &&
    (() => {
      clearHashFinding();
      setFilters(NO_FILTERS);
      setTab(null);
      tabScroll.current = {};
      setLeftOutOpen(null);
      bugs.setOpen(false);
      setAttempt((current) => current + 1);
      followed.current = false;
      if (window.scrollY > 0) window.scrollTo(0, 0);
      action();
    });
  const sheetActions: ReviewWorkspaceProps['actions'] = {
    ...actions,
    // On the page of one's own review, "your own code" would be somebody else's words.
    newReview: ownership?.isOwn ? { ...actions.newReview, label: 'New review' } : actions.newReview,
    onReplay: startOver(actions.onReplay),
    onRunAgain: startOver(
      actions.onRunAgain ?? (ownership?.isOwn && model.phase === 'failed' ? (ownership.onRunAgain ?? undefined) : undefined),
    ),
  };

  const finished = model.phase === 'done' || model.phase === 'stopped_early';
  const partial = !running && !finished;
  const anyFinding = model.kept.length + model.leftOut.length > 0;

  return (
    <div
      data-phase={model.phase}
      style={widthStyle}
      className="lg:grid lg:grid-cols-[var(--sheet-w)_0_minmax(0,1fr)] lg:items-start"
    >
      <aside
        ref={sheetRef}
        id={SHEET_ID}
        aria-label="Review summary"
        onFocus={() => {
          focusInSheet.current = true;
        }}
        onBlur={() => {
          focusInSheet.current = false;
        }}
        className={cn(
          '@container/sheet flex min-w-0 flex-col',
          'lg:sheet-scroll lg:stays-in-view lg:sticky lg:top-(--header-h) lg:h-[calc(100dvh-var(--header-h))]',
          // Its edge is a shadow inside it, not a border, so the selected row can cover it.
          'lg:shadow-[inset_-1px_0_0_var(--border)]',
          // Focus must not land under the tool row and the filters, which stick inside the sheet.
          'lg:scroll-pt-[calc(var(--bars)+var(--tools-h,var(--panebar-h))+var(--panebar-h))]',
          account?.sheet != null && 'lg:scroll-pb-11',
        )}
      >
        <SheetTools running={running} offerRunAgain={finished} shareId={ownership?.isDeleted ? null : shareId} actions={sheetActions} />
        {replayError !== null && (
          <p role="alert" className="shrink-0 px-4 pt-3 text-sm text-destructive md:px-5">
            {replayError}
          </p>
        )}
        <ReviewIdentity
          model={model}
          title={title}
          target={target}
          source={source}
          playback={playback}
          saved={saved}
          isOwn={ownership?.isOwn}
        />
        {model.live !== null && (
          <RunStatusBlock
            live={model.live}
            reported={model.tally.reported}
            playback={playback}
            replaySpeed={replaySpeed}
            startedAt={playback === 'live' ? startedAt : null}
          />
        )}
        <EndNote model={model} playback={playback} onRunAgain={sheetActions.onRunAgain} />
        {bugs.shown !== null && (
          <div className="mt-2.5 shrink-0 px-2.5 md:px-3.5">
            <PlantedBugsList
              planted={bugs.shown}
              found={bugs.found}
              open={bugs.open}
              onOpenChange={bugs.setOpen}
              onShowLines={source.kind === 'files' ? ({ id }) => showPlantedLines(id) : null}
              onOpenFinding={openFinding}
            />
          </div>
        )}

        <h2 className={partial && anyFinding ? 'px-4 pt-3.5 text-sm font-semibold md:px-5' : 'sr-only'}>
          {partial && anyFinding ? 'Found before it stopped' : 'Findings'}
        </h2>
        {(anyFinding || finished) && (
          <Readout
            counts={model.counts}
            options={options.severity}
            selected={filters.severity}
            score={judgedScore(model)}
            simulated={model.simulated}
            onToggle={(severity: Severity) => toggleFilter('severity', severity)}
          />
        )}
        {anyFinding && (
          <FilterBar
            options={options}
            filters={filters}
            shown={visible.length}
            arriving={model.live?.stage === 'starting' || model.live?.stage === 'reviewing'}
            onToggle={toggleFilter}
            onClear={clearFilters}
          />
        )}
        {visible.length > 0 ? (
          <FindingsList
            ref={listRef}
            findings={visible}
            source={source}
            selectedId={selectedId}
            landing={running}
            account={account}
            onOpen={openRow}
            onStep={(by) => void step(by, 'row')}
          />
        ) : (
          <EmptyList model={model} filtered={filtered} spaced={!anyFinding} onClear={clearFilters} />
        )}
        {account?.sheet}
        {!running && ownership?.notice}
        <div className="shrink-0 pt-2 pr-2.5 pb-5 pl-2 empty:hidden md:pr-3.5 md:pl-3">
          <LeftOutList
            leftOut={model.leftOut}
            tally={model.tally}
            open={leftOutOpen}
            listed={isVisible}
            onOpenChange={setLeftOutOpen}
            onOpenFinding={openFinding}
          />
          <RunDetails
            model={model}
            saved={saved}
            notSaved={notSaved || ownership?.isDeleted}
            listed={ownership?.text}
          />
        </div>
        <div className="mt-auto shrink-0 px-4 pt-4 pb-3.5 md:px-5 pointer-coarse:max-lg:hidden">
          {/* Nobody presses a key on a screen without a keyboard. */}
          <p className="text-xs text-muted-foreground lg:mb-1.5 pointer-coarse:hidden">
            <Button type="button" variant="link" size="sm" onClick={showShortcuts}>
              Keyboard shortcuts
            </Button>
          </p>
          <FooterNote className="max-lg:hidden" />
        </div>
      </aside>

      <Splitter controls={SHEET_ID} />

      <section
        ref={paneRef}
        aria-label="Source"
        onFocus={() => {
          focusInNote.current = focusedNote(paneRef.current) !== null;
        }}
        onBlur={() => {
          focusInNote.current = false;
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return;
          const id = (event.target as Element).closest('[data-finding-id]')?.getAttribute('data-finding-id');
          const row = id == null ? null : findRow(listRef.current, id);
          if (row === null) return;
          event.preventDefault();
          scrollSheetTo(sheetRef.current, row);
          focusRow(row, { show: true });
        }}
        // At least a window high, so its tabs can stand at the top of the window whatever they hold.
        className="min-h-[calc(100dvh-var(--header-h))] min-w-0 bg-surface-code max-lg:border-t max-lg:border-border"
      >
        <Tabs value={tab} onValueChange={(value) => changeTab(value as PaneTab)}>
          <PaneTabs
            tabs={tabs}
            active={tab}
            source={source}
            findings={visible}
            openedFiles={openedFiles}
            running={running}
            wrap={wrap}
            onWrapChange={setWrap}
            onPress={setTab}
          />
          {/*
            The source stays mounted, so what was unfolded is still open when Activity is closed. The panels are no tab
            stops: they hold controls of their own, and the browser would scroll to the middle of a long one.
          */}
          <TabsContent value="source" forceMount hidden={tab !== 'source'} tabIndex={-1}>
            <h2 className="sr-only">{tabs[0].label}</h2>
            <SourcePane
              key={attempt}
              source={source}
              findings={visible}
              marks={bugs.marks}
              openRequest={reveal}
              filtered={filtered}
              openedFiles={openedFiles}
              selectedId={selectedId}
              onSelect={selectInSource}
              running={running}
              failed={model.phase === 'failed'}
              wrap={wrap}
              order={ranHere ? 'path' : 'severity'}
              account={account}
            />
          </TabsContent>
          {/*
            `forceMount`, and the content by hand: Radix adds it a moment after the panel, when the page has already been
            scrolled to the tab's place, and is too short for it.
          */}
          {source.kind === 'snippet' && source.improvedCode && (
            <TabsContent value="improved" forceMount hidden={tab !== 'improved'} tabIndex={-1}>
              {tab === 'improved' && (
                <>
                  <h2 className="sr-only">Improved version</h2>
                  <ImprovedCode
                    original={source.code}
                    improved={source.improvedCode}
                    language={source.language}
                    wrap={wrap}
                  />
                </>
              )}
            </TabsContent>
          )}
          {model.timeline !== null && (
            <TabsContent
              value="activity"
              forceMount
              hidden={tab !== 'activity'}
              tabIndex={-1}
              // Whoever uses something in here has chosen to be here: the first finding does not take it away.
              onFocus={() => setTab('activity')}
              onPointerDown={() => setTab('activity')}
            >
              {tab === 'activity' && (
                <>
                  <h2 className="sr-only">Activity</h2>
                  <ActivityView timeline={model.timeline} running={running} onOpenFinding={openFinding} />
                </>
              )}
            </TabsContent>
          )}
        </Tabs>
      </section>

      {/* In one column the end of the page is here, not between the summary and the code. */}
      <FooterNote className="-mt-px border-t border-border px-4 pt-3 pb-3.5 md:px-5 lg:hidden" />
      {visible.length > 0 && (
        <FindingBar
          position={visible.findIndex((view) => view.finding.id === selectedId) + 1}
          count={visible.length}
          onStep={stepByBar}
          onList={() => {
            const row = selectedId === null ? null : findRow(listRef.current, selectedId);
            if (row === null) return;
            row.scrollIntoView({ block: 'center' });
            focusRow(row, { show: false });
          }}
        />
      )}
      <Announcer model={model} playback={playback} note={note} />
      {shortcuts !== null && (
        <shortcuts.default
          open={shortcutsOpen}
          enabled={shortcutsEnabled}
          hasActivity={model.timeline !== null}
          hasAccount={account !== null}
          opener={shortcutsOpener}
          onOpenChange={setShortcutsOpen}
        />
      )}
      {shareId !== null && (
        <AccountReviewLoader
          key={shareId}
          shareId={shareId}
          running={running}
          target={target}
          findings={model.kept}
          mode={model.multiAgent ? 'multi-agent' : 'single-agent'}
          inHistory={inHistory}
          onChange={setAccount}
          onOwnership={setOwnership}
          onSay={say}
        />
      )}
    </div>
  );
}

/** What stands in place of the list when it has no rows. */
function EmptyList({
  model,
  filtered,
  spaced,
  onClear,
}: {
  model: ReviewModel;
  filtered: boolean;
  /** Nothing but the readout is above it. */
  spaced: boolean;
  onClear: () => void;
}) {
  const boxClasses = cn('shrink-0 border-y border-border px-4 py-3.5 md:px-5', spaced && 'mt-3.5');
  if (filtered) {
    return (
      <div className={boxClasses}>
        <p>No findings match these filters.</p>
        <Button type="button" variant="outline" size="sm" className="mt-2.5" onClick={onClear}>
          Clear filters
        </Button>
      </div>
    );
  }
  const noteClasses = 'shrink-0 px-4 pt-3.5 text-sm text-muted-foreground md:px-5';
  switch (model.phase) {
    case 'running':
      return (
        // In one column the pane begins right below it.
        <p className={cn(noteClasses, 'max-lg:pb-3.5')}>
          {model.timeline === null
            ? 'Findings appear here when the review is done.'
            : 'Findings appear here as they are reported.'}
        </p>
      );
    case 'done':
      // Patterns that did not match say nothing about the code.
      return (
        <p className={boxClasses}>
          {model.simulated ? 'The Mock provider reported nothing.' : 'No issues found.'}
        </p>
      );
    case 'stopped_early':
      // It did not read everything, so it cannot say that there are none.
      return <p className={boxClasses}>No issues were reported before it stopped.</p>;
    default:
      return <p className={noteClasses}>No findings were reported before it stopped.</p>;
  }
}

/* ---- Lists that keep their identity ------------------------------------------------------------------------------- */

/** The previous array while its items are the same, so a run's many events do not render rows they do not change. */
function useStableList<T>(next: readonly T[], same: (a: T, b: T) => boolean): readonly T[] {
  const [kept, setKept] = useState(next);
  if (kept === next) return kept;
  if (kept.length === next.length && kept.every((item, index) => same(item, next[index]))) return kept;
  setKept(next);
  return next;
}

const sameItem = (a: FindingView, b: FindingView) => a === b;
const sameOpenedFile = (a: OpenedFile, b: OpenedFile) =>
  a.path === b.path && a.startLine === b.startLine && a.endLine === b.endLine && a.reading === b.reading;

/* ---- Rows, notes and scrolling ------------------------------------------------------------------------------------ */

/** The sheet and the source stand side by side. Read when something happens; the layout itself is CSS. */
function isWide(): boolean {
  return window.matchMedia?.(DESKTOP_QUERY).matches ?? false;
}

// Ids come from the event stream, so they are compared with the attribute's value and never put into a selector.
function byFindingId(root: HTMLElement | null, attribute: string, id: string): HTMLElement | null {
  const elements = root?.querySelectorAll<HTMLElement>(`[${attribute}]`) ?? [];
  return [...elements].find((element) => element.getAttribute(attribute)?.split(' ').includes(id)) ?? null;
}

const findRow = (list: HTMLElement | null, id: string) => byFindingId(list, 'data-finding-id', id);
const findLeftOutRow = (sheet: HTMLElement | null, id: string) => byFindingId(sheet, 'data-dropped-finding-id', id);

/** The finding of the row that holds `element`. */
function rowId(list: HTMLElement | null, element: Element | null): string | null {
  if (element === null || !list?.contains(element)) return null;
  return element.closest('[data-finding-id]')?.getAttribute('data-finding-id') ?? null;
}

/** The finding whose row, line or note has the focus. */
function focusedFinding(list: HTMLElement | null, pane: HTMLElement | null): string | null {
  return rowId(list, document.activeElement) ?? focusedNote(pane);
}

function focusedNote(pane: HTMLElement | null): string | null {
  const element = document.activeElement;
  if (element === null || !pane?.contains(element)) return null;
  return element.closest('[data-finding-id]')?.getAttribute('data-finding-id') ?? null;
}

/**
 * Scrolls the sheet, and only the sheet, as little as needed to show a row. On small screens the sheet does not scroll,
 * so nothing happens and the visitor stays where they are.
 */
function scrollSheetTo(sheet: HTMLElement | null, row: HTMLElement): void {
  if (sheet === null || sheet.scrollHeight <= sheet.clientHeight) return;
  const view = sheet.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  // The two bars that stick at the top of it, and the owner's at the bottom.
  const heightOf = (bar: Element | null) => bar?.getBoundingClientRect().height ?? 0;
  const top = view.top + heightOf(sheet.firstElementChild) + heightOf(sheet.querySelector('[data-filter-bar]'));
  const bottom = view.bottom - heightOf(sheet.querySelector('[data-post-bar]'));
  if (box.top < top) sheet.scrollTop -= top - box.top;
  else if (box.bottom > bottom) sheet.scrollTop += box.bottom - bottom;
}

/**
 * Focuses a row. `show` brings it into view where the list scrolls with the window; beside the source it always is in
 * view by now, and the browser's own scrolling would move more than needed.
 */
function focusRow(row: HTMLElement, { show }: { show: boolean }): void {
  (row.querySelector('a') ?? row).focus({ preventScroll: true });
  if (show && !isWide()) row.scrollIntoView?.({ block: 'nearest' });
}

/** Brings the first line of a finding's range to the top of the pane, at once. Its scroll margin leaves the context. */
function scrollSourceTo(pane: HTMLElement | null, id: string): void {
  findSource(pane, id)?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
}

/** The first line of a finding's range, or its note where it has no line. */
function findSource(pane: HTMLElement | null, id: string): HTMLElement | null {
  return byFindingId(pane, 'data-finding-start', id) ?? findNote(pane, id);
}

function findNote(pane: HTMLElement | null, id: string): HTMLElement | null {
  const element = document.getElementById(id);
  return element !== null && pane?.contains(element) ? element : null;
}

/** As much of a note that has just opened as has to be in view, or a press low in the window seems to do nothing. */
const NOTE_IN_VIEW = 200;

/** How far the page has to go on, once it has moved by `moved`, for the start of a note to clear the lower edge. */
function hiddenPart(note: HTMLElement | null, moved: number): number {
  if (note === null) return 0;
  const { top, height } = note.getBoundingClientRect();
  // The bar that walks the findings stands there on small screens; the page's own scrolling allows for it too.
  const bar = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;
  return Math.max(0, top - moved + Math.min(height, NOTE_IN_VIEW) - (window.innerHeight - bar));
}

/** Moves focus to the heading of an open note; false when there is none to take it. */
function focusNote(pane: HTMLElement | null, id: string): boolean {
  const heading = findNote(pane, id)?.querySelector<HTMLElement>('[data-finding-heading]');
  heading?.focus({ preventScroll: true });
  return heading != null;
}

/** The space the page header takes at the top of the window: the pane bar sticks right below it. */
function headerHeight(pane: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(pane).getPropertyValue('--header-h')) || 0;
}
