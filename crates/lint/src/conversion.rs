//! A type's own function that only turns one value into the type, and can fail, is a conversion,
//! so it's a `TryFrom` (or a `FromStr` for text), as [Values with rules] in
//! `docs/guidelines/rust.md` asks. Clippy's `should_implement_trait` only knows the trait methods'
//! own names (`from_str`, `add`), so it misses one called `read` or `parse`.
//!
//! [Values with rules]: ../../../docs/guidelines/rust.md#values-with-rules

use ra_ap_syntax::{
    AstNode, Edition, SourceFile, SyntaxKind,
    ast::{self, HasName},
};

/// The comment that keeps a function out of the check, followed by why: for a `const fn` that a
/// constant calls, say, which a trait's method can't be yet.
const EXCEPTION: &str = "// Not a conversion:";

/// A function that should be a `TryFrom` or `FromStr`.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Finding {
    /// From 1, as editors count.
    pub(crate) line: usize,
    pub(crate) message: String,
}

/// Whether the function's leading comments include the exception with a reason after it.
fn is_excepted(function: &ast::Fn) -> bool {
    function
        .syntax()
        .children_with_tokens()
        .filter_map(ra_ap_syntax::NodeOrToken::into_token)
        .filter(|token| token.kind() == SyntaxKind::COMMENT)
        .any(|comment| {
            comment
                .text()
                .strip_prefix(EXCEPTION)
                .is_some_and(|reason| !reason.trim().is_empty())
        })
}

/// Whether a type, written without spaces, is the implementing type: `Self` or its own name.
fn is_own_type(written: &str, own: &str) -> bool {
    written == "Self" || written == own
}

/// Whether the return type, written without spaces, is the implementing type in an `Option` or a
/// `Result`: the ways a conversion that can fail returns.
fn is_fallible_own_type(written: &str, own: &str) -> bool {
    if let Some(inner) = written
        .strip_prefix("Option<")
        .and_then(|rest| rest.strip_suffix('>'))
    {
        return is_own_type(inner, own);
    }

    let Some(arguments) = written
        .strip_prefix("Result<")
        .and_then(|rest| rest.strip_suffix('>'))
    else {
        return false;
    };
    let first = arguments
        .split_once(',')
        .map_or(arguments, |(first, _)| first);
    is_own_type(first, own)
}

/// The text of a node without its whitespace, so `Result<Self, Error>` and `Result<Self,Error>` read
/// the same.
fn write_compact(node: &impl AstNode) -> String {
    node.syntax()
        .to_string()
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect()
}

/// What the check says about one function of a type's own `impl`, if anything.
fn check_function(function: &ast::Fn, own: &str) -> Option<String> {
    let parameters = function.param_list()?;
    if parameters.self_param().is_some() || parameters.params().count() != 1 {
        return None;
    }

    let returned = write_compact(&function.ret_type()?.ty()?);
    if !is_fallible_own_type(&returned, own) || is_excepted(function) {
        return None;
    }

    let name = function.name()?;
    let parameter = parameters.params().next()?.ty()?;
    let source = write_compact(&parameter);
    let suggestion = if source == "&str" {
        "implement `FromStr`".to_owned()
    } else {
        format!("implement `TryFrom<{source}>`")
    };
    Some(format!(
        "`{own}::{name}` turns one value into `{own}` and can fail: {suggestion} instead, or say why \
         not in a `{EXCEPTION}` comment above it"
    ))
}

/// The line, from 1, that an offset in the text is on.
fn find_line(text: &str, offset: usize) -> usize {
    text.get(..offset)
        .map_or(0, |before| before.matches('\n').count())
        .saturating_add(1)
}

/// Every function of a type's own `impl` (not a trait's) that should be a `TryFrom` or `FromStr`.
pub(crate) fn check(text: &str) -> Vec<Finding> {
    let file = SourceFile::parse(text, Edition::Edition2024).tree();
    let mut findings = Vec::new();
    for implementation in file.syntax().descendants().filter_map(ast::Impl::cast) {
        if implementation.trait_().is_some() {
            continue;
        }

        let Some(own) = implementation.self_ty() else {
            continue;
        };
        let own = write_compact(&own);
        let Some(items) = implementation.assoc_item_list() else {
            continue;
        };
        for function in items.assoc_items().filter_map(|item| match item {
            ast::AssocItem::Fn(function) => Some(function),
            ast::AssocItem::Const(_)
            | ast::AssocItem::MacroCall(_)
            | ast::AssocItem::TypeAlias(_) => None,
        }) {
            let Some(message) = check_function(&function, &own) else {
                continue;
            };
            let Some(keyword) = function.fn_token() else {
                continue;
            };
            findings.push(Finding {
                line: find_line(text, usize::from(keyword.text_range().start())),
                message,
            });
        }
    }

    findings
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check_lines(text: &str) -> Vec<usize> {
        check(text)
            .into_iter()
            .map(|finding| finding.line)
            .collect()
    }

    #[test]
    fn finds_a_fallible_function_of_one_value() {
        let text = "impl Algorithm {\n    pub(crate) const fn read(number: i64) -> Option<Self> {\n        None\n    }\n}\n";
        let findings = check(text);
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].line, 2);
        assert!(findings[0].message.contains("`TryFrom<i64>`"));
    }

    #[test]
    fn suggests_from_str_for_text() {
        let text = "impl Base {\n    fn parse(text: &str) -> Result<Self, Error> { todo!() }\n}\n";
        let findings = check(text);
        assert_eq!(findings.len(), 1);
        assert!(findings[0].message.contains("`FromStr`"));
    }

    #[test]
    fn finds_the_type_by_its_own_name() {
        let text = "impl Base {\n    fn read(number: u8) -> Result<Base, Error> { todo!() }\n}\n";
        assert_eq!(check_lines(text), [2]);
    }

    #[test]
    fn leaves_other_functions_alone() {
        let text = "\
impl Public {
    fn read(algorithm: Algorithm, key: &[u8]) -> Result<Self, Unreadable> { todo!() }
    fn new(key: [u8; 32]) -> Self { todo!() }
    fn strip(&self, path: &str) -> Option<&str> { todo!() }
    fn first(list: &[u8]) -> Option<u8> { todo!() }
    fn read_all(text: &str) -> Result<Vec<Self>, Error> { todo!() }
}
fn take(key: &[u8]) -> Option<Public> { todo!() }
impl TryFrom<u8> for Day {
    type Error = Error;
    fn try_from(day: u8) -> Result<Self, Self::Error> { todo!() }
}
";
        assert_eq!(check_lines(text), Vec::<usize>::new());
    }

    #[test]
    fn takes_an_exception_with_a_reason() {
        let text = "\
impl Algorithm {
    /// The algorithm for its number.
    // Not a conversion: `ALGORITHMS` is a constant that calls it.
    const fn read(number: i64) -> Option<Self> { None }
}
";
        assert_eq!(check_lines(text), Vec::<usize>::new());
    }

    #[test]
    fn refuses_an_exception_without_a_reason() {
        let text = "impl Algorithm {\n    // Not a conversion:\n    const fn read(number: i64) -> Option<Self> { None }\n}\n";
        assert_eq!(check_lines(text), [3]);
    }
}
