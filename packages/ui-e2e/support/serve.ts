// One fixture history served to the packed consumer, as a journey needs it: the consumer's
// pages and the export `onebudgetspec history export` wrote of the history, answered with GET
// and HEAD alone as a static host does, and the live API over the same history under /api.
import { join } from "node:path";
import { FixtureHistory } from "../../ui/test/fixtures/history";
import { type Served, serveHistory } from "../../ui/test/fixtures/server";
import { consumerFile } from "./consumer";

export { PULL, SHOP, SITE, UNTIL } from "../../ui/test/fixtures/history";

/** A running consumer: its address, the history behind it, its request log. */
export interface Consumer {
  url: string;
  history: FixtureHistory;
  served: Served;
  close: () => Promise<void>;
}

/** Serve the consumer over a fresh copy of the fixture history, exported first. */
export async function serveConsumer(): Promise<Consumer> {
  const history = new FixtureHistory();
  const exported = history.export(join(history.root, "export"));
  const served = await serveHistory(history, { files: (path) => consumerFile(path, exported) });
  return {
    url: served.url,
    history,
    served,
    close: async () => {
      await served.close();
      // Every command line the server started has exited before its folder goes.
      await history.settle();
      history.dispose();
    },
  };
}

/** The time every journey's page runs at: an hour after the site's newest commit held. */
export const NOW = new Date("2026-01-09T06:00:00Z");
