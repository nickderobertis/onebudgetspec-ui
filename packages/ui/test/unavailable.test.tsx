// A repository whose history cannot be given whole, as every component and both sources show it:
// unavailable, its reason in a tooltip, and never as a repository with no budgets. The documents
// are the released command line's own, over a site with more base pushes than it folds.
import { afterAll, beforeAll, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { act } from "react";
import { createHttpSource } from "../src/data/http";
import { BudgetDataProvider } from "../src/data/provider";
import { createStaticSource } from "../src/data/static";
import type { BudgetDataSource, HistoryIndex } from "../src/data/types";
import { BudgetExplorer } from "../src/explorer/explorer";
import { hrefOf } from "../src/explorer/route";
import { BudgetList } from "../src/lists/budget-list";
import { ChangeBudgets, ChangeSummary } from "../src/lists/change";
import { documentsOf, FixtureHistory, PULL, SHOP, SITE } from "./fixtures/history";
import { type Served, serveHistory } from "./fixtures/server";
import { render } from "./render";

setDefaultTimeout(60_000);

const REASON =
  /^2 base pushes were saved since its last full history, at c10dd77 of 2026-01-09 05:00 UTC, more than the 1 read at most, so its history cannot be given whole\./;
const LCP = { unit: SITE, file: "pages/home/budgets.yaml", id: "lcp-ms" };

let history: FixtureHistory;
let documents: Record<string, unknown>;
let served: Served;

beforeAll(async () => {
  setSystemTime(new Date("2026-01-09T09:00:00Z"));
  history = new FixtureHistory();
  history.pastFoldLimit();
  documents = documentsOf(history.export());
  served = await serveHistory(history);
});
afterAll(async () => {
  setSystemTime();
  await served.close();
  history.dispose();
});

async function until(ready: () => boolean, what: string) {
  for (let tries = 0; tries < 500 && !ready(); tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  if (!ready()) throw new Error(`never ${what}`);
}

async function go(hash: string) {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

/** The reason the first mark under `within` opens on focus. */
async function reasonIn(within: Element | null): Promise<string> {
  const button = within?.querySelector<HTMLButtonElement>(".obs-unavailable button");
  await act(async () => button?.focus());
  const said = within?.querySelector("[role=tooltip]")?.textContent ?? "";
  await act(async () => button?.blur());
  return said;
}

const sources: [string, () => BudgetDataSource][] = [
  ["a live server", () => createHttpSource({ baseUrl: `${served.url}/api`, fetch: nativeFetch })],
  ["an export", () => createStaticSource({ documents })],
];

for (const [name, source] of sources) {
  test(`over ${name}, every page names the repository as unavailable, and why`, async () => {
    await go(hrefOf({ page: "overview" }));
    const container = render(<BudgetExplorer source={source()} autoRefresh={false} />);
    const main = () => container.querySelector("main");
    await until(() => main()?.querySelector("li.obs-row") !== null, "listed the shop's budgets");
    const listed = [...(main()?.querySelectorAll("li.obs-row") ?? [])];
    expect(new Set(listed.map((row) => row.getAttribute("data-unit")))).toEqual(new Set([SHOP]));
    expect(await reasonIn(main())).toMatch(REASON);
    const site = [...container.querySelectorAll(".obs-nav-units a")].find((link) =>
      link.textContent?.startsWith("acme/site"),
    );
    expect(site?.textContent).toBe("acme/siteUnavailable");
    expect(site?.querySelector("[title]")?.getAttribute("title")).toMatch(REASON);
    await until(
      () => main()?.querySelector(".obs-shift-timeline") !== null,
      "drew when budgets shifted",
    );
    const timeline = main()?.querySelector(".obs-shift-timeline");
    expect(timeline?.querySelector("svg")?.getAttribute("aria-label")).toEndWith(
      "; history unavailable for acme/site",
    );
    expect(timeline?.querySelector("[data-part=unavailable] title")?.textContent).toMatch(REASON);

    await go(hrefOf({ page: "unit", unit: SITE }));
    await until(() => main()?.querySelector(".obs-unit-facts") !== null, "opened the site");
    await until(
      () => container.querySelector(".obs-tree .obs-unavailable") !== null,
      "said so in the site's folders",
    );
    expect(await reasonIn(main())).toMatch(REASON);
    expect(await reasonIn(container.querySelector(".obs-tree"))).toMatch(REASON);
    expect(main()?.querySelectorAll(".obs-totals, li.obs-row, .obs-empty")).toHaveLength(0);
    expect(main()?.textContent).not.toContain("0 budgets");

    await go(hrefOf({ page: "budget", ...LCP }));
    await until(() => main()?.querySelector(".obs-unit-facts") === null, "left the site's page");
    await until(() => main()?.querySelector(".obs-unavailable") !== null, "refused the budget");
    expect(await reasonIn(main())).toMatch(/2 base/);
    expect(main()?.querySelector("[role=alert]")).toBeNull();

    await go(hrefOf({ page: "change", unit: SITE, ...PULL }));
    await until(() => main()?.querySelector(".obs-change-summary") !== null, "told the change");
    expect(main()?.querySelector(".obs-change-summary")?.textContent).toStartWith(
      "pull/12 1212121: not judged",
    );
    expect(await reasonIn(main())).toMatch(REASON);
    expect(main()?.querySelector(".obs-change-budgets")).toBeNull();
  });
}

test("a listing cut short is its own reason, and a list alone or regrouped still names the repository", async () => {
  // The provider standing in for a host always lists to the end, so the mark core gives a
  // listing cut short is set in place of the export's own.
  const index = documents["index.json"] as HistoryIndex;
  const cut = {
    ...documents,
    "index.json": {
      ...index,
      units: index.units.map((unit) =>
        unit.unit === SITE
          ? { ...unit, past_fold_limit: undefined, listing_incomplete: { checkpoint: null } }
          : unit,
      ),
    },
  };
  const source = createStaticSource(
    { documents: cut },
    { groupBy: () => ({ unit: "everything", label: "Everything", path: [] }) },
  );
  const units = (await source.list({})).units.map((unit) => unit.label);
  expect(units).toEqual(["Everything", "acme/site"]);
  const container = render(
    <BudgetDataProvider source={source} autoRefresh={false}>
      <BudgetList query={{ unit: [SITE] }} />
    </BudgetDataProvider>,
  );
  await until(() => container.querySelector(".obs-unavailable") !== null, "named the site");
  expect(container.querySelector(".obs-empty")).toBeNull();
  expect(await reasonIn(container)).toBe(
    "The list of base pushes saved with no full history before them stopped before its end, so some may be missing. Its history comes back when a look reads the whole list.",
  );
  await expect(source.budget(LCP)).rejects.toMatchObject({ code: "history_unavailable" });
});

test("a change with a history to judge by still lists its budgets", async () => {
  const whole = new FixtureHistory();
  try {
    const source = createStaticSource({ documents: documentsOf(whole.export()) });
    const change = await source.change({ unit: SITE, ...PULL });
    const container = render(
      <>
        <ChangeSummary change={change} />
        <ChangeBudgets change={change} />
      </>,
    );
    expect(container.querySelector(".obs-unavailable")).toBeNull();
    expect(container.querySelectorAll(".obs-change-row").length).toBe(change.rows.length);
  } finally {
    whole.dispose();
  }
});
