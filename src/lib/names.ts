// "Who was this again?": finds the name under your finger and where it came up before.
// No word lists or AI: capital letters, checked against how this book uses the word.
import { capitalUse, chaptersWithName, countMissingBefore, getChapterRow } from "./db";
import { splitSentences } from "./highlight";
import { segmentChapter } from "./segment";

const WORD = /\p{L}[\p{L}\p{M}\p{N}]*(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;
const TITLES = /^(Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr)$/;
const JOINERS = /^ (of|of the|de|von|van|da|al) $/;
// first words of a sentence that a short book may never show in lowercase
const OPENERS =
  /^(\p{L}+ly|After|All|Although|And|Another|As|At|Because|Before|Both|But|Can|Did|Do|Even|Every|For|From|Hello|Here|How|However|If|In|Indeed|Instead|Just|Maybe|Meanwhile|My|No|Not|Nothing|Now|Oh|Okay|On|Once|One|Only|Our|Perhaps|Please|So|Some|Something|Soon|Still|Such|Thank|Thanks|That|Then|There|These|This|Those|Though|Thus|To|Two|Until|Well|What|When|Where|While|Who|Why|With|Yes|Yet|Your)$/u;
const NOT_NAMES = /^(I|I['’].*|He|She|It|We|You|They|The|A|An|His|Her|Its|Their)$/;

interface Token {
  word: string;
  start: number;
  end: number;
}

function tokenize(text: string): Token[] {
  return [...text.matchAll(WORD)].map((m) => {
    const word = m[0].replace(/['’]s$/, "");
    return { word, start: m.index, end: m.index + word.length };
  });
}

/** Written like a name: a capital first letter, but not all of them ("DING"). */
const capital = (w: string) => /^\p{Lu}/u.test(w) && /\p{Ll}/u.test(w) && !NOT_NAMES.test(w);

/** Whether a sentence starts here, where any word gets a capital. */
function startsSentence(text: string, tokens: Token[], i: number): boolean {
  if (i === 0) return true;
  const before = text.slice(0, tokens[i].start);
  if (/[\p{L}\p{N},;)]['’]?\s+$/u.test(before)) return false;
  return !(TITLES.test(tokens[i - 1].word) && before.endsWith(". "));
}

/** The name at `offset`, joined with its neighbours ("Elder Wen", "Tower of Dawn"). */
export async function nameAt(
  novelId: number,
  idx: number,
  text: string,
  offset: number,
): Promise<string | null> {
  const tokens = tokenize(text);
  const at = tokens.findIndex((t) => offset >= t.start && offset <= t.end);
  if (at < 0 || !capital(tokens[at].word)) return null;

  const between = (a: number, b: number) => text.slice(tokens[a].end, tokens[b].start);
  /** index of the next word of the same name in direction `d`, or -1 */
  const step = (i: number, d: 1 | -1): number => {
    for (let n = i + d; n >= 0 && n < tokens.length && Math.abs(n - i) <= 3; n += d) {
      if (!capital(tokens[n].word)) continue;
      const [a, b] = d > 0 ? [i, n] : [n, i];
      const gap = between(a, b);
      return gap === " " || JOINERS.test(gap) || (gap === ". " && TITLES.test(tokens[a].word)) ? n : -1;
    }
    return -1;
  };
  let first = at;
  let last = at;
  for (let n = step(first, -1); n >= 0; n = step(first, -1)) first = n;
  for (let n = step(last, 1); n >= 0; n = step(last, 1)) last = n;

  const phrase = () => text.slice(tokens[first].start, tokens[last].end);
  if (startsSentence(text, tokens, first)) {
    const { word } = tokens[first];
    const use = await capitalUse(novelId, idx, word, phrase());
    const known = use.lower + use.middle > 0;
    const isName =
      (first < last && use.phrase > 0) ||
      (known ? use.middle * 2 >= use.lower && use.middle > 0 : !OPENERS.test(word));
    if (!isName) {
      // "When Lin Fan": only the first word was ordinary
      if (at === first) return null;
      first = step(first, 1);
    }
  }
  return phrase();
}

export interface NameSpot {
  idx: number;
  title: string;
  segment: number;
  excerpt: string;
}

export interface NameInfo {
  /** Earlier chapters with the name, oldest first. */
  chapters: { idx: number; title: string }[];
  first: NameSpot | null;
  last: NameSpot | null;
  /** Earlier chapters without downloaded text, so not searched. */
  missing: number;
}

const EXCERPT_CHARS = 220;

function spotIn(
  segments: string[],
  name: string,
  strict: boolean,
  fromEnd: boolean,
): { segment: number; excerpt: string } | null {
  const plain = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${plain}(?![\\p{L}\\p{N}])`, "u");
  const mid = new RegExp(`[\\p{Ll}\\p{N},;] ${plain}(?![\\p{L}\\p{N}])`, "u");
  const order = segments.map((_, i) => (fromEnd ? segments.length - 1 - i : i));
  const segment = order.find((i) => (strict ? mid : re).test(segments[i]));
  if (segment === undefined) return null;
  const sentences = splitSentences(segments[segment]).map((s) => s.text.trim());
  const hit = Math.max(0, sentences.findIndex((s) => re.test(s)));
  let excerpt = sentences[hit];
  const next = sentences[hit + 1];
  if (next && excerpt.length + next.length < EXCERPT_CHARS) excerpt += ` ${next}`;
  if (excerpt.length > EXCERPT_CHARS) {
    // cut between words
    const from = excerpt.lastIndexOf(" ", Math.max(0, excerpt.search(re) - 60)) + 1;
    const to = excerpt.length <= from + EXCERPT_CHARS ? excerpt.length : excerpt.lastIndexOf(" ", from + EXCERPT_CHARS);
    excerpt = `${from ? "…" : ""}${excerpt.slice(from, to)}${to < excerpt.length ? "…" : ""}`;
  }
  return { segment, excerpt };
}

/** Where `name` came up before paragraph `segment` of chapter `idx`; never looks past it. */
export async function lookUpName(
  novelId: number,
  idx: number,
  title: string,
  before: string[],
  name: string,
): Promise<NameInfo> {
  // "Will" and "will": then only a capital in the middle of a sentence counts
  const strict = !name.includes(" ") && (await capitalUse(novelId, idx, name, name)).lower > 0;
  const [chapters, missing] = await Promise.all([
    chaptersWithName(novelId, idx, name, strict),
    countMissingBefore(novelId, idx),
  ]);
  const spot = async (c: { idx: number; title: string } | undefined, fromEnd: boolean) => {
    const row = c && (await getChapterRow(novelId, c.idx));
    const found = row?.content && spotIn(segmentChapter(row.content), name, strict, fromEnd);
    return c && found ? { ...c, ...found } : null;
  };
  const here = (fromEnd: boolean) => {
    const found = spotIn(before, name, strict, fromEnd);
    return found && { idx, title, ...found };
  };
  return {
    chapters,
    first: (await spot(chapters[0], false)) ?? here(false),
    last: (await spot(chapters[chapters.length - 1], true)) ?? here(true),
    missing,
  };
}

/** The single names in a phrase, to look up one of them instead. */
export const nameWords = (name: string) => {
  const words = tokenize(name)
    .map((t) => t.word)
    .filter((w) => capital(w) && !TITLES.test(w));
  return name.includes(" ") ? [...new Set(words)].filter((w) => w !== name) : [];
};
