// The explorer's budgets' command: one figure read from the telemetry its journeys record
// (`explorer-e2e:e2e` writes telemetry/explorer-scale.json in its scale journey and
// telemetry/explorer-requests.json in its request journey), reported with its breakdown as
// the running budget's result. Where no journey ran, as in ci.yml's `budgets` job on a change that
// does not reach the explorer, it runs them first (`just explorer-telemetry`).
//
// Usage: node budgets/explorer.mjs --telemetry <file> --metric <page-ready|server-memory|first-hour-requests|warm-hour-requests>
//   (from apps/explorer-e2e, after `bunx nx run explorer-e2e:e2e`)
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { report } from "@onebudgetspec/sdk";

const METRICS = {
  "page-ready": (telemetry) => ({
    value: number(telemetry.page_ready_seconds, "page_ready_seconds"),
    detail: list(telemetry.pages, "pages")
      .map(
        (page, at) =>
          `${page.page} ${number(page.ready_seconds, `pages[${at}].ready_seconds`)} s (server ${number(page.server_ms, `pages[${at}].server_ms`)} ms, ${Math.round(number(page.bytes, `pages[${at}].bytes`) / 1000)} kB, drawn in ${number(page.draw_ms, `pages[${at}].draw_ms`)} ms)`,
      )
      .join("; "),
  }),
  "server-memory": (telemetry) => ({
    value: number(telemetry.memory?.peak_mib, "memory.peak_mib"),
    detail: `after start ${number(telemetry.memory.after_start_mib, "memory.after_start_mib")} MiB; ${list(
      telemetry.memory.after_pages_mib,
      "memory.after_pages_mib",
    )
      .map(
        (page, at) =>
          `after ${page.page} ${number(page.rss_mib, `memory.after_pages_mib[${at}].rss_mib`)} MiB`,
      )
      .join(
        "; ",
      )}; ${sustained(telemetry.memory.sustained_mib)}; cache on disk ${number(telemetry.memory.cache_mib, "memory.cache_mib")} MiB`,
  }),
  "first-hour-requests": (telemetry) => hour(telemetry.first_hour, "first_hour"),
  "warm-hour-requests": (telemetry) => hour(telemetry.warm_hour, "warm_hour"),
};

function hour(spent, name) {
  const count = (part, field) => number(spent?.[part]?.[field], `${name}.${part}.${field}`);
  const cost = (label, part) =>
    `${label} ${count(part, "charged")} charged, ${count(part, "uncharged")} not`;
  const looks = (part) => `${count(part, "count")} looks that found`;
  return {
    value: number(spent?.requests?.charged, `${name}.requests.charged`),
    detail: [
      cost("first load", "first_load"),
      cost(`${looks("looks_that_found_nothing")} nothing`, "looks_that_found_nothing"),
      cost(`${looks("looks_that_found_a_result")} a result`, "looks_that_found_a_result"),
    ].join("; "),
  };
}

/** The memory after each reload of sustained use, as its count and range. */
function sustained(value) {
  const name = "memory.sustained_mib";
  const after = (Array.isArray(value) ? value : [undefined]).map((each) => number(each, name));
  return `through ${after.length} reloads, each over another window, ${Math.min(...after)} to ${Math.max(...after)} MiB`;
}

function list(value, name) {
  if (!Array.isArray(value) || value.some((each) => typeof each?.page !== "string")) {
    throw Error(
      `the telemetry holds no list of pages at ${name}; run \`bunx nx run explorer-e2e:e2e\` to record it again`,
    );
  }
  return value;
}

function number(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw Error(
      `the telemetry holds no number at ${name}; run \`bunx nx run explorer-e2e:e2e\` to record it again`,
    );
  }
  return value;
}

function argument(name) {
  const at = process.argv.indexOf(`--${name}`);
  const value = at > 0 ? process.argv[at + 1] : undefined;
  if (!value)
    throw Error(
      `--${name} is required: node budgets/explorer.mjs --telemetry <file> --metric <metric>`,
    );
  return value;
}

try {
  const file = argument("telemetry");
  const metric = argument("metric");
  const read = Object.hasOwn(METRICS, metric) ? METRICS[metric] : undefined;
  if (!read) throw Error(`no metric ${metric}: give one of ${Object.keys(METRICS).join(", ")}`);
  if (!existsSync(file)) {
    const recorded = spawnSync("just", ["explorer-telemetry"], { encoding: "utf8" });
    if (recorded.status !== 0 || !existsSync(file)) {
      throw Error(
        `${file} is not recorded, and \`just explorer-telemetry\` did not record it; run it and fix what it reports: ${recorded.error?.message ?? recorded.stderr}`,
      );
    }
  }
  const telemetry = JSON.parse(readFileSync(file, "utf8"));
  if (typeof telemetry?.measured_at !== "string" || Number.isNaN(Date.parse(telemetry.measured_at)))
    throw Error(`${file} says no measured_at; run \`bunx nx run explorer-e2e:e2e\` to record it`);
  const { value, detail } = read(telemetry);
  report(value, detail, { measuredAt: telemetry.measured_at });
} catch (error) {
  console.error(`explorer budgets: ${error.message}`);
  process.exit(1);
}
