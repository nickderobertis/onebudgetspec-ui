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
    detail: telemetry.pages
      .map(
        (page) =>
          `${page.page} ${page.ready_seconds} s (server ${page.server_ms} ms, ${Math.round(page.bytes / 1000)} kB, drawn in ${page.draw_ms} ms)`,
      )
      .join("; "),
  }),
  "server-memory": (telemetry) => ({
    value: number(telemetry.memory?.peak_mib, "memory.peak_mib"),
    detail: `after start ${telemetry.memory.after_start_mib} MiB; ${telemetry.memory.after_pages_mib
      .map((page) => `after ${page.page} ${page.rss_mib} MiB`)
      .join("; ")}; cache on disk ${telemetry.memory.cache_mib} MiB`,
  }),
  "first-hour-requests": (telemetry) => hour(telemetry.first_hour, "first_hour"),
  "warm-hour-requests": (telemetry) => hour(telemetry.warm_hour, "warm_hour"),
};

function hour(spent, name) {
  const part = (label, cost) => `${label} ${cost.charged} charged, ${cost.uncharged} not`;
  return {
    value: number(spent?.requests?.charged, `${name}.requests.charged`),
    detail: [
      part("first load", spent.first_load),
      part(
        `${spent.looks_that_found_nothing.count} looks that found nothing`,
        spent.looks_that_found_nothing,
      ),
      part(
        `${spent.looks_that_found_a_result.count} looks that found a result`,
        spent.looks_that_found_a_result,
      ),
    ].join("; "),
  };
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
  const read = METRICS[metric];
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
  const { value, detail } = read(telemetry);
  report(value, detail, { measuredAt: telemetry.measured_at });
} catch (error) {
  console.error(`explorer budgets: ${error.message}`);
  process.exit(1);
}
