// A real HTTP server answering the onebudgetspec-ui API's routes with what the released
// `onebudgetspec` gives for the parameters sent, over the fixture host: `GET /units`, `/list`,
// `/tree`, `/budget`, `/shifts` and `/change`, and `POST /refresh`. It stands in for the
// onebudgetspec-ui binary's API, whose routes and answers it shares; every answer is the
// command line's own JSON. It logs every request it receives, so a test can say what a page
// asked for and when.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { type FixtureHistory, SHOP, SITE } from "./history";

/** One request the server received. */
export interface Logged {
  method: string;
  route: string;
  params: Record<string, string[]>;
  at: number;
}

const LISTS = new Set(["unit", "label", "state"]);
const STATES = new Set([
  "worse",
  "fixed",
  "accepted",
  "better",
  "normal",
  "learning",
  "unmeasured",
]);

/** The command line's arguments for one route's parameters; refused with a reason when a
 * parameter is one the route does not take or a value is no value it can be. */
export function argumentsOf(route: string, params: URLSearchParams): string[] | string {
  const one = (name: string) => params.getAll(name)[0];
  const all = (name: string) => params.getAll(name);
  const allowed: Record<string, string[]> = {
    units: ["since", "until"],
    list: ["unit", "path", "label", "search", "state", "sort", "since", "until", "cursor", "limit"],
    tree: ["unit", "path", "label", "search", "since", "until"],
    budget: ["unit", "file", "id", "since", "until"],
    shifts: ["unit", "since", "until"],
    change: ["unit", "ref", "head", "commit", "search", "state", "sort", "cursor", "limit"],
  };
  const takes = allowed[route];
  if (!takes) return `no route ${route}`;
  for (const name of params.keys()) {
    if (!takes.includes(name)) return `${route} takes no parameter ${name}`;
    if (!LISTS.has(name) && all(name).length > 1) return `${name} is given more than once`;
  }
  for (const state of all("state")) if (!STATES.has(state)) return `no state ${state}`;
  const sort = one("sort");
  if (sort !== undefined && sort !== "change" && sort !== "name") return `no order ${sort}`;
  const args: string[] = ["history", route === "units" ? "list" : route];
  const flag = (name: string, value: string | undefined) => {
    if (value !== undefined && value !== "") args.push(`--${name}`, value);
  };
  switch (route) {
    case "units":
      args.push("--limit", "1");
      break;
    case "budget": {
      const id = one("id");
      if (!id || !one("unit")) return "budget takes a unit and an id";
      flag("unit", one("unit"));
      flag("file", one("file"));
      args.push(id);
      break;
    }
    case "change": {
      const reference = one("ref");
      if (!reference || !one("unit")) return "change takes a unit and a ref";
      flag("unit", one("unit"));
      flag("head", one("head"));
      flag("commit", one("commit"));
      args.push(reference);
      break;
    }
    default:
      for (const unit of all("unit")) flag("unit", unit);
  }
  if (route !== "budget" && route !== "change" && route !== "units") flag("path", one("path"));
  for (const label of all("label")) flag("label", label);
  if (route === "list" || route === "tree" || route === "change") flag("search", one("search"));
  if (route === "list" || route === "change") {
    for (const state of all("state")) flag("state", state);
    flag("sort", sort);
    flag("cursor", one("cursor"));
    flag("limit", one("limit"));
  }
  if (route !== "change") {
    flag("since", one("since"));
    flag("until", one("until"));
  }
  return args;
}

/** A running server over `history`: its address, its log and how to stop it. */
export interface Served {
  url: string;
  log: Logged[];
  close: () => Promise<void>;
}

/** Serve the API over `history` under `/api`, and `static` files under `/` from `files` when
 * given, answering only GET and HEAD there, as a static host does. */
