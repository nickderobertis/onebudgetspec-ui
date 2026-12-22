// A stand-in for the GitHub REST routes `release-plz release` calls, backed by a real bare git
// repository as the remote. release-plz reaches GitHub Enterprise at `<origin>/api/v3/` for any
// origin host other than github.com, so a clone whose origin URL names this server talks to it,
// while `url.<bare>.insteadOf` sends that clone's own fetches and pushes to the bare repository.
// GitHub is the one external service here: nothing else in the release is stood in.
import { spawnSync } from "node:child_process";

export const OWNER = "nickderobertis";
export const REPO = "onebudgetspec-ui";
/** The token the workflow's step is given; the forge refuses any request without it. */
export const FORGE_TOKEN = "stand-in-token";

/** A pull request the forge reports as merged into `mergeSha`. */
export interface MergedPr {
  number: number;
  branch: string;
  /** The last commit pushed to the pull request's branch before it merged. */
  headSha: string;
  /** The commit on main the merge produced. */
  mergeSha: string;
  title: string;
}

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

function git(args: string[], cwd: string, input?: string): string {
  const done = spawnSync("git", args, { cwd, encoding: "utf8", input });
  if (done.status !== 0) throw new Error(`git ${args.join(" ")} failed:\n${done.stderr}`);
  return done.stdout.trim();
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function field(body: unknown, name: string): string {
  const value = isRecord(body) ? body[name] : undefined;
  if (typeof value !== "string") throw new Error(`request body has no string '${name}'`);
  return value;
}

export class StandInForge {
  readonly calls: Call[] = [];
  readonly merged: MergedPr[] = [];
  private readonly server: ReturnType<typeof Bun.serve>;

  /** Serve the forge of the bare repository at `bare`. */
  constructor(
    private readonly bare: string,
    private readonly token: string,
  ) {
    this.server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => this.answer(r) });
  }

  /** The origin URL a clone gives release-plz: this server, named as the repository. */
  get url(): string {
    return `http://127.0.0.1:${this.server.port}/${OWNER}/${REPO}`;
  }

  /** The calls that wrote to the forge: tags, refs and releases. */
  writes(): Call[] {
    return this.calls.filter((call) => call.method !== "GET");
  }

  stop(): void {
    this.server.stop(true);
  }

  private pr(pr: MergedPr) {
    return {
      number: pr.number,
      html_url: `${this.url}/pull/${pr.number}`,
      title: pr.title,
      body: null,
      labels: [],
      user: { id: 1, login: "github-actions[bot]" },
      head: { ref: pr.branch, sha: pr.headSha },
    };
  }

  private async answer(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const body = request.method === "GET" ? undefined : await request.json();
    this.calls.push({ method: request.method, path, body });
    // As GitHub does for a token-less write, and here for a read too, so a call made without
    // the workflow's token fails release-plz rather than passing unnoticed.
    const credential = request.headers.get("authorization");
    if (credential !== `Bearer ${this.token}` && credential !== `token ${this.token}`)
      return json({ message: "Requires authentication" }, 401);
    const route = new RegExp(`^/api/v3/repos/${OWNER}/${REPO}/(.+)$`).exec(path)?.[1] ?? "";
    const commitPulls = /^commits\/([0-9a-f]{40})\/pulls$/.exec(route);
    if (request.method === "GET" && commitPulls) {
      return json(
        this.merged.filter((pr) => pr.mergeSha === commitPulls[1]).map((pr) => this.pr(pr)),
      );
    }
    const prCommits = /^pulls\/(\d+)\/commits$/.exec(route);
    if (request.method === "GET" && prCommits) {
      const pr = this.merged.find((p) => p.number === Number(prCommits[1]));
      return pr ? json([{ sha: pr.headSha, author: null }]) : json({ message: "Not Found" }, 404);
    }
    if (request.method === "POST" && route === "git/tags") {
      // An annotated tag object, as GitHub's API writes one; the ref comes in the next call.
      const object = git(["rev-parse", "--verify", `${field(body, "object")}^{commit}`], this.bare);
      const tag = [
        `object ${object}`,
        "type commit",
        `tag ${field(body, "tag")}`,
        "tagger github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com> 0 +0000",
        "",
        field(body, "message"),
        "",
      ].join("\n");
      return json({ sha: git(["mktag"], this.bare, tag) }, 201);
    }
    if (request.method === "POST" && route === "git/refs") {
      const ref = field(body, "ref");
      if (
        spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: this.bare }).status === 0
      )
        return json({ message: "Reference already exists" }, 422);
      git(["update-ref", ref, field(body, "sha")], this.bare);
      return json({ ref }, 201);
    }
    if (request.method === "POST" && route === "releases") {
      const tag = field(body, "tag_name");
      if (
        spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`], {
          cwd: this.bare,
        }).status !== 0
      )
        return json({ message: `tag ${tag} does not exist` }, 422);
      return json({ id: 1, tag_name: tag, html_url: `${this.url}/releases/tag/${tag}` }, 201);
    }
    return json({ message: `the stand-in forge serves no ${request.method} ${path}` }, 404);
  }
}
