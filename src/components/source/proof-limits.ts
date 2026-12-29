/**
 * The caps of a proof's texts, as core's event schema sets them. They stand here again (a test compares them) because
 * the module that defines them brings the whole schema library into the browser.
 */
export const MAX_SANDBOX_OUTPUT_CHARS = 4_000;
export const MAX_SANDBOX_TEST_CODE_CHARS = 4_000;
/** The command, the path of the test and the error. */
export const MAX_SANDBOX_META_CHARS = 300;

/** At most `max` characters, the last one an ellipsis when something was cut. */
export function truncateText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
