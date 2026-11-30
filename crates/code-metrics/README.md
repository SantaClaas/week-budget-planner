# Code metrics

Measures the workspace's Rust for [`docs/METRICS.md`](../../docs/METRICS.md): lines of code, comment lines, function length, cyclomatic complexity, cognitive complexity, and the `#[cfg(test)]` / `#[test]` line ranges excluded from Rust coverage.

Instead of mimicking Rust syntax in TypeScript, it reads crate editions and test targets from `cargo metadata` and parses every `.rs` file with `ra_ap_syntax` (rust-analyzer's lossless syntax tree, which keeps comments and trivia). [`scripts/metric/rust.ts`](../../scripts/metric/rust.ts) builds and runs this binary and reads its JSON output.

## Running it

```sh
cargo run --locked --package week-budget-planner-code-metrics -- .
```
