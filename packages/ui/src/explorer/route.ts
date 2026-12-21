/** Where the explorer stands: the overview, one unit (at a folder), one budget or one change. */
export type Route =
  | { page: "overview" }
  | { page: "unit"; unit: string; path?: string | undefined }
  | { page: "budget"; unit: string; file: string; id: string }
  | { page: "change"; unit: string; ref: string; head?: string | undefined };

const part = (text: string) => encodeURIComponent(text);

/** The hash a route is addressed by, such as `#/budget/<unit>/<file>/<id>`. */
export function hrefOf(route: Route): string {
  switch (route.page) {
    case "overview":
      return "#/";
    case "unit":
      return `#/unit/${part(route.unit)}${route.path ? `/${part(route.path)}` : ""}`;
    case "budget":
      return `#/budget/${part(route.unit)}/${part(route.file)}/${part(route.id)}`;
    case "change":
      return `#/change/${part(route.unit)}/${part(route.ref)}${route.head ? `/${part(route.head)}` : ""}`;
  }
}

/** The route a hash addresses; the overview for anything else. */
export function routeOf(hash: string): Route {
  const segments = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  let decoded: string[];
  try {
    decoded = segments.map((segment) => decodeURIComponent(segment));
  } catch {
    return { page: "overview" };
  }
  const [page, a, b, c] = decoded;
  if (page === "unit" && a) return { page: "unit", unit: a, path: b };
  if (page === "budget" && a && b && c) return { page: "budget", unit: a, file: b, id: c };
  if (page === "change" && a && b) return { page: "change", unit: a, ref: b, head: c };
  return { page: "overview" };
}
