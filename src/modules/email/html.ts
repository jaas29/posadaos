// Untrusted e-mail HTML -> plain text. The application never renders guest HTML and never
// loads remote content (images, stylesheets, tracking pixels, frames): this converter keeps
// only readable text, so nothing remote is referenced by what PosadaOS stores or displays.
// It is a tokenizer-free, linear-time conversion: tags are dropped, not interpreted.

const DROP_WITH_CONTENT =
  /<(script|style|head|title|template|noscript|iframe|object|embed|svg|math|xml)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const COMMENTS = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[\s\S]*?\?>/g;
const BLOCK_BREAK = /<\s*(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/blockquote|\/pre|\/table|hr)\b[^>]*>/gi;
const LIST_ITEM = /<\s*li\b[^>]*>/gi;
const ANY_TAG = /<\/?[a-zA-Z][^>]*>/g;

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  laquo: "«",
  raquo: "»",
  iexcl: "¡",
  iquest: "¿",
  aacute: "á",
  eacute: "é",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  ntilde: "ñ",
  Aacute: "Á",
  Eacute: "É",
  Iacute: "Í",
  Oacute: "Ó",
  Uacute: "Ú",
  Ntilde: "Ñ",
  uuml: "ü",
  euro: "€",
  copy: "©",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code =
        entity[1] === "x" || entity[1] === "X"
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      return Number.isInteger(code) &&
        code > 0 &&
        code <= 0x10ffff &&
        !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : "";
    }
    return NAMED[entity] ?? match;
  });
}

/**
 * Removes characters that can disguise text: C0/C1 controls (except tab/newline) and
 * bidirectional overrides/isolates.
 */
export function stripUnsafeCharacters(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .replace(/[‪-‮⁦-⁩‎‏]/g, "");
}

/** Converts untrusted HTML to plain text (no markup, no URLs to remote resources kept). */
export function htmlToText(html: string): string {
  const text = html
    .replace(COMMENTS, "")
    .replace(DROP_WITH_CONTENT, "")
    .replace(LIST_ITEM, "\n• ")
    .replace(BLOCK_BREAK, "\n")
    .replace(ANY_TAG, "")
    // Any stray "<" that did not form a tag stays visible as text.
    .replace(/[ \t\f\v]+/g, " ");
  return normalizeText(decodeEntities(text));
}

/** Plain-text cleanup shared by text and converted HTML bodies. */
export function normalizeText(text: string): string {
  return stripUnsafeCharacters(text)
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
