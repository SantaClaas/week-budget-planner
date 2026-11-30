//! What an item's attributes say about it: whether it only exists in tests, and which file
//! `#[path = "…"]` loads a module from.

use std::borrow::Cow;

use ra_ap_syntax::{
    AstNode,
    ast::{self, HasAttrs},
};

/// Whether a path names a test attribute: `test`, `tokio::test` or `wasm_bindgen_test`.
fn is_test_path(path: &ast::Path) -> bool {
    path.segment()
        .and_then(|segment| segment.name_ref())
        .is_some_and(|name| {
            let name = name.text();
            name == "test" || name.ends_with("_test")
        })
}

/// Whether a `cfg` predicate only holds in test builds: `test`, or `all(…)` with `test` in it, or
/// `any(…)` of predicates that each only hold in test builds.
fn is_test_predicate(predicate: &ast::CfgPredicate) -> bool {
    match predicate {
        ast::CfgPredicate::CfgAtom(atom) => {
            atom.eq_token().is_none()
                && atom.ident_token().is_some_and(|name| name.text() == "test")
        }
        ast::CfgPredicate::CfgComposite(composite) => {
            let operands: Vec<ast::CfgPredicate> = composite.cfg_predicates().collect();
            match composite
                .keyword()
                .as_ref()
                .map(ra_ap_syntax::SyntaxToken::text)
            {
                Some("all") => operands.iter().any(is_test_predicate),
                Some("any") => !operands.is_empty() && operands.iter().all(is_test_predicate),
                _ => false,
            }
        }
    }
}

fn is_test_meta(meta: &ast::Meta) -> bool {
    match meta {
        ast::Meta::CfgMeta(cfg) => cfg
            .cfg_predicate()
            .is_some_and(|predicate| is_test_predicate(&predicate)),
        ast::Meta::PathMeta(attribute) => attribute.path().is_some_and(|path| is_test_path(&path)),
        ast::Meta::TokenTreeMeta(attribute) => {
            attribute.path().is_some_and(|path| is_test_path(&path))
        }
        ast::Meta::CfgAttrMeta(_) | ast::Meta::KeyValueMeta(_) | ast::Meta::UnsafeMeta(_) => false,
    }
}

/// Whether the item is only compiled for tests: `#[cfg(test)]`, or a test attribute such as
/// `#[test]`, `#[tokio::test(…)]` or `#[wasm_bindgen_test]`.
pub(crate) fn is_test_only(item: &impl HasAttrs) -> bool {
    item.attrs()
        .filter_map(|attribute| attribute.meta())
        .any(|meta| is_test_meta(&meta))
}

/// The file a `#[path = "…"]` attribute on the item names, if it has one.
pub(crate) fn read_path(item: &impl HasAttrs) -> Option<String> {
    item.attrs().find_map(|attribute| {
        let ast::Meta::KeyValueMeta(pair) = attribute.meta()? else {
            return None;
        };
        if pair.path()?.syntax().text() != "path" {
            return None;
        }

        let ast::Expr::Literal(literal) = pair.expr()? else {
            return None;
        };
        let ast::LiteralKind::String(string) = literal.kind() else {
            return None;
        };
        string.value().ok().map(Cow::into_owned)
    })
}

#[cfg(test)]
mod test {
    use ra_ap_syntax::{AstNode, Edition, SourceFile, ast};

    use super::{is_test_only, read_path};

    fn parse_first_item(text: &str) -> ast::Item {
        let parse = SourceFile::parse(text, Edition::Edition2024);
        parse
            .tree()
            .syntax()
            .descendants()
            .find_map(ast::Item::cast)
            .unwrap()
    }

    #[test]
    fn finds_items_only_compiled_for_tests() {
        for text in [
            "#[cfg(test)] mod test {}",
            "#[cfg(all(test, feature = \"x\"))] mod test {}",
            "#[cfg(any(test, all(test, unix)))] fn a() {}",
            "#[test] fn a() {}",
            "#[tokio::test] async fn a() {}",
            "#[tokio::test(flavor = \"multi_thread\")] async fn a() {}",
            "#[wasm_bindgen_test] fn a() {}",
        ] {
            assert!(is_test_only(&parse_first_item(text)), "{text}");
        }
    }

    #[test]
    fn leaves_items_compiled_outside_tests() {
        for text in [
            "#[cfg(not(test))] fn a() {}",
            "#[cfg(any(test, unix))] fn a() {}",
            "#[cfg(test = \"x\")] fn a() {}",
            "#[must_use] fn a() {}",
            "fn test() {}",
        ] {
            assert!(!is_test_only(&parse_first_item(text)), "{text}");
        }
    }

    #[test]
    fn reads_the_path_attribute() {
        let item = parse_first_item("#[cfg(test)]\n#[path = \"other/name.rs\"]\nmod name;");

        assert_eq!(read_path(&item).as_deref(), Some("other/name.rs"));
        assert_eq!(read_path(&parse_first_item("mod name;")), None);
    }
}
