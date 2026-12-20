// The minimum supported Rust version is stated twice, because clippy and cargo each read
// their own file: this holds the two to one value.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./workflow-contract";

const toml = <T>(path: string): T => Bun.TOML.parse(readFileSync(join(root, path), "utf8")) as T;

test("clippy's msrv is the workspace's rust-version", () => {
  const { msrv } = toml<{ msrv: string }>("clippy.toml");
  const workspace = toml<{ workspace: { package: { "rust-version": string } } }>("Cargo.toml");
  expect(msrv).toBe(workspace.workspace.package["rust-version"]);
});
