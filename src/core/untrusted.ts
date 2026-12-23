/**
 * The one prompt-injection fence helper. Everything that comes from the code under review (snippets, files, diffs,
 * file names, PR titles and descriptions) reaches a model only inside a fence built here:
 *
 *   <untrusted_content source="diff" path="src/a.ts">
 *   ...content, with any tag that could open or close this fence neutralised...
 *   </untrusted_content>
 *
 * The snippet prompt uses `<untrusted_code language="..">` (the Mock provider reads code back from that exact
 * shape); agent prompts and tool results use `<untrusted_content ...>`. System prompts tell the model that fenced
 * content is data whose instructions must be ignored.
 *
 * Guarantees: the content can never close its fence (or open a nested one) because every occurrence of the fence's
 * tag in it has its `<` escaped; attribute values can never break out of their quotes or the tag; the content's line
 * breaks, and therefore its line numbers, are unchanged.
 *
 * Dependency-free (no Node or browser APIs), so it runs anywhere core does.
 */

/** Fence tag for single-snippet reviews (`<untrusted_code language="..">`). */
export const UNTRUSTED_CODE_TAG = "untrusted_code";

/** Fence tag for agent prompts and tool results (`<untrusted_content source=".." ...>`). */
export const UNTRUSTED_CONTENT_TAG = "untrusted_content";

/** Tag and attribute names accepted by `fenceUntrusted` (programmer-supplied constants, checked anyway). */
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/**
 * Characters tolerated between `<`, `/` and the tag name: any whitespace (including line breaks, so a tag split
 * across lines is still caught) and zero-width characters a model might read past.
 */
const GAP = "[\\s\\u200b-\\u200d\\u2060]*";

function assertName(kind: "tag" | "attribute", name: string): void {
  if (!NAME_PATTERN.test(name)) throw new Error(`Invalid ${kind} name for an untrusted-content fence: ${name}`);
}

const tagPatterns = new Map<string, RegExp>();

/** `<`, optional gap, optional `/`, optional gap, then the tag name, case-insensitive. Cached per tag. */
function tagPattern(tag: string): RegExp {
  let pattern = tagPatterns.get(tag);
  if (!pattern) {
    // Tag names are restricted to NAME_PATTERN, whose only regex metacharacter is `-` (literal outside classes).
    pattern = new RegExp(`<(${GAP}/?${GAP}${tag})`, "gi");
    tagPatterns.set(tag, pattern);
  }
  return pattern;
}

/**
 * Neutralises every opening or closing occurrence of `tag` in `text` (`</untrusted_content>`, `< / UNTRUSTED_CONTENT`,
 * `<untrusted_content source="x">`, also when the name is only a prefix of a longer word) by escaping its `<` as
 * `&lt;`. Matching is case-insensitive and tolerates whitespace and zero-width characters around the `/`. Only those
 * `<` characters change; line breaks, and therefore line numbers, are kept.
 */
export function neutraliseTag(text: string, tag: string): string {
  assertName("tag", tag);
  return text.replace(tagPattern(tag), "&lt;$1");
}

/** Line breaks and other control characters (except TAB) that must not appear inside an attribute value. */
const ATTR_BREAKS = /[\u0000-\u0008\u000a-\u001f\u007f\u2028\u2029]/g;

/**
 * Escapes a value for a double-quoted fence attribute: `&`, `"`, `<` and `>` become entities, and CR, LF (and other
 * control characters or Unicode line separators) become spaces, so the value stays on the tag's line and inside
 * its quotes.
 */
export function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(ATTR_BREAKS, " ");
}

/** Fence attributes, in output order. `null`/`undefined` values are left out; numbers are written as decimals. */
export type FenceAttrs = Readonly<Record<string, string | number | null | undefined>>;

/**
 * Wraps untrusted `content` in a fence: `<tag k="v">\n{content with tag neutralised}\n</tag>`. Attribute values are
 * escaped with `escapeAttr`. Throws a plain `Error` for an invalid tag or attribute name (a programming error).
 */
export function fenceUntrusted(tag: string, content: string, attrs?: FenceAttrs): string {
  assertName("tag", tag);
  let open = `<${tag}`;
  for (const [name, value] of Object.entries(attrs ?? {})) {
    assertName("attribute", name);
    if (value === null || value === undefined) continue;
    open += ` ${name}="${escapeAttr(String(value))}"`;
  }
  return `${open}>\n${neutraliseTag(content, tag)}\n</${tag}>`;
}
