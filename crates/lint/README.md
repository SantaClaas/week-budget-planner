# Lint

Checks the workspace's Rust for rules of [`docs/guidelines/rust.md`](../../docs/guidelines/rust.md) that Clippy has no lint for. It parses every `.rs` file under `crates/` with `ra_ap_syntax` (rust-analyzer's parser, which [`crates/code-metrics/`](../code-metrics/) uses too), prints each finding as `file:line: message`, and fails when there is one. CI runs it in [`.github/workflows/server.yml`](../../.github/workflows/server.yml).

## Running it

```sh
cargo run --locked --package week-budget-planner-lint -- .
```

## The rules

- **A conversion is a `TryFrom` or a `FromStr`** ([`src/conversion.rs`](src/conversion.rs)), as [Values with rules](../../docs/guidelines/rust.md#values-with-rules) asks. It fails on a function in a type's own `impl` that takes no `self`, takes one value, and returns the type in an `Option` or a `Result`, such as `fn read(number: i64) -> Option<Self>`. Clippy's `should_implement_trait` only knows the trait methods' own names, such as `from_str`, so it misses one called `read` or `parse`. Where such a function can't be the trait's, say a `const fn` that a constant calls, a comment on it says why: `// Not a conversion: a constant calls it`.

A new rule is a module of its own with a `check` that takes a file's text, called from [`src/main.rs`](src/main.rs).
