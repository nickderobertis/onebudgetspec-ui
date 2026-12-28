import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { BudgetPoint } from "../data/types";
import { formatTime, formatValue, shortSha } from "../shared/format";
import { type PartClassNames, part } from "../shared/ui";

/** One measurement where its chart draws it, in the chart's own pixels. */
export interface Spot {
  key: string;
  point: BudgetPoint;
  unit: string;
  x: number;
  y: number;
  /** Its part's edges: where the part, its value axis and its plot's end stand. */
  part: { left: number; axis: number; right: number };
}

/** The plot's top and bottom, in the chart's own pixels. */
export interface Heights {
  top: number;
  bottom: number;
}

/** What a popover was opened for: a measurement or a suspected commit's mark, by its key. */
export interface Opened {
  of: "spot" | "mark";
  key: string;
  opener: Element | null;
}

/** How near a pointer is to be on a dot itself rather than beside it. */
const ON_DOT = 5;

/** The measurement nearest in time to a place in the chart, or the one whose dot is there: dots
 * of one moment, or nearly, are told apart by their height. */
function nearest(spots: readonly Spot[], x: number, y: number): Spot | undefined {
  let found: Spot | undefined;
  let least = Number.POSITIVE_INFINITY;
  for (const spot of spots) {
    const [across, along] = [Math.abs(spot.x - x), Math.abs(spot.y - y)];
    const away = Math.hypot(across, along);
    const rank = away <= ON_DOT ? away : ON_DOT + across + along / 1e6;
    if (rank < least) [found, least] = [spot, rank];
  }
  return found;
}

/** A chosen measurement, and what ends the choice: a mouse leaving, the keyboard's focus
 * leaving, or, by touch, only the next choice. */
interface Chosen {
  key: string;
  until: "leave" | "blur" | "next";
}

/** Where a chart's cursor stands and what its popover is of, by pointer, touch and keyboard.
 * With nothing chosen the cursor rests on the latest measurement. */
export function useChartCursor(spots: readonly Spot[], heights: Heights, width: number) {
  const [chosen, setChosen] = useState<Chosen | undefined>(undefined);
  const [opened, setOpened] = useState<Opened | undefined>(undefined);
  const slider = useRef<HTMLDivElement>(null);
  // A click names whole pixels alone; the press before it, the place the cursor was shown for.
  const pressed = useRef({ by: "mouse", clientX: 0, clientY: 0 });

  // An open popover holds the cursor on its measurement while the pointer travels to it.
  const key = opened?.of === "spot" ? opened.key : chosen?.key;
  const known = spots.findIndex((spot) => spot.key === key);
  const at = known < 0 ? spots.length - 1 : known;

  const under = (
    drawing: SVGSVGElement,
    { clientX, clientY }: { clientX: number; clientY: number },
  ): Spot | undefined => {
    const box = drawing.getBoundingClientRect();
    const drawn = box.width > 0 ? width / box.width : 1;
    const y = (clientY - box.top) * drawn;
    // Below the plot stand the labels, whose button a pointer must reach without moving them.
    if (y > heights.bottom + ON_DOT) return undefined;
    return nearest(spots, (clientX - box.left) * drawn, y);
  };

  const open = (next: Opened) =>
    setOpened((was) =>
      was && was.opener === next.opener && next.opener !== slider.current ? undefined : next,
    );

  return {
    at,
    opened,
    open,
    slider,
    close(by: "keyboard" | "pointer") {
      setOpened(undefined);
      if (by === "pointer") {
        setChosen((was) => (was?.until === "blur" ? undefined : was));
        return;
      }
      const spot = opened?.of === "spot" ? opened.key : undefined;
      if (spot !== undefined)
        setChosen((was) => (was?.until === "next" ? was : { key: spot, until: "blur" }));
      const back = opened?.opener;
      if (back instanceof HTMLElement || back instanceof SVGElement) back.focus();
    },
    /** On the element holding the drawing, its labels and its popover. */
    around: {
      onPointerLeave(event: PointerEvent) {
        if (event.pointerType === "mouse")
          setChosen((was) => (was?.until === "leave" ? undefined : was));
      },
      onBlur(event: FocusEvent<HTMLElement>) {
        const { currentTarget, relatedTarget } = event;
        // The document keeps its focused element while the window alone loses focus.
        if ([relatedTarget, document.activeElement].some((to) => currentTarget.contains(to)))
          return;
        setChosen((was) => (was?.until === "blur" ? undefined : was));
      },
    },
    /** On the drawing itself. */
    drawing: {
      onPointerDown(event: PointerEvent) {
        const { pointerType, clientX, clientY } = event;
        pressed.current = { by: pointerType, clientX, clientY };
      },
      onPointerMove(event: PointerEvent<SVGSVGElement>) {
        if (event.pointerType !== "mouse") return;
        const spot = under(event.currentTarget, event);
        if (spot)
          setChosen((was) =>
            was?.key === spot.key && was.until === "leave"
              ? was
              : { key: spot.key, until: "leave" },
          );
      },
      onClick(event: MouseEvent<SVGSVGElement>) {
        const { target } = event;
        // A mark or a link in the drawing answers for itself.
        if (target instanceof Element && target.closest("a, [role=button]")) return;
        const { by, ...place } = pressed.current;
        const spot = under(event.currentTarget, event.detail === 0 ? event : place);
        if (!spot) return;
        setChosen({ key: spot.key, until: by === "mouse" ? "leave" : "next" });
        open({ of: "spot", key: spot.key, opener: slider.current });
      },
    },
    onKeyDown(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const last = spots.length - 1;
      const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: last }[event.key];
      if (to !== undefined) {
        event.preventDefault();
        const spot = spots[Math.min(last, Math.max(0, to))];
        setOpened(undefined);
        if (spot) setChosen({ key: spot.key, until: "blur" });
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        const spot = spots[at];
        if (!spot) return;
        setChosen({ key: spot.key, until: "blur" });
        open({ of: "spot", key: spot.key, opener: slider.current });
      }
    },
  };
}

