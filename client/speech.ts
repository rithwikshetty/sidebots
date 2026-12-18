import { plainText, siteOf } from "../server/src/contract.ts";

// The most a voice is given at once. A long part makes some voices stop early, and the phone's takes 4,000 at most.
const PART = 400;

/**
 * What a message says aloud, in parts a voice reads one after another: its
 * words without markdown's marks, a paragraph at a time, with a long one cut
 * between sentences. Code is left out, a table is read by row, and an address
 * is only its site.
 */
export function speechParts(markdown: string): string[] {
  const prose = markdown
    .replace(/^ {0,3}(```+|~~~+)[\s\S]*?(^ {0,3}\1[^\n]*$|$(?![\s\S]))/gm, "\n\n")
    .replace(/^\s*\|?[\s:|-]*-{3}[\s:|-]*$/gm, "")
    .replace(/^\s*\|(.*)\|\s*$/gm, (_row, cells: string) => `${cells.split("|").map((cell) => cell.trim()).filter(Boolean).join(", ")}.\n`)
    .replace(/(?<!\]\()https?:\/\/[^\s)>\]]+/g, (address) => siteOf(address) ?? address)
    .replace(/<[^>\n]+>/g, "");
  return prose
    .split(/\n{2,}|\n(?=\s*(?:[-*+#]|\d+[.)])\s)|(?<=\.)\n/)
    .map(plainText)
    .filter((paragraph) => /[\p{L}\p{N}]/u.test(paragraph))
    .flatMap(sentences);
}

/** A paragraph in parts no longer than a voice is given, cut between sentences, and between words in a sentence that is longer still. */
function sentences(paragraph: string): string[] {
  const parts: string[] = [];
  let rest = paragraph;
  while (rest.length > PART) {
    const head = rest.slice(0, PART);
    const sentence = Math.max(...[". ", "! ", "? ", "。"].map((end) => head.lastIndexOf(end)));
    const cut = sentence > 0 ? sentence + 1 : head.lastIndexOf(" ") > 0 ? head.lastIndexOf(" ") : PART;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return rest ? [...parts, rest] : parts;
}
