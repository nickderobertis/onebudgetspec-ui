# Release journeys

- These stage the release with the release jobs' own `just release` commands, from a scratch copy of the checkout moved to a test version; never stage in, or rewrite, the checkout itself.
- A new published artifact, or a new phase of `scripts/release.mjs`, lands with a journey here installing or reading what it stages.
