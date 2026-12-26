import { createContext, type ReactNode, useContext } from "react";
import type { Commit } from "../data/types";
import { safeUrl } from "./format";

/** What a consumer's link component is given. */
export interface LinkProps {
  href: string;
  children: ReactNode;
  className?: string | undefined;
  /** Whether it leaves the page for another site, such as a commit's host. */
  external?: boolean | undefined;
  "aria-label"?: string | undefined;
  title?: string | undefined;
}

/** Draws a link: a consumer's router link, or a plain anchor by default. */
export type RenderLink = (props: LinkProps) => ReactNode;

/** Adds to a commit's row, such as a link to the pipeline run that made it. */
export type RenderCommitExtra = (commit: Commit) => ReactNode;

/** What every component reads from its surroundings, which any one also takes as props. */
export interface BudgetUiSettings {
  renderLink?: RenderLink | undefined;
  renderCommitExtra?: RenderCommitExtra | undefined;
  /** What a unit is called, such as "repository" or "page". */
  unitNoun?: string | undefined;
  /** The ids of the dimensions shown first, in this order; any other follows in its own. */
  dimensionOrder?: readonly string[] | undefined;
}

const SettingsContext = createContext<BudgetUiSettings>({});

/** Gives every component below it the consumer's link component, commit additions, nouns and
 * order of dimensions. */
export function BudgetUiSettingsProvider({
  children,
  ...settings
}: BudgetUiSettings & { children?: ReactNode }): ReactNode {
  const outer = useContext(SettingsContext);
  return (
    <SettingsContext.Provider value={{ ...outer, ...defined(settings) }}>
      {children}
    </SettingsContext.Provider>
  );
}

function defined<T extends object>(value: T): Partial<T> {
  // Object.fromEntries loses the keys' types; the entries are `value`'s own, filtered.
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as Partial<T>;
}

/** The settings in force: a component's own props over its surroundings'. */
export function useUiSettings(own: BudgetUiSettings = {}): Omit<
  BudgetUiSettings,
  "renderLink" | "unitNoun"
> & {
  renderLink: RenderLink;
  unitNoun: string;
} {
  const outer = useContext(SettingsContext);
  const merged = { ...outer, ...defined(own) };
  return {
    ...merged,
    renderLink: merged.renderLink ?? defaultLink,
    unitNoun: merged.unitNoun ?? "unit",
  };
}

/** A plain anchor; one leaving the page opens in a new tab. */
export const defaultLink: RenderLink = ({
  href,
  children,
  className,
  external,
  title,
  ...rest
}) => (
  <a
    href={href}
    className={className}
    title={title}
    aria-label={rest["aria-label"]}
    {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})}
  >
    {children}
  </a>
);

/** An address outside the page, drawn as a link only when it is http or https; otherwise
 * its text alone, so nothing else takes a link's place. */
export function ExternalLink({
  url,
  children,
  className,
  label,
  renderLink,
}: {
  url: string | null | undefined;
  children: ReactNode;
  className?: string | undefined;
  label?: string | undefined;
  renderLink: RenderLink;
}): ReactNode {
  const href = safeUrl(url);
  if (!href) return <span className={className}>{children}</span>;
  return renderLink({ href, children, className, external: true, "aria-label": label });
}

/** Class names joined, falsy ones left out. */
export function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}

/** Per-part class names a component takes. */
export type PartClassNames<Part extends string> = Partial<Record<Part, string>>;

/** The class of `part`: the library's own and the consumer's. */
export function part<Part extends string>(
  own: string,
  name: Part,
  classNames: PartClassNames<Part> | undefined,
): string {
  return cx(own, classNames?.[name]);
}
