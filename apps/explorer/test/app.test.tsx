import { expect, test } from "bun:test";
import { App } from "../src/app";
import { render } from "./render";

test("the page names itself inside the library's root region", () => {
  const container = render(<App />);
  const region = container.querySelector('section[aria-label="onebudgetspec explorer"]');
  expect(region?.querySelector("h1")?.textContent).toBe("onebudgetspec explorer");
  expect(region?.textContent).toContain("No budgets to show yet.");
});
