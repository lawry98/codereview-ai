# Design system

How the web app looks and behaves, and which parts to use for new screens. The source of truth is the code:
[`src/app/globals.css`](../src/app/globals.css) for tokens and base styles, [`src/components/`](../src/components/) for
components. What the screens do for a visitor is in [WEB_APP.md](WEB_APP.md).

- [The idea](#the-idea)
- [Colour tokens](#colour-tokens)
- [Type](#type)
- [Space, shape and layout](#space-shape-and-layout)
- [Severity, state and status](#severity-state-and-status)
- [Components](#components)
- [Code surfaces](#code-surfaces)
- [Motion](#motion)
- [Accessibility rules](#accessibility-rules)
- [Words](#words)
- [Do and do not](#do-and-do-not)

## The idea

**A review is a marked-up listing.** Code is the clear page, the app is the tinted margin, and a finding is a bracket
around the exact lines with a note under them. Three rules follow.

1. **Two planes.** The app speaks on the tinted frame (`background`). Code sits on the clear plane (`surface-code`), and
   so do text fields. There are no cards. The selected row takes the code plane's colour and runs into the pane beside
   it, so the selection visibly opens into the source; a 3px bar in ink at its left edge says which row it is.
2. **The gutter is the spine.** One gutter (mark, number, sign) on every screen. It holds severity marks, line numbers,
   diff signs and, in Activity, step numbers.
3. **List by severity, source by location.** The sheet on the left says what matters, the pane on the right says where.
   One selection moves both, and it is in the address (`#f4`).

## Colour tokens

Every token has a light and a dark value and is a Tailwind colour (`bg-surface-code`, `text-critical`). The theme follows
the system until the visitor picks one; `next-themes` sets the class `dark` on `<html>`. Components never use raw
colours or Tailwind's own palette.

| Group | Tokens | Use |
| --- | --- | --- |
| Planes | `background`, `surface-code`, `popover` | The frame; code, fields and outputs; menus, dialogs and toasts |
| Rows and controls | `surface-hover`, `surface-selected` | Hover; pressed, or switched on |
| Text | `foreground`, `foreground-soft`, `muted-foreground` | Text; long prose; metadata and secondary text |
| Lines | `border`, `border-strong` | Separators only; edges of controls |
| Action | `primary` (`-hover`, `-active`, `-foreground`), `ring` | The one filled button of a view; focus |
| Severity | `critical`, `warning`, `info`, each with `-mark` | The word; the mark and the bracket |
| Checks and runs | `pass`, `fail` | A proven finding, a passed test; a failed run or tool call. `destructive` is for form errors |
| Diff | `diff-add`, `diff-del`, each with `-gutter`, `-word`, `-mark` | Line, gutter, changed word, sign. Blue is added, sand is removed |
| Code | `code-*`, `line-number` | Syntax colours and numbers |

Text and code reach at least 4.5:1 on every plane they appear on, in both themes; marks, control edges and the focus
ring reach at least 3:1. Check both themes when a value changes.

## Type

**Spline Sans** for the interface and **Spline Sans Mono** for code, loaded with `next/font` in
[`layout.tsx`](../src/app/layout.tsx). Figures are tabular everywhere, so numbers in a column line up.

| Class | Size and line, small screens | Use |
| --- | --- | --- |
| `text-xs` | 12/16 | Row metadata, captions, footer |
| `text-sm` | 13/18, 14/20 | Controls, tabs, secondary text |
| `text-base` | 14/21, 15/23 | Body, finding rows |
| `text-md` | 15/23, 16/24 | The title of an open note (its text when there is no title), the wordmark |
| `text-lg` | 18/24 | Title of a review or a pane, section heads |
| `text-xl` | 22/28 | Page title, figures of the readout |
| `text-2xl` | 32/32 | Reserved for the largest figure of a page; nothing uses it today |
| `text-code` | 13/20, 12.5/19 | Code, paths, commands, ids |

Weights are 400, 500 and 600. Mono is only for things that are code: never for ordinary labels or numbers. Prose is at
most 74 characters wide. A selected tab reserves its bold width (`tabClasses` with `data-label`), and a selected row does
not change weight, so nothing moves.

## Space, shape and layout

- A 4px grid. The sheet has 20px at its sides, 16px on phones. The pane has two edges: `--pane-text`, where code and all
  text start, and `--pane-end`, where text and controls end.
- Radius: 4px for controls, code blocks and menus (`rounded-md`), 2px for focus and small parts (`rounded-sm`), 6px for
  dialogs (`rounded-lg`), none for panes, rows and notes. Only what floats has a shadow (`shadow-popover`).
- `--header-h` 44px, `--panebar-h` 40px, `--sheet-w` 400px (320 to 560, set by the `Splitter`: drag, arrow keys, or a
  press for the next of three widths; it can be held on 9px along the line and on 24px beside the bar on top of the
  pane, where no control is near), `--gutter` 82px, 62px on phones, its number column in rem. `--control-h` is 32px
  and `--control-h-sm` 28px; both are 44px on phones.
- **1024px and up:** sheet and source side by side. The sheet sticks below the header and scrolls by itself; the source
  scrolls with the window, so find in page and scroll restoration work. **Below 1024px:** one column, sheet then source,
  with `FindingBar` at the bottom, and the AI warning at the end of the page. A tab opens with its first row right under
  the tab bar. Below 768px text and controls grow and the gutter shrinks. Nothing scrolls sideways
  from 320px up, except code with wrapping off, the paste editor in one column and wide tables, inside themselves.
- **These limits are in rem** (64 and 48, as `lg` and `md`), in classes, `globals.css` and `use-media-query.ts` alike:
  with a larger text size in the browser there is room for less. The header itself stays 44px, and nothing in it grows
  taller. It follows its own width instead of the window's (`@container/header`) and gives up, in this order, the
  account links, the GitHub link and its one line. Bars of the sheet may take a second line; the filters stick below the
  tool row however tall that is (`--tools-h`).
- Notes and the `/evals` document are at most 60rem wide, so a figure or a button stays near what it belongs to. Lines of
  code take the whole pane.
- **Account pages** have the same two planes (`AccountFrame`). Lists (`/reviews`, `/pulls`) have a splitter and keep the
  gutter (`LIST_EDGES`): it holds severity marks beside the chart and pull request numbers, or stays empty. Documents
  (`/settings`, `/sign-in`) have no splitter (`DOCUMENT_EDGES`, as `/evals`).
- What can hold code or a path is `min-w-0` or `minmax(0,1fr)`, or a long line widens the page.
- **Anything that sticks at the top of the window needs `stays-in-view`.** The page's scroll padding keeps anchors and
  focus below those bars (`--bars`); without the utility, a Tab into the bar itself scrolls the page by half a screen.
  In a window up to 480px high (a phone in landscape, or strong zoom) only the page header sticks: give the bar
  `short:static`, or `short:relative` when something in it is placed by it. A dialog scrolls as a whole there.
- `sheet-scroll` is for the sheet: where scrollbars take room, its track has the colour of the code plane, so the
  selected row still reaches the pane.

## Severity, state and status

Severity owns colour, in one mark and one word. No tinted rows and no filled badges.

| Severity | Mark | Token |
| --- | --- | --- |
| Critical | Filled diamond | `critical`, `critical-mark` |
| Warning | Filled triangle | `warning`, `warning-mark` |
| Info | Open ring | `info`, `info-mark` (slate, not blue: blue is an added line) |

- `SeverityMark` differs by shape as well as colour and is hidden from screen readers, so the word is always there too:
  `SeverityLabel`, or `sr-only` text in a row.
- **State** (`FindingState`) is one word group per finding: how it left the result ("Merged into f2", "Dropped by
  verifier"), else its proof ("Proven", "Reproduced", "Fix failed", "Not reproduced", "Inconclusive"), else its verdict
  ("Verified", "Not verified", "Not checked yet"). Only "Proven" has a colour, `pass`.
- On a review of one's own, **Resolved** or **Dismissed** stands in place of the state, and the title is muted. The
  counts, the score and the marks stay as they are: a dismissed finding is still a finding of that review.
- A test that failed **before** the fix is good evidence: ink with a cross, not red. `fail` means that a run or a tool
  call failed.
- **Category** is plain muted text. **Score** is a figure without a colour; its word is in Run details, and in a list it
  says what it is: "Score 4/10".
- **"No findings" is a verdict.** It is only for a review that read everything and was not simulated. Else the words are
  "Stopped early" or "Nothing reported", without a score.
- **Simulated** is one sentence (`SimulatedNote`), once per page, from the first event of a run on. It is not amber,
  because amber is a warning finding. Its score is a "simulated score", and a run without findings "reported nothing" and has
  no score (`judgedScore`): it never says that there are no issues.

## Components

| Folder | What is in it |
| --- | --- |
| `ui/` | Primitives on Radix UI: `Button`, `Input` (and `fieldClasses` for a native select), `Select`, `Switch`, `Checkbox`, `Textarea`, `Tabs`, `DropdownMenu`, `Dialog`, `Tooltip`, `Disclosure`, `Skeleton`, `Toaster`, `RunningDot` |
| `shell/` | `Header`, `AccountControl` (the account links beside the wordmark, "Sign in", the account menu), `SkipLink`, `ThemeMenu`, `FooterNote` (one is visible per page: at the end of the sheet, or of the page in one column), `HistoryGuard` (draws nothing: after a reload it loads older history entries of a review anew, see [`lib/history-place.ts`](../src/lib/history-place.ts)) |
| `review/` | Atoms: `SeverityMark`, `SeverityLabel`, `FindingState`, `SimulatedNote`, `CodeBlock`, `Kbd` |
| `launch/` | The start page |
| `workspace/` | `ReviewWorkspace` and its parts. It takes a `ReviewModel` and a `WorkspaceSource`, so live runs, replays, saved runs and snippets are the same screen |
| `source/` | `SourcePane`: code with findings, for a demo, a snippet and a pull request's diff alike, or the report by file (`GitHubReport`) when there is no code. `GitHubLinks` makes every link to a file or its lines |
| `activity/` | `ActivityView`: every step and tool call |
| `account/` | Shared: `AccountFrame`, `SignInPanel` (the whole page for somebody who is not signed in), `SignInButton`, `FactRow` (one line of a document: what, its text, its control), `ChoiceRows` (one of several: rows beside the pane, a menu in one column), `SearchField`, `TimeAgo`, and `states.tsx` (below). Then a folder per page (`reviews/`, `pulls/`, `settings/`) and `review/` for the notes and the post dialog on a review |

**Button.** One `primary` per view, for the action the view is for. `outline` for other actions, `quiet` in bars and
rows, `icon` with an `aria-label`. `link` reads as text: with `size="sm"` when it stands by itself (it then has a 44px
touch area), without a size inside a sentence. `loading` keeps the focus and ignores clicks; change the label too. No
button is red: one that deletes says what it deletes, stands in a dialog that says what goes with it, and Cancel has the
focus.

**Disclosure** (a native `details`) for what most readers skip: it works with find in page and without JavaScript.
**Dialog** for what stands apart from the page: the list of shortcuts, a link to copy by hand, the question before
something is deleted, and posting to GitHub in its three steps. While it deletes or posts it cannot be closed.
**Tooltip** never holds the only copy of something. **Copy buttons** answer in place: `useCopy` with `CopyLabel`
("Copied" for 1.5 seconds) or a check icon, and `CopiedStatus` for screen readers. **Toast** only for what has no
control on screen (the keys `c`, `r` and `d`, free runs left, a sign-out that failed); an error stands beside the
control that caused it, in the same words once. Toasts are at the bottom, because Stop and New review are at the top,
and they are no tab stops.

**States of an account page** (`account/states.tsx`). The heading and the fixed controls are there at once. `Loading`
shows skeletons after 200ms, in the size of what comes, and says once what loads. `LoadFailed` stands where the content
is missing, with "Try again" or a new sign-in; `EmptyPane` says what to do next, and its title aloud (`Announce`);
`SignInNotice` takes the place of everything private when the sign-in is over. Private content is mounted only while
`useAccountPage` says `signed_in`, and goes with it.

**Chart** (`account/reviews/LaneChart`). One lane per severity on one scale, with the mark and the word beside it, a
number at each column instead of an axis, and the same numbers in a table below. A chart must read without its colours.

**On demand.** What a first view does not show loads later: `LazyActivityView`, `LazyImprovedCode` and, on the start
page, `LazyReviewWorkspace` (all made with [`source/on-demand.tsx`](../src/components/source/on-demand.tsx)), the theme
menu and the account menu (`use-menu-on-demand.ts`), the list of shortcuts and the link to copy by hand
(`use-module.ts`), the toaster (use `notify`), the highlighter with its grammars, the changed words, the schemas that
check a stream, a recording and the example list, and on `/r/[id]` the `Replayer` and the planted bugs. Client code
imports no values from a schema module it does not need: they bring the whole schema library
([`client-code.test.ts`](../src/app/client-code.test.ts) checks every page but the start page). Pages that everybody
opens load account code only in a browser where somebody signed in: they ask `mayBeSignedIn()`
([`shell/sign-in-hint.ts`](../src/components/shell/sign-in-hint.ts)) first. The exception is the header's own part,
which elsewhere comes when the browser is idle; the header leaves room for it, so nothing moves. `npm run e2e` fails
when a page's first JavaScript passes its limit in [`scripts/e2e/size.mjs`](../scripts/e2e/size.mjs).

**Text** comes from [`lib/format.ts`](../src/lib/format.ts) (locations, durations, dates, plurals, cost) and
[`lib/categories.ts`](../src/lib/categories.ts), so a value looks the same everywhere. What a finding is called in a list,
a closed note or Activity is `findingHeadline`: its title, or its text without one. State that a run implies comes from
[`lib/review-model.ts`](../src/lib/review-model.ts), not from events read in a component.

## Code surfaces

- A row is mark, number, sign and code. Numbers and signs cannot be selected, so a copy holds only the code; screen
  readers hear the number and the kind of the line ("Line 6, added"), and changed words are `<ins>` and `<del>`. A
  removed line has no number, unless the whole file is gone: another line has it now.
- **The gutter carries the diff**, the line has only a trace of the colour, and changed words are highlighted, a moment
  after the text (`useChangedWords`). A wholly new file has no tint: its header says "New file, 40 lines".
- Changes and findings are shown with 3 lines around them; the rest folds into "42 unchanged lines". Rows are built from
  the whole file where the page has it ([`lib/source-rows.ts`](../src/lib/source-rows.ts)).
- A **pull request from GitHub** has only its diff. What is between two hunks reads "27 unchanged lines not shown" and does
  not open. A finding outside the hunks stands above the first line of its file, marked "Line 34, not in the diff"; one in
  a file that did not change is listed below the files. A file without a diff, a cut one and a cut list of files each say
  so in one sentence. Files start open until 1,500 lines are, then only those with findings.
- A **bracket** runs from the first to the last line in the severity's mark colour, with a foot at the end; one line has
  the mark only. The selected finding is an open note under its last line, the others are one line each. Findings with the
  same headline also show the line they are about (`flagged-line.ts`), in the list as well.
- A **planted bug** of a demo is the answer key, not a result: a dotted bracket in `foreground` at the edge of the gutter
  and the words "Planted bug". It never has a severity colour, so it can stand beside a finding on the same lines.
- Lines wrap by default and continue two characters past their own indentation. With wrapping off the file scrolls
  sideways under a fixed gutter, and notes keep the width of the pane. The same switch holds for suggested code, a test and
  its output (`CodeBlock wrap`); `hangingIndent` is the one place that knows where a wrapped line goes on.
- Without code (a repository, or a pull request without any diff) the brackets stand around the notes, one sentence says
  why, and each location links to the lines on GitHub. A suggested fix is never drawn as a diff there: it has no original
  beside it.
- Links go to the reviewed commit; a deleted file and a review without a known commit link to the pull request's "Files
  changed".
- Highlighting loads after the text and changes no metrics. Text from a run, a file or a model is only ever a React text
  node, and one line is cut after 2,000 characters.

## Motion

| What | Token | Time |
| --- | --- | --- |
| Hover, press | `--dur-1` | 90ms |
| Opening a menu, a disclosure, or a note where it was clicked | `--dur-2` | 160ms, closing 100ms (`--dur-out`) |
| A finding landing in the list, once | `--dur-3` | 240ms |
| `RunningDot`, the only loop | | 1.6s |

A finding that is pressed in the source stays under the pointer, although the open note above it closes. Selection,
scrolling, tabs and the theme change at once, and so does a note that the list or the keyboard goes to. No entrances on load and no shimmer. With reduced motion every
duration is zero and the dot is still.

## Accessibility rules

- **Keyboard.** Everything works without a mouse. Focus is a 2px outline in `ring`, inside the edge on full-width rows. A
  control that disappears while it has focus hands it on. What happens in the background never moves focus: the next key
  could press a button that starts a review. Single-key shortcuts can be turned off.
- **Pressing.** A tab changes with the click, not when the mouse goes down, so a press can still be called off. What
  somebody wrote and deletes comes back with Undo, or a dialog asks first.
- **Screen readers.** One polite live region per review (`Announcer`): phases, findings at most every 3 seconds, the end.
  One `role="alert"` for a failure. Lists, regions and tables have names.
- **Never colour alone.** Shape and word for severity, sign and word for a diff, text for a state. The surface colours are
  too close to each other to say "selected" or "on": add a bar, a line or an edge.
- **Forced colours.** Backgrounds disappear there, so selection and "on" are outlines (`globals.css`), and marks drawn with
  a background need a `forced-colors:` system colour.
- **Touch.** 44px for every control on phones; `touch-target` widens the hit area of small ones on any touch screen.
- **Without JavaScript** a shared review shows its result, list and notes, and links to findings work.

## Words

Sentence case, plain verbs, no exclamation marks. A control says what happens ("Copy link"), and keeps its name through
the flow. Errors say what happened and what to do next. Never tell a visitor to change the server:
[`lib/visitor-errors.ts`](../src/lib/visitor-errors.ts) rewrites those messages. Commas, not middle dots, between facts.

## Do and do not

| Do | Do not |
| --- | --- |
| Separate with a line, or with a change of plane | Put things in cards, or use a line and a tint for the same edge |
| Say a severity with its mark and its word | Tint a row, or use severity colours for anything else |
| Use tokens and check both themes | Use a raw colour or a palette class such as `red-500` |
| Say what is known: "Not verified", "Stopped early" | Show progress, cost or certainty that nobody measured |
| Ask `ReviewModel` | Read run events in a component |
| Say to whom something is visible: "Only you can see your notes." | Tell a stranger that a review has notes |
| Say what a step brings with it before the button that leads there | Leave it to the page of another site |
| Add `stays-in-view` to a new sticky bar | Animate a height, or scroll smoothly |
| Name a test's target by role, name or `data-` hook | Query colour or layout classes |
