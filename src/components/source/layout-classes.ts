/** Classes that several parts of the source pane share. */

/**
 * With wrapping off the code scrolls sideways inside its file (`data-wrap="off"`, a size container). Notes and folds stay
 * where they are, as wide as the pane.
 */
export const PINNED = 'in-data-[wrap=off]:sticky in-data-[wrap=off]:left-0 in-data-[wrap=off]:z-2 in-data-[wrap=off]:w-[100cqw]';

/** Notes, stubs and prose start where the code starts; in a narrow pane they use the width of the gutter too. */
export const CODE_INSET = 'pl-[calc(var(--gutter)+2px)] pr-6 @max-[600px]/pane:px-4';

/** Interface text between lines of code: the code around it resets the word spacing of the page and keeps its spaces. */
export const PROSE_IN_CODE = 'font-sans [word-spacing:0.045em] whitespace-normal';

/**
 * For controls inside a bar that is stuck under the header. The page's `scroll-padding-top` (globals.css) covers those
 * bars, so without this a Tab to a control that is in plain view would scroll the page by the height of the bars.
 */
export const IN_STICKY_BAR = '-scroll-mt-[calc(var(--header-h)+var(--panebar-h)+44px)]';
