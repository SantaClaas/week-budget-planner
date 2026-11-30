//! Measures every function, submodule declaration, code line and comment line in one Rust source
//! file, splitting shipped code from `#[cfg(test)]` modules and `#[test]` functions.

use ra_ap_syntax::{
    AstNode, Edition, SourceFile, SyntaxKind, SyntaxNode, TextRange,
    ast::{self, HasName},
};
use serde::Serialize;

use crate::{
    attribute, closure, complexity,
    line::{LineMask, LineRange},
};

/// One measured Rust function or standalone closure.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct FunctionMeasurement {
    pub(crate) name: String,
    pub(crate) file: String,
    pub(crate) line: usize,
    pub(crate) segment: &'static str,
    pub(crate) lines: usize,
    pub(crate) cyclomatic: usize,
    pub(crate) cognitive: usize,
}

/// An external `mod name;` declaration discovered in a Rust source file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Submodule {
    pub(crate) name: String,
    pub(crate) module_stack: Vec<String>,
    pub(crate) explicit_path: Option<String>,
    pub(crate) is_test: bool,
}

/// Non-blank code and comment line counts for one slice of a file.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct LineTotals {
    pub(crate) lines: usize,
    pub(crate) comments: usize,
}

/// Measurements produced from one Rust source file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FileReport {
    pub(crate) measurements: Vec<FunctionMeasurement>,
    pub(crate) submodules: Vec<Submodule>,
    pub(crate) shipped: LineTotals,
    pub(crate) tests: LineTotals,
    pub(crate) test_line_ranges: Vec<LineRange>,
}

/// The range of a node excluding leading and trailing trivia (whitespace and comments).
fn trimmed_range(node: &SyntaxNode) -> Option<TextRange> {
    let mut tokens = node
        .descendants_with_tokens()
        .filter_map(ra_ap_syntax::NodeOrToken::into_token)
        .filter(|token| {
            token.kind() != SyntaxKind::WHITESPACE && !crate::line::is_comment_token(token.kind())
        });
    let first = tokens.next()?.text_range().start();
    let last = tokens
        .last()
        .map_or(first, |token| token.text_range().end());
    Some(TextRange::new(first, last))
}

/// The range of a function from its `fn` keyword (skipping attributes and doc comments) through
/// the end of its body.
fn function_code_range(function: &ast::Fn) -> Option<(usize, LineRange)> {
    let fn_token = function.fn_token()?;
    let end = function.body()?.syntax().text_range().end();
    Some((
        usize::from(fn_token.text_range().start()),
        LineRange {
            start: usize::from(fn_token.text_range().start()),
            end: usize::from(end),
        },
    ))
}

fn read_closure_name(closure_expression: &ast::ClosureExpr) -> String {
    let Some(parent) = closure_expression.syntax().parent() else {
        return "<anonymous>".to_owned();
    };
    let Some(let_statement) = ast::LetStmt::cast(parent) else {
        return "<anonymous>".to_owned();
    };
    let Some(ast::Pat::IdentPat(pattern)) = let_statement.pat() else {
        return "<anonymous>".to_owned();
    };
    pattern
        .name()
        .map_or_else(|| "<anonymous>".to_owned(), |name| name.text().to_string())
}

fn is_in_ranges(line: usize, ranges: &[LineRange]) -> bool {
    ranges.iter().any(|range| range.contains(line))
}

struct Walker<'a> {
    file_path: &'a str,
    mask: &'a LineMask,
    measurements: Vec<FunctionMeasurement>,
    submodules: Vec<Submodule>,
    test_line_ranges: Vec<LineRange>,
}

