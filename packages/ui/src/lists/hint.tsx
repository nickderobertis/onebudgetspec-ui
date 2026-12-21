import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cx, type PartClassNames, part } from "../shared/ui";

/** Props of {@link Hint}. */
export interface HintProps {
  /** What it explains, read as its button's accessible name, such as "About Top changes". */
  label: string;
  /** The explanation. */
  children: ReactNode;
  /** What the button shows; a small "i" by default. */
  trigger?: ReactNode;
  className?: string;
  classNames?: PartClassNames<"button" | "panel">;
}

/**
 * An explanation kept off the page until wanted: it opens on hover, on tap and on keyboard
 * focus, and closes on Escape, on leaving and on a second tap.
 */
export function Hint({ label, children, trigger, className, classNames }: HintProps): ReactNode {
  const id = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const openBeforePress = useRef<boolean | undefined>(undefined);
  const open = !dismissed && (hovered || focused || pinned);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDismissed(true);
        setPinned(false);
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (root.current && event.target instanceof Node && !root.current.contains(event.target)) {
        setPinned(false);
        setHovered(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hovering only opens the explanation early for a pointer; the button inside opens it by tap and keyboard focus and Escape closes it
    <span
      ref={root}
      className={cx("obs-hint", className)}
      onMouseEnter={() => {
        setDismissed(false);
        setHovered(true);
      }}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        className={part("obs-hint-button", "button", classNames)}
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onFocus={() => {
          setDismissed(false);
          setFocused(true);
        }}
        onBlur={() => setFocused(false)}
        onPointerDown={() => {
          openBeforePress.current = pinned && !dismissed;
        }}
        onClick={() => {
          const wasOpen = openBeforePress.current ?? open;
          openBeforePress.current = undefined;
          if (wasOpen) {
            setDismissed(true);
            setPinned(false);
          } else {
            setDismissed(false);
            setPinned(true);
          }
        }}
      >
        {trigger ?? <span aria-hidden="true">i</span>}
      </button>
      {open ? (
        <span role="tooltip" id={id} className={part("obs-hint-panel", "panel", classNames)}>
          {children}
        </span>
      ) : null}
    </span>
  );
}
