// Stand-ins for npm, PyPI and crates.io on one local server, holding what the release's own
// `npm publish`, `maturin upload` and `cargo publish` send them and serving it back to npm, pip,
// cargo and the release scripts. The three registries are the external services here: a journey
// that published to them would release for real. A package of npm or pip they do not hold
// is redirected to the real registry, and cargo resolves other crates from crates.io.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { SEMVER_RE } from "../../scripts/semver.mjs";
import { scratch } from "./support";

const NPM = "@onebudgetspec/ui";
const WHEEL = "onebudgetspec-ui-cli";
const CRATE = "onebudgetspec-ui";

/** The secrets release.yml names, at values only these stand-ins accept. */
export const SECRETS: Record<string, string> = {
  GITHUB_TOKEN: "stand-in-github-token",
  PYPI_TOKEN: "pypi-stand-in-token",
  NPM_TOKEN: "npm-stand-in-token",
  CARGO_REGISTRY_TOKEN: "cargo-stand-in-token",
};

type Bytes = Uint8Array<ArrayBuffer>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function record(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`the upload's ${what} is not an object`);
  return value;
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string") throw new Error(`the upload's ${what} is not a string`);
  return value;
}

function check(held: boolean, problem: string): asserts held {
  if (!held) throw new Error(`the upload ${problem}`);
}

const sha256 = (bytes: Bytes) => createHash("sha256").update(bytes).digest("hex");
const missing = () => new Response("not found", { status: 404 });
const refused = () =>
  new Response("the stand-in registry refuses this credential", { status: 401 });

