// The version grammars the release scripts accept, from https://semver.org: numeric parts
// carry no leading zero, and prerelease and build identifiers are non-empty.

const NUMBER = "(?:0|[1-9]\\d*)";
const CORE = `${NUMBER}\\.${NUMBER}\\.${NUMBER}`;
const PRERELEASE_ID = `(?:${NUMBER}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const BUILD_ID = "[0-9A-Za-z-]+";

/** A release version this repository publishes: MAJOR.MINOR.PATCH and nothing more. */
export const RELEASE_VERSION_RE = new RegExp(`^${CORE}$`);

/** Any semantic version, prerelease and build metadata included, as a registry may serve. */
export const SEMVER_RE = new RegExp(
  `^${CORE}(?:-${PRERELEASE_ID}(?:\\.${PRERELEASE_ID})*)?(?:\\+${BUILD_ID}(?:\\.${BUILD_ID})*)?$`,
);
