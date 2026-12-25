import {
  type BudgetDataSource,
  BudgetExplorer,
  BudgetUiRoot,
  createHttpSource,
  createStaticSource,
} from "@onebudgetspec/ui";
import { type ReactNode, useMemo } from "react";

/** The meta element naming an export to read in place of the API, for a static site. */
export const EXPORT_META = "onebudgetspec-export";

/**
 * Where the page reads its budgets: the export its `onebudgetspec-export` meta names, relative
 * to the page, when one is named (a static site); else the API served beside it under `api/`,
 * as `onebudgetspec-ui serve` serves it.
 */
export function sourceOf(page: Document): BudgetDataSource {
  const named = page.querySelector(`meta[name="${EXPORT_META}"]`)?.getAttribute("content")?.trim();
  if (named) return createStaticSource({ baseUrl: new URL(named, page.baseURI).href });
  return createHttpSource({ baseUrl: new URL("api", page.baseURI).href });
}

/** Props of {@link App}. */
export interface AppProps {
  /** Where the budgets come from; the page's own source by default. */
  source?: BudgetDataSource;
}

/** The explorer's whole page: every view of the budgets, addressed by the page's hash. */
export function App({ source }: AppProps): ReactNode {
  const chosen = useMemo(() => source ?? sourceOf(document), [source]);
  return (
    <BudgetUiRoot label="onebudgetspec explorer">
      <BudgetExplorer source={chosen} title="onebudgetspec explorer" />
    </BudgetUiRoot>
  );
}
