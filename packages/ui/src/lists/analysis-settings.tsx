import type { ReactNode } from "react";
import type { Analysis, AnalysisSetting } from "../data/types";
import { formatConfidence } from "../shared/format";
import { cx } from "../shared/ui";
import { Hint } from "./hint";

/** Props of {@link AnalysisSettings}. */
export interface AnalysisSettingsProps {
  /** The settings a unit is judged by: one set, or each distinct set a group holds. */
  analysis: Analysis | readonly Analysis[];
  /** What the settings are of, read in the hint's name. */
  of?: string;
  className?: string;
}

const KEYS: { key: keyof Analysis; label: string; show: (value: number) => string }[] = [
  { key: "min_noise_ratio", label: "Smallest shift", show: (value) => `${value}σ` },
  { key: "confidence", label: "Expected range", show: formatConfidence },
  { key: "min_measurements", label: "Measurements before a baseline", show: String },
  { key: "min_measurements_after", label: "Measurements after a shift", show: String },
  { key: "noise_floor_percent", label: "Least noise", show: (value) => `${value}% of the mean` },
];

const LAYERS: Record<AnalysisSetting["layer"], string> = {
  flag: "flag",
  environment: "variable",
  project: "project",
  user: "user file",
  default: "default",
};

/** Whether a setting is one the viewer set: a flag, a variable or their own user file. */
export function viewerSet(setting: AnalysisSetting): boolean {
  return setting.layer === "flag" || setting.layer === "environment" || setting.layer === "user";
}

/**
 * The values a unit was judged by and where each came from, behind a {@link Hint}. A label stays
 * on the page only where the viewer's own flag, variable or user file set a value.
 */
export function AnalysisSettings({ analysis, of, className }: AnalysisSettingsProps): ReactNode {
  const sets: readonly Analysis[] = isMany(analysis) ? analysis : [analysis];
  const own = sets.some((set) => KEYS.some(({ key }) => viewerSet(set[key])));
  return (
    <span className={cx("obs-analysis", className)}>
      <Hint label={`Settings${of ? ` of ${of}` : ""}`}>
        {sets.map((set, index) => (
          <span
            className="obs-analysis-set"
            key={KEYS.map(({ key }) => `${set[key].value}${set[key].layer}`).join()}
          >
            {sets.length > 1 ? (
              <span className="obs-analysis-heading">
                Settings {index + 1} of {sets.length}
              </span>
            ) : null}
            <dl className="obs-analysis-list">
              {KEYS.map(({ key, label, show }) => (
                <span className="obs-analysis-item" key={key}>
                  <dt>{label}</dt>
                  <dd>
                    {show(set[key].value)}{" "}
                    <span className="obs-quiet">
                      ({LAYERS[set[key].layer]}
                      {set[key].name ? `: ${set[key].name}` : ""})
                    </span>
                  </dd>
                </span>
              ))}
            </dl>
          </span>
        ))}
      </Hint>
      {own ? <span className="obs-analysis-own">Your settings</span> : null}
      {sets.length > 1 ? (
        <span className="obs-analysis-own">{sets.length} sets of settings</span>
      ) : null}
    </span>
  );
}

function isMany(analysis: Analysis | readonly Analysis[]): analysis is readonly Analysis[] {
  return Array.isArray(analysis);
}
