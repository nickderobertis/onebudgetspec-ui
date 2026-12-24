import { afterEach, expect, test } from "bun:test";
import { App, EXPORT_META, sourceOf } from "../src/app";
import { render } from "./render";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const meta of document.querySelectorAll(`meta[name="${EXPORT_META}"]`)) meta.remove();
});

/** Every URL the page asks for, each answered `status` with `body`. */
function recordFetches(status: number, body: unknown): string[] {
  const asked: string[] = [];
  // Bun's `fetch` also carries `preconnect`, which nothing here calls, so the cast leaves it out.
  globalThis.fetch = (async (input: string | URL | Request) => {
    asked.push(String(input));
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return asked;
}

test("with no export named, the page asks the API served beside it under api/", async () => {
  const asked = recordFetches(200, { units: [], totals: {}, rows: [] });
  await sourceOf(document).list({ limit: 1 });
  expect(asked).toEqual([new URL("api/list?limit=1", document.baseURI).href]);
});

test("an export named by the page's meta element is read as a static site, relative to it", async () => {
  const meta = document.createElement("meta");
  meta.name = EXPORT_META;
  meta.content = "history/";
  document.head.append(meta);
  const asked = recordFetches(404, {});
  await expect(sourceOf(document).list({ limit: 1 })).rejects.toThrow();
  expect(asked).toEqual([new URL("history/index.json", document.baseURI).href]);
});

test("the page is the explorer inside the library's named root region", async () => {
  recordFetches(503, { error: { code: "history", message: "the host is away" } });
  const container = render(<App />);
  const region = container.querySelector('section[aria-label="onebudgetspec explorer"]');
  expect(region?.querySelector("h1")?.textContent).toBe("All repositories");
  expect(region?.querySelector('nav[aria-label="onebudgetspec explorer navigation"]')).not.toBe(
    null,
  );
});
