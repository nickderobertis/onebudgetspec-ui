import { type ReactNode, useState } from "react";
import { useBudgetTree } from "../data/provider";
import type { HistoryTree, TreeQuery } from "../data/types";
import { cx, type PartClassNames, part, type RenderLink, useUiSettings } from "../shared/ui";
import { unavailableReason } from "../shared/unavailable";
import { UnavailableMark } from "./unavailable";
import { WorseBadge } from "./worse-badge";

/** The parts of a {@link BudgetTree} a consumer can class. */
export type BudgetTreePart = "tree" | "node" | "toggle" | "name" | "count";

/** Props of {@link BudgetTree}. */
export interface BudgetTreeProps {
  /** The unit whose folders and budgets files to show. */
  unit: string;
  /** The filters every level is asked with. */
  label?: string[] | undefined;
  search?: string | undefined;
  /** The path chosen, marked as current. */
  selected?: string | undefined;
  /** Where a folder or file leads; when absent, choosing one calls `onSelect`. */
  hrefFor?: ((path: string) => string) | undefined;
  onSelect?: ((path: string) => void) | undefined;
  /** The tree's accessible name. */
  title?: string;
  renderLink?: RenderLink;
  className?: string | undefined;
  classNames?: PartClassNames<BudgetTreePart> | undefined;
}

/**
 * A unit's folders and budgets files, a level at a time: a folder's contents are asked for
 * only when it is opened, with the search and labels in that request. Each shows how many
 * budgets pass and how many are worse.
 */
export function BudgetTree(props: BudgetTreeProps): ReactNode {
  const { unit, label, search, title = "Folders", className, classNames } = props;
  const root = useBudgetTree({
    unit,
    ...(label?.length ? { label } : {}),
    ...(search ? { search } : {}),
  });
  return (
    <nav className={cx("obs-tree", className)} aria-label={title}>
      {root.error ? (
        <p role="alert" className="obs-error">
          {root.error.message}
        </p>
      ) : null}
      {root.data ? (
        <Level tree={root.data} {...props} classNames={classNames} />
      ) : (
        <p className="obs-quiet">Loading…</p>
      )}
    </nav>
  );
}

function Level(props: BudgetTreeProps & { tree: HistoryTree }): ReactNode {
  const { tree, classNames } = props;
  const reason = unavailableReason(tree);
  if (reason) return <UnavailableMark reason={reason} of={`the folders of ${tree.unit}`} />;
  if (tree.children.length === 0) return <p className="obs-quiet">No budget matches.</p>;
  return (
    <ul className={part("obs-tree-level", "tree", classNames)}>
      {tree.children.map((child) => (
        <Node key={child.path} {...props} child={child} />
      ))}
    </ul>
  );
}

function Node(props: BudgetTreeProps & { child: HistoryTree["children"][number] }): ReactNode {
  const { child, unit, label, search, selected, hrefFor, onSelect, classNames } = props;
  const { renderLink } = useUiSettings(props);
  const [open, setOpen] = useState(() => selected?.startsWith(`${child.path}/`));
  const folder = child.kind === "folder";
  const query: TreeQuery | undefined =
    folder && open
      ? {
          unit,
          path: child.path,
          ...(label?.length ? { label } : {}),
          ...(search ? { search } : {}),
        }
      : undefined;
  const level = useBudgetTree(query);
  const current = selected === child.path;
  const nameText = (
    <>
      <span className={part("obs-tree-name", "name", classNames)}>{child.name}</span>
      <WorseBadge count={child.totals.worse} />
      <span className={part("obs-tree-count obs-count", "count", classNames)}>
        {child.totals.budgets.toLocaleString("en-US")}
        <span className="obs-visually-hidden"> budgets</span>
      </span>
    </>
  );
  return (
    <li
      className={part("obs-tree-node", "node", classNames)}
      data-path={child.path}
      data-kind={child.kind}
    >
      <div className={cx("obs-tree-row", current && "obs-current")}>
        {folder ? (
          <button
            type="button"
            className={part("obs-tree-toggle", "toggle", classNames)}
            aria-expanded={open}
            aria-label={`${open ? "Close" : "Open"} ${child.name}`}
            onClick={() => setOpen((was) => !was)}
          >
            <span aria-hidden="true">{open ? "▾" : "▸"}</span>
          </button>
        ) : (
          <span className="obs-tree-toggle obs-tree-file" aria-hidden="true" />
        )}
        {hrefFor ? (
          renderLink({ href: hrefFor(child.path), children: nameText, className: "obs-tree-link" })
        ) : (
          <button
            type="button"
            className="obs-tree-link"
            aria-current={current ? "page" : undefined}
            onClick={() => {
              onSelect?.(child.path);
              if (folder) setOpen(true);
            }}
          >
            {nameText}
          </button>
        )}
      </div>
      {folder && open ? (
        level.data ? (
          <Level {...props} tree={level.data} />
        ) : level.error ? (
          <p role="alert" className="obs-error">
            {level.error.message}
          </p>
        ) : (
          <p className="obs-quiet">Loading…</p>
        )
      ) : null}
    </li>
  );
}
