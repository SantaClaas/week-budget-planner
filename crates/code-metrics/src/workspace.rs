//! Walks a repository's Rust workspace, reading package editions and test targets from
//! `cargo metadata`, then measuring every `.rs` file under `crates/` with `ra_ap_syntax`.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Component, Path, PathBuf},
    process::Command,
};

use ra_ap_syntax::Edition;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::{
    file::{self, FunctionMeasurement, Submodule},
    line::LineRange,
};

/// Errors produced when reading or measuring a repository's Rust workspace.
#[derive(Debug, Error)]
pub(crate) enum Error {
    #[error("could not read {path}: {source}")]
    Read {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
}

/// Test-only ranges and files passed to `llvm-cov` filtering in TypeScript.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TestSummary {
    pub(crate) line_ranges: BTreeMap<String, Vec<LineRange>>,
    pub(crate) only_files: Vec<String>,
}

/// Aggregated Rust measurements emitted as JSON for `scripts/metric/rust.ts`.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceReport {
    pub(crate) file_counts: BTreeMap<&'static str, usize>,
    pub(crate) line_counts: BTreeMap<&'static str, usize>,
    pub(crate) comment_line_counts: BTreeMap<&'static str, usize>,
    pub(crate) measurements: Vec<FunctionMeasurement>,
    pub(crate) tests: TestSummary,
}

#[derive(Deserialize)]
struct CargoMetadata {
    packages: Vec<CargoPackage>,
}

#[derive(Deserialize)]
struct CargoPackage {
    manifest_path: PathBuf,
    edition: String,
    targets: Vec<CargoTarget>,
}

#[derive(Deserialize)]
struct CargoTarget {
    #[serde(rename = "kind")]
    target_types: Vec<String>,
    src_path: PathBuf,
}

#[derive(Default)]
struct MetadataHints {
    editions_by_prefix: Vec<(String, Edition)>,
    test_target_files: BTreeSet<String>,
}

fn parse_edition(value: &str) -> Edition {
    match value {
        "2015" => Edition::Edition2015,
        "2018" => Edition::Edition2018,
        "2021" => Edition::Edition2021,
        _ => Edition::Edition2024,
    }
}

fn normalize_relative(root: &Path, path: &Path) -> Option<String> {
    let stripped = path.strip_prefix(root).ok()?;
    let mut parts = Vec::new();
    for component in stripped.components() {
        if let Component::Normal(segment) = component {
            parts.push(segment.to_string_lossy().into_owned());
        }
    }
    Some(parts.join("/"))
}

