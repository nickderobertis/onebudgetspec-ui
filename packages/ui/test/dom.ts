import { GlobalRegistrator } from "@happy-dom/global-registrator";

declare global {
  /** React reads this to know `act()` is in use, so it warns about updates outside one. */
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
  /** The runtime's own fetch, which asks a real server without a page's origin rules; the
   * document's replaces `fetch`. */
  var nativeFetch: typeof fetch;
}

globalThis.nativeFetch = globalThis.fetch.bind(globalThis);

// react-dom/client and these tests read the DOM's globals, so they exist before either loads.
GlobalRegistrator.register();
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
