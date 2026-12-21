import type { ReactNode } from "react";
import { cx } from "../shared/ui";

/** Props of {@link WorseBadge}. */
export interface WorseBadgeProps {
  /** How many budgets are worse: a `totals.worse`. */
  count: number;
  className?: string;
}

/** The one sentence a badge's tooltip and accessible name read. */
export function worseSentence(count: number): string {
  return count === 1
    ? "1 budget is worse and not yet fixed, whenever that began"
    : `${count.toLocaleString("en-US")} budgets are worse and not yet fixed, whenever that began`;
}

/**
 * How many budgets are worse and not yet fixed, as a plain count beside Worse's arrow, the arrow
 * alone in Worse's colour. Nothing is drawn at 0.
 */
export function WorseBadge({ count, className }: WorseBadgeProps): ReactNode {
  if (!Number.isFinite(count) || count <= 0) return null;
  const sentence = worseSentence(count);
  return (
    <span
      className={cx("obs-worse-badge", className)}
      role="img"
      aria-label={sentence}
      title={sentence}
    >
      <span className="obs-glyph obs-glyph-worse" aria-hidden="true">
        ▲
      </span>
      <span className="obs-count" aria-hidden="true">
        {count.toLocaleString("en-US")}
      </span>
    </span>
  );
}
