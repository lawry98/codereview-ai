// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ImprovedCode from '@/components/source/ImprovedCode';
import { loadHighlight } from '@/components/source/highlight';
import SourcePane, { type SourcePaneProps } from '@/components/source/SourcePane';
import type { ReviewTarget } from '@/core/source/types';
import type { DemoSourceFile } from '@/lib/demo-source';
import { getDemoSource } from '@/lib/demo-source.server';
import { buildReviewModel, modelFromAnalysis, type FindingView } from '@/lib/review-model';
import { makeFinding, richRun, type RichStage } from '@/test/run-fixtures';

const FILES = getDemoSource('js-jwt-decode')!.files;
const AUTH = 'src/middleware/auth.js';
const PROJECTS = 'src/routes/projects.js';
const PR: ReviewTarget = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 };
const REPO: ReviewTarget = { kind: 'github_repo', owner: 'acme', repo: 'projects-api', ref: null };

const rich = (stage?: RichStage) =>
  buildReviewModel({ events: richRun(stage), status: stage ? 'running' : 'done', error: null });
const KEPT = rich().kept;
const viewOf = (overrides: Parameters<typeof makeFinding>[0]): FindingView => ({
  ...KEPT[0],
  finding: makeFinding(overrides),
  verification: 'none',
  proof: null,
  reason: null,
  agentLabel: null,
});

const pane = (props: Partial<SourcePaneProps> = {}) => (
  <SourcePane source={{ kind: 'files', files: FILES }} findings={KEPT} selectedId="f1" {...props} />
);
const setup = (props: Partial<SourcePaneProps> = {}) => render(pane(props));
const file = (container: HTMLElement, path: string) => container.querySelector<HTMLElement>(`[data-file="${path}"]`)!;
const paths = () => screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.querySelector('.sr-only')?.textContent);
const note = (id: string) => document.querySelector<HTMLElement>(`section#${id}`);
const code = (row: Element) => row.querySelector('code')!.textContent;

afterEach(() => vi.restoreAllMocks());

