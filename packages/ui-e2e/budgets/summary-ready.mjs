// The dimension summary's budget command: the time its scale journey recorded
// (`ui-e2e:e2e` writes telemetry/summary-scale.json), reported with its parts as the running
// budget's result. Where no journey ran, as in ci.yml's `budgets` job on a change that does not
// reach the library, it runs that one first (`just summary-telemetry`).
//
// Usage: node budgets/summary-ready.mjs --telemetry <file>   (from packages/ui-e2e)
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { report } from "@onebudgetspec/sdk";

const RECORD = "run `just summary-telemetry` to record it again";

function number(telemetry, name) {
  const value = telemetry?.[name];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw Error(`the telemetry holds no number at ${name}; ${RECORD}`);
  }
  return value;
}

try {
  const [flag, file, ...rest] = process.argv.slice(2);
  if (flag !== "--telemetry" || !file || rest.length > 0) {
    throw Error("give the telemetry alone: node budgets/summary-ready.mjs --telemetry <file>");
  }
  if (!existsSync(file)) {
    const recorded = spawnSync("just", ["summary-telemetry"], { encoding: "utf8" });
    if (recorded.status !== 0 || !existsSync(file)) {
      throw Error(
        `${file} is not recorded, and \`just summary-telemetry\` did not record it; run it and fix what it reports: ${recorded.error?.message ?? recorded.stderr}`,
      );
    }
  }
  const telemetry = JSON.parse(readFileSync(file, "utf8"));
  const at = telemetry?.measured_at;
  if (typeof at !== "string" || Number.isNaN(Date.parse(at))) {
    throw Error(`${file} says no measured_at; ${RECORD}`);
  }
  const megabytes = (number(telemetry, "bytes") / 1e6).toFixed(1);
  report(
    number(telemetry, "ready_seconds"),
    `${number(telemetry, "requests")} requests, ${megabytes} MB received; index read in ${number(telemetry, "index_ms")} ms, drawn ${number(telemetry, "draw_ms")} ms later`,
    { measuredAt: at },
  );
} catch (error) {
  console.error(`summary-ready: ${error.message}`);
  process.exit(1);
}
