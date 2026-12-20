# @onebudgetspec/ui

React components for [onebudgetspec](https://github.com/nickderobertis/onebudgetspec) budget
history and trends.

```sh
npm install @onebudgetspec/ui react react-dom
```

```tsx
import { BudgetUiRoot } from "@onebudgetspec/ui";
import "@onebudgetspec/ui/styles.css";

<BudgetUiRoot label="Budgets">…</BudgetUiRoot>;
```

Restyle the components by setting the `--obs-*` custom properties in `styles.css` on
`.obs-root` or any ancestor.
