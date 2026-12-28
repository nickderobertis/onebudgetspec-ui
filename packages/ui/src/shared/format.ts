import type { BudgetRow, BudgetState, Change, Link } from "../data/types";

/** The minus sign every negative figure is written with. */
export const MINUS = "\u2212";

const grouping = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** A confidence as its percentage, such as `99.7%`. */
export function formatConfidence(confidence: number): string {
  return `${Number((confidence * 100).toPrecision(6))}%`;
}

/** `value`'s magnitude at the precision a reader compares by: a whole number as it is, any other
 * at three significant figures, whole from 100 up; thousands separated. */
function magnitude(value: number): string {
  const abs = Math.abs(value);
  if (Number.isInteger(abs) || abs >= 100) return grouping.format(Math.round(abs));
  if (abs >= 10) return abs.toFixed(1);
  if (abs >= 1) return abs.toFixed(2);
  return Number(abs.toPrecision(2)).toString();
}

/** A value with its unit, such as `234 ms`; negative values carry a true minus sign. */
export function formatValue(value: number, unit?: string): string {
  const text = `${value < 0 ? MINUS : ""}${magnitude(value)}`;
  return unit ? `${text} ${unit}` : text;
}

/** A signed amount with its unit, such as `+46.2 ms` or `−4.71 fps`: the sign follows the value. */
export function formatAmount(amount: number, unit?: string): string {
  const sign = amount > 0 ? "+" : amount < 0 ? MINUS : "";
  const text = `${sign}${magnitude(amount)}`;
  return unit ? `${text} ${unit}` : text;
}

/** A signed relative change, such as `+24%`: a whole percent, one decimal below 1% so a small
 * change never reads `−0%`, and one significant figure below 0.05%, where one decimal is 0. */
export function formatPercent(percent: number): string {
  const abs = Math.abs(percent);
  const sign = percent > 0 ? "+" : percent < 0 ? MINUS : "";
  let digits: string;
  if (abs === 0) digits = "0";
  else if (abs >= 1) digits = String(Math.round(abs));
  else if (abs >= 0.05) digits = abs.toFixed(1);
  else digits = Number(abs.toPrecision(1)).toString();
  return `${sign}${digits}%`;
}

/** A change's size in standard deviations of its own noise, such as `4.4σ`. */
export function formatSigma(ratio: number): string {
  const abs = Math.abs(ratio);
  return `${abs >= 100 ? grouping.format(Math.round(abs)) : abs.toFixed(1)}σ`;
}

/**
 * A change as absolute and relative together, such as `+46.2 ms (+24%)`; a change from 0,
 * which has no relative size, as `From 0 to 3 requests`.
 */
export function formatChange(
  change: Pick<Change, "amount" | "percent" | "from_zero">,
  unit: string,
): string {
  if (change.from_zero || change.percent === undefined || change.percent === null) {
    if (change.from_zero) return `From 0 to ${formatValue(change.amount, unit)}`;
    return formatAmount(change.amount, unit);
  }
  return `${formatAmount(change.amount, unit)} (${formatPercent(change.percent)})`;
}

/** Positive where `amount` is worse under `direction`. */
export function worseBy(direction: BudgetRow["direction"], amount: number): number {
  return direction === "max" ? amount : -amount;
}

/** Whether a change is worse or better, as its word reads. */
export type Verdict = "worse" | "better";

/** The verdict of a change under `direction`. */
export function verdictOf(direction: BudgetRow["direction"], amount: number): Verdict {
  return worseBy(direction, amount) > 0 ? "worse" : "better";
}

const STATE_WORDS: Record<BudgetState, string> = {
  worse: "Worse",
  fixed: "Fixed",
  accepted: "Accepted",
  better: "Better",
  normal: "Normal",
  learning: "Learning",
  unmeasured: "Not measured",
};

/** What a budget is called where its consumer embeds it: its dimension's label, else its id. */
export function nameOf(row: Pick<BudgetRow, "id" | "dimension">): string {
  return row.dimension?.label ?? row.id;
}

/** A state's word, as every component writes it. */
export function stateWord(state: BudgetState): string {
  return STATE_WORDS[state];
}

/** The colour role of a drawn mark: a verdict's, or neither's. */
export type Tone = Verdict | "neutral";

/** The colour role a state's marks take on a chart: worse, better or neither. */
export function toneOf(state: BudgetState): Tone {
  return state === "worse" ? "worse" : state === "better" ? "better" : "neutral";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The date and time a value stands for, in UTC, such as `2026-01-09 05:10 UTC`. */
export function formatTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

/** A short date, such as `Jan 9`, for axes. */
export function formatDay(time: number): string {
  const date = new Date(time);
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

/** The first seven characters of a commit hash. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** `url` when it is an http or https address, which alone becomes a link. */
export function safeUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/** The link a result shows: its own, else its budget's. */
export function linkOf(row: Pick<BudgetRow, "link" | "result_link">): Link | undefined {
  return row.result_link ?? row.link ?? undefined;
}

/** `count` with the noun, plural when it is not 1. */
export function counted(count: number, one: string, many = `${one}s`): string {
  return `${grouping.format(count)} ${count === 1 ? one : many}`;
}
