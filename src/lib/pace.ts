// listening-time estimates, corrected by how long each voice really takes

// measured on edge voices at 1.0x; both parts shrink with speed
const PARAGRAPH_PAUSE_MS = 850;
const CHAR_MS = 61;
// whole-book estimates only have a word count
const WORDS_PER_MIN = 160;

const KEY = "voice-pace";
// how much listening is remembered per voice, so newer outweighs older
const MEMORY_MS = 10 * 60_000;

type Pace = Record<string, { est: number; act: number }>;

function load(): Pace {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}") as Pace;
  } catch {
    return {};
  }
}

/** Two voices together have their own pace. */
export const paceKey = (voice: string, dialogue: string) =>
  dialogue ? `${voice}+${dialogue}` : voice;

const speed = (rate: number) => Math.max(0.1, 1 + rate / 100);

function voiceFactor(voice: string): number {
  const p = load()[voice];
  // a few seconds of listening says too little
  return p && p.est > 20_000 ? p.act / p.est : 1;
}

/** speaking time of one paragraph at 1.0x, before the voice correction */
export const paragraphMs = (text: string) => PARAGRAPH_PAUSE_MS + text.length * CHAR_MS;

export const listenMinutes = (baseMs: number, voice: string, rate: number) =>
  (baseMs * voiceFactor(voice)) / speed(rate) / 60_000;

export const listenMinutesForWords = (words: number, voice: string, rate: number) =>
  listenMinutes((words / WORDS_PER_MIN) * 60_000, voice, rate);

/** learn from a paragraph that played start to finish in `actualMs` */
export function recordPace(voice: string, text: string, rate: number, actualMs: number): void {
  const est = paragraphMs(text) / speed(rate);
  const ratio = actualMs / est;
  // stalls and network waits aren't the voice's pace
  if (!(ratio > 0.3 && ratio < 3)) return;
  const all = load();
  const p = all[voice] ?? { est: 0, act: 0 };
  const keep = Math.min(1, MEMORY_MS / (p.est + est));
  all[voice] = { est: (p.est + est) * keep, act: (p.act + actualMs) * keep };
  localStorage.setItem(KEY, JSON.stringify(all));
}
