// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { loadHighlight } from '@/components/source/highlight';
import SourcePane, { type SourcePaneProps } from '@/components/source/SourcePane';
import { redactReviewedSource } from '@/core/runs/redact-patch';
import { MAX_REVIEWED_FILES, ReviewedSourceSchema, type ReviewedFile, type ReviewedSource } from '@/core/source/reviewed';
import type { ReviewTarget } from '@/core/source/types';
import { buildReviewModel, type FindingView } from '@/lib/review-model';
import { hunk, makeFinding, reviewedSource, richRun, titledFinding } from '@/test/run-fixtures';

const AUTH = 'src/middleware/auth.js';
const PROJECTS = 'src/routes/projects.js';
const PR: ReviewTarget = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 };
const REVIEWED = reviewedSource();
const BLOB = `https://github.com/acme/projects-api/blob/${REVIEWED.headSha}`;

const MODEL = buildReviewModel({ events: richRun(), status: 'done', error: null });
const KEPT = MODEL.kept;
const viewOf = (overrides: Parameters<typeof makeFinding>[0]): FindingView => ({
  ...KEPT[0],
  finding: makeFinding(overrides),
  verification: 'none',
  proof: null,
  reason: null,
  agentLabel: null,
});

/** A changed file of the pull request, valid in the form it is stored and sent in. */
function changed(path: string, patch: string | null, overrides: Partial<ReviewedFile> = {}): ReviewedFile {
  const count = (sign: string) => (patch ?? '').split('\n').filter((line) => line[0] === sign).length;
  return {
    path,
    previousPath: null,
    status: 'modified',
    additions: count('+'),
    deletions: count('-'),
    patch,
    omitted: patch === null ? 'unavailable' : null,
    truncated: false,
    ...overrides,
  };
}
const withFiles = (files: ReviewedFile[], overrides: Partial<ReviewedSource> = {}) =>
  ReviewedSourceSchema.parse(reviewedSource({ files, ...overrides }));

const pane = (reviewed: ReviewedSource | null = REVIEWED, props: Partial<SourcePaneProps> = {}) => (
  <SourcePane source={{ kind: 'github', target: PR, reviewed }} findings={KEPT} selectedId="f1" {...props} />
);
const setup = (reviewed: ReviewedSource | null = REVIEWED, props: Partial<SourcePaneProps> = {}) => render(pane(reviewed, props));
const NONE = { findings: [], selectedId: null } as const;

const file = (path: string) => document.querySelector<HTMLElement>(`[data-file="${path}"]`)!;
const note = (id: string) => document.querySelector<HTMLElement>(`section#${id}`)!;
const toggleOf = (path: string) => file(path).querySelector<HTMLElement>('h3 button')!;
const isOpen = (path: string) => toggleOf(path).getAttribute('aria-expanded') === 'true';
const rowsOf = (path: string) => [...file(path).querySelectorAll('[data-line]')];
const rowBefore = (element: Element | null) => element?.parentElement?.previousElementSibling;

