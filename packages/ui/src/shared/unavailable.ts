import type { UnavailableCause } from "../data/types";
import { counted, formatTime, shortSha } from "./format";

/** Why the history a document answers from is unavailable, as one sentence, and when it comes
 * back; `undefined` where it is available. */
export function unavailableReason(document: UnavailableCause): string | undefined {
  const past = document.past_fold_limit;
  if (past) {
    const pushes = counted(past.after_checkpoint, "base push", "base pushes");
    const saved = `${pushes} ${past.after_checkpoint === 1 ? "was" : "were"} saved`;
    return `${saved} ${since(past.checkpoint)}, more than the ${past.fold_limit} read at most, so its history cannot be given whole. It comes back when a base push saves its next full history.`;
  }
  const incomplete = document.listing_incomplete;
  if (incomplete) {
    return `The list of base pushes saved ${since(incomplete.checkpoint)} stopped before its end, so some may be missing. Its history comes back when a look reads the whole list.`;
  }
  return undefined;
}

type Checkpoint = NonNullable<UnavailableCause["past_fold_limit"]>["checkpoint"];

function since(checkpoint: Checkpoint): string {
  return checkpoint
    ? `since its last full history, at ${shortSha(checkpoint.sha)} of ${formatTime(checkpoint.committed_at)}`
    : "with no full history before them";
}
