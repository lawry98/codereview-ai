/** Where the content of an account page's pane starts and ends. */

/** For text to read (sign-in, settings): on the gutter beside the sheet, on the page's own edges in one column. */
export const DOCUMENT_EDGES = 'px-4 md:px-5 lg:pr-(--pane-end) lg:pl-(--pane-text)';

/** For lists, whose rows use the gutter: it goes only when the pane itself is narrow. Needs `AccountFrame`. */
export const LIST_EDGES = 'pr-(--pane-end) pl-(--pane-text) @max-[600px]/pane:pl-4';
