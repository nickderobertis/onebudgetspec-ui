// A consumer that supplies its own icons sees them wherever the library draws an arrow or a
// step: in each component by itself and on every page of the explorer that has one, at phone
// width, where a list's rows carry their steps. The same page without icons says what mark
// belongs in each place, and that nothing else about the page changed.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { palette, SITE_PART } from "../support/gallery";
import { type Consumer, NOW, PULL, serveConsumer } from "../support/serve";

let consumer: Consumer;
test.beforeAll(async () => {
  consumer = await serveConsumer();
});
test.afterAll(async () => consumer.close());

test.use({ viewport: { width: 390, height: 844 } });

async function openIcons(page: Page, query: string, hash = "") {
  await page.goto("about:blank");
  await page.goto(`${consumer.url}/icons.html?${query}${hash}`);
}

/** What a mark is coloured for: a verdict, or neither. */
type Tone = keyof Awaited<ReturnType<typeof palette>>;

/** The path of each step the library draws, by the icon that takes its place. */
const STEPS: Record<string, string> = {
  "M1 13 H7 L10 4 H19": "stepUp",
  "M1 4 H7 L10 13 H19": "stepDown",
  "M1 9 H19": "stepFlat",
};

/** Every mark on screen inside `part`, in reading order: the library's own by what each means,
 * and the consumer's icons by name with the colour each is drawn in. */
// llmlint: ignore-block[e2e_uses_accessible_selectors] Every mark is hidden from assistive technology on purpose, since the word beside it says the same, so none has a role or a name to be found by.
async function marksIn(part: Locator) {
  return part.evaluate((root, steps) => {
    const own: string[] = [];
    const icons: { name: string; tone: Tone; color: string }[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node instanceof Element ? node : node.parentElement;
      if (!element?.checkVisibility()) continue;
      if (node instanceof Text) {
        for (const [arrow] of node.data.matchAll(/[▲▼]/g))
          own.push(arrow === "▲" ? "worse" : "better");
        continue;
      }
      const step = element.matches("svg path") && steps[element.getAttribute("d") ?? ""];
      if (step) own.push(step);
      const name = element.getAttribute("data-icon");
      if (name && element.getBoundingClientRect().width > 0)
        icons.push({
          name,
          // The page draws it from the tone the library gave its icon.
          tone: element.getAttribute("data-tone") as Tone,
          color: getComputedStyle(element).stroke,
        });
    }
    return { own, icons };
  }, STEPS);
}
// llmlint: ignore-end[e2e_uses_accessible_selectors]

/** What assistive technology reads of `part`, and the words it shows without the arrows. */
async function readOf(part: Locator) {
  const words = (await part.innerText()).replace(/[▲▼]/g, "").replace(/\s+/g, " ").trim();
  return { tree: await part.ariaSnapshot(), words };
}

/** Hold `part` of the consumer's page with icons to what the same page without them showed. */
async function expectReplaced(
  page: Page,
  part: Locator,
  before: { marks: string[]; read: Awaited<ReturnType<typeof readOf>> },
) {
  const { own, icons } = await marksIn(part);
  expect(own).toEqual([]);
  expect(icons.map(({ name }) => name)).toEqual(before.marks);
  expect(await readOf(part)).toEqual(before.read);
  const colors = await palette(page);
  expect(icons.map(({ color }) => color)).toEqual(icons.map(({ tone }) => colors[tone]));
}

test("each component draws the consumer's icons, and no arrow or step of the library's", async ({
  page,
}) => {
  await page.clock.install({ time: NOW });
  const parts = {
    Totals: ["better", "worse"],
    Badge: ["worse"],
    Cards: ["better", "worse"],
    Rows: ["stepDown", "stepFlat", "stepUp"],
    Change: ["stepDown", "stepFlat", "stepUp"],
  };
  const part = (name: string) => page.getByRole("region", { name, exact: true });
  const ready = async () => {
    await expect(part("Rows").getByRole("listitem").first()).toBeVisible();
    await expect(part("Change").getByRole("listitem").first()).toBeVisible();
    await expect(part("Cards").getByRole("group")).toBeVisible();
  };
  await openIcons(page, "view=parts&icons=no");
  await ready();
  const before = new Map<string, Parameters<typeof expectReplaced>[2]>();
  for (const [name, kinds] of Object.entries(parts)) {
    const { own, icons } = await marksIn(part(name));
    expect(icons).toEqual([]);
    expect([...new Set(own)].sort()).toEqual(kinds);
    before.set(name, { marks: own, read: await readOf(part(name)) });
  }

  await openIcons(page, "view=parts");
  await ready();
  for (const [name, was] of before) await expectReplaced(page, part(name), was);
});

for (const [name, hash, last] of [
  ["overview", "#/", "listitem"],
  ["unit", `#/unit/${SITE_PART}`, "listitem"],
  [
    "budget",
    `#/budget/${SITE_PART}/${encodeURIComponent("pages/home/budgets.yaml")}/lcp-ms`,
    "figure",
  ],
  ["change", `#/change/${SITE_PART}/${encodeURIComponent(PULL.ref)}/${PULL.head}`, "listitem"],
] as const) {
  test(`the explorer's ${name} page and its menu draw the consumer's icons, and no arrow or step of the library's`, async ({
    page,
  }) => {
    await page.clock.install({ time: NOW });
    const main = page.getByRole("main");
    const menu = page.getByRole("navigation", { name: /navigation$/ });
    const open = async (query: string) => {
      await openIcons(page, `view=explorer${query}`, hash);
      await expect(main.getByRole(last).first()).toBeVisible();
      await expect(main.getByText("Loading…")).toHaveCount(0);
    };
    const openMenu = async () => {
      await page.getByRole("button", { name: "Menu" }).click();
      await expect(menu.getByRole("img", { name: /not yet fixed/ }).first()).toBeVisible();
    };
    await open("&icons=no");
    const shown = { marks: (await marksIn(main)).own, read: await readOf(main) };
    expect(shown.marks.length).toBeGreaterThan(0);
    await openMenu();
    const listed = { marks: (await marksIn(menu)).own, read: await readOf(menu) };
    expect(new Set(listed.marks)).toEqual(new Set(["worse"]));

    await open("");
    await expectReplaced(page, main, shown);
    await openMenu();
    await expectReplaced(page, menu, listed);
  });
}
