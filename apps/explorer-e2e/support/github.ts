// The GitHub boundary the explorer's journeys double, and nothing else: the real binary asks
// GitHub through onevcs, which runs the real `gh`, told `GH_HOST=github.localhost` (the host
// `gh` addresses over plain HTTP) and `HTTP_PROXY` naming this listener, so every request
// arrives here in proxy form with its headers, conditional ones included.
//
// It answers what a corpus (corpus/) wrote for its current stage: each repository's Actions
// artifact listings (its rolling entries, compact histories and results), a listing asked again with its `ETag` in `If-None-Match` answered 304
// (which GitHub does not charge for), its base branch's commits, and each artifact's archive,
// through the redirect to storage GitHub makes (the redirect's target is storage, not the API,
// and is not charged). A list longer than `per_page` comes a page at a time, each page naming
// the next in `Link`, as GitHub's do.
// Every request is logged with whether GitHub would have charged it.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

/** One request the stand-in received. */
export interface GitHubRequest {
  method: string;
  /** The API path and query, or `/objects/<id>` for storage. */
  path: string;
  status: number;
  /** Whether GitHub counts it against the hourly allowance: an API request not answered 304. */
  charged: boolean;
  /** Whether it reached the API rather than storage. */
  api: boolean;
  at: number;
}

interface Listed {
  etag: string;
  body: { total_count: number; artifacts: { id: number }[] };
}

interface Stage {
  repos: Record<string, { listings: Record<string, Listed>; commits: unknown[] }>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isListed = (value: unknown): value is Listed =>
  isRecord(value) &&
  typeof value.etag === "string" &&
  isRecord(value.body) &&
  typeof value.body.total_count === "number" &&
  Array.isArray(value.body.artifacts) &&
  value.body.artifacts.every((each) => isRecord(each) && typeof each.id === "number");

const isStage = (value: unknown): value is Stage =>
  isRecord(value) &&
  isRecord(value.repos) &&
  Object.values(value.repos).every(
    (repo) =>
      isRecord(repo) &&
      Array.isArray(repo.commits) &&
      isRecord(repo.listings) &&
      Object.values(repo.listings).every(isListed),
  );

/** A running stand-in over the corpus in `directory`. */
export class GitHubStandIn {
  readonly requests: GitHubRequest[] = [];
  private stage = 0;
  private stages = new Map<number, Stage>();

  private constructor(
    private readonly directory: string,
    private readonly server: Server,
    readonly url: string,
  ) {}

  /** Start answering for the corpus in `directory` at stage 0. */
  static async start(directory: string): Promise<GitHubStandIn> {
    let standIn: GitHubStandIn | undefined;
    const server = createServer((request, response) => {
      try {
        standIn?.answer(request, response);
      } catch (error) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ message: String(error) }));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // Listening on a TCP port, so its address is never a pipe's name.
    const { port } = server.address() as AddressInfo;
    standIn = new GitHubStandIn(join(directory, "github"), server, `http://127.0.0.1:${port}`);
    return standIn;
  }

  /** Answer from stage `stage` of the corpus from now on: a later stage holds newer commits. */
  advance(stage: number): void {
    this.stage = stage;
  }

  /** The requests received since `since` (an index into {@link requests}). */
  since(since: number): GitHubRequest[] {
    return this.requests.slice(since);
  }

  /** Stop answering: every later connection is refused. */
  async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private state(): Stage {
    let held = this.stages.get(this.stage);
    if (!held) {
      const file = join(this.directory, `stage-${this.stage}.json`);
      const read: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!isStage(read)) throw new Error(`${file} is not a stage the corpus generator writes`);
      held = read;
      this.stages.set(this.stage, held);
    }
    return held;
  }

  private answer(request: IncomingMessage, response: ServerResponse) {
    // `gh` asks through this listener as a proxy: an absolute URL.
    const path = (request.url ?? "/").replace(/^https?:\/\/[^/]+/, "");
    const method = request.method ?? "GET";
    const reply = (status: number, body: Buffer | string, headers: Record<string, string> = {}) => {
      const api = !path.startsWith("/objects/");
      this.requests.push({
        method,
        path,
        status,
        charged: api && status !== 304,
        api,
        at: Date.now(),
      });
      response.writeHead(status, { "content-length": String(Buffer.byteLength(body)), ...headers });
      response.end(body);
    };
    const fail = (status: number, message: string) =>
      reply(status, JSON.stringify({ message }), {
        "content-type": "application/json; charset=utf-8",
      });
    const stored = /^\/objects\/(\d+)$/.exec(path);
    if (stored) {
      return reply(200, readFileSync(join(this.directory, "archives", `${stored[1]}.zip`)), {
        "content-type": "application/zip",
      });
    }
    const authorization = request.headers.authorization ?? "";
    if (!/^(token|Bearer) \S+/.test(authorization)) return fail(401, "Requires authentication");
    if (method !== "GET") return fail(404, "Not Found");
    const [route = "", query = ""] = path.split("?", 2);
    const parameters = new URLSearchParams(query);
    const whole = (name: string, absent: number) => {
      const given = parameters.get(name);
      return given === null ? absent : /^[1-9]\d*$/.test(given) ? Number(given) : undefined;
    };
    const size = whole("per_page", 30);
    const number = whole("page", 1);
    if (size === undefined || number === undefined) return fail(422, "Unprocessable Entity");
    // The page asked for of `items`, and the header naming the next where there is one.
    const paged = <T>(items: T[]): { items: T[]; headers: Record<string, string> } => {
      const headers: Record<string, string> = {};
      if (number * size < items.length) {
        const next = new URLSearchParams(parameters);
        next.set("page", String(number + 1));
        headers.link = `<https://api.github.com${route}?${next}>; rel="next"`;
      }
      return { items: items.slice((number - 1) * size, number * size), headers };
    };
    const branch = /^\/repos\/([^/]+\/[^/]+)\/commits$/.exec(route);
    if (branch) {
      const held = this.state().repos[branch[1] ?? ""];
      if (!held) return fail(404, "Not Found");
      const { items, headers } = paged(held.commits);
      return reply(200, JSON.stringify(items), {
        "content-type": "application/json; charset=utf-8",
        ...headers,
      });
    }
    const named = /^\/repos\/([^/]+\/[^/]+)\/actions\/artifacts(?:\/(\d+)\/zip)?$/.exec(route);
    const repository = named ? this.state().repos[named[1] ?? ""] : undefined;
    if (!named || !repository) return fail(404, "Not Found");
    if (named[2]) {
      const known = Object.values(repository.listings).some((listed) =>
        listed.body.artifacts.some((artifact) => String(artifact.id) === named[2]),
      );
      if (!known) return fail(404, "Not Found");
      return reply(302, "", { location: `/objects/${named[2]}` });
    }
    const listed = repository.listings[parameters.get("name") ?? ""];
    const all = listed?.body ?? { total_count: 0, artifacts: [] };
    const etag = listed?.etag ?? 'W/"empty"';
    const asked = request.headers["if-none-match"];
    const strong = (tag: string) => tag.replace(/^W\//, "");
    if (typeof asked === "string" && strong(asked) === strong(etag)) {
      return reply(304, "", { etag });
    }
    const { items, headers } = paged(all.artifacts);
    reply(200, JSON.stringify({ total_count: all.total_count, artifacts: items }), {
      "content-type": "application/json; charset=utf-8",
      etag,
      ...headers,
    });
  }
}