fn normalize_joined(base: &str, relative: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for segment in base.split('/').chain(relative.split('/')) {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

/// Queries `cargo metadata --no-deps` when `Cargo.toml` exists so each crate's real Rust edition
/// and Cargo-declared test targets are respected. Falls back to defaults if metadata is
/// unavailable (for example on commits before Cargo was configured).
fn read_cargo_metadata(root: &Path) -> MetadataHints {
    let manifest = root.join("Cargo.toml");
    if !manifest.exists() {
        return MetadataHints::default();
    }

    let Ok(output) = Command::new("cargo")
        .args([
            "metadata",
            "--no-deps",
            "--format-version",
            "1",
            "--manifest-path",
        ])
        .arg(&manifest)
        .output()
    else {
        return MetadataHints::default();
    };
    if !output.status.success() {
        return MetadataHints::default();
    }

    let Ok(metadata) = serde_json::from_slice::<CargoMetadata>(&output.stdout) else {
        return MetadataHints::default();
    };

    let canonical_root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let mut hints = MetadataHints::default();
    for package in metadata.packages {
        let edition = parse_edition(&package.edition);
        if let Some(directory) = package.manifest_path.parent()
            && let Some(prefix) = normalize_relative(&canonical_root, directory)
                .or_else(|| normalize_relative(root, directory))
        {
            hints.editions_by_prefix.push((prefix, edition));
        }

        for target in package.targets {
            if !target.target_types.iter().any(|item| item == "test") {
                continue;
            }
            if let Some(relative) = normalize_relative(&canonical_root, &target.src_path)
                .or_else(|| normalize_relative(root, &target.src_path))
            {
                hints.test_target_files.insert(relative);
            }
        }
    }

    // Match the most specific crate prefix first.
    hints
        .editions_by_prefix
        .sort_by_key(|entry| std::cmp::Reverse(entry.0.len()));
    hints
}

fn find_edition(hints: &MetadataHints, relative_path: &str) -> Edition {
    for (prefix, edition) in &hints.editions_by_prefix {
        if prefix.is_empty()
            || relative_path == prefix
            || relative_path
                .strip_prefix(prefix)
                .is_some_and(|rest| rest.starts_with('/'))
        {
            return *edition;
        }
    }

    Edition::Edition2024
}

fn is_test_by_name(relative_path: &str) -> bool {
    if relative_path.ends_with("_test.rs") {
        return true;
    }

    let mut segments = relative_path.split('/');
    matches!(
        (segments.next(), segments.next(), segments.next()),
        (Some("crates"), Some(_), Some("tests"))
    )
}

fn collect_rust_files(root: &Path, current: &Path, files: &mut Vec<String>) -> Result<(), Error> {
    let entries = fs::read_dir(current).map_err(|source| Error::Read {
        path: current.to_path_buf(),
        source,
    })?;

    for entry in entries {
        let entry = entry.map_err(|source| Error::Read {
            path: current.to_path_buf(),
            source,
        })?;
        let path = entry.path();
        if path.is_dir() {
            let name = entry.file_name();
            if name == "target" || name == ".git" {
                continue;
            }
            collect_rust_files(root, &path, files)?;
            continue;
        }

        if path.extension().and_then(|value| value.to_str()) == Some("rs")
            && let Some(relative) = normalize_relative(root, &path)
        {
            files.push(relative);
        }
    }

    Ok(())
}

/// Resolves the repository-relative path of an external `mod name;` declared inside `parent_path`.
pub(crate) fn resolve_submodule_path(
    parent_path: &str,
    submodule: &Submodule,
    known_files: &BTreeSet<String>,
) -> String {
    let (parent_directory, file_name) = parent_path.rsplit_once('/').unwrap_or(("", parent_path));
    let is_module_root = matches!(file_name, "lib.rs" | "main.rs" | "mod.rs");
    let base_directory = if is_module_root {
        parent_directory.to_owned()
    } else {
        let stem = file_name.strip_suffix(".rs").unwrap_or(file_name);
        if parent_directory.is_empty() {
            stem.to_owned()
        } else {
            format!("{parent_directory}/{stem}")
        }
    };

    let scoped_directory = if submodule.module_stack.is_empty() {
        base_directory
    } else if base_directory.is_empty() {
        submodule.module_stack.join("/")
    } else {
        format!("{base_directory}/{}", submodule.module_stack.join("/"))
    };

    if let Some(explicit) = &submodule.explicit_path {
        return normalize_joined(&scoped_directory, explicit);
    }

    let direct_file = normalize_joined(&scoped_directory, &format!("{}.rs", submodule.name));
    if !known_files.contains(&direct_file) {
        let directory_module =
            normalize_joined(&scoped_directory, &format!("{}/mod.rs", submodule.name));
        if known_files.contains(&directory_module) {
            return directory_module;
        }
    }

    direct_file
}

fn add_count(counts: &mut BTreeMap<&'static str, usize>, segment: &'static str, delta: usize) {
    if delta == 0 {
        return;
    }

    *counts.entry(segment).or_insert(0) += delta;
}

/// Measures all Rust source files under `<root>/crates/`.
pub(crate) fn measure(root: &Path) -> Result<WorkspaceReport, Error> {
    let crates_directory = root.join("crates");
    if !crates_directory.is_dir() {
        return Ok(WorkspaceReport::default());
    }

    let hints = read_cargo_metadata(root);
    let mut rust_files = Vec::new();
    collect_rust_files(root, &crates_directory, &mut rust_files)?;
    rust_files.sort();

    let known_files: BTreeSet<String> = rust_files.iter().cloned().collect();
    let mut sources: BTreeMap<String, (String, Edition)> = BTreeMap::new();
    for relative_path in &rust_files {
        let full_path = root.join(relative_path);
        let source = fs::read_to_string(&full_path).map_err(|source| Error::Read {
            path: full_path,
            source,
        })?;
        let edition = find_edition(&hints, relative_path);
        sources.insert(relative_path.clone(), (source, edition));
    }

    // First pass: discover external `#[cfg(test)] mod name;` declarations (including inside inline
    // modules, with `#[path = "..."]`, and transitively inside resolved test-only modules).
    let mut submodules_by_file: BTreeMap<String, Vec<Submodule>> = BTreeMap::new();
    let mut test_only_files: BTreeSet<String> = BTreeSet::new();
    for (relative_path, (source, edition)) in &sources {
        let is_test =
            is_test_by_name(relative_path) || hints.test_target_files.contains(relative_path);
        if is_test {
            test_only_files.insert(relative_path.clone());
        }

        let initial = file::measure(source, relative_path, *edition, is_test);
        submodules_by_file.insert(relative_path.clone(), initial.submodules);
    }

    let mut has_new_test_file = true;
    while has_new_test_file {
        has_new_test_file = false;
        for (relative_path, submodules) in &submodules_by_file {
            let is_parent_test = test_only_files.contains(relative_path);
            for submodule in submodules {
                if !is_parent_test && !submodule.is_test {
                    continue;
                }

                let target = resolve_submodule_path(relative_path, submodule, &known_files);
                if test_only_files.insert(target) {
                    has_new_test_file = true;
                }
            }
        }
    }

    let mut report = WorkspaceReport::default();
    for (relative_path, (source, edition)) in &sources {
        let is_test_only = test_only_files.contains(relative_path);
        let measured = file::measure(source, relative_path, *edition, is_test_only);

        let has_shipped = measured
            .measurements
            .iter()
            .any(|item| item.segment == "rust-crates");
        let has_tests = measured
            .measurements
            .iter()
            .any(|item| item.segment == "rust-tests");

        if !measured.test_line_ranges.is_empty() {
            report
                .tests
                .line_ranges
                .insert(relative_path.clone(), measured.test_line_ranges);
        }

        add_count(
            &mut report.line_counts,
            "rust-crates",
            measured.shipped.lines,
        );
        add_count(&mut report.line_counts, "rust-tests", measured.tests.lines);
        add_count(
            &mut report.comment_line_counts,
            "rust-crates",
            measured.shipped.comments,
        );
        add_count(
            &mut report.comment_line_counts,
            "rust-tests",
            measured.tests.comments,
        );

        if has_shipped || !is_test_only {
            add_count(&mut report.file_counts, "rust-crates", 1);
        }
        if has_tests || is_test_only {
            add_count(&mut report.file_counts, "rust-tests", 1);
        }

        report.measurements.extend(measured.measurements);
    }

    report.tests.only_files = test_only_files.into_iter().collect();
    Ok(report)
}

#[cfg(test)]
mod test {
    use std::collections::BTreeSet;

    use crate::file::Submodule;

    use super::resolve_submodule_path;

    #[test]
    fn resolves_direct_nested_directory_and_explicit_paths() {
        let known = BTreeSet::from(["crates/server/src/relay/nested/mod.rs".to_owned()]);

        let direct = Submodule {
            name: "helper".to_owned(),
            module_stack: vec!["outer".to_owned()],
            explicit_path: None,
            is_test: true,
        };
        assert_eq!(
            resolve_submodule_path("crates/server/src/relay.rs", &direct, &known),
            "crates/server/src/relay/outer/helper.rs"
        );

        let directory = Submodule {
            name: "nested".to_owned(),
            module_stack: Vec::new(),
            explicit_path: None,
            is_test: true,
        };
        assert_eq!(
            resolve_submodule_path("crates/server/src/relay.rs", &directory, &known),
            "crates/server/src/relay/nested/mod.rs"
        );

        let explicit = Submodule {
            name: "renamed".to_owned(),
            module_stack: Vec::new(),
            explicit_path: Some("../shared/custom.rs".to_owned()),
            is_test: true,
        };
        assert_eq!(
            resolve_submodule_path("crates/server/src/relay.rs", &explicit, &known),
            "crates/server/src/shared/custom.rs"
        );
    }
}