export async function serveHistory(
  history: FixtureHistory,
  options: {
    port?: number;
    files?: (path: string) => { body: Buffer; type: string } | undefined;
  } = {},
): Promise<Served> {
  const log: Logged[] = [];
  // Requests still being answered: one runs the command line inside the history's folder, so
  // closing waits for them, or the folder is removed under it (and Windows refuses to remove it).
  const answering = new Set<Promise<void>>();
  let closing = false;
  const server: Server = createServer((request, response) => {
    // Once closing, a request arriving on a socket the browser kept open runs nothing.
    if (closing) {
      response.writeHead(503, { connection: "close" });
      response.end();
      return;
    }
    const answer = (async () => {
      try {
        await handle(history, log, request, response, options.files);
      } catch (error) {
        send(response, 500, { error: { code: "internal", message: String(error) } });
      }
    })();
    answering.add(answer);
    void answer.finally(() => answering.delete(answer));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    log,
    close: async () => {
      closing = true;
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      while (answering.size > 0) await Promise.allSettled([...answering]);
      // Nothing is being answered now; a socket the browser holds open, kept alive or opened
      // ahead and never used, would otherwise keep the server open until its own timeout.
      server.closeAllConnections();
      await closed;
    },
  };
}

function send(response: ServerResponse, status: number, body: unknown, type = "application/json") {
  const text = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  response.end(text);
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function handle(
  history: FixtureHistory,
  log: Logged[],
  request: IncomingMessage,
  response: ServerResponse,
  files: ((path: string) => { body: Buffer; type: string } | undefined) | undefined,
) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const method = request.method ?? "GET";
  if (!url.pathname.startsWith("/api/")) {
    if (method !== "GET" && method !== "HEAD") return send(response, 405, "", "text/plain");
    const file = files?.(decodeURIComponent(url.pathname));
    if (!file) return send(response, 404, "not found", "text/plain");
    response.writeHead(200, { "content-type": file.type });
    response.end(method === "HEAD" ? undefined : file.body);
    return;
  }
  const route = url.pathname.slice("/api/".length);
  const params: Record<string, string[]> = {};
  for (const name of new Set(url.searchParams.keys())) params[name] = url.searchParams.getAll(name);
  log.push({ method, route, params, at: Date.now() });
  if (route === "refresh") {
    if (method !== "POST")
      return send(response, 405, { error: { code: "method", message: "refresh takes POST" } });
    let asked: unknown;
    try {
      const text = await body(request);
      asked = text ? JSON.parse(text) : {};
    } catch {
      return send(response, 400, { error: { code: "invalid", message: "the body is not JSON" } });
    }
    if (typeof asked !== "object" || asked === null || Array.isArray(asked))
      return send(response, 400, {
        error: { code: "invalid", message: "the body is not a JSON object" },
      });
    const named: unknown = "units" in asked ? asked.units : undefined;
    if (
      named !== undefined &&
      !(Array.isArray(named) && named.every((unit): unit is string => typeof unit === "string"))
    )
      return send(response, 400, {
        error: { code: "invalid", message: "`units` is not a list of unit names" },
      });
    const units = named ?? [SITE, SHOP];
    let before: Record<string, number>;
    try {
      before = runs(history, units);
    } catch (error) {
      return send(response, 502, { error: { code: "refresh", message: String(error) } });
    }
    const args = ["history", "refresh"];
    for (const unit of units) args.push("--unit", unit);
    const result = await history.run(args);
    if (result.code !== 0)
      return send(response, 502, { error: { code: "refresh", message: result.stderr.trim() } });
    const after = runs(history, units);
    const changed = units.filter((unit) => before[unit] !== after[unit]);
    return send(response, 200, { changed, requests: 0, charged: 0 });
  }
  if (method !== "GET" && method !== "HEAD")
    return send(response, 405, { error: { code: "method", message: `${route} takes GET` } });
  const args = argumentsOf(route, url.searchParams);
  if (typeof args === "string")
    return send(response, 400, { error: { code: "invalid", message: args } });
  const result = await history.run([...args, "--json"]);
  // One budget of a unit whose history is unavailable: its document, as the server answers it.
  if (result.code === 2 && result.stdout) {
    const document: unknown = JSON.parse(result.stdout);
    const reason =
      typeof document === "object" && document !== null && "reason" in document
        ? document.reason
        : undefined;
    if (typeof reason !== "string") throw new Error(`no reason in ${result.stdout}`);
    return send(response, 503, { error: { code: "history_unavailable", message: reason } });
  }
  if (result.code !== 0) {
    return send(response, result.code === 2 ? 404 : 502, {
      error: { code: result.code === 2 ? "refused" : "failed", message: result.stderr.trim() },
    });
  }
  let answer = JSON.parse(result.stdout) as { rows?: unknown[] };
  if (route === "units") answer = { ...answer, rows: [] };
  return send(response, 200, answer);
}

/** Each unit's base runs held, as a list's units report them. */
function runs(history: FixtureHistory, units: string[]): Record<string, number> {
  const args = ["history", "list", "--limit", "1"];
  for (const unit of units) args.push("--unit", unit);
  const list = history.json<{ units: { unit: string; runs: number; refreshed_at?: string }[] }>(
    args,
  );
  return Object.fromEntries(list.units.map((unit) => [unit.unit, unit.runs]));
}
