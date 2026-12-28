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
  /** Export files answered in place of those written, by their path under the server. */
  changed: Map<string, string>;
  /** Stop the server, and start it again at the same address when the answer is called. */
  stop: () => Promise<() => Promise<void>>;
  close: () => Promise<void>;
}

/** Serve the consumer over a fresh copy of the fixture history, exported first, or over the
 * export already written to `exported`. */
export async function serveConsumer(given: { exported?: string } = {}): Promise<Consumer> {
  const history = new FixtureHistory();
  const exported = given.exported ?? history.export(join(history.root, "export"));
  const changed = new Map<string, string>();
  const files = (path: string) => {
    const body = changed.get(path);
    return body === undefined
      ? consumerFile(path, exported)
      : { body: Buffer.from(body), type: "application/json" };
  };
  const consumer = { served: await serveHistory(history, { files }) };
  const { url } = consumer.served;
  return Object.assign(consumer, {
    url,
    history,
    changed,
    stop: async () => {
      await consumer.served.close();
      return async () => {
        consumer.served = await serveHistory(history, { files, port: Number(new URL(url).port) });
      };
    },
    close: async () => {
      await consumer.served.close();
      // Every command line the server started has exited before its folder goes.
      await history.settle();
      history.dispose();
    },
  });
}

/** The time every journey's page runs at: an hour after the site's newest commit held. */
export const NOW = new Date("2026-01-09T06:00:00Z");
