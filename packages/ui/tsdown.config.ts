import { defineConfig } from "tsdown";

export default defineConfig({
  clean: true,
  copy: [{ from: "src/styles.css", to: "dist" }],
  dts: true,
  // Each entry point can be imported alone; what two share is split into common chunks.
  entry: {
    index: "src/index.ts",
    data: "src/data/index.ts",
    sort: "src/sort/index.ts",
    charts: "src/charts/index.ts",
    lists: "src/lists/index.ts",
    explorer: "src/explorer/index.ts",
  },
  format: ["esm"],
  sourcemap: true,
});
