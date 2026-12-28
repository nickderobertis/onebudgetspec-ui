import { type ReactNode, useId } from "react";
import { Hint } from "../lists/hint";
import type { BudgetConfidence } from "../shared/confidence";
import { formatConfidence } from "../shared/format";

const OFFERED = [0.8, 0.9, 0.95, 0.99, 0.997];

/** The expected range's entry in a chart's legend: the percentage it is drawn at, to choose, and
 * what it means behind a hint. */
export function ConfidenceLegend({
  recorded,
  confidence,
  setConfidence,
}: BudgetConfidence & {
  /** The repository's own setting, which its recorded ranges were made at. */
  recorded: number;
}): ReactNode {
  const id = useId();
  const drawn = confidence ?? recorded;
  const choices = [...new Set([...OFFERED, recorded, drawn])].sort((a, b) => a - b);
  const percent = formatConfidence(drawn);
  return (
    <span className="obs-legend-item obs-legend-range">
      <span className="obs-legend-swatch obs-legend-expected" aria-hidden="true" />{" "}
      <label htmlFor={id}>Expected range</label>{" "}
      <select
        id={id}
        className="obs-select"
        value={drawn}
        onChange={(event) => setConfidence(Number(event.target.value))}
      >
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {formatConfidence(choice)}
          </option>
        ))}
      </select>
      <Hint label="About the expected range">
        Prediction interval at {percent}: where the next result should fall {percent} of the time if
        nothing changed.
      </Hint>
    </span>
  );
}
