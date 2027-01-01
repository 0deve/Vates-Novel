// your own reading status for a novel. NULL in the database means "work it
// out from the progress"; only a different choice is stored.
import type { LibraryNovel } from "../types";

export type ReadStatus = "not_started" | "reading" | "completed" | "dropped";

export const STATUS_LABELS: Record<ReadStatus, string> = {
  not_started: "Not started",
  reading: "Reading",
  completed: "Completed",
  dropped: "Dropped",
};

type Progress = Pick<LibraryNovel, "last_read_chapter" | "chapter_count" | "status">;

export function autoStatus(n: Progress): ReadStatus {
  if (!n.last_read_chapter) return "not_started";
  // caught up on an unfinished novel isn't completed
  const ongoing = /ongoing/i.test(n.status ?? "");
  return n.chapter_count > 0 && n.last_read_chapter >= n.chapter_count && !ongoing
    ? "completed"
    : "reading";
}

export const readStatus = (n: Progress & { read_status: ReadStatus | null }): ReadStatus =>
  n.read_status ?? autoStatus(n);
