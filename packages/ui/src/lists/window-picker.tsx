import { type ReactNode, useId } from "react";
import { cx } from "../shared/ui";

/** Props of {@link WindowPicker}. */
export interface WindowPickerProps {
  /** The days the window covers. */
  days: number;
  onChange: (days: number) => void;
  /** The choices, in days. */
  choices?: readonly number[];
  className?: string;
}

/** The choice of how many days up to now every view shows and counts. */
export function WindowPicker({
  days,
  onChange,
  choices = [1, 7, 30, 60, 90],
  className,
}: WindowPickerProps): ReactNode {
  const id = useId();
  const options = choices.includes(days) ? choices : [...choices, days].sort((a, b) => a - b);
  return (
    <span className={cx("obs-window", className)}>
      <label htmlFor={id} className="obs-visually-hidden">
        Window
      </label>
      <select
        id={id}
        className="obs-select"
        value={days}
        onChange={(event) => onChange(Number(event.target.value))}
      >
        {options.map((choice) => (
          <option key={choice} value={choice}>
            {choice === 1 ? "Last day" : `Last ${choice} days`}
          </option>
        ))}
      </select>
    </span>
  );
}
