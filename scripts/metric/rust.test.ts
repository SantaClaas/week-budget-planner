import { describe, expect, it } from "vitest";

import { measureRustSource, resolveSubmodulePath } from "./rust.ts";

describe("Rust function metrics", () => {
  it("separates shipped functions from #[cfg(test)] modules and tracks test line ranges", () => {
    const source = `
#[cfg(test)]
mod extra_tests;

/// Doc comments do not count as code lines.
pub fn parse_value(input: &str) -> Result<usize, ()> {
    // Line comment ignored.
    if input.is_empty() {
        return Err(());
    }

    /* Nested /* block */ comment ignored. */
    let raw = r#"if while for && || ?"#;
    let letter = 'a';
    let _pair = (raw, letter);
    match input.len() {
        1 => Ok(1),
        2 => Ok(2),
        _ => Ok(3),
    }
}

#[cfg(test)]
mod tests {
    // Test helper comment.
    #[test]
    fn checks_parse_value() {
        let _ = super::parse_value("hi");
    }
}
`;

    const result = measureRustSource(source, "crates/server/src/example.rs", false);
    expect(result.submodules).toEqual([{ name: "extra_tests", moduleStack: [], isTest: true }]);
    expect(result.tests.lineRanges).toEqual([{ start: 24, end: 30 }]);
    // 2 lines (`#[cfg(test)]` + `mod extra_tests;`) + 13 lines in `parse_value` + `#[cfg(test)]` above `mod tests` = 16.
    expect(result.shipped.lines).toBe(16);
    // 6 code lines inside `mod tests { ... }` (the comment line does not count as code).
    expect(result.tests.lines).toBe(6);
    // 3 shipped comment lines: `/// Doc ...`, `// Line ...`, `/* Nested ... */`.
    expect(result.shipped.comments).toBe(3);
    // 1 comment line inside `mod tests`.
    expect(result.tests.comments).toBe(1);

    const shipped = result.measurements.find((item) => item.name === "parse_value");
    expect(shipped).toMatchObject({
      segment: "rust-crates",
      lines: 13,
      // 1 base + 1 if + 2 extra match branches = 4
      cyclomatic: 4,
      // 1 if + 1 match = 2
      cognitive: 2,
    });

    const testFunction = result.measurements.find((item) => item.name === "checks_parse_value");
    expect(testFunction).toMatchObject({
      segment: "rust-tests",
      lines: 3,
      cyclomatic: 1,
      cognitive: 0,
    });
  });

  it("handles lifetimes, raw identifiers, let-else, ? operator and nested complexity", () => {
    const source = `
pub fn inspect<'a>(r#type: &'a str, flag: bool, other: bool) -> Result<(), ()> {
    let Some(first) = r#type.chars().next() else {
        return Err(());
    };
    if flag && other || first == 'x' {
        for index in 0..3 {
            if index > 1 {
                check()?;
            } else if index == 1 {
                check()?;
            } else {
                break;
            }
        }
    }
    Ok(())
}
`;
    const result = measureRustSource(source, "crates/server/src/inspect.rs", false);
    expect(result.measurements).toHaveLength(1);
    const measured = result.measurements[0];
    expect(measured).toMatchObject({
      name: "inspect",
      segment: "rust-crates",
      // 1 base + 1 let-else + 1 outer if + 2 logical ops + 1 for + 1 inner if + 1 else-if + 2 ? = 10
      cyclomatic: 10,
      // 1 let-else + 1 outer if + 2 logical sequence transitions (&&, ||)
      // + (1 + 1 nesting) for + (1 + 2 nesting) inner if + 1 else-if + 1 else = 11
      cognitive: 11,
    });
  });

  it("skips trait signatures without bodies and function pointer types", () => {
    const source = `
trait Handler {
    fn handle(&self, callback: fn(usize) -> usize);
}

fn concrete() {
    let _f: fn(i32) -> i32 = |x| x + 1;
}
`;
    const result = measureRustSource(source, "crates/server/src/trait.rs", false);
    expect(result.measurements.map((item) => item.name)).toEqual(["concrete"]);
  });

  it("handles >> closing generics, zero-arg closures and match guards accurately", () => {
    const source = `
pub fn export_keying_material<T: AsMut<[u8]>>(
    value: Option<i32>,
    flag: bool,
    fallback: Option<i32>,
) -> i32 {
    let handler = move || fallback.unwrap_or_else(|| 0);
    let _ = handler();
    match value {
        Some(number) if number > 0 => 1,
        Some(_) => {
            if flag || value.is_none() {
                2
            } else {
                3
            }
        }
        None => 0,
    }
}
`;
    const result = measureRustSource(source, "crates/server/src/web_socket.rs", false);
    expect(result.measurements).toHaveLength(1);
    expect(result.measurements[0]).toMatchObject({
      name: "export_keying_material",
      segment: "rust-crates",
      // 1 base + 2 extra match branches + 1 match guard + 1 inner if + 1 binary || = 6
      // (both `move ||` and `.unwrap_or_else(|| 0)` are closures, not logical ORs)
      cyclomatic: 6,
      // 1 match + (1 + 1 nesting) inner if + 1 binary || + 1 else = 5
      cognitive: 5,
    });
  });

  it("resolves submodules inside inline modules and honors #[path] attributes", () => {
    const source = `
mod nested {
    #[cfg(test)]
    mod helper;

    #[path = "custom_tests.rs"]
    #[cfg(test)]
    mod renamed;
}
`;
    const result = measureRustSource(source, "crates/server/src/relay.rs", false);
    expect(result.submodules).toEqual([
      { name: "helper", moduleStack: ["nested"], isTest: true },
      { name: "renamed", moduleStack: ["nested"], explicitPath: "custom_tests.rs", isTest: true },
    ]);
    expect(
      result.submodules.map((submodule) =>
        resolveSubmodulePath("crates/server/src/relay.rs", submodule),
      ),
    ).toEqual([
      "crates/server/src/relay/nested/helper.rs",
      "crates/server/src/relay/nested/custom_tests.rs",
    ]);
  });
});
