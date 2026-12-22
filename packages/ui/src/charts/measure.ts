import type { TickLabelProps } from "@visx/axis";
import { type RefObject, useEffect, useRef, useState } from "react";

/** The props an axis gives each tick's label. */
export type TextProps = Exclude<TickLabelProps<unknown>, (...args: never[]) => unknown>;

/** A time axis tick's label props: centred, carrying the time it stands for, so a reader of the
 * drawn chart can place any other time on the same axis. */
export function timeTick(value: unknown, className: string): TextProps {
  const time = value instanceof Date ? value.getTime() : Number(value);
  // visx types a tick label's props as text props alone; a data attribute is drawn on the
  // <text> as any other attribute is.
  return { className, textAnchor: "middle", "data-time": time } as TextProps;
}

/** The width an element is drawn at, followed as it changes; `fallback` on a server and before
 * the first measurement. */
export function useWidth<T extends Element>(fallback: number): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const read = () => {
      const measured = Math.floor(element.getBoundingClientRect().width);
      if (measured > 0) setWidth(measured);
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** Milliseconds since the epoch of an RFC 3339 time. */
export const timeOf = (at: string): number => Date.parse(at);

/** The smallest and largest of `values`, finite ones alone; `undefined` when none is. */
export function extent(
  values: readonly (number | null | undefined)[],
): [number, number] | undefined {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (value === null || value === undefined || !Number.isFinite(value)) continue;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return low <= high ? [low, high] : undefined;
}

/** `[low, high]` widened so it is never empty and carries a margin of `share` either side. */
export function padded([low, high]: [number, number], share = 0.08): [number, number] {
  const span = high - low || Math.abs(high) * 0.1 || 1;
  return [low - span * share, high + span * share];
}
