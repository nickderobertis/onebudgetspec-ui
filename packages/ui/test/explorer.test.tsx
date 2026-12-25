// BudgetExplorer and the provider's looks, rendered into a document: every page the explorer
// addresses over an export grouped by page, and newer results over a live server running the
// released command line, found by a page opening, a person returning and a person asking.
import { afterAll, beforeAll, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { createServer } from "node:http";
import { act, type ReactNode, useState } from "react";
import { createHttpSource, type Fetch } from "../src/data/http";
import {
  BudgetDataProvider,
  useBudgetRefresh,
  useBudgetStory,
  useLookOnOpen,
} from "../src/data/provider";
import { createStaticSource } from "../src/data/static";
import type { BudgetRow, GroupBy } from "../src/data/types";
import { BudgetExplorer } from "../src/explorer/explorer";
import { hrefOf, routeOf } from "../src/explorer/route";
import { documentsOf, FixtureHistory, PULL, SITE } from "./fixtures/history";
import { type Served, serveHistory } from "./fixtures/server";
import { render } from "./render";

setDefaultTimeout(60_000);

const byPage: GroupBy = (row: BudgetRow) => {
  const [first, page, ...rest] = row.path;
  return first === "pages" && page
    ? { unit: `page/${page}`, label: `${page} page`, path: rest }
    : { unit: "site-wide", label: "Site-wide", path: row.path };
};

let history: FixtureHistory;
let documents: Record<string, unknown>;
let served: Served;

beforeAll(async () => {
  setSystemTime(new Date("2026-01-09T09:00:00Z"));
  history = new FixtureHistory();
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

const text = (container: HTMLElement) => container.textContent ?? "";

test("routes round-trip through their addresses, and an address of nothing is the overview", () => {
  for (const route of [
    { page: "overview" },
    { page: "unit", unit: SITE, path: undefined },
    { page: "unit", unit: "page/docs", path: "guide/deep" },
    { page: "budget", unit: SITE, file: "pages/home/budgets.yaml", id: "lcp-ms" },
    { page: "change", unit: SITE, ref: PULL.ref, head: PULL.head },
    { page: "change", unit: SITE, ref: PULL.ref, head: undefined },
  ] as const) {
    expect(routeOf(hrefOf(route))).toEqual(route);
  }
  expect(routeOf("#/nowhere")).toEqual({ page: "overview" });
  expect(routeOf("#/unit/%E0%A4%A")).toEqual({ page: "overview" });
});

test("every page of the explorer over an export grouped by page", async () => {
  await go("#/");
  const source = createStaticSource({ documents }, { groupBy: byPage });
  const container = render(
    <BudgetExplorer
      source={source}
      unitNoun="page"
      unitNounPlural="pages"
      title="Pages"
      renderCommitExtra={(commit) => <i>{commit.sha.slice(0, 4)}</i>}
    />,
  );
  await until(
    () =>
      text(container).includes("Top changes") &&
      container.querySelectorAll("li.obs-row").length > 0,
    "showed the overview",
  );
  expect(container.querySelector("h1")?.textContent).toBe("All pages");
  expect(text(container)).toContain("docs page");
  expect(text(container)).toContain("When budgets shifted");
  await until(() => text(container).includes("Not measured"), "listed the unmeasured");
  const menu = container.querySelector<HTMLButtonElement>(".obs-menu-button");
  await act(async () => menu?.click());
  expect(menu?.getAttribute("aria-expanded")).toBe("true");
  const byName = [...container.querySelectorAll<HTMLButtonElement>(".obs-sort-option")].find(
    (button) => button.textContent === "A–Z",
  );
  await act(async () => byName?.click());
  // The open regressions come first, now in name order.
  const worseIds = () =>
    [...container.querySelectorAll("ul[aria-label='Open regressions'] li.obs-row")].map(
      (row) => row.getAttribute("data-id") ?? "",
    );
  await until(() => {
    const ids = worseIds();
    return ids.length > 1 && ids.join() === [...ids].sort((a, b) => a.localeCompare(b)).join();
  }, "ordered by name");
  const windowPicker = container.querySelector<HTMLSelectElement>(".obs-window select");
  await act(async () => {
    if (windowPicker) {
      windowPicker.value = "60";
      windowPicker.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  expect(windowPicker?.value).toBe("60");
  const search = container.querySelector<HTMLInputElement>("input[type=search]");
  await act(async () => {
    if (!search) return;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(search, "ttfb");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    search?.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  await until(
    () =>
      container.querySelectorAll("li.obs-row[data-id='ttfb-ms']").length > 0 &&
      container.querySelectorAll("li.obs-row").length <= 3,
    "searched",
  );
  await act(async () => {
    if (!search) return;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(search, "");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // Opening the label filter reads the labels there are; choosing one narrows every list to it.
  const label = container.querySelector<HTMLSelectElement>(".obs-filters select");
  const choices = () => [...(label?.options ?? [])].map((option) => option.value);
  const rows = () =>
    [...container.querySelectorAll("ul[aria-label='Open regressions'] li.obs-row")].length;
  await until(() => rows() > 1, "listed every open regression again");
  const everyRow = rows();
  expect(choices()).toEqual([""]);
  await act(async () => label?.focus());
  await until(() => choices().includes("lab"), "offered the labels");
  const choose = (value: string) =>
    act(async () => {
      if (!label) return;
      label.value = value;
      label.dispatchEvent(new Event("change", { bubbles: true }));
    });
  await choose("lab");
  expect(label?.value).toBe("lab");
  await until(() => rows() < everyRow, "narrowed to the label");
  await choose("");
  await until(() => rows() === everyRow, "showed every label again");

  // One page's group, at a folder: its tree, its whole top changes and the folder's own list.
  await go(hrefOf({ page: "unit", unit: "page/docs", path: "guide/deep" }));
  await until(
    () =>
      text(container).includes("In guide/deep") &&
      container.querySelectorAll(".obs-tree-node").length > 0,
    "showed the docs page",
  );
  expect(container.querySelector("h1")?.textContent).toBe("docs page");
  expect(container.querySelector('[aria-label="Settings of docs page"]')).not.toBeNull();

  // The site-wide group mixes two repositories' settings.
  await go(hrefOf({ page: "unit", unit: "site-wide" }));
  await until(() => text(container).includes("2 sets of settings"), "named both sets of settings");

  await go(
    hrefOf({
      page: "budget",
      unit: "page/home",
      file: "pages/home/hero/budgets.yaml",
      id: "tbt-ms",
    }),
  );
  await until(() => text(container).includes("Baseline history"), "showed one budget");
  expect(text(container)).toContain("Fixed");
  expect(text(container)).toContain("Ended:");
  await go(
    hrefOf({ page: "budget", unit: "page/blog", file: "pages/blog/budgets.yaml", id: "cls" }),
  );
  await until(
    () => text(container).includes("Accepted") && text(container).includes("limit"),
    "showed an accepted regression",
  );
  await go(
    hrefOf({ page: "budget", unit: "page/docs", file: "pages/docs/budgets.yaml", id: "score" }),
  );
  await until(
    () => text(container).includes("Measured differently"),
    "showed a budget measured differently",
  );
  expect(text(container)).toContain("changed its unit");
  await go(
    hrefOf({ page: "budget", unit: "site-wide", file: "shared/budgets.yaml", id: "old-metric" }),
  );
  await until(() => text(container).includes("No longer declared"), "showed a removed budget");
  // Its removal ended its regression, so the page calls it neither worse nor not worse.
  expect(text(container)).not.toMatch(/worse then/);
  expect(container.querySelector(".obs-budget-page")?.getAttribute("data-state")).toBe("normal");
  await go(
    hrefOf({
      page: "budget",
      unit: "page/blog",
      file: "pages/blog/post/budgets.yaml",
      id: "js-kib",
    }),
  );
  await until(() => text(container).includes("a gradual move"), "showed a gradual regression");
  await go(
    hrefOf({ page: "budget", unit: "page/docs", file: "pages/docs/budgets.yaml", id: "nothing" }),
  );
  await until(
    () => container.querySelector("[role=alert]") !== null,
    "refused a budget no export holds",
  );

  await go(hrefOf({ page: "change", unit: SITE, ref: PULL.ref, head: PULL.head }));
  await until(
    () => container.querySelectorAll("li.obs-change-row").length > 0,
    "showed the change",
  );
  await go(hrefOf({ page: "change", unit: SITE, ref: "pull/13" }));
  await until(
    () => text(container).includes("This change is not in this export"),
    "said the change is not in the export",
  );
});

test("the label filter offers the labels of every budget, however many pages they take to read", async () => {
  await go("#/");
  const whole = createStaticSource({ documents });
  const all = await whole.list({ since: "2026-01-02T09:00:00Z", limit: 1000, sort: "name" });
  const labels = [...new Set(all.rows.flatMap((row) => row.labels))].sort();
  const firstPage = new Set(all.rows[0]?.labels);
  expect(labels.some((label) => !firstPage.has(label))).toBe(true);
  // This history is shorter than one page of the largest size, so its source gives one row.
  const container = render(
    <BudgetExplorer
      source={{
        list: (query, options) =>
          whole.list(query.limit === 1000 ? { ...query, limit: 1 } : query, options),
        tree: (query, options) => whole.tree(query, options),
        budget: (query, options) => whole.budget(query, options),
        shifts: (query, options) => whole.shifts(query, options),
        change: (query, options) => whole.change(query, options),
      }}
    />,
  );
  const filter = container.querySelector<HTMLSelectElement>(".obs-filters select");
  await act(async () => filter?.focus());
  await until(() => filter?.options.length === labels.length + 1, "offered every label");
  expect([...(filter?.options ?? [])].map((option) => option.value)).toEqual(["", ...labels]);
});

test("the explorer at phone width folds its budget's sections", async () => {
  const media = window.matchMedia;
  // The stub overrides only what the page reads and listens to; the rest of the MediaQueryList
  // is the real one's, so the cast claims no member the stub lacks.
  window.matchMedia = ((query: string) => ({
    ...media.call(window, query),
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as typeof window.matchMedia;
  try {
    await go(
      hrefOf({ page: "budget", unit: "page/home", file: "pages/home/budgets.yaml", id: "lcp-ms" }),
    );
    const container = render(
      <BudgetExplorer source={createStaticSource({ documents }, { groupBy: byPage })} />,
    );
    await until(
      () => container.querySelectorAll("details.obs-fold").length === 4,
      "showed the folds",
    );
    // Its file is at the top of the page it is grouped into, so the trail names no folder.
    expect(container.querySelector(".obs-breadcrumb")?.textContent).toBe(
      "home page / budgets.yaml",
    );
    expect(
      [...container.querySelectorAll<HTMLDetailsElement>("details.obs-fold")].every(
        (fold) => !fold.open,
      ),
    ).toBe(true);
  } finally {
    window.matchMedia = media;
  }
});

test("the overview asks for the sections below its first screen only once the reader nears them", async () => {
  // A document here has no layout, so this gives every element a height and says itself which
  // are near the screen; the browser suites hold the same over a real layout.
  const watched = new Map<Element, () => void>();
  class Observer {
    readonly elements: Element[] = [];
    constructor(readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(element: Element) {
      this.elements.push(element);
      this.callback([{ isIntersecting: false }]);
      watched.set(element, () => this.callback([{ isIntersecting: true }]));
    }
    disconnect() {
      for (const element of this.elements) watched.delete(element);
    }
  }
  const { IntersectionObserver: was } = globalThis;
  const measure = HTMLElement.prototype.getBoundingClientRect;
  Object.assign(globalThis, { IntersectionObserver: Observer });
  HTMLElement.prototype.getBoundingClientRect = () => new DOMRect(0, 5000, 100, 1);
  try {
    await go("#/");
    const live = createStaticSource({ documents });
    const asked: string[] = [];
    const container = render(
      <BudgetExplorer
        source={{
          list: (query, options) => {
            asked.push(`list ${query.state?.join() ?? "any"}`);
            return live.list(query, options);
          },
          tree: (query, options) => live.tree(query, options),
          budget: (query, options) => live.budget(query, options),
          change: (query, options) => live.change(query, options),
          shifts: (query, options) => {
            asked.push("shifts");
            return live.shifts(query, options);
          },
        }}
      />,
    );
    const waiting = () => [...container.querySelectorAll(".obs-not-reached")];
    await until(
      () => text(container).includes("Open regressions") && waiting().some((at) => watched.has(at)),
      "showed the first screen",
    );
    expect(asked).not.toContain("shifts");
    expect(asked).not.toContain("list fixed,accepted,better");
    expect(text(container)).not.toContain("Top changes");
    await act(async () => {
      for (const at of waiting()) watched.get(at)?.();
    });
    await until(
      () =>
        text(container).includes("Top changes") &&
        text(container).includes("When budgets shifted") &&
        text(container).includes("Not measured"),
      "drew the sections reached",
    );
    expect(asked).toContain("shifts");
    expect(asked).toContain("list fixed,accepted,better");
    expect(waiting()).toEqual([]);
  } finally {
    HTMLElement.prototype.getBoundingClientRect = measure;
    Object.assign(globalThis, { IntersectionObserver: was });
  }
});

/** A view reading one budget, with a button that asks for newer results. */
function Watch({ page }: { page: string }): ReactNode {
  useLookOnOpen([SITE], page);
  const story = useBudgetStory({ unit: SITE, file: "pages/home/budgets.yaml", id: "lcp-ms" });
  const { refresh, lastLook, looking } = useBudgetRefresh();
  return (
    <div>
      <p id="at">{story.data?.row.measured_at ?? "loading"}</p>
      <p id="look">{lastLook ? lastLook.toISOString() : "never"}</p>
      <p id="busy">{String(looking)}</p>
      <button type="button" onClick={() => refresh({ units: [SITE] }).catch(() => undefined)}>
        Look
      </button>
    </div>
  );
}

test("over a live server, the provider looks when a page opens, when a person returns after ten minutes and when asked", async () => {
  const source = createHttpSource({ baseUrl: `${served.url}/api`, fetch: nativeFetch });
  const refreshes = () => served.log.filter((entry) => entry.route === "refresh").length;
  const container = render(
    <BudgetDataProvider source={source}>
      <Watch page="one" />
    </BudgetDataProvider>,
  );
  const at = () => container.querySelector("#at")?.textContent;
  await until(() => at() === "2026-01-09T05:10:05Z", "read what the server holds");
  await until(() => refreshes() === 1, "looked once as the page opened");
  await until(
    () => container.querySelector("#look")?.textContent !== "never",
    "showed the time of the look",
  );
  // The page looks again on return only once more than ten minutes have passed.
  history.later(1);
  setSystemTime(new Date("2026-01-09T09:05:00Z"));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(refreshes()).toBe(1);
  setSystemTime(new Date("2026-01-09T09:20:00Z"));
  await act(async () => window.dispatchEvent(new Event("focus")));
  await until(() => at() === "2026-01-09T06:10:05Z", "showed the later result");
  expect(refreshes()).toBe(2);
  history.later(2);
  await act(async () => container.querySelector("button")?.click());
  await until(() => at() === "2026-01-09T07:10:05Z", "showed the result asked for");
  expect(container.querySelector("#busy")?.textContent).toBe("false");
});

test("a later result updates a list where it stands, and a row its reader opened stays open", async () => {
  const changing = new FixtureHistory();
  const server = await serveHistory(changing);
  try {
    setSystemTime(new Date("2026-01-09T09:00:00Z"));
    const source = createHttpSource({ baseUrl: `${server.url}/api`, fetch: nativeFetch });
    await go(hrefOf({ page: "unit", unit: SITE }));
    const container = render(<BudgetExplorer source={source} autoRefresh={false} />);
    const row = () =>
      container.querySelector(
        `main li.obs-row[data-id="lcp-ms"][data-file="pages/home/budgets.yaml"]`,
      );
    const toggle = () => row()?.querySelector<HTMLButtonElement>(".obs-row-toggle");
    await until(() => text(container).includes("2026-01-09 05:10 UTC"), "listed what is held");
    await act(async () => toggle()?.click());
    const opened = row();
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    changing.later(1);
    const look = [...container.querySelectorAll("button")].find(
      (each) => each.textContent === "Look for newer results",
    );
    await act(async () => look?.click());
    await until(
      () => row()?.textContent?.includes("2026-01-09 06:10 UTC") === true,
      "listed the later result",
    );
    // Compared here rather than by the matcher, which prints both whole documents to differ.
    expect(row() === opened).toBe(true);
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
  } finally {
    await go("#/");
    await server.close();
    changing.dispose();
  }
});

test("with autoRefresh off, the provider looks only when asked, and a failed look keeps what it shows", async () => {
  const failing = createHttpSource({ baseUrl: `${served.url}/api`, fetch: nativeFetch });
  const source = { ...failing, refresh: () => Promise.reject(new Error("the host refused")) };
  const before = served.log.filter((entry) => entry.route === "refresh").length;
  const container = render(
    <BudgetDataProvider source={source} autoRefresh={false}>
      <Watch page="two" />
    </BudgetDataProvider>,
  );
  await until(
    () => container.querySelector("#at")?.textContent?.startsWith("2026-01-09") === true,
    "read the budget",
  );
  setSystemTime(new Date("2026-01-09T10:00:00Z"));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(served.log.filter((entry) => entry.route === "refresh").length).toBe(before);
  await act(async () => container.querySelector("button")?.click());
  await until(() => container.querySelector("#busy")?.textContent === "false", "finished looking");
  expect(container.querySelector("#look")?.textContent).toBe("never");
  expect(container.querySelector("#at")?.textContent?.startsWith("2026-01-09")).toBe(true);
});

test("a static source has no refresh, and the provider asks it for none", async () => {
  const source = createStaticSource({ documents });
  expect("refresh" in source).toBe(false);
  const container = render(
    <BudgetDataProvider source={source}>
      <Watch page="three" />
    </BudgetDataProvider>,
  );
  await until(() => container.querySelector("#at")?.textContent !== "loading", "read the budget");
  await act(async () => container.querySelector("button")?.click());
  expect(container.querySelector("#look")?.textContent).toBe("never");
});

test("leaving a page before it is answered withdraws its questions, and returning asks them anew", async () => {
  // Every question of the repository's page waits, as behind a slow server, until `slow` ends.
  const waiting: { route: string; withdrawn: boolean }[] = [];
  let slow = true;
  const fetch: Fetch = async (input, init) => {
    if (slow && !input.includes("/budget?")) {
      const question = { route: new URL(input).pathname, withdrawn: false };
      waiting.push(question);
      await new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () => {
          question.withdrawn = true;
          reject(new Error("withdrawn"));
        }),
      );
    }
    return nativeFetch(input, init);
  };
  await go(hrefOf({ page: "unit", unit: SITE }));
  const source = createHttpSource({ baseUrl: `${served.url}/api`, fetch });
  const container = render(<BudgetExplorer source={source} autoRefresh={false} />);
  const ofThePage = () =>
    waiting.filter(({ route }) => route === "/api/list" || route === "/api/tree");
  await until(() => ofThePage().length >= 2, "asked for the repository's list and tree");
  expect(waiting.filter((each) => each.withdrawn)).toEqual([]);
  await go(hrefOf({ page: "budget", unit: SITE, file: "pages/home/budgets.yaml", id: "lcp-ms" }));
  await until(
    () => container.querySelector("[data-part=point]") !== null,
    "showed the budget while the page left was unanswered",
  );
  expect(waiting.some(({ route, withdrawn }) => route === "/api/list" && withdrawn)).toBe(true);
  slow = false;
  await go(hrefOf({ page: "unit", unit: SITE }));
  await until(
    () => container.querySelector(`ul[aria-label="Top changes of ${SITE}"] li.obs-row`) !== null,
    "showed the repository once returned to",
  );
  expect(container.querySelector("[role=alert]")).toBeNull();
});

/** A server that answers nothing, and what each request it holds was asked and whether its
 * client has hung up. */
async function holdingServer() {
  const held: { path: string; hungUp: boolean }[] = [];
  const server = createServer((request, response) => {
    const entry = { path: new URL(request.url ?? "/", "http://held").pathname, hungUp: false };
    held.push(entry);
    response.on("close", () => {
      entry.hungUp = true;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("it listens on no port");
  return {
    held,
    url: `http://127.0.0.1:${address.port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** A view of one budget, while it is shown. */
function OneBudget(): ReactNode {
  useBudgetStory({ unit: SITE, file: "pages/home/budgets.yaml", id: "lcp-ms" });
  return null;
}

/** Two views of the same budget, and a button that closes one. */
function TwoViews(): ReactNode {
  const [views, setViews] = useState(["first", "second"]);
  return (
    <div>
      <button type="button" onClick={() => setViews(views.slice(1))}>
        Close one
      </button>
      {views.map((view) => (
        <OneBudget key={view} />
      ))}
    </div>
  );
}

test("a question two views share stays with the server until the last of them leaves, which hangs up", async () => {
  const server = await holdingServer();
  try {
    const container = render(
      <BudgetDataProvider
        source={createHttpSource({ baseUrl: `${server.url}/api`, fetch: nativeFetch })}
        autoRefresh={false}
      >
        <TwoViews />
      </BudgetDataProvider>,
    );
    await until(() => server.held.length > 0, "asked the server");
    const closeOne = () => act(async () => container.querySelector("button")?.click());
    await closeOne();
    // Long past the turn in which a question nobody wants is withdrawn.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(server.held).toEqual([{ path: "/api/budget", hungUp: false }]);
    await closeOne();
    await until(() => server.held[0]?.hungUp === true, "hung up once nobody waited");
    expect(server.held).toHaveLength(1);
  } finally {
    server.close();
  }
});

test("the explorer over live data looks when asked and says when a look failed", async () => {
  await go(hrefOf({ page: "unit", unit: SITE }));
  const live = createHttpSource({ baseUrl: `${served.url}/api`, fetch: nativeFetch });
  const container = render(<BudgetExplorer source={live} autoRefresh={false} />);
  const button = () =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (each) => each.textContent === "Look for newer results",
    );
  await until(
    () => button() !== undefined && container.querySelectorAll("li.obs-row").length > 0,
    "showed the unit",
  );
  expect(container.querySelector(".obs-last-look")?.textContent).toBe("Not looked yet");
  await act(async () => button()?.click());
  await until(
    () =>
      container.querySelector(".obs-last-look")?.textContent?.startsWith("Last looked") === true,
    "looked",
  );
  const failing = render(
    <BudgetExplorer
      source={{ ...live, refresh: () => Promise.reject(new Error("the host is down")) }}
      autoRefresh={false}
    />,
  );
  const failButton = [...failing.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.textContent === "Look for newer results",
  );
  await act(async () => failButton?.click());
  await until(
    () => (failing.textContent ?? "").includes("the host is down"),
    "said the look failed",
  );
  const refused = render(
    <BudgetExplorer
      source={{ ...live, list: () => Promise.reject(new Error("nothing to list")) }}
      autoRefresh={false}
    />,
  );
  await until(
    () => refused.querySelector("[role=alert]")?.textContent === "nothing to list",
    "said the list was refused",
  );
});

test("the explorer names a unit judged on 20 commits, a shortened budget, one never measured and one with no regression", async () => {
  const index = documents["index.json"] as {
    units: { unit: string; limited: boolean }[];
    rows: { id: string; unit: string; key: string }[];
  };
  const keyOf = (id: string) =>
    index.rows.find((row) => row.id === id && row.unit === SITE)?.key ?? "";
  const lcp = documents[`budgets/${keyOf("lcp-ms")}.json`] as Record<string, unknown>;
  // 0.3.4's fixture holds neither a 20-commit unit nor anything left out for size: both set on
  // the real exported documents, as a history that has them is exported.
  const crafted = {
    ...documents,
    "index.json": {
      ...index,
      units: index.units.map((unit) => (unit.unit === SITE ? { ...unit, limited: true } : unit)),
    },
    [`budgets/${keyOf("lcp-ms")}.json`]: {
      ...lcp,
      left_out: { links: 3, steps: 2, limits: 1, remeasured: 1, history: true },
    },
  };
  const source = createStaticSource({ documents: crafted });
  await go(hrefOf({ page: "unit", unit: SITE }));
  const container = render(<BudgetExplorer source={source} />);
  await until(
    () => (container.textContent ?? "").includes("20 commits"),
    "named the 20-commit unit",
  );
  await go(hrefOf({ page: "budget", unit: SITE, file: "pages/home/budgets.yaml", id: "lcp-ms" }));
  await until(
    () => (container.textContent ?? "").includes("Shortened"),
    "named the shortened budget",
  );
  const hint = container.querySelector<HTMLButtonElement>('[aria-label="About Shortened"]');
  await act(async () => hint?.focus());
  expect(container.querySelector("[role=tooltip]")?.textContent).toBe(
    "Its compact history left out for size: 3 result links of its repository, 2 older steps, 1 limit change, 1 change of what is measured, its whole earlier history.",
  );
  await go(
    hrefOf({ page: "budget", unit: SITE, file: "pages/docs/budgets.yaml", id: "broken-ms" }),
  );
  await until(
    () => (container.textContent ?? "").includes("No measurement in this window."),
    "showed a budget never measured",
  );
  expect(container.querySelector(".obs-budget-change")?.textContent).toBe("No result");
  await go(
    hrefOf({ page: "budget", unit: SITE, file: "pages/home/budgets.yaml", id: "metric-00-ms" }),
  );
  await until(
    () => (container.textContent ?? "").includes("No regression in its history."),
    "showed a budget with no regression",
  );
});

test("a failed look on a page's opening or a person's return keeps what the page shows", async () => {
  const live = createHttpSource({ baseUrl: `${served.url}/api`, fetch: nativeFetch });
  const source = { ...live, refresh: () => Promise.reject(new Error("the host is down")) };
  setSystemTime(new Date("2026-01-09T12:00:00Z"));
  const container = render(
    <BudgetDataProvider source={source}>
      <Watch page="failing" />
    </BudgetDataProvider>,
  );
  await until(
    () => container.querySelector("#at")?.textContent?.startsWith("2026-01-09") === true,
    "read the budget",
  );
  await until(() => container.querySelector("#busy")?.textContent === "false", "finished the look");
  setSystemTime(new Date("2026-01-09T13:00:00Z"));
  await act(async () => window.dispatchEvent(new Event("focus")));
  await until(
    () => container.querySelector("#busy")?.textContent === "false",
    "finished the second look",
  );
  expect(container.querySelector("#look")?.textContent).toBe("never");
});

test("a static export with no shifts file still answers any window and any budget", async () => {
  const { "shifts.json": _shifts, ...withoutShifts } = documents;
  const source = createStaticSource({ documents: withoutShifts });
  const list = await source.list({
    since: "2026-01-05T22:00:00Z",
    until: "2026-01-06T06:00:00Z",
    search: "tbt",
  });
  expect(list.rows.find((row) => row.id === "tbt-ms")?.state).toBe("fixed");
  const story = await source.budget({
    unit: SITE,
    file: "pages/home/hero/budgets.yaml",
    id: "tbt-ms",
  });
  expect(story.row.id).toBe("tbt-ms");
});