describe('the diff of a pull request', () => {
  it('is in the pane with each finding under its lines, as for a demo', () => {
    setup();
    expect(rowBefore(note('f1'))).toHaveAttribute('data-line', '28');
    expect(document.querySelector('[data-finding-start~="f1"]')).toHaveAttribute('data-line', '23');
    const closed = screen.getByRole('link', { name: /finding f4/ });
    expect(rowBefore(closed)).toHaveAttribute('data-line', '12');
    expect(file(AUTH)).toHaveTextContent('2 findings');
    expect(file('package-lock.json')).toHaveTextContent('No findings');
  });

  it('says which lines were added and removed, in words as well as with a sign', () => {
    setup();
    const rows = rowsOf(AUTH);
    expect(rows.map((row) => row.getAttribute('data-row')).join(' ')).toBe(
      'context context context del del add add add add add context context',
    );
    for (const row of rows) {
      const line = `Line ${row.getAttribute('data-line')}`;
      const [word, sign] = { add: [`${line}, added`, '+'], del: ['Removed', '−'], context: [line, ''] }[row.getAttribute('data-row')!]!;
      const start = row.hasAttribute('data-finding-start') ? '. Start of finding f1. ' : ': ';
      expect(row.querySelector('code > .sr-only')!.textContent).toBe(`${word}${start}`);
      expect(row.querySelector('[aria-hidden]')!.textContent!.replace(/\d/g, '')).toBe(sign);
    }
  });

  it('says how many lines are missing between the hunks, and offers nothing to open there', () => {
    setup();
    expect(within(file(PROJECTS)).getByText('5 unchanged lines not shown')).toBeInTheDocument();
    expect(within(file(PROJECTS)).getByText('59 unchanged lines not shown')).toBeInTheDocument();
    expect(within(file(PROJECTS)).queryByRole('button', { name: /unchanged/ })).not.toBeInTheDocument();
  });

  it('reads each hunk by itself, so a comment that goes on in the missing lines ends with its hunk', async () => {
    const patch = [hunk(1, 1, ['-/* old', '+/* new', ' text']), hunk(40, 40, ['-const a = 1;', '+const a = 2;'])].join('\n');
    setup(withFiles([changed('a.js', patch)]), NONE);
    await act(async () => void (await loadHighlight()));
    const colours = rowsOf('a.js').map((row) => row.querySelector('code [class*="text-code-"]')?.className);
    expect(colours.slice(0, 3)).toEqual(Array(3).fill(expect.stringContaining('comment')));
    expect(colours.slice(3)).toEqual(Array(2).fill(expect.stringContaining('keyword')));
  });

  it('gives a new file its line count, no tint and no signs', () => {
    setup(withFiles([changed('src/new.js', hunk(0, 1, ['+a();', '+', '+b();']), { status: 'added' })]), NONE);
    expect(file('src/new.js')).toHaveTextContent('New file, 3 lines');
    expect(rowsOf('src/new.js').map((row) => [row.getAttribute('data-line'), row.getAttribute('data-row')])).toEqual([
      ['1', 'context'],
      ['2', 'context'],
      ['3', 'context'],
    ]);
    expect(file('src/new.js')).not.toHaveTextContent('added:');
  });

  it('shows the title of a finding above its text, and the title alone while the note is closed', () => {
    const view = { ...KEPT[0], finding: titledFinding() };
    const { rerender } = setup(REVIEWED, { findings: [view] });
    const lines = [...note('f1').querySelectorAll(':scope > p')].map((line) => line.textContent);
    expect(lines).toEqual([view.finding.title, view.finding.issue]);
    rerender(pane(REVIEWED, { findings: [view], selectedId: null }));
    const closed = screen.getByRole('link', { name: /finding f1/ });
    expect(closed).toHaveTextContent('Token signatures are never checked');
    expect(closed).not.toHaveTextContent('jwt.decode');
  });

  it('puts every note in the server page, so links to findings work without JavaScript', () => {
    const page = document.createElement('div');
    page.innerHTML = renderToString(pane());
    for (const { finding } of KEPT) expect(page.querySelectorAll(`section[id="${finding.id}"]`)).toHaveLength(1);
    expect(page.querySelector('section#f5 a')).toHaveAttribute('href', `${BLOB}/${PROJECTS}#L16-L23`);
  });

  it('treats paths and code as text and shows characters that would hide something', () => {
    const path = 'docs/\u202egpj.<img src=x>.exe';
    const { container } = setup(
      withFiles([
        changed(path, hunk(1, 1, ['-a', '+<script>alert(1)</script>'])),
        changed('b.js', null, { status: 'renamed', previousPath: 'old/\u2066a.js' }),
      ]),
      NONE,
    );
    expect(container.querySelector('script, img')).toBeNull();
    expect(screen.getByRole('button', { name: 'docs/\ufffdgpj.<img src=x>.exe' })).toBeInTheDocument();
    expect(container).toHaveTextContent('Renamed from old/\ufffda.js');
    expect(container.textContent).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/);
    // The link opens the file that is really there.
    expect(container.querySelector('[data-file] a')).toHaveAttribute('href', expect.stringContaining('%E2%80%AEgpj'));
  });
});

