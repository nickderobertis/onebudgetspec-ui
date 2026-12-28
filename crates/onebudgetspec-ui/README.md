# onebudgetspec-ui

Budget history and trends for [onebudgetspec](https://github.com/nickderobertis/onebudgetspec):
the `onebudgetspec-ui` server and command line behind the dashboard.

```sh
cargo install onebudgetspec-ui     # or: pip install onebudgetspec-ui-cli
onebudgetspec-ui --help
```

To link the crate as a library, for the budget API in your own Rust server, leave out its default
features: they only choose the binary's allocator, jemalloc, which your build would compile for
nothing.

```sh
cargo add onebudgetspec-ui --no-default-features
```

It reaches GitHub through [onevcs](https://github.com/nickderobertis/onevcs), at any version in a
range. If your crate pins its own onevcs, a new lockfile can hold a second, newer one; move that
one to your pin so only one is compiled: `cargo update -p onevcs@<newer> --precise <your pin>`.
