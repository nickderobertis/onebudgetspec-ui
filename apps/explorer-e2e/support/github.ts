// The GitHub boundary the explorer's journeys double, and nothing else: the real binary asks
// GitHub through onevcs, which runs the real `gh`, told `GH_HOST=github.localhost` (the host
// `gh` addresses over plain HTTP) and `HTTP_PROXY` naming this listener, so every request
// arrives here in proxy form with its headers, conditional ones included.
//
// It answers what a corpus (corpus/) wrote for its current stage: each repository's Actions
// artifact listings, a listing asked again with its `ETag` in `If-None-Match` answered 304
// (which GitHub does not charge for), and each artifact's archive, through the redirect to
// storage GitHub makes (the redirect's target is storage, not the API, and is not charged).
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
  body: unknown;
}

interface Stage {
  repos: Record<string, { listings: Record<string, Listed> }>;
}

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
      held = JSON.parse(
        readFileSync(join(this.directory, `stage-${this.stage}.json`), "utf8"),
      ) as Stage;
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
    const [route, query = ""] = path.split("?", 2) as [string, string?];
    const named = /^\/repos\/([^/]+\/[^/]+)\/actions\/artifacts(?:\/(\d+)\/zip)?$/.exec(route);
    const repository = named ? this.state().repos[named[1] as string] : undefined;
    if (!named || !repository) return fail(404, "Not Found");
    if (named[2]) {
      const known = Object.values(repository.listings).some((listed) =>
        (listed.body as { artifacts: { id: number }[] }).artifacts.some(
          (artifact) => String(artifact.id) === named[2],
        ),
      );
      if (!known) return fail(404, "Not Found");
      return reply(302, "", { location: `/objects/${named[2]}` });
    }
    const name = new URLSearchParams(query).get("name") ?? "";
    const listed = repository.listings[name];
    const body = listed?.body ?? { total_count: 0, artifacts: [] };
    const etag = listed?.etag ?? 'W/"empty"';
    const asked = request.headers["if-none-match"];
    const strong = (tag: string) => tag.replace(/^W\//, "");
    if (typeof asked === "string" && strong(asked) === strong(etag)) {
      return reply(304, "", { etag });
    }
    reply(200, JSON.stringify(listed ? body : { total_count: 0, artifacts: [] }), {
      "content-type": "application/json; charset=utf-8",
      etag,
    });
  }
}