describe('links to GitHub', () => {
  it('open every file at the reviewed commit, in a new tab', () => {
    setup();
    const link = within(file(AUTH)).getByRole('link', { name: `Open file ${AUTH} on GitHub` });
    expect(link).toHaveAttribute('href', `${BLOB}/${AUTH}`);
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveAttribute('target', '_blank');
    // A click that just misses it would close the file.
    expect(link).toHaveClass('min-h-6');
    for (const { path } of REVIEWED.files) {
      expect(within(file(path)).getAllByRole('link', { name: `Open file ${path} on GitHub` })[0]).toBeInTheDocument();
    }
  });

  it('open the lines of a finding, inside the diff and outside of it', () => {
    const { rerender } = setup();
    expect(within(note('f1')).getByRole('link', { name: 'Lines 23–28 on GitHub' })).toHaveAttribute('href', `${BLOB}/${AUTH}#L23-L28`);
    rerender(pane(REVIEWED, { selectedId: 'f2' }));
    const link = within(note('f2')).getByRole('link', { name: 'Line 34, not in the diff (opens on GitHub)' });
    expect(link).toHaveAttribute('href', `${BLOB}/${AUTH}#L34`);
    rerender(pane(REVIEWED, { selectedId: 'f8' }));
    expect(within(note('f8')).getByRole('link', { name: 'Whole file on GitHub' })).toHaveAttribute('href', `${BLOB}/src/config.js`);
  });

  it('open the pull request for a deleted file, because the commit does not have it', async () => {
    const path = 'src/lib/session.js';
    setup(REVIEWED, { findings: [viewOf({ id: 'd1', file: path, line: 1, endLine: 3 })], selectedId: 'd1' });
    const files = 'https://github.com/acme/projects-api/pull/42/files#diff-';
    await waitFor(() =>
      expect(within(note('d1')).getByRole('link').getAttribute('href')).toMatch(/\/pull\/42\/files#diff-[0-9a-f]{64}L1-L3$/),
    );
    expect(within(file(path)).getByRole('link', { name: `Open file ${path} on GitHub` }).getAttribute('href')).toContain(files);
    // Findings on it can only name old lines, so those keep their numbers.
    expect(rowBefore(note('d1'))).toHaveAttribute('data-line', '3');
    expect(file(path)).toHaveTextContent('Deleted, 3 lines');
  });
});

describe('findings outside of the diff', () => {
  it('stand above the first line of their file and say which lines they are about', () => {
    const { rerender } = setup();
    const closed = screen.getByRole('link', { name: /finding f2/ });
    expect(closed).toHaveTextContent('Line 34, not in the diff');
    expect(closed.querySelector('[data-severity-mark="info"]')).toBeInTheDocument();
    expect(file(AUTH).querySelector('[data-line], [data-finding-id]')).toBe(closed);
    rerender(pane(REVIEWED, { selectedId: 'f2' }));
    expect(file(AUTH).querySelector('[data-line], [data-finding-id]')).toBe(note('f2'));
    // A finding without a line is about the file. It is not missing from the diff.
    expect(screen.getByRole('link', { name: /finding f8/ })).not.toHaveTextContent('not in the diff');
  });

  it('stand at their lines as soon as one of them is in the diff', () => {
    const findings = [
      viewOf({ id: 'p1', file: PROJECTS, line: 1, endLine: 7 }),
      viewOf({ id: 'p2', file: PROJECTS, line: 14, endLine: 40 }),
      viewOf({ id: 'p3', file: PROJECTS, line: 13, endLine: 75 }),
      viewOf({ id: 'p4', file: PROJECTS, line: 20, endLine: 60 }),
    ];
    setup(REVIEWED, { findings, selectedId: null });
    const place = (id: string) => rowBefore(document.getElementById(id))?.getAttribute('data-line');
    expect([place('p1'), place('p2'), place('p3')]).toEqual(['7', '14', '75']);
    expect(document.getElementById('p4')).toHaveTextContent('Lines 20–60, not in the diff');
    // The bracket of p3 is not broken where the lines are missing.
    const gap = within(file(PROJECTS)).getByText('59 unchanged lines not shown').parentElement!;
    expect(gap.querySelector('.bg-warning-mark')).toBeInTheDocument();
    expect(within(file(PROJECTS)).getByText('5 unchanged lines not shown').parentElement!.querySelector('.bg-warning-mark')).toBeNull();
  });

  it('are listed below the files, with links, when their file did not change', () => {
    const dropped = MODEL.leftOut.find((view) => view.finding.id === 'f6')!;
    setup(REVIEWED, { findings: [...KEPT, dropped], selectedId: 'f6' });
    const text = screen.getByText('The findings below name files that are not part of this change, so there is no code to show.');
    expect(file('src/server.js').compareDocumentPosition(text)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(note('f6')).getByRole('link', { name: 'Lines 6–10 on GitHub' })).toHaveAttribute(
      'href',
      `${BLOB}/src/routes/internal.js#L6-L10`,
    );
  });

  it('are on top when they name no file', () => {
    setup(REVIEWED, { findings: [viewOf({ id: 'g1', file: null, line: null }), ...KEPT], selectedId: 'g1' });
    expect(note('g1')).toHaveTextContent('Whole review');
    expect(note('g1').compareDocumentPosition(file(AUTH))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('are selected like any other', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    setup(REVIEWED, { onSelect });
    await user.click(screen.getByRole('link', { name: /finding f5/ }));
    expect(onSelect).toHaveBeenLastCalledWith('f5', false);
  });
});

describe('a diff that is not there', () => {
  const BINARY = 'No changed lines: the file is binary or empty.';
  it.each<[string, Partial<ReviewedFile>, string, string]>([
    ['only renamed', { status: 'renamed', previousPath: 'src/index.js' }, 'No changed lines.', 'Renamed from src/index.js'],
    ['a new image', { status: 'added' }, BINARY, 'New file'],
    ['a deleted image', { status: 'removed' }, BINARY, 'Deleted'],
    ['a changed image', {}, 'No changed lines: the file is binary, or only its permissions changed.', 'No changed lines'],
    ['one GitHub does not send', { additions: 3 }, 'GitHub sends no diff for this file: it is binary or too large.', '+3'],
    ['one that did not fit', { additions: 1_204, deletions: 318, omitted: 'budget' }, 'This diff is left out because the pull request is large.', '+1,204−318'],
    ['one with a key', { additions: 1, omitted: 'redacted' }, 'This diff is left out because it may contain a key.', '+1'],
  ])('says why, for %s', (_, overrides, text, summary) => {
    const path = 'src/server.bin';
    // The other file keeps the diff in the pane.
    setup(withFiles([changed(path, null, overrides), changed('a.js', hunk(1, 1, ['-a', '+b']))]), NONE);
    expect(within(file(path)).getByText(text)).toBeInTheDocument();
    expect(file(path)).toHaveTextContent(summary);
    expect(file(path)).not.toHaveTextContent(/0 lines/);
    // The bar of the file has no room for its link in a narrow pane, so this one stands beside the text there.
    expect(within(file(path)).getAllByRole('link', { name: /^Open file/ })).toHaveLength(2);
  });

  it('still shows the findings of the file, without calling their lines missing', () => {
    const view = viewOf({ id: 'k1', file: '.env', line: 3 });
    const files = [changed('.env', null, { additions: 4, omitted: 'redacted' }), changed('a.js', hunk(1, 1, ['-a', '+b']))];
    const { rerender } = setup(withFiles(files), { findings: [view], selectedId: 'k1' });
    expect(within(note('k1')).getByRole('link', { name: 'Line 3 on GitHub' })).toHaveAttribute('href', `${BLOB}/.env#L3`);
    // First why there is no code, then what was found.
    expect(screen.getByText(/may contain a key/).compareDocumentPosition(note('k1'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    rerender(pane(withFiles(files), { findings: [view], selectedId: null }));
    expect(document.getElementById('k1')).toHaveTextContent(/Line 3$/);
  });

  it('says after the last line that a diff goes on, and does not guess about findings behind that', () => {
    const findings = [
      viewOf({ id: 'c1', file: 'src/config.js', line: 90 }),
      viewOf({ id: 'c2', file: 'src/config.js', line: 1 }),
    ];
    setup(REVIEWED, { findings, selectedId: null });
    const rest = screen.getByText('The rest of this diff is not shown.');
    expect(rowsOf('src/config.js').at(-1)!.compareDocumentPosition(rest)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(document.getElementById('c1')).toHaveTextContent('Line 90, not shown here');
    expect(document.getElementById('c2')).toHaveTextContent('Line 1, not in the diff');
  });

  it('says so for a diff that was cut before its first line', () => {
    setup(withFiles([changed('a.js', '@@ -1,900 +1,900 @@', { additions: 900, truncated: true })]), NONE);
    expect(screen.getByText('The rest of this diff is not shown.')).toBeInTheDocument();
    expect(file('a.js')).not.toHaveTextContent('There is no text');
  });

  it('says after the last file that there are more, and blames no finding for a file that is not listed', () => {
    const dropped = MODEL.leftOut.find((view) => view.finding.id === 'f6')!;
    setup(reviewedSource({ moreFiles: true }), { findings: [dropped], selectedId: 'f6' });
    const more = screen.getByText('This pull request changes more files than are listed here.');
    expect(file('src/server.js').compareDocumentPosition(more)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(more.compareDocumentPosition(note('f6'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    const all = within(more).getByRole('link', { name: 'See all files on GitHub' });
    expect(all).toHaveAttribute('href', 'https://github.com/acme/projects-api/pull/42/files');
    expect(all).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText(/name files that are not listed above/)).toBeInTheDocument();
    expect(screen.queryByText(/not part of this change/)).not.toBeInTheDocument();
  });

  it('keeps the line numbers when a key was taken out', () => {
    const secret = 'sk-test-0123456789abcdefghij';
    const files = [changed('a.js', hunk(8, 8, [' const a = 1;', `-const key = "${secret}";`, `+const next = "${secret}";`, ' run(a);']))];
    const redacted = redactReviewedSource(withFiles(files), [secret]);
    setup(redacted, { findings: [viewOf({ id: 'r1', file: 'a.js', line: 10 })], selectedId: 'r1' });
    expect(document.body).not.toHaveTextContent(secret);
    expect(rowBefore(note('r1'))).toHaveTextContent('run(a);');
    expect(rowBefore(note('r1'))).toHaveAttribute('data-line', '10');
  });
});

// Longer than usual: opening 1,500 lines draws over 1,400 rows, most of a second alone and several on a busy machine.
describe('a large pull request', { timeout: 20_000 }, () => {
  /** As many files as are kept at most, with a hunk of 21 lines each. */
  const files = Array.from({ length: MAX_REVIEWED_FILES }, (_, index) =>
    changed(
      `src/file-${String(index).padStart(3, '0')}.js`,
      hunk(1, 1, Array.from({ length: 21 }, (_, line) => (line % 5 === 4 ? '+  added();' : `   call(${line});`))),
    ),
  );
  const largest = withFiles(files, { moreFiles: true });
  /** 12 files more than open by themselves, for the tests that open those: closed ones take time as well. */
  const large = withFiles(files.slice(0, 80), { moreFiles: true });
  const openFiles = () => document.querySelectorAll('h3 button[aria-expanded="true"]').length;
  const last = files[79].path;

  it('opens the first 1,500 lines, and says of the others how much changed', () => {
    setup(large, NONE);
    // 22 lines each, the header of the hunk included.
    expect(openFiles()).toBe(68);
    expect(isOpen(files[67].path)).toBe(true);
    expect(isOpen(files[68].path)).toBe(false);
    expect(file(last)).toHaveTextContent('+4');
    expect(document.querySelectorAll('[data-line]')).toHaveLength(68 * 21);
  });

  it('opens a later file for a finding, while the run goes on too, and closes none for it', () => {
    const { rerender } = setup(large, { ...NONE, running: true });
    const view = viewOf({ id: 'l1', file: last, line: 5 });
    rerender(pane(large, { findings: [view], selectedId: null, running: true }));
    expect(openFiles()).toBe(69);
    expect(isOpen(last)).toBe(true);
    rerender(pane(large, { findings: [view], selectedId: 'l1' }));
    expect(openFiles()).toBe(69);
    expect(rowBefore(note('l1'))).toHaveAttribute('data-line', '5');
  });

  it('opens only the files with findings when a finished review is opened', () => {
    const { path } = files.at(-1)!;
    setup(largest, { findings: [viewOf({ id: 'l1', file: path, line: 5 })], selectedId: 'l1' });
    expect(openFiles()).toBe(1);
    expect(isOpen(path)).toBe(true);
    expect(document.querySelectorAll('[data-file]')).toHaveLength(MAX_REVIEWED_FILES);
  });

  it('opens the first file even when it is longer than that', () => {
    const long = changed('a.js', hunk(1, 1, Array.from({ length: 1_600 }, () => '+x')), { status: 'added' });
    setup(withFiles([long, changed('b.js', hunk(1, 1, ['+x']))]), NONE);
    expect([isOpen('a.js'), isOpen('b.js')]).toEqual([true, false]);
  });

  it('opens and closes any file by hand', async () => {
    const user = userEvent.setup();
    setup(large, NONE);
    const button = toggleOf(last);
    button.focus();
    await user.keyboard('{Enter}');
    expect(isOpen(last)).toBe(true);
    expect(button).toHaveFocus();
    expect(rowsOf(last)).toHaveLength(21);
    await user.keyboard('{Enter}');
    expect(isOpen(last)).toBe(false);
  });
});

describe('a review on GitHub without any diff', () => {
  const EACH = 'Each location opens the file on GitHub.';
  const image = changed('logo.png', null, { status: 'added' });

  it.each<[string, ReviewedSource | null, string]>([
    ['GitHub sent none', withFiles([image]), 'GitHub sent no diff for this pull request.'],
    ['the saved run has none', null, 'The diff was not kept with this review.'],
    ['the list did not fit', withFiles([], { moreFiles: true }), 'The diff is left out because it is too large to show here.'],
    ['no diff did fit', withFiles([image, changed('a.js', null, { omitted: 'budget' })]), 'The diff is left out because it is too large to show here.'],
    ['it may hold a key', withFiles([image, changed('.env', null, { omitted: 'redacted' })]), 'The diff is left out because it may contain a key.'],
  ])('is the report by file and says why: %s', (_, reviewed, reason) => {
    const { container, rerender } = setup(reviewed);
    expect(screen.getByText(`${reason} ${EACH}`)).toBeInTheDocument();
    expect(screen.getAllByRole('region').map((section) => section.id)).toEqual(['f1', 'f2', 'f8', 'f4', 'f5', 'f7']);
    expect(container.querySelector('[data-line]')).toBeNull();
    // Without a finding there is no location, but still no diff.
    rerender(pane(reviewed, NONE));
    expect(screen.getByText(reason)).toBeInTheDocument();
  });

  it('misses no diff when the run failed before it found anything', () => {
    const reason = /was not kept with this review/;
    const { rerender } = setup(null, { ...NONE, failed: true });
    expect(screen.queryByText(reason)).not.toBeInTheDocument();
    expect(screen.getByText('There are no findings to show.')).toBeInTheDocument();
    // With findings, also with ones that a filter hides, the reader looks for their lines.
    rerender(pane(null, { failed: true }));
    expect(screen.getByText(reason)).toBeInTheDocument();
    rerender(pane(null, { ...NONE, failed: true, filtered: true }));
    expect(screen.getByText(reason)).toBeInTheDocument();
  });

  it('links to the reviewed commit all the same when it is known', () => {
    setup(withFiles([image]));
    expect(within(note('f1')).getByRole('link', { name: 'Lines 23–28 on GitHub' })).toHaveAttribute('href', `${BLOB}/${AUTH}#L23-L28`);
  });

  it('links to the pull request for what that commit does not have: deleted files and old names', () => {
    const renamed = changed('src/new.js', null, { status: 'renamed', previousPath: 'src/old.js' });
    const deleted = changed('src/gone.js', null, { status: 'removed', deletions: 9 });
    const findings = [viewOf({ id: 'o1', file: 'src/old.js', line: 2 }), viewOf({ id: 'o2', file: 'src/gone.js', line: 2 })];
    const hrefs = () => ['o1', 'o2'].map((id) => within(note(id)).getByRole('link').getAttribute('href'));
    const { rerender } = setup(withFiles([renamed, deleted]), { findings, selectedId: 'o1' });
    expect(hrefs()).toEqual(Array(2).fill(expect.stringMatching(/\/pull\/42\/files/)));
    // Beside a diff the old name is a file that is not among the changed ones.
    rerender(pane(withFiles([renamed, changed('a.js', hunk(1, 1, ['-a', '+b']))]), { findings: [findings[0]], selectedId: 'o1' }));
    expect(within(note('o1')).getByRole('link').getAttribute('href')).toMatch(/\/pull\/42\/files/);
  });

  it('says nothing about the diff while it can still come, and shows it once it is there', () => {
    const landed = KEPT.filter((view) => view.finding.id === 'f4');
    const { rerender } = setup(null, { ...NONE, running: true });
    expect(screen.getByText('Files are listed here as the reviewer opens them.')).toBeInTheDocument();
    rerender(pane(null, { findings: landed, selectedId: null, running: true }));
    expect(screen.getByText(EACH)).toBeInTheDocument();
    rerender(pane(REVIEWED, { findings: landed, selectedId: null, running: true }));
    expect(screen.queryByText(EACH)).not.toBeInTheDocument();
    expect(rowBefore(document.getElementById('f4'))).toHaveAttribute('data-line', '12');
  });

  it('opens the files of a whole repository at the reviewed commit', () => {
    const target: ReviewTarget = { kind: 'github_repo', owner: 'acme', repo: 'projects-api', ref: 'main' };
    const reviewed = withFiles([], { title: null });
    setup(null, { source: { kind: 'github', target, reviewed } });
    expect(screen.getByText(`Source code is not shown for repository reviews. ${EACH}`)).toBeInTheDocument();
    expect(within(note('f1')).getByRole('link', { name: 'Lines 23–28 on GitHub' })).toHaveAttribute('href', `${BLOB}/${AUTH}#L23-L28`);
    expect(screen.getByRole('link', { name: `Open file ${AUTH} on GitHub` })).toHaveAttribute('href', `${BLOB}/${AUTH}`);
  });
});
