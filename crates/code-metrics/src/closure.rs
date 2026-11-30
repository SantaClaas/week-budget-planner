//! Which closures count as functions of their own, as the TypeScript side decides for arrow
//! functions (`isMeasuredFunction` in scripts/metric/typescript.ts).

use ra_ap_syntax::{AstNode, SyntaxKind, ast};

/// Whether a closure is measured as a function of its own: one bound with `let`, or one with a
/// block for its body. A one-expression closure passed along, as in `.map(|x| x + 1)`, adds its
/// branches to the function around it instead.
pub(crate) fn is_measured_alone(closure: &ast::ClosureExpr) -> bool {
    let is_bound = closure
        .syntax()
        .parent()
        .is_some_and(|parent| parent.kind() == SyntaxKind::LET_STMT);
    let has_block = matches!(closure.body(), Some(ast::Expr::BlockExpr(_)));
    is_bound || has_block
}
