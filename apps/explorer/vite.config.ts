import react from "@vitejs/plugin-react";
import { createLogger, defineConfig } from "vite";

// The gate has no warnings-only mode: a warning Vite or its bundler prints fails the build.
const logger = createLogger();
const warned: string[] = [];
const warn = logger.warn.bind(logger);
logger.warn = (message, options) => {
  warned.push(message);
  warn(message, options);
};
logger.warnOnce = logger.warn;

export default defineConfig({
  customLogger: logger,
  plugins: [
    react(),
    {
      name: "fail-on-warnings",
      apply: "build",
      closeBundle() {
        if (warned.length > 0) {
          throw new Error(
            `the build printed ${warned.length} warning(s), shown above; fix each, then rebuild`,
          );
        }
      },
    },
  ],
  // Relative, so the page works wherever it is served: at a server's root, under a path, or
  // as files beside an export.
  base: "./",
  build: { outDir: "dist", emptyOutDir: true },
});
