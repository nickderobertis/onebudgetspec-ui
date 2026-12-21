import type { ReactNode } from "react";

/** Props of {@link BudgetUiRoot}. */
export interface BudgetUiRootProps {
  /** The accessible name of the region, read by assistive technology. */
  label: string;
  /** What the region holds. */
  children?: ReactNode;
}

/**
 * The element every onebudgetspec view renders inside: a labelled region carrying the
 * `obs-root` class the stylesheet's design tokens hang from.
 */
export function BudgetUiRoot({ label, children }: BudgetUiRootProps): ReactNode {
  return (
    <section className="obs-root" aria-label={label}>
      {children}
    </section>
  );
}
