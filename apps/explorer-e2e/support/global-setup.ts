// Writes the corpora the journeys read, once per run, with the corpus generator the e2e target
// built (`target/release/onebudgetspec-ui-corpus`): `known` everywhere, and on Linux, where
// the measured journeys run, `scale` and `requests` too.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CORPORA } from "./journey";
import { BINARY, CORPUS_BINARY } from "./server";

export default function globalSetup(): void {
  for (const built of [BINARY, CORPUS_BINARY]) {
    if (!existsSync(built)) {
      throw new Error(
        `${built} is not built; run \`bunx nx run explorer-e2e:e2e\`, which builds it first`,
      );
    }
  }
  const corpora = process.platform === "linux" ? ["known", "scale", "requests"] : ["known"];
  for (const name of corpora) {
    const out = join(CORPORA, name);
    // While writing journeys, EXPLORER_E2E_KEEP_CORPORA=1 keeps corpora a run already wrote.
    if (process.env.EXPLORER_E2E_KEEP_CORPORA === "1" && existsSync(join(out, "facts.json")))
      continue;
    rmSync(out, { recursive: true, force: true });
    try {
      execFileSync(CORPUS_BINARY, [name, out], { stdio: ["ignore", "ignore", "pipe"] });
    } catch (error) {
      const said = error instanceof Error && "stderr" in error ? error.stderr : error;
      throw new Error(`could not write the ${name} corpus: ${said}`);
    }
  }
}