describe('SourcePane with the files of a demo', () => {
  it('orders files by their worst finding, opens those with findings and says what changed in each', () => {
    const { container } = setup();
    expect(paths()).toEqual([AUTH, 'src/config.js', PROJECTS, 'src/app.js', 'src/routes/internal.js']);
    const open = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-expanded');
    expect(open(AUTH)).toBe('true');
    expect(open('src/app.js')).toBe('false');
    expect(file(container, AUTH)).toHaveTextContent('New file, 40 lines');
    expect(file(container, AUTH)).toHaveTextContent('2 findings');
    expect(file(container, PROJECTS)).toHaveTextContent('+9−15');
    expect(file(container, PROJECTS)).toHaveTextContent('9 lines added, 15 removed');
    expect(file(container, 'src/app.js')).toHaveTextContent('No findings');
  });

  it('puts the open note under the last line of its range and one line for each of the others', () => {
    const { container } = setup();
    const section = screen.getByRole('region', { name: 'Critical finding f1' });
    expect(section).toHaveAttribute('id', 'f1');
    expect(section.parentElement?.previousElementSibling).toHaveAttribute('data-line', '28');
    expect(container.querySelector('[data-finding-start~="f1"]')).toHaveAttribute('data-line', '23');
    expect(within(section).getByText(KEPT[0].finding.issue)).toBeInTheDocument();
    expect(within(section).getByText('Lines 23–28')).toBeInTheDocument();
    expect(within(section).getByText('Suggested code, not applied')).toBeInTheDocument();
    expect(within(section).getByRole('group', { name: 'Proof for f1' })).toBeInTheDocument();
    expect(section).toHaveTextContent('Kept. Lines 23-28 call jwt.decode');
    expect(section).toHaveTextContent('Reported by the security specialist.');
    expect(section.querySelector('[data-finding-heading]')).toHaveAttribute('tabindex', '-1');

    const stub = screen.getByRole('link', { name: /^Warning finding f4: parseId accepts/ });
    expect(stub).toHaveAttribute('href', '#f4');
    expect(stub).toHaveAttribute('id', 'f4');
    expect(stub).toHaveTextContent('Fix failed');
    expect(stub.parentElement?.previousElementSibling).toHaveAttribute('data-line', '12');
    // f8 names no line: it stands above the file's first line.
    expect(file(container, 'src/config.js').querySelector('[data-line], [data-finding-id]')).toHaveAttribute('id', 'f8');
  });

  it('names a reporter the app does not know as the run names it', () => {
    setup({ findings: [{ ...KEPT[0], agentId: 'custom-agent', agentLabel: 'custom-agent' }] });
    expect(screen.getByRole('region', { name: 'Critical finding f1' })).toHaveTextContent('Reported by the custom-agent specialist.');
  });

  it('selects by stub, by bracket and by the link to another finding, and leaves other clicks to the browser', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const merged = rich().leftOut.find((view) => view.finding.id === 'f3')!;
    const { container } = setup({ onSelect, findings: [...KEPT, merged], selectedId: 'f3' });

    await user.click(screen.getByRole('link', { name: /finding f4/ }));
    await user.click(container.querySelector('[data-line="25"] [data-select]')!);
    await user.click(within(note('f3')!).getByRole('link', { name: 'f1' }));
    expect(onSelect.mock.calls).toEqual([['f4'], ['f1'], ['f1']]);

    await user.keyboard('{Control>}');
    await user.click(screen.getByRole('link', { name: /finding f4/ }));
    await user.keyboard('{/Control}');
    await user.click(container.querySelector('[data-line="25"] code')!);
    expect(onSelect).toHaveBeenCalledTimes(3);
  });

  it('opens a closed file again when a finding in it is selected', async () => {
    const user = userEvent.setup();
    const { rerender } = setup();
    await user.click(screen.getByRole('button', { name: PROJECTS }));
    expect(document.getElementById('f4')).toBeNull();
    rerender(pane({ selectedId: 'f2' }));
    expect(document.getElementById('f4')).toBeNull();
    rerender(pane({ selectedId: 'f4' }));
    expect(note('f4')).toBeInTheDocument();
    // Closing it by hand still works while that finding is selected.
    await user.click(screen.getByRole('button', { name: PROJECTS }));
    expect(note('f4')).toBeNull();
  });

  it('opens and closes a fold from the keyboard and keeps the focus on it', async () => {
    const user = userEvent.setup();
    const { container } = setup();
    const config = file(container, 'src/config.js');
    const fold = within(config).getByRole('button', { name: '11 unchanged lines, 1 to 11' });
    fold.focus();
    await user.keyboard('{Enter}');
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    expect(fold).toHaveFocus();
    expect(config.querySelectorAll('[data-line]')).toHaveLength(16);
    await user.keyboard(' ');
    expect(config.querySelectorAll('[data-line]')).toHaveLength(5);
  });

  it('says added and removed in words and marks the changed ones', () => {
    const { container } = setup();
    const rows = [...file(container, PROJECTS).querySelectorAll('[data-row="del"], [data-row="add"]')];
    expect(rows).toHaveLength(24);
    expect(code(rows[0])).toBe('Removed:   const ownerId = parseId(req.query.ownerId);');
    const owner = rows.find((row) => row.textContent?.includes('[owner, name.trim()'))!;
    expect(owner.querySelector('.bg-diff-del-word')).toHaveTextContent('owner');
    // A new file has no signs: a tint on every line would say nothing.
    expect(file(container, AUTH).querySelector('[data-row="add"]')).toBeNull();
  });

  it('renders the code under review as text, exactly as it is, whatever it says', async () => {
    const { container } = setup();
    await act(async () => void (await loadHighlight()));
    const rows = [...file(container, AUTH).querySelectorAll('[data-line]')];
    const head = FILES.find((entry) => entry.path === AUTH)!.head!;
    expect(rows.map((row) => code(row)!.replace(/^\n$/, '')).join('\n')).toBe(head.trimEnd());
    expect(rows[10].querySelector('.text-code-keyword')).toHaveTextContent('function');

    const hostile = '<script>alert(1)</script><img src=x onerror="alert(2)">';
    const files: DemoSourceFile[] = [
      { path: `src/${hostile}.html`, previousPath: null, status: 'added', additions: 1, deletions: 0, patch: null, head: hostile },
    ];
    const view = viewOf({ id: 'h1', file: files[0].path, line: 1, issue: hostile, suggestion: hostile, fixedCode: hostile });
    const { container: other } = setup({ source: { kind: 'files', files }, findings: [view], selectedId: 'h1' });
    await waitFor(() => expect(other.querySelector('.text-code-keyword')).toBeInTheDocument());
    expect(other.querySelector('script, img')).toBeNull();
    expect(code(other.querySelector('[data-line]')!)).toBe(hostile);
  });

  it('shows a language without a grammar as plain text', async () => {
    const files: DemoSourceFile[] = [
      { path: 'app/user.rb', previousPath: null, status: 'added', additions: 2, deletions: 0, patch: null, head: 'def name\nend\n' },
    ];
    const { container } = setup({ source: { kind: 'files', files }, findings: [], selectedId: null });
    await act(async () => void (await loadHighlight()));
    expect([...container.querySelectorAll('[data-line] code')].map((element) => element.innerHTML)).toEqual(['def name', 'end']);
  });

  it('never loses a finding: about everything, about a file outside the change, or on a line that is not there', () => {
    const findings = [
      viewOf({ id: 'g1', file: null, line: null }),
      viewOf({ id: 'g2', file: 'src/gone.js', line: 3 }),
      viewOf({ id: 'g3', file: AUTH, line: 90, endLine: 95 }),
      viewOf({ id: 'g4', file: 'src/db.js', line: 3 }),
    ];
    const { rerender } = setup({ findings, selectedId: 'g3' });
    expect(note('g1')).toHaveTextContent('Whole review');
    expect(note('g2')).toHaveTextContent('Line 3');
    expect(screen.getByText(/name files that are not part of this change/)).toBeInTheDocument();
    expect(note('g3')).toHaveTextContent('Lines 90–95, but the text has only 40 lines');
    expect(paths()).toContain('src/db.js');
    rerender(pane({ findings, selectedId: 'g4' }));
    expect(note('g4')?.parentElement?.previousElementSibling).toHaveAttribute('data-line', '3');
  });

  it('is simply the diff without findings, and revealed bugs only add brackets', () => {
    const props = { findings: [], selectedId: null, order: 'path' } as const;
    const { container, rerender } = setup(props);
    const all = ['src/app.js', 'src/config.js', AUTH, 'src/routes/internal.js', PROJECTS];
    expect(paths()).toEqual(all);
    expect(container.querySelectorAll('button[aria-expanded="true"][class*="after:absolute"]')).toHaveLength(5);
    expect(container).not.toHaveTextContent('No findings');
    expect(container.querySelector('[data-finding-start]')).toBeNull();

    rerender(pane({ ...props, marks: [{ id: 'bug-1', file: AUTH, line: 23, endLine: 28, severity: 'critical' }] }));
    const start = container.querySelector('[data-finding-start="bug-1"]')!;
    expect(start).toHaveAttribute('data-line', '23');
    expect(start).toHaveTextContent('Critical, Lines 23–28.');
    expect(container.querySelector('[data-finding-id], [data-select]')).toBeNull();
    expect(container.querySelectorAll('button[aria-expanded="true"][class*="after:absolute"]')).toHaveLength(5);
  });

  it('moves nothing while findings land, and says nothing about files that may still get one', () => {
    const { container, rerender } = setup({ findings: [], selectedId: null, running: true });
    const before = paths();
    const { kept } = rich('review');
    rerender(pane({ findings: kept, running: true }));
    expect(paths()).toEqual(before);
    expect(screen.getByRole('button', { name: 'src/app.js' })).toHaveAttribute('aria-expanded', 'true');
    expect(container).not.toHaveTextContent('No findings');
    expect(note('f1')).toHaveTextContent('Not checked yet.');
    // The finished review is in order, and what was open stays open.
    rerender(pane());
    expect(paths()[0]).toBe(AUTH);
    expect(screen.getByRole('button', { name: 'src/app.js' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('does not say "No findings" about files whose findings a filter hides', () => {
    const { container } = setup({ findings: KEPT.slice(0, 1), filtered: true });
    expect(container).not.toHaveTextContent('No findings');
    expect(file(container, AUTH)).toHaveTextContent('1 finding');
  });

  it('scrolls long lines inside the file when wrapping is off, reachable from the keyboard', () => {
    const { container, rerender } = setup();
    expect(screen.queryByRole('group', { name: /scrolls sideways/ })).not.toBeInTheDocument();
    rerender(pane({ wrap: false }));
    expect(screen.getByRole('group', { name: `${AUTH}, scrolls sideways` })).toHaveAttribute('tabindex', '0');
    expect(file(container, AUTH).querySelector('[data-wrap]')).toHaveAttribute('data-wrap', 'off');
  });

  it('has every note in the server page, so links to findings work without JavaScript', () => {
    const page = document.createElement('div');
    page.innerHTML = renderToString(pane());
    for (const { finding } of KEPT) {
      expect(page.querySelectorAll(`[id="${finding.id}"]`)).toHaveLength(1);
      expect(page.querySelector(`section#${finding.id}`)).toHaveTextContent(finding.issue);
    }
    expect(page.querySelector('section#f1')).not.toHaveClass('hidden');
    expect(page.querySelector('section#f4')).toHaveClass('hidden', 'target:block');
  });

  it('copies a finding with its fix and says so', async () => {
    const user = userEvent.setup();
    const success = vi.spyOn(toast, 'success').mockReturnValue('id');
    setup();
    await user.click(within(note('f1')!).getByRole('button', { name: 'Copy finding' }));
    const { suggestion, fixedCode } = KEPT[0].finding;
    expect(await navigator.clipboard.readText()).toBe(`${suggestion}\n\n\`\`\`\n${fixedCode}\n\`\`\``);
    expect(success).toHaveBeenCalledWith('Finding copied');
  });
});

describe('SourcePane without code', () => {
  const github = (target: ReviewTarget, props: Partial<SourcePaneProps> = {}) =>
    setup({ source: { kind: 'github', target }, openedFiles: rich().openedFiles, ...props });

  it('is a report by file with every note open, and never shows a diff or a line of the source', () => {
    const { container } = github(REPO);
    expect(screen.getByText('Source code is not shown for GitHub reviews. Each location opens the file on GitHub.')).toBeInTheDocument();
    expect(screen.getAllByRole('region').map((section) => section.id)).toEqual(['f1', 'f2', 'f8', 'f4', 'f5', 'f7']);
    expect(container.querySelector('[data-line], [data-row], [class*="bg-diff"]')).toBeNull();
    expect(container).not.toHaveTextContent(/unchanged line|New file|Added:|Removed:/);
    // The suggested code is a block of its own, called what it is.
    expect(within(note('f1')!).getByRole('group', { name: 'Suggested code, not applied' })).toHaveTextContent('jwt.verify');
    expect(note('f1')).toHaveAttribute('data-current', 'true');
    expect(note('f2')).not.toHaveAttribute('data-current');
  });

  it('links each location to its lines in the repository', () => {
    github(REPO);
    const link = within(note('f1')!).getByRole('link', { name: 'Lines 23–28 on GitHub' });
    expect(link).toHaveAttribute('href', 'https://github.com/acme/projects-api/blob/HEAD/src/middleware/auth.js#L23-L28');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(note('f8')!).getByRole('link', { name: 'Whole file on GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/acme/projects-api/blob/HEAD/src/config.js',
    );
  });

  it('links a pull request to the hash of the path, and to its files until that is known', async () => {
    const files = 'https://github.com/acme/projects-api/pull/42/files';
    const { container } = github(PR);
    const link = () => container.querySelector('section#f1 a')!.getAttribute('href')!;
    expect(link().startsWith(files)).toBe(true);
    await waitFor(() => expect(link()).toMatch(/\/pull\/42\/files#diff-[0-9a-f]{64}R23-R28$/));
  });

  it('gives a path that leaves the repository no link', () => {
    github(REPO, { findings: [viewOf({ id: 'p1', file: '../../evil/x.js', line: 2 })], openedFiles: [], selectedId: null });
    expect(note('p1')).toHaveTextContent('Line 2');
    expect(within(note('p1')!).queryByRole('link')).not.toBeInTheDocument();
  });

  it('lists the files the reviewer opened in order while it runs, and findings land under theirs', () => {
    const { openedFiles } = rich('review');
    const { rerender } = github(REPO, { findings: [], selectedId: null, openedFiles: [], running: true });
    expect(screen.getByText('Files are listed here as the reviewer opens them.')).toBeInTheDocument();
    const running = { source: { kind: 'github', target: REPO }, openedFiles, running: true } as const;
    rerender(pane({ ...running, findings: [], selectedId: null }));
    expect(paths()).toEqual([AUTH, PROJECTS, 'src/config.js']);
    expect(screen.getByText('Read lines 1 to 92')).toBeInTheDocument();
    rerender(pane({ ...running, findings: KEPT.filter((view) => view.finding.id === 'f4') }));
    expect(paths()).toEqual([AUTH, PROJECTS, 'src/config.js']);
    expect(note('f4')).toBeInTheDocument();
  });

  it('names the opened files without findings, but not when a filter hides them', () => {
    const onlyAuth = KEPT.filter((view) => view.finding.file === AUTH);
    const { rerender } = github(REPO, { findings: onlyAuth });
    expect(screen.getByRole('heading', { name: 'Also opened, no findings' }).nextElementSibling).toHaveTextContent(PROJECTS);
    rerender(pane({ source: { kind: 'github', target: REPO }, openedFiles: rich().openedFiles, findings: onlyAuth, filtered: true }));
    expect(screen.getByRole('heading', { name: 'Also opened' })).toBeInTheDocument();
    rerender(pane({ source: { kind: 'github', target: REPO }, openedFiles: rich().openedFiles, findings: [], selectedId: null }));
    expect(screen.getByRole('heading', { name: 'The agent opened these files and reported nothing in them.' })).toBeInTheDocument();
  });

  it('says so when there is nothing to list', () => {
    const { rerender } = setup({ source: { kind: 'github', target: PR }, findings: [], openedFiles: [], selectedId: null });
    expect(screen.getByText('There are no findings to show.')).toBeInTheDocument();
    rerender(pane({ source: { kind: 'github', target: PR }, findings: [], openedFiles: [], selectedId: null, filtered: true }));
    expect(screen.getByText('No findings match the filters.')).toBeInTheDocument();
  });

  it('shows the findings without links when the code was not saved or did not load', () => {
    const { rerender } = setup({ source: { kind: 'none' } });
    expect(screen.getByText('Source code was not saved with this review.')).toBeInTheDocument();
    expect(note('f1')).toHaveTextContent('Lines 23–28');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    rerender(pane({ source: { kind: 'files-error' } }));
    expect(screen.getByText('The source code could not be loaded, so findings are shown without it.')).toBeInTheDocument();
    rerender(pane({ source: { kind: 'files-loading' } }));
    expect(screen.getByText('Loading the changed files')).toBeInTheDocument();
  });
});

describe('SourcePane with a snippet', () => {
  it('annotates the code as it was submitted, with CRLF line ends and findings without a line', () => {
    const findings = modelFromAnalysis({
      summary: '', overallScore: 5, improvedCode: null, simulated: false, provider: 'mock', model: 'm',
      findings: [
        makeFinding({ id: 'f1', file: null, line: 2, issue: 'The id goes into the SQL text.' }),
        makeFinding({ id: 'f2', file: null, line: null, issue: 'Nothing handles errors.' }),
      ],
    }).kept;
    const { container, rerender } = setup({
      source: { kind: 'snippet', code: 'a();\r\nb();\r\n', language: 'javascript', improvedCode: null },
      findings,
      selectedId: 'f1',
    });
    expect([...container.querySelectorAll('[data-line]')].map(code)).toEqual(['a();', 'b();']);
    expect(note('f1')?.parentElement?.previousElementSibling).toHaveAttribute('data-line', '2');
    expect(note('f1')).not.toHaveTextContent('Verifier');
    expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
    rerender(pane({ source: { kind: 'snippet', code: 'a();', language: 'javascript', improvedCode: null }, findings, selectedId: 'f2' }));
    expect(note('f2')).toHaveTextContent('Whole snippet');
  });
});

describe('ImprovedCode', () => {
  it('shows the rewrite as a diff against the submitted code and copies all of it', async () => {
    const user = userEvent.setup();
    const success = vi.spyOn(toast, 'success').mockReturnValue('id');
    const improved = 'const a = 1;\nlet b = 2;\n';
    const { container } = render(<ImprovedCode original={'const a = 1;\r\nvar b = 2;\r\n'} improved={improved} language="javascript" />);
    expect([...container.querySelectorAll('[data-row]')].map((row) => [row.getAttribute('data-row'), code(row)])).toEqual([
      ['context', 'const a = 1;'], ['del', 'Removed: var b = 2;'], ['add', 'Added: let b = 2;'],
    ]);
    expect(container.querySelector('.bg-diff-add-word')).toHaveTextContent('let');
    await user.click(screen.getByRole('button', { name: 'Copy improved code' }));
    expect(await navigator.clipboard.readText()).toBe(improved);
    expect(success).toHaveBeenCalledWith('Improved code copied');
  });

  it('says so when nothing was changed', () => {
    render(<ImprovedCode original="a" improved={'a\n'} language="python" />);
    expect(screen.getByText('The improved version is the same as your code.')).toBeInTheDocument();
  });
});
