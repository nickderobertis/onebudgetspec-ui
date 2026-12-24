import { afterEach } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

declare global {
  /** React reads this to know `act()` is in use, so it warns about updates outside one. */
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
  /** The runtime's own fetch, which asks a real server without a page's origin rules; the
   * document's replaces `fetch`. */
  var nativeFetch: typeof fetch;
}

globalThis.nativeFetch = globalThis.fetch.bind(globalThis);

const { AbortController, AbortSignal } = globalThis;

/** Give this process a document and its globals. */
export function registerDocument(): void {
  GlobalRegistrator.register();
  // `nativeFetch` takes no signal but the runtime's own, as a browser's takes the browser's.
  Object.assign(globalThis, { AbortController, AbortSignal });
}

// react-dom/client and these tests read the DOM's globals, so they exist before either loads.
registerDocument();
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Registered here, before any test file loads, so it runs after the tests of every file: a hook
// registered by a module the files share would hold only for the first file to import it.
afterEach(async () => {
  const { cleanup } = await import("./render");
  cleanup();
});
