import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import type { Commit } from "../data/types";
import { formatTime, safeUrl, shortSha } from "../shared/format";
import { ExternalLink, useUiSettings } from "../shared/ui";

function ExternalMark(): ReactNode {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M5 2H2v8h8V7M7 1.5h3.5V5M10.5 1.5 5.5 6.5" />
    </svg>
  );
}

/** Closes on Escape and on a press outside `ref` and outside what opened it, which itself
 * closes or moves it. */
function useDismissal(
  ref: { readonly current: HTMLElement | null },
  opener: Element | null,
  onClose: (by: "keyboard" | "pointer") => void,
): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current("keyboard");
    };
    const onPointer = (event: PointerEvent) => {
      const { target } = event;
      if (!(target instanceof Node)) return;
      if (!ref.current?.contains(target) && !opener?.contains(target)) close.current("pointer");
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [ref, opener]);
}

/** The change behind a mark of a chart: its commit's title, linked to its recorded address, its
 * time and its hash, and what the consumer adds; the measurement's time alone without one. */
export function CommitPopover({
  commit,
  measuredAt,
  opener,
  onClose,
  className,
  style,
}: {
  commit: Commit | undefined;
  /** When it was measured, shown where there is no commit. */
  measuredAt: string | undefined;
  opener: Element | null;
  onClose: (by: "keyboard" | "pointer") => void;
  className: string;
  style: CSSProperties;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const { renderLink, renderCommitExtra, icons } = useUiSettings();
  useDismissal(ref, opener, onClose);
  // Focus goes in, so Tab reaches the link next and a screen reader reads what opened.
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={commit ? `Commit ${shortSha(commit.sha)}` : "Measurement"}
      tabIndex={-1}
      className={className}
      style={style}
      data-part="popover"
    >
      {commit ? (
        <>
          <ExternalLink url={commit.url} className="obs-popover-title" renderLink={renderLink}>
            {commit.summary || shortSha(commit.sha)}
            {safeUrl(commit.url) ? (
              <span className="obs-external" aria-hidden="true">
                {icons?.external ?? <ExternalMark />}
              </span>
            ) : null}
          </ExternalLink>
          <span className="obs-popover-facts">
            <span>Committed {formatTime(commit.committed_at)}</span>{" "}
            <span className="obs-mono">{shortSha(commit.sha)}</span>
          </span>
          {renderCommitExtra ? (
            <span className="obs-commit-extra">{renderCommitExtra(commit)}</span>
          ) : null}
        </>
      ) : measuredAt ? (
        <span>Measured {formatTime(measuredAt)}</span>
      ) : null}
    </div>
  );
}
