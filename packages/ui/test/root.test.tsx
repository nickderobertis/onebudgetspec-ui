import { expect, test } from "bun:test";
import { BudgetUiRoot } from "../src/index";
import { render } from "./render";

test("renders its children inside a region named by its label", () => {
  const container = render(
    <BudgetUiRoot label="Budgets">
      <p>Nothing measured yet</p>
    </BudgetUiRoot>,
  );
  const regions = container.querySelectorAll('section[aria-label="Budgets"]');
  expect(regions).toHaveLength(1);
  expect(regions[0]?.textContent).toBe("Nothing measured yet");
  expect(regions[0]?.classList.contains("obs-root")).toBe(true);
});

test("renders an empty region when it is given no children", () => {
  const container = render(<BudgetUiRoot label="Empty" />);
  expect(container.querySelector('section[aria-label="Empty"]')?.childNodes).toHaveLength(0);
});
