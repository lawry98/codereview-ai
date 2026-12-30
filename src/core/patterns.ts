/**
 * Rules about text that hold on every surface, in one place each. No imports, so browser code may use this module directly
 * (`@/core/patterns`).
 */

/** A full commit id as Git writes it: 40 hex digits in lower case, or 64 in a SHA-256 repository. */
export const COMMIT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * What text from outside must not bring along: control characters, and the bidirectional embeddings, overrides and
 * isolates, which can reorder what a line shows. Tab and line feed stay. So do the marks U+061C, U+200E and U+200F, which
 * belong into Arabic and Hebrew text and cannot turn anything else around.
 *
 * Only for `replace`: with the flag `g`, `test` remembers where it stopped.
 */
export const UNSAFE_IN_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
/** The same for text of one line, where tab and line feed have no place either. */
export const UNSAFE_IN_LINE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
