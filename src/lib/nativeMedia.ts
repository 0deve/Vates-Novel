// JS side of the Android notification bridge (MediaControlBridge.kt),
// injected into the webview as window.NativeMedia. Everything here is a
// silent no-op on desktop, where souvlaki provides the OS media overlay
// instead.

interface NativeMediaInterface {
  playbackUpdate(title: string, chapter: string, playing: boolean): void;
  playbackCover(data: string): void;
  playbackStop(): void;
  screenColor(hex: string): void;
  widgetUpdate(novelId: number, title: string, chapter: string, left: string): void;
  widgetCover(data: string): void;
  /** What the app was opened for: "play:12", "read:12" or "". Clears it. */
  takeLaunch(): string;
  downloadUpdate(title: string, done: number, total: number): void;
  downloadEnd(): void;
  audioDownloadUpdate(
    title: string,
    chapter: string,
    done: number,
    total: number,
  ): void;
  audioDownloadEnd(): void;
}

declare global {
  interface Window {
    NativeMedia?: NativeMediaInterface;
  }
}

export const hasNativeMedia = (): boolean => !!window.NativeMedia;

// The notification only needs updating when something it shows changes;
// not on every spoken segment.
let lastPlayback = "";

export function playbackUpdate(
  title: string,
  chapter: string,
  playing: boolean,
): void {
  const key = `${title}|${chapter}|${playing}`;
  if (key === lastPlayback) return;
  lastPlayback = key;
  try {
    window.NativeMedia?.playbackUpdate(title, chapter, playing);
  } catch {
    // bridge gone (page reloading); nothing to do
  }
}

/** book cover as a data: URL, or "" for none */
export function playbackCover(data: string): void {
  try {
    window.NativeMedia?.playbackCover(data);
  } catch {
    // ignore
  }
}

/** color behind the status and navigation bars */
export function screenColor(hex: string): void {
  try {
    window.NativeMedia?.screenColor(hex);
  } catch {
    // ignore
  }
}

export function playbackStop(): void {
  lastPlayback = "";
  try {
    window.NativeMedia?.playbackStop();
  } catch {
    // ignore
  }
}

export function downloadUpdate(title: string, done: number, total: number): void {
  try {
    window.NativeMedia?.downloadUpdate(title, done, total);
  } catch {
    // ignore
  }
}

export function downloadEnd(): void {
  try {
    window.NativeMedia?.downloadEnd();
  } catch {
    // ignore
  }
}

export function audioDownloadUpdate(
  title: string,
  chapter: string,
  done: number,
  total: number,
): void {
  try {
    window.NativeMedia?.audioDownloadUpdate(title, chapter, done, total);
  } catch {
    // ignore
  }
}

export function audioDownloadEnd(): void {
  try {
    window.NativeMedia?.audioDownloadEnd();
  } catch {
    // ignore
  }
}

export type MediaAction =
  | "toggle"
  | "play"
  | "pause"
  | "next"
  | "prev"
  | "stop"
  | "launch"
  | "download-stop"
  | "audio-download-stop";

/** Notification / lock-screen button presses. Returns an unsubscribe fn. */
export function onMediaAction(cb: (action: MediaAction) => void): () => void {
  const handler = (e: Event) => {
    const action = (e as CustomEvent).detail?.action as MediaAction | undefined;
    if (action) cb(action);
  };
  window.addEventListener("native-media", handler);
  return () => window.removeEventListener("native-media", handler);
}