impl Walker<'_> {
    fn record_test_range(&mut self, node: &SyntaxNode) {
        if let Some(range) = trimmed_range(node) {
            self.test_line_ranges.push(self.mask.range_of(range));
        }
    }

    fn visit_module(
        &mut self,
        module: &ast::Module,
        is_in_test: bool,
        module_stack: &mut Vec<String>,
    ) {
        let is_module_test = is_in_test || attribute::is_test_only(module);
        if is_module_test && !is_in_test {
            self.record_test_range(module.syntax());
        }

        let Some(item_list) = module.item_list() else {
            if let Some(name) = module.name() {
                self.submodules.push(Submodule {
                    name: name.text().to_string(),
                    module_stack: module_stack.clone(),
                    explicit_path: attribute::read_path(module),
                    is_test: is_module_test,
                });
            }
            return;
        };

        if let Some(name) = module.name() {
            module_stack.push(name.text().to_string());
            for child in item_list.syntax().children() {
                self.visit(&child, is_module_test, module_stack);
            }
            module_stack.pop();
        }
    }

    fn visit_function(
        &mut self,
        function: &ast::Fn,
        is_in_test: bool,
        module_stack: &mut Vec<String>,
    ) {
        let is_function_test = is_in_test || attribute::is_test_only(function);
        if is_function_test && !is_in_test {
            self.record_test_range(function.syntax());
        }

        let Some(body) = function.body() else {
            return;
        };

        let (fn_offset, raw_range) =
            function_code_range(function).unwrap_or((0, LineRange { start: 0, end: 0 }));
        let line = self
            .mask
            .line_of(ra_ap_syntax::TextSize::try_from(fn_offset).unwrap_or_default());
        let code_range = LineRange {
            start: line,
            end: self.mask.line_of(
                ra_ap_syntax::TextSize::try_from(raw_range.end.saturating_sub(1))
                    .unwrap_or_default(),
            ),
        };
        let measured = complexity::measure(body.syntax());
        let name = function.name().map_or_else(
            || "<anonymous>".to_owned(),
            |value| value.text().to_string(),
        );
        self.measurements.push(FunctionMeasurement {
            name,
            file: self.file_path.to_owned(),
            line,
            segment: if is_function_test {
                "rust-tests"
            } else {
                "rust-crates"
            },
            lines: self.mask.count_code(code_range),
            cyclomatic: measured.cyclomatic,
            cognitive: measured.cognitive,
        });

        for child in body.syntax().children() {
            self.visit(&child, is_function_test, module_stack);
        }
    }

    fn visit_closure(
        &mut self,
        closure_expression: &ast::ClosureExpr,
        body: &ast::Expr,
        is_in_test: bool,
        module_stack: &mut Vec<String>,
    ) {
        let node = closure_expression.syntax();
        let range = trimmed_range(node).unwrap_or_else(|| node.text_range());
        let line_range = self.mask.range_of(range);
        let measured = complexity::measure(body.syntax());
        self.measurements.push(FunctionMeasurement {
            name: read_closure_name(closure_expression),
            file: self.file_path.to_owned(),
            line: line_range.start,
            segment: if is_in_test {
                "rust-tests"
            } else {
                "rust-crates"
            },
            lines: self.mask.count_code(line_range),
            cyclomatic: measured.cyclomatic,
            cognitive: measured.cognitive,
        });
        for child in body.syntax().children() {
            self.visit(&child, is_in_test, module_stack);
        }
    }

    fn visit(&mut self, node: &SyntaxNode, is_in_test: bool, module_stack: &mut Vec<String>) {
        if let Some(module) = ast::Module::cast(node.clone()) {
            self.visit_module(&module, is_in_test, module_stack);
            return;
        }

        if let Some(function) = ast::Fn::cast(node.clone()) {
            self.visit_function(&function, is_in_test, module_stack);
            return;
        }

        if let Some(closure_expression) = ast::ClosureExpr::cast(node.clone())
            && closure::is_measured_alone(&closure_expression)
            && let Some(body) = closure_expression.body()
        {
            self.visit_closure(&closure_expression, &body, is_in_test, module_stack);
            return;
        }

        let is_item_test = if let Some(item) = ast::Item::cast(node.clone()) {
            is_in_test || attribute::is_test_only(&item)
        } else {
            is_in_test
        };
        if is_item_test && !is_in_test {
            self.record_test_range(node);
        }

        for child in node.children() {
            self.visit(&child, is_item_test, module_stack);
        }
    }
}