// A server has no layout to read, and React 18 warns of a layout effect there.
const useDrawnEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Hides each axis label the cursor's own labels touch, so none is ever partly covered. It
 * measures what is drawn, since a consumer's font decides how wide a label is. */
export function useClearLabels(chart: RefObject<HTMLElement | null>): void {
  useDrawnEffect(() => {
    if (!chart.current) return;
    const labels = [...chart.current.querySelectorAll("[data-cursor-label]")].map((label) =>
      label.getBoundingClientRect(),
    );
    const ticks = [
      ...chart.current.querySelectorAll<SVGElement>("text.obs-tick-x, text.obs-tick-y"),
    ].map((tick) => ({ tick, box: tick.getBoundingClientRect() }));
    for (const { tick, box } of ticks) {
      const touched = labels.some(
        (label) =>
          box.left < label.right + 2 &&
          box.right > label.left - 2 &&
          box.top < label.bottom &&
          box.bottom > label.top,
      );
      tick.style.visibility = touched ? "hidden" : "";
    }
  });
}

type CursorClassNames = PartClassNames<"cursor">;

/** The cursor's two lines and the ring round its measurement. */
export function CursorLines({
  spot,
  heights,
  classNames,
}: {
  spot: Spot;
  heights: Heights;
  classNames: CursorClassNames | undefined;
}): ReactNode {
  return (
    <g
      className={part("obs-chart-cursor", "cursor", classNames)}
      data-part="cursor"
      data-at={spot.point.measured_at}
      pointerEvents="none"
    >
      <line data-axis="time" x1={spot.x} x2={spot.x} y1={heights.top} y2={heights.bottom} />
      <line data-axis="value" x1={spot.part.axis} x2={spot.part.right} y1={spot.y} y2={spot.y} />
      <circle cx={spot.x} cy={spot.y} r={6} />
    </g>
  );
}

/** What the cursor reads on each axis: the value, and the time with the commit's hash, which
 * opens the measurement's popover. Each is kept inside the chart by its own drawn size. */
export function CursorLabels({
  spot,
  heights,
  width,
  onOpen,
}: {
  spot: Spot;
  heights: Heights;
  width: number;
  onOpen: (opener: Element) => void;
}): ReactNode {
  const { point, x, y, part: edges } = spot;
  return (
    <>
      <span
        className="obs-cursor-label"
        data-cursor-label="value"
        style={{
          position: "absolute",
          left: edges.axis - 4,
          top: y,
          pointerEvents: "none",
          transform: `translate(max(${edges.left + 4 - edges.axis}px, -100%), max(${heights.top - y}px, min(-50%, calc(${heights.bottom - y}px - 100%))))`,
        }}
      >
        {formatValue(point.value, spot.unit)}
      </span>
      <span
        className="obs-cursor-label"
        data-cursor-label="time"
        style={{
          position: "absolute",
          left: x,
          top: heights.bottom + 8,
          transform: `translateX(max(${-x}px, min(-50%, calc(${width - x}px - 100%))))`,
        }}
      >
        Measured {formatTime(point.measured_at)}
        {point.commit ? (
          <>
            {" · "}
            <button
              type="button"
              className="obs-cursor-sha"
              aria-label={`Commit ${shortSha(point.commit.sha)}`}
              aria-haspopup="dialog"
              onClick={(event) => onOpen(event.currentTarget)}
            >
              {shortSha(point.commit.sha)}
            </button>
          </>
        ) : null}
      </span>
    </>
  );
}
