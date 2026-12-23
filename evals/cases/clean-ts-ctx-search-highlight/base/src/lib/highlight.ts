const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Returns `text` as an HTML string in which every case-insensitive occurrence of a word of `query`
 * is wrapped in <mark>. Matching runs on the raw text and every piece is escaped before it is joined.
 */
export function highlightTerms(text: string, query: string): string {
  const terms = query
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length) // prefer the longer term where one starts another
    .map(escapeRegExp);
  if (terms.length === 0) return escapeHtml(text);

  // With one capturing group, split() puts the matched terms at the odd indexes.
  const pieces = text.split(new RegExp(`(${terms.join("|")})`, "i"));
  return pieces
    .map((piece, index) => (index % 2 === 1 ? `<mark>${escapeHtml(piece)}</mark>` : escapeHtml(piece)))
    .join("");
}
