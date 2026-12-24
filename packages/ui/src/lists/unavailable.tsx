import type { ReactNode } from "react";
import { cx } from "../shared/ui";
import { Hint } from "./hint";

/** Props of {@link UnavailableMark}. */
export interface UnavailableMarkProps {
  /** Why, in a sentence: an `unavailableReason`, or the reason a source refused with. */
  reason: string;
  /** Whose history it is, as the mark's explanation is named. */
  of: string;
  className?: string;
}

/** Said in place of a unit's budgets when its history is unavailable, so that it never reads as
 * a unit with no budgets or nothing wrong; the reason opens by hover, focus or tap. */
export function UnavailableMark({ reason, of, className }: UnavailableMarkProps): ReactNode {
  return (
    <span className={cx("obs-tag obs-unavailable", className)}>
      History unavailable
      <Hint label={`Why the history of ${of} is unavailable`}>{reason}</Hint>
    </span>
  );
}
