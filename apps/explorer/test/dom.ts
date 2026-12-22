import { GlobalRegistrator } from "@happy-dom/global-registrator";

declare global {
  /** React reads this to know `act()` is in use, so it warns about updates outside one. */
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

// react-dom/client and these tests read the DOM's globals, so they exist before either loads.
// Served under a path, as a page mounted by another server is, so relative addresses show.
GlobalRegistrator.register({ url: "http://127.0.0.1:8737/budgets/" });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
