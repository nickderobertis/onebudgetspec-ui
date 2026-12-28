import type { TickLabelProps } from "@visx/axis";
import type { scaleUtc } from "@visx/scale";
import { type CSSProperties, type RefCallback, useEffect, useRef, useState } from "react";
import { formatDay } from "../shared/format";

/** The props an axis gives each tick's label. */
export type TextProps = Exclude<TickLabelProps<unknown>, (...args: never[]) => unknown>;

/** A time axis tick's label props: centred, carrying the time it stands for, so a reader of the
 * drawn chart can place any other time on the same axis. */
export function timeTick(value: unknown, className: string): TextProps {
  // visx types a tick label's props as text props alone; a data attribute is drawn on the
  // <text> as any other attribute is.
  return { className, textAnchor: "middle", "data-time": atOf(value) } as TextProps;
}

const DAY = 24 * 60 * 60 * 1000;

const atOf = (value: unknown): number => (value instanceof Date ? value.getTime() : Number(value));

/** A time axis's ticks, on the UTC clock the library prints. At least two, so every time can be
 * read off its axis. */
export function timeTicks(x: ReturnType<typeof scaleUtc<number>>, count: number): Date[] {
  let ticks = x.ticks(count);
  for (let finer = count * 2; ticks.length < 2 && finer <= count * 16; finer *= 2) {
    const more = x.ticks(finer);
    // The outermost two: a finer axis has more than its width has room to label.
    ticks = more.length > 2 ? [...more.slice(0, 1), ...more.slice(-1)] : more;
  }
  return ticks;
}

/** A tick's label: its day where it stands at that day's midnight, else its time of day, the
 * first with its day where no tick of the axis stands at one. */
export function formatTick(
  value: unknown,
  index: number,
  ticks: readonly { value: unknown }[],
): string {
  const time = atOf(value);
  if (time % DAY === 0) return formatDay(time);
  const hour = new Date(time).toISOString().slice(11, 16);
  const undated = ticks.every((tick) => atOf(tick.value) % DAY !== 0);
  return index === 0 && undated ? `${formatDay(time)} ${hour}` : hour;
}

/** `read` of an element at once and whenever its size changes; `fallback` on a server and
 * before the first reading. */
function useMeasured<T extends Element>(
  fallback: number,
  read: (element: T) => number,
): [RefCallback<T>, number] {
  const [element, setElement] = useState<T | null>(null);
  const [measured, setMeasured] = useState(fallback);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const found = reader.current(element);
      if (found > 0) setMeasured(found);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, measured];
}

/** The width an element is drawn at, followed as it changes; `fallback` on a server and before
 * the first measurement. */
export function useWidth<T extends Element>(fallback: number): [RefCallback<T>, number] {
  return useMeasured<T>(fallback, (element) => Math.floor(element.getBoundingClientRect().width));
}

/** The columns that lay `count` cards at least `least` pixels wide in the fewest rows the grid's
 * width allows, spread evenly over them. The style is absent until the grid is measured. */
export function useEvenColumns<T extends HTMLElement>(
  count: number,
  least: number,
): [RefCallback<T>, CSSProperties | undefined] {
  const [ref, fit] = useMeasured<T>(0, (grid) => {
    const { columnGap, paddingLeft, paddingRight } = getComputedStyle(grid);
    const px = (length: string) => Number.parseFloat(length) || 0;
    const width = grid.clientWidth - px(paddingLeft) - px(paddingRight);
    if (width <= 0) return 0;
    return Math.max(1, Math.floor((width + px(columnGap)) / (least + px(columnGap))));
  });
  if (fit === 0) return [ref, undefined];
  const columns = Math.ceil(count / Math.ceil(count / fit));
  return [ref, { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }];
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
