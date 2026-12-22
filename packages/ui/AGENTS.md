# packages/ui

- Every history test, here and in `packages/ui-e2e`, asks the released `onebudgetspec` about the
  fixture host in `test/fixtures/host`, written by onebudgetspec's own seeded generator
  (`test/fixtures/generator`, a member of the root Cargo workspace). Change a scenario there, then
  `cargo run --release -- ../host` from that directory and commit the host it rewrites.
- `bun test`'s coverage floor holds each file, test helpers under `test/fixtures` included, not
  the total: a new file needs its own tests.
- `packages/ui-e2e` journeys drive the packed tarball installed into a fresh consumer
  (`support/consumer.ts`); set `OBS_CONSUMER_DIR` and `OBS_RESULTS_DIR` per run when two runs
  share a checkout, or they build into each other's.
