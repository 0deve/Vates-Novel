// Splits a paragraph into narration and speech, so dialogue can have its own voice.
// Playback and downloads both use this, or the saved audio would not be found.
import { hasSpeakableText } from "./highlight";
import { isDeviceVoice } from "./nativeTts";

export interface SpeechPart {
  text: string;
  voice: string;
}

/** Closing quote for each opening one.
 * shortcut: single quotes are left to the narrator, they look like apostrophes. */
const CLOSERS: Record<string, string> = {
  "“": "”",
  '"': '"',
  "「": "」",
  "『": "』",
  "«": "»",
};

/** Speech, or only a term in quotes like the “Heavenly Sword”? */
function isSpeech(inner: string, before: string, after: string): boolean {
  if (!before && (!after || /^[,.]/.test(after))) return true;
  const words = inner.split(/\s+/);
  if (/[!?…:;—–~！？。-]$/.test(inner)) return true;
  if (/[.,]$/.test(inner)) return words.length > 3 || !/[\p{L}\p{N}]$/u.test(before);
  // no punctuation inside: a sentence has lowercase words, a title mostly doesn't
  return (!before || /[,:]$/.test(before)) && words.slice(1).some((w) => /^\p{Ll}/u.test(w));
}

/** Where the quote opened at `start` ends, or the text length if it never does. Web
 * novels mix up “ ” and ", so what they mean depends on the space around them. */
function closingAt(text: string, start: number): number {
  const closer = CLOSERS[text[start]];
  const mixed = '“”"'.includes(closer);
  let depth = 1;
  let i = start + 1;
  for (; i < text.length; i++) {
    if (!(mixed ? '“”"' : closer).includes(text[i])) continue;
    const opens = /\s[“"]\S/.test(text.slice(i - 1, i + 2));
    depth += opens ? 1 : -1;
    if (depth === 0) break;
  }
  return i;
}

/** Voice for dialogue, or "" for none. An online voice can't join an offline narrator. */
export const dialogueVoice = (voice: string, saved: string | null) =>
  saved && saved !== voice && isDeviceVoice(saved) === isDeviceVoice(voice) ? saved : "";

/** The paragraph in speaking order. In one piece when only one voice reads it, so
 * audio saved without a dialogue voice is found again. */
export function speechParts(text: string, voice: string, dialogue: string): SpeechPart[] {
  const whole = [{ text, voice }];
  if (!dialogue) return whole;

  const parts: SpeechPart[] = [];
  const add = (from: number, to: number, speaker: string) => {
    const piece = text.slice(from, to).trim();
    if (!hasSpeakableText(piece)) return;
    const last = parts[parts.length - 1];
    if (last?.voice === speaker) last.text += ` ${piece}`;
    else parts.push({ text: piece, voice: speaker });
  };

  let done = 0;
  for (let i = 0; i < text.length; i++) {
    if (!CLOSERS[text[i]]) continue;
    // a straight quote only opens before a word, so 6" is left alone
    if (text[i] === '"' && !/(^|[\s([—–…-])"\S/.test(text.slice(Math.max(0, i - 1), i + 2))) continue;
    const end = closingAt(text, i);
    // never closed: the speech goes on in the next paragraph
    const open = end >= text.length;
    const inner = text.slice(i + 1, end).trim();
    if (open || isSpeech(inner, text.slice(0, i).trim(), text.slice(end + 1).trim())) {
      add(done, i, voice);
      add(i, end + 1, dialogue);
      done = end + 1;
    }
    i = end;
  }
  add(done, text.length, voice);
  if (parts.length === 0) return whole;
  return parts.length === 1 ? [{ text, voice: parts[0].voice }] : parts;
}