/// Measures one Rust source file using rust-analyzer's parser.
pub(crate) fn measure(
    source: &str,
    file_path: &str,
    edition: Edition,
    is_file_test: bool,
) -> FileReport {
    let parse = SourceFile::parse(source, edition);
    let root = parse.tree().syntax().clone();
    let mask = LineMask::new(source, &root);

    let mut walker = Walker {
        file_path,
        mask: &mask,
        measurements: Vec::new(),
        submodules: Vec::new(),
        test_line_ranges: Vec::new(),
    };
    let mut module_stack = Vec::new();
    walker.visit(&root, is_file_test, &mut module_stack);

    let mut shipped = LineTotals::default();
    let mut tests = LineTotals::default();
    for line in 1..=mask.len() {
        let is_test_line = is_file_test || is_in_ranges(line, &walker.test_line_ranges);
        if mask.is_code(line) {
            if is_test_line {
                tests.lines += 1;
            } else {
                shipped.lines += 1;
            }
        }
        if mask.is_comment(line) {
            if is_test_line {
                tests.comments += 1;
            } else {
                shipped.comments += 1;
            }
        }
    }

    FileReport {
        measurements: walker.measurements,
        submodules: walker.submodules,
        shipped,
        tests,
        test_line_ranges: walker.test_line_ranges,
    }
}

#[cfg(test)]
mod test {
    use ra_ap_syntax::Edition;

    use super::measure;

    #[test]
    fn splits_shipped_and_cfg_test_code() {
        let source = "\
/// Doc comment on shipped fn.
pub fn greet(name: &str) -> String {
    if name.is_empty() {
        return \"hi\".to_owned();
    }
    name.to_owned()
}

#[cfg(test)]
mod test {
    // Test comment.
    #[test]
    fn greets() {
        assert_eq!(super::greet(\"\"), \"hi\");
    }
}
";
        let report = measure(
            source,
            "crates/server/src/greet.rs",
            Edition::Edition2024,
            false,
        );

        assert_eq!(report.measurements.len(), 2);
        assert_eq!(report.measurements[0].name, "greet");
        assert_eq!(report.measurements[0].segment, "rust-crates");
        assert_eq!(report.measurements[0].lines, 6);
        assert_eq!(report.measurements[1].name, "greets");
        assert_eq!(report.measurements[1].segment, "rust-tests");
        assert_eq!(report.shipped.lines, 6);
        assert_eq!(report.shipped.comments, 1);
        assert_eq!(report.tests.lines, 7);
        assert_eq!(report.tests.comments, 1);
    }

    #[test]
    fn parses_nested_generics_closing_with_double_angle_brackets() {
        let source = "\
pub fn export_keying_material<T: AsMut<[u8]>>(mut buffer: T) -> T {
    let _ = buffer.as_mut();
    buffer
}
";
        let report = measure(
            source,
            "crates/server/src/relay.rs",
            Edition::Edition2024,
            false,
        );

        assert_eq!(report.measurements.len(), 1);
        assert_eq!(report.measurements[0].name, "export_keying_material");
        assert_eq!(report.measurements[0].lines, 4);
    }

    #[test]
    fn records_submodules_with_inline_stack_and_explicit_path() {
        let source = "\
mod outer {
    #[cfg(test)]
    mod helper;

    #[cfg(test)]
    #[path = \"custom/other.rs\"]
    mod renamed;
}
";
        let report = measure(
            source,
            "crates/server/src/lib.rs",
            Edition::Edition2024,
            false,
        );

        assert_eq!(report.submodules.len(), 2);
        assert_eq!(report.submodules[0].name, "helper");
        assert_eq!(report.submodules[0].module_stack, ["outer"]);
        assert_eq!(report.submodules[0].explicit_path, None);
        assert!(report.submodules[0].is_test);
        assert_eq!(report.submodules[1].name, "renamed");
        assert_eq!(
            report.submodules[1].explicit_path.as_deref(),
            Some("custom/other.rs")
        );
    }
}
