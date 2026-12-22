// What a consumer of @onebudgetspec/ui brings of its own: pages as its units, its link
// component, its addition to a commit row and its design tokens.

import type { LinkProps } from "@onebudgetspec/ui";
import type { BudgetRow, Commit, GroupBy } from "@onebudgetspec/ui/data";
import type { ReactNode } from "react";
import "./consumer.css";

/** The repository every page of the site comes from. */
export const SITE = "example.test/acme/site";
/** The site's unlanded pull request, which the export was told to hold. */
export const PULL = { ref: "pull/12", head: "1212121212121212121212121212121212121212" };

/** Pages as units: `pages/<page>/…` is the page's, the rest is site-wide. */
export const byPage: GroupBy = (row: BudgetRow) => {
  const [first, page, ...rest] = row.path;
  if (first === "pages" && page) return { unit: `page/${page}`, label: `${page} page`, path: rest };
  return { unit: "site-wide", label: "Site-wide", path: row.path };
};

/** The consumer's own link component, which every link the library draws goes through. */
export function ConsumerLink({
  href,
  children,
  className,
  external,
  title,
  ...rest
}: LinkProps): ReactNode {
  return (
    <a
      href={href}
      className={["consumer-link", className].filter(Boolean).join(" ")}
      data-consumer-link=""
      title={title}
      aria-label={rest["aria-label"]}
      {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
    >
      {children}
    </a>
  );
}

/** What the consumer adds to every commit row: where its own build of that commit is. */
export function commitExtra(commit: Commit): ReactNode {
  return (
    <a className="consumer-commit-extra" href={`#build-${commit.sha.slice(0, 7)}`}>
      Build {commit.sha.slice(0, 7)}
    </a>
  );
}
