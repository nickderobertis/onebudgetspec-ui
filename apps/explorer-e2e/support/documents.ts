// The parts of onebudgetspec's documents the journeys read, each checked as it is read, so that
// an answer of another shape fails where it came in rather than where it is used.

/** Whether a value read from outside is a `T`. */
export type Check<T> = (value: unknown) => value is T;

const text: Check<string> = (value) => typeof value === "string";
const figure: Check<number> = (value) => typeof value === "number";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** An object holding each of `fields`; what else it holds is not read. */
const holding =
  <T>(fields: { [Name in keyof T]: Check<T[Name]> }): Check<T> =>
  (value): value is T => {
    if (!isRecord(value)) return false;
    for (const name in fields) if (!fields[name](value[name])) return false;
    return true;
  };

const each =
  <T>(check: Check<T>): Check<T[]> =>
  (value): value is T[] =>
    Array.isArray(value) && value.every(check);

const named =
  <T>(check: Check<T>): Check<Partial<Record<string, T>>> =>
  (value): value is Partial<Record<string, T>> =>
    isRecord(value) && Object.values(value).every(check);

const maybe =
  <T>(check: Check<T>): Check<T | null | undefined> =>
  (value): value is T | null | undefined =>
    value === undefined || value === null || check(value);

type Checked<C> = C extends Check<infer T> ? T : never;

const isRow = holding({
  unit: text,
  id: text,
  file: text,
  state: text,
  path: each(text),
  suspects: maybe(
    holding({ commits: each(holding({ sha: text, committed_at: text, url: maybe(text) })) }),
  ),
  regression: maybe(holding({ opened_at: text, state: text })),
});

/** A budget row as every list document holds it. */
export type Row = Checked<typeof isRow>;

/** Whether `value` is a list document. */
export const isList = holding({
  window: holding({ since: text, until: text }),
  units: each(
    holding({
      unit: text,
      label: text,
      totals: named(figure),
      // A unit's settings in force, each with the layer it came from.
      analysis: named(holding({ value: figure, layer: text })),
    }),
  ),
  totals: named(figure),
  rows: each(isRow),
  next_cursor: maybe(text),
});
export type List = Checked<typeof isList>;

/** Whether `value` is one budget's document. */
export const isStory = holding({
  points: each(
    holding({
      measured_at: text,
      value: figure,
      stretch: figure,
      limit: maybe(figure),
      commit: maybe(holding({ sha: text })),
    }),
  ),
  steps: each(
    holding({ stretch: figure, from: text, to: text, mean: figure, low: figure, high: figure }),
  ),
  regressions: each(holding({ opened_at: text, state: text })),
  row: isRow,
});
export type Story = Checked<typeof isStory>;

/** Whether `value` is one change's document. */
export const isChange = holding({
  rows: each(holding({ id: text, direction: text, state: text, position: maybe(figure) })),
});

/** Whether `value` is what a look answers: the repositories whose history changed. */
export const isRefreshed = holding({ changed: each(text) });
