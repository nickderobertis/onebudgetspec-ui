import { expectedRange } from "@onebudgetspec/sdk/range";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import type { Step } from "../data/types";

/** The percentage every expected range is drawn at, and its setter. */
export interface BudgetConfidence {
  /** A fraction such as 0.95; `undefined` draws each range as recorded, at its repository's own
   * setting. */
  confidence: number | undefined;
  setConfidence: (confidence: number | undefined) => void;
}

const ConfidenceContext = createContext<BudgetConfidence | undefined>(undefined);

function checked(confidence: number | undefined): number | undefined {
  if (confidence === undefined || (confidence > 0 && confidence < 1)) return confidence;
  throw new RangeError(
    `confidence must be a fraction between 0 and 1, such as 0.95, not ${confidence}`,
  );
}

function useConfidenceState(first: number | undefined): BudgetConfidence {
  const [confidence, setState] = useState(() => checked(first));
  const setConfidence = useCallback(
    (next: number | undefined) => setState(() => checked(next)),
    [],
  );
  return useMemo(() => ({ confidence, setConfidence }), [confidence, setConfidence]);
}

/** Shares one choice of percentage between everything below it. */
export function ConfidenceProvider({
  first,
  children,
}: {
  first: number | undefined;
  children?: ReactNode;
}): ReactNode {
  const value = useConfidenceState(first);
  return <ConfidenceContext.Provider value={value}>{children}</ConfidenceContext.Provider>;
}

/** The percentage every expected range under the nearest `BudgetDataProvider` is drawn at, and
 * its setter: what a chart's own select shows and sets. */
export function useBudgetConfidence(): BudgetConfidence {
  const shared = useContext(ConfidenceContext);
  if (!shared)
    throw new Error("a budget hook was used outside a BudgetDataProvider; wrap the view in one");
  return shared;
}

/** The nearest provider's choice, or one of the calling chart's own where none stands. */
export function useSharedOrOwnConfidence(): BudgetConfidence {
  const own = useConfidenceState(undefined);
  return useContext(ConfidenceContext) ?? own;
}

/** The choice in force; `undefined` where nobody chose or no provider stands. */
export function useChosenConfidence(): number | undefined {
  return useContext(ConfidenceContext)?.confidence;
}

/** `step`'s expected range at `confidence`; the recorded one where nothing is chosen. */
export function rangeOf(
  step: Pick<Step, "mean" | "sd" | "measurements" | "low" | "high">,
  confidence: number | undefined,
): { low: number; high: number } {
  return confidence === undefined
    ? { low: step.low, high: step.high }
    : expectedRange(step, confidence);
}
