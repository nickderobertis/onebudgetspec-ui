// The built page as a static site, made as README.md's "Build a static site from an export" says:
// the released command line's export beside it, its folder named in the page, and a host that only
// serves files, with no server of ours behind it.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, sep } from "node:path";
import { expect, test } from "@playwright/test";
import { Explorer, type List, scratch, since } from "../support/journey";
import { WORKSPACE } from "../support/server";

const KINDS: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
};

/** Serve the files under `directory`, and nothing else. */
async function host(directory: string): Promise<{ server: Server; url: string }> {
  const server = createServer((request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url ?? "/", "http://site").pathname);
      const file = join(directory, path === "/" ? "index.html" : path);
      if (request.method !== "GET" || !file.startsWith(directory + sep))
        throw new Error("only the site's files are served here");
      const body = readFileSync(file);
      response.writeHead(200, { "content-type": KINDS[extname(file)] ?? "text/plain" }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // Listening on a TCP port, so its address is never a pipe's name.
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

test("the page over an export answers with no server behind it, and says so when the export is missing", async ({
  page,
}) => {
  const explorer = await Explorer.start("known");
  const site = scratch("site");
  const { server, url } = await host(site);
  try {
    const from = since(explorer.corpus.until);
    const worse = explorer.cli<List>([
      "history",
      "list",
      ...explorer.units(),
      "--state",
      "worse",
      "--since",
      from,
      "--limit",
      "1000",
    ]);
    explorer.onebudgetspec([
      "history",
      "export",
      "--out",
      join(site, "history"),
      ...explorer.units(),
    ]);
    await explorer.server.stop();
    cpSync(join(WORKSPACE, "apps", "explorer", "dist"), site, { recursive: true });
    const index = join(site, "index.html");
    const built = readFileSync(index, "utf8");
    const named = built.replace(
      'name="onebudgetspec-export" content=""',
      'name="onebudgetspec-export" content="history/"',
    );
    expect(named).not.toBe(built);
    writeFileSync(index, named);

    await page.clock.setFixedTime(new Date(explorer.corpus.until));
    await page.goto(`${url}/`);
    const regressions = page.getByRole("main").getByRole("list", { name: "Open regressions" });
    await expect(page.getByRole("region", { name: /^Open regressions/ })).toContainText(
      String(worse.rows.length),
    );
    const top = worse.rows[0]?.id ?? "";
    await regressions
      .getByRole("listitem")
      .first()
      .getByRole("link", { name: top, exact: true })
      .click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(top);
    await expect(page.getByText("◆ Suspected", { exact: true }).first()).toBeVisible();

    rmSync(join(site, "history"), { recursive: true });
    await page.reload();
    await expect(page.getByRole("alert").first()).toContainText("index.json");
  } finally {
    server.close();
    await explorer.close();
    rmSync(site, { recursive: true, force: true });
  }
});