export class StandInRegistries {
  /** Each upload accepted, in order, as `<registry>:<name>@<version>`. */
  readonly uploads: string[] = [];
  private npm?: { version: string; manifest: Record<string, unknown>; tarball: Bytes };
  private crate?: { version: string; entry: Record<string, unknown>; bytes: Bytes };
  private wheels: { filename: string; version: string; bytes?: Bytes }[] = [];
  private readonly server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    maxRequestBodySize: 1024 ** 3,
    fetch: (request) => this.answer(request),
  });

  get origin(): string {
    return `http://127.0.0.1:${this.server.port}`;
  }

  stop(): void {
    this.server.stop(true);
  }

  /** The settings that send npm, pip, maturin, cargo and the release scripts to this server. */
  environment(): Record<string, string> {
    const npmrc = join(scratch("npmrc"), "npmrc");
    writeFileSync(
      npmrc,
      `@onebudgetspec:registry=${this.origin}/\n//127.0.0.1:${this.server.port}/:_authToken=\${NODE_AUTH_TOKEN}\n`,
    );
    return {
      npm_config_globalconfig: npmrc,
      PIP_INDEX_URL: `${this.origin}/simple/`,
      MATURIN_REPOSITORY_URL: `${this.origin}/legacy/`,
      CARGO_REGISTRY_DEFAULT: "standin",
      CARGO_REGISTRIES_STANDIN_INDEX: `sparse+${this.origin}/index/`,
      // cargo reads CARGO_REGISTRY_TOKEN, which release.mjs requires, for crates.io alone.
      CARGO_REGISTRIES_STANDIN_TOKEN: SECRETS.CARGO_REGISTRY_TOKEN ?? "",
      // An upload is served at once here, so a release this server lacks is refused at once too.
      ONEBUDGETSPEC_UI_REGISTRY_TRIES: "2",
      ONEBUDGETSPEC_UI_REGISTRY_DELAY_MS: "0",
      ...Object.fromEntries(
        ["REGISTRY", "PROBE"].flatMap((reader) =>
          ["NPM", "PYPI", "CRATES"].map((name) => [
            `ONEBUDGETSPEC_UI_${reader}_${name}`,
            this.origin,
          ]),
        ),
      ),
    };
  }

  /** List a wheel another platform's build job uploads, which this host cannot build. */
  listWheel(filename: string, version: string): void {
    this.wheels.push({ filename, version });
  }

  private async answer(request: Request): Promise<Response> {
    const path = decodeURIComponent(new URL(request.url).pathname);
    if (request.method === "PUT" && path === `/${NPM}`) return this.takeNpm(request);
    if (request.method === "PUT" && path === "/api/v1/crates/new") return this.takeCrate(request);
    if (request.method === "POST" && path === "/legacy/") return this.takeWheel(request);
    if (request.method !== "GET") return missing();
    if (path === `/${NPM}` || path.startsWith(`/${NPM}/`)) {
      return this.serveNpm(path.slice(NPM.length + 1));
    }
    if (path.startsWith("/@")) return Response.redirect(`https://registry.npmjs.org${path}`);
    if (path.startsWith("/simple/")) return this.serveIndex(path);
    if (path.startsWith("/pypi/") || path.startsWith("/files/")) return this.serveWheel(path);
    return this.serveCrate(path);
  }

  private async takeNpm(request: Request): Promise<Response> {
    if (request.headers.get("authorization") !== `Bearer ${SECRETS.NPM_TOKEN}`) return refused();
    const body = record(await request.json(), "document");
    const [[version, sent] = ["", undefined], ...versions] = Object.entries(
      record(body.versions, "versions"),
    );
    const [attached, ...attachments] = Object.values(record(body._attachments, "_attachments"));
    check(!versions.length && !attachments.length, "carries more than one version or tarball");
    const manifest = record(sent, "manifest");
    check(
      manifest.name === NPM && manifest.version === version && SEMVER_RE.test(version),
      `is not one version of ${NPM}`,
    );
    const data = text(record(attached, "attachment").data, "tarball");
    const tarball = Buffer.from(data, "base64");
    check(tarball.toString("base64") === data, "holds a tarball that is not base64");
    const integrity = `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
    check(record(manifest.dist, "dist").integrity === integrity, "states another integrity");
    this.npm = { version, manifest, tarball };
    this.uploads.push(`npm:${NPM}@${version}`);
    return Response.json({ ok: true }, { status: 201 });
  }

  private serveNpm(rest: string): Response {
    if (!this.npm) return missing();
    const { version, manifest, tarball } = this.npm;
    if (rest.startsWith("/-/")) return new Response(tarball);
    if (rest === "") {
      return Response.json({
        name: NPM,
        "dist-tags": { latest: version },
        versions: { [version]: manifest },
      });
    }
    return rest === "/latest" || rest === `/${version}` ? Response.json(manifest) : missing();
  }

  private async takeWheel(request: Request): Promise<Response> {
    const credential = Buffer.from(`__token__:${SECRETS.PYPI_TOKEN}`).toString("base64");
    if (request.headers.get("authorization") !== `Basic ${credential}`) return refused();
    const form = await request.formData();
    const content = form.get("content");
    if (!(content instanceof File)) throw new Error("the upload carries no wheel");
    const bytes = new Uint8Array(await content.arrayBuffer());
    if (sha256(bytes) !== form.get("sha256_digest"))
      return new Response("bad digest", { status: 400 });
    const version = text(form.get("version"), "version");
    const name = text(form.get("name"), "name");
    check(name === WHEEL && SEMVER_RE.test(version), `is not a version of ${WHEEL}`);
    // Only characters a link and a URL take as they are.
    check(/^[\w.-]+\.whl$/.test(content.name), "names a file that is not a wheel");
    check(content.name.split("-")[1] === version, "names a wheel of another version");
    this.wheels.push({ filename: content.name, version, bytes });
    this.uploads.push(`pypi:${name}@${version}`);
    return new Response("");
  }

  private serveIndex(path: string): Response {
    if (path !== `/simple/${WHEEL}/`) return Response.redirect(`https://pypi.org${path}`);
    const links = this.wheels.flatMap(({ filename, bytes }) =>
      bytes ? [`<a href="/files/${filename}#sha256=${sha256(bytes)}">${filename}</a>`] : [],
    );
    return new Response(`<!DOCTYPE html><html><body>${links.join("\n")}</body></html>`, {
      headers: { "content-type": "text/html" },
    });
  }

  private serveWheel(path: string): Response {
    const file = this.wheels.find(({ filename }) => path === `/files/${filename}`);
    if (file?.bytes) return new Response(file.bytes);
    const asked = /^\/pypi\/([^/]+)\/(?:([^/]+)\/)?json$/.exec(path);
    const version = asked?.[2] ?? this.wheels[0]?.version;
    const urls = this.wheels.filter((wheel) => wheel.version === version);
    if (asked?.[1] !== WHEEL || !urls.length) return missing();
    return Response.json({
      info: { name: WHEEL, version },
      urls: urls.map(({ filename }) => ({ filename })),
    });
  }

  private async takeCrate(request: Request): Promise<Response> {
    if (request.headers.get("authorization") !== SECRETS.CARGO_REGISTRY_TOKEN) return refused();
    // A little-endian length before each of the metadata and the .crate file.
    const body = Buffer.from(await request.arrayBuffer());
    check(body.length >= 4, "is truncated");
    const split = 4 + body.readUInt32LE(0);
    check(body.length >= split + 4, "is truncated");
    check(body.length === split + 4 + body.readUInt32LE(split), "is not as long as it states");
    const metadata = record(JSON.parse(body.subarray(4, split).toString("utf8")), "metadata");
    const bytes = body.subarray(split + 4);
    const name = text(metadata.name, "name");
    const version = text(metadata.vers, "vers");
    check(name === CRATE && SEMVER_RE.test(version), `is not a version of ${CRATE}`);
    check(Array.isArray(metadata.deps), "states no list of dependencies");
    this.crate = {
      version,
      bytes,
      entry: {
        name,
        vers: version,
        cksum: sha256(bytes),
        features: record(metadata.features, "features"),
        yanked: false,
        // The index names a dependency's requirement and rename differently from the upload.
        deps: metadata.deps.map((sent) => {
          const { version_req, explicit_name_in_toml: rename, ...dep } = record(sent, "dep");
          const wanted = {
            ...dep,
            name: text(dep.name, "dep name"),
            req: text(version_req, "req"),
          };
          return rename === undefined || rename === null
            ? wanted
            : { ...wanted, name: text(rename, "dep rename"), package: wanted.name };
        }),
      },
    };
    this.uploads.push(`crate:${name}@${version}`);
    return Response.json({ warnings: { invalid_categories: [], invalid_badges: [], other: [] } });
  }

  private serveCrate(path: string): Response {
    if (path === "/index/config.json") {
      return Response.json({ dl: `${this.origin}/api/v1/crates`, api: this.origin });
    }
    if (!this.crate) return missing();
    const { version, entry, bytes } = this.crate;
    const api = `/api/v1/crates/${CRATE}`;
    if (path === `/index/on/eb/${CRATE}`) return new Response(`${JSON.stringify(entry)}\n`);
    if (path === `${api}/${version}/download`) return new Response(bytes);
    if (path === `${api}/${version}`) {
      return Response.json({ version: { crate: CRATE, num: version } });
    }
    return path === api ? Response.json({ crate: { max_stable_version: version } }) : missing();
  }
}
