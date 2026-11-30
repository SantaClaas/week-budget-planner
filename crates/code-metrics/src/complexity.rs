//! Cyclomatic and cognitive complexity of a Rust function or closure body, counted from
//! rust-analyzer's syntax tree with the same rules as `scripts/metric/typescript.ts`.

use ra_ap_syntax::{
    AstNode, SyntaxNode,
    ast::{self, HasLoopBody},
};

use crate::closure;

/// Cyclomatic and cognitive complexity of one measured function body.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Complexity {
    pub(crate) cyclomatic: usize,
    pub(crate) cognitive: usize,
}

fn unwrap_parentheses(mut expression: ast::Expr) -> ast::Expr {
    while let ast::Expr::ParenExpr(parenthesized) = expression {
        let Some(inner) = parenthesized.expr() else {
            return ast::Expr::ParenExpr(parenthesized);
        };
        expression = inner;
    }

    expression
}

fn collect_logical_operators(expression: ast::Expr, operators: &mut Vec<ast::LogicOp>) {
    let unwrapped = unwrap_parentheses(expression);
    let ast::Expr::BinExpr(binary) = unwrapped else {
        return;
    };
    let Some(ast::BinaryOp::LogicOp(operator)) = binary.op_kind() else {
        return;
    };

    if let Some(left) = binary.lhs() {
        collect_logical_operators(left, operators);
    }
    operators.push(operator);
    if let Some(right) = binary.rhs() {
        collect_logical_operators(right, operators);
    }
}

/// Counts cognitive-complexity increments for a binary logical chain (`&&`, `||`). Each
/// uninterrupted run of the same operator counts +1; switching operators adds another +1.
fn count_logical_sequence(binary: &ast::BinExpr) -> usize {
    let mut operators = Vec::new();
    collect_logical_operators(ast::Expr::BinExpr(binary.clone()), &mut operators);

    let mut transitions = 0;
    let mut previous = None;
    for operator in operators {
        if previous != Some(operator) {
            transitions += 1;
            previous = Some(operator);
        }
    }

    transitions
}

struct Counter {
    cyclomatic: usize,
    cognitive: usize,
}

impl Counter {
    fn visit_if(&mut self, expression: &ast::IfExpr, nesting: usize, is_else_if: bool) {
        self.cyclomatic += 1;
        self.cognitive += if is_else_if { 1 } else { 1 + nesting };

        if let Some(condition) = expression.condition() {
            self.visit(condition.syntax(), nesting, false);
        }
        if let Some(then_branch) = expression.then_branch() {
            self.visit(then_branch.syntax(), nesting + 1, false);
        }

        match expression.else_branch() {
            Some(ast::ElseBranch::IfExpr(next)) => self.visit_if(&next, nesting, true),
            Some(ast::ElseBranch::Block(block)) => {
                self.cognitive += 1;
                self.visit(block.syntax(), nesting + 1, false);
            }
            None => {}
        }
    }

    fn visit_match(&mut self, expression: &ast::MatchExpr, nesting: usize) {
        self.cognitive += 1 + nesting;
        if let Some(scrutinee) = expression.expr() {
            self.visit(scrutinee.syntax(), nesting, false);
        }

        let Some(branch_list) = expression.match_arm_list() else {
            return;
        };
        let branches: Vec<ast::MatchArm> = branch_list.arms().collect();
        self.cyclomatic += branches.len().saturating_sub(1);

        for branch in branches {
            if let Some(guard) = branch.guard() {
                self.cyclomatic += 1;
                if let Some(condition) = guard.condition() {
                    self.visit(condition.syntax(), nesting + 1, false);
                }
            }
            if let Some(body) = branch.expr() {
                self.visit(body.syntax(), nesting + 1, false);
            }
        }
    }

    fn visit(&mut self, node: &SyntaxNode, nesting: usize, is_inside_logical: bool) {
        if ast::Fn::can_cast(node.kind()) {
            return;
        }

        if let Some(closure_expression) = ast::ClosureExpr::cast(node.clone()) {
            if closure::is_measured_alone(&closure_expression) {
                return;
            }
            if let Some(body) = closure_expression.body() {
                self.visit(body.syntax(), nesting + 1, false);
            }
            return;
        }

        if let Some(if_expression) = ast::IfExpr::cast(node.clone()) {
            self.visit_if(&if_expression, nesting, false);
            return;
        }

        if let Some(match_expression) = ast::MatchExpr::cast(node.clone()) {
            self.visit_match(&match_expression, nesting);
            return;
        }

        if let Some(for_expression) = ast::ForExpr::cast(node.clone()) {
            self.cyclomatic += 1;
            self.cognitive += 1 + nesting;
            if let Some(iterable) = for_expression.iterable() {
                self.visit(iterable.syntax(), nesting, false);
            }
            if let Some(body) = for_expression.loop_body() {
                self.visit(body.syntax(), nesting + 1, false);
            }
            return;
        }

        if let Some(while_expression) = ast::WhileExpr::cast(node.clone()) {
            self.cyclomatic += 1;
            self.cognitive += 1 + nesting;
            if let Some(condition) = while_expression.condition() {
                self.visit(condition.syntax(), nesting, false);
            }
            if let Some(body) = while_expression.loop_body() {
                self.visit(body.syntax(), nesting + 1, false);
            }
            return;
        }

        if let Some(loop_expression) = ast::LoopExpr::cast(node.clone()) {
            self.cyclomatic += 1;
            self.cognitive += 1 + nesting;
            if let Some(body) = loop_expression.loop_body() {
                self.visit(body.syntax(), nesting + 1, false);
            }
            return;
        }

        if let Some(let_else) = ast::LetElse::cast(node.clone()) {
            self.cyclomatic += 1;
            self.cognitive += 1;
            if let Some(block) = let_else.block_expr() {
                self.visit(block.syntax(), nesting + 1, false);
            }
            return;
        }

        if let Some(try_expression) = ast::TryExpr::cast(node.clone()) {
            self.cyclomatic += 1;
            if let Some(inner) = try_expression.expr() {
                self.visit(inner.syntax(), nesting, false);
            }
            return;
        }

        if let Some(binary) = ast::BinExpr::cast(node.clone())
            && matches!(binary.op_kind(), Some(ast::BinaryOp::LogicOp(_)))
        {
            self.cyclomatic += 1;
            if !is_inside_logical {
                self.cognitive += count_logical_sequence(&binary);
            }
            if let Some(left) = binary.lhs() {
                self.visit(left.syntax(), nesting, true);
            }
            if let Some(right) = binary.rhs() {
                self.visit(right.syntax(), nesting, true);
            }
            return;
        }

        if let Some(break_expression) = ast::BreakExpr::cast(node.clone()) {
            if break_expression.lifetime().is_some() {
                self.cognitive += 1;
            }
            if let Some(value) = break_expression.expr() {
                self.visit(value.syntax(), nesting, false);
            }
            return;
        }

        if let Some(continue_expression) = ast::ContinueExpr::cast(node.clone()) {
            if continue_expression.lifetime().is_some() {
                self.cognitive += 1;
            }
            return;
        }

        for child in node.children() {
            self.visit(&child, nesting, false);
        }
    }
}

/// Measures the cyclomatic and cognitive complexity of one function or closure body.
pub(crate) fn measure(body: &SyntaxNode) -> Complexity {
    let mut counter = Counter {
        cyclomatic: 1,
        cognitive: 0,
    };
    counter.visit(body, 0, false);
    Complexity {
        cyclomatic: counter.cyclomatic,
        cognitive: counter.cognitive,
    }
}

#[cfg(test)]
mod test {
    use ra_ap_syntax::{AstNode, Edition, SourceFile, ast};

    use super::{Complexity, measure};

    fn measure_first_function(source: &str) -> Complexity {
        let parse = SourceFile::parse(source, Edition::Edition2024);
        let function = parse
            .tree()
            .syntax()
            .descendants()
            .find_map(ast::Fn::cast)
            .unwrap();
        measure(function.body().unwrap().syntax())
    }

    #[test]
    fn counts_branches_nesting_and_try() {
        let result = measure_first_function(
            "fn classify(x: i32, y: i32) -> Result<i32, ()> {\n\
                 if x > 0 {\n\
                     if y > 0 && x < 10 || y == 0 {\n\
                         let value = Some(x).ok_or(())?;\n\
                         return Ok(value);\n\
                     }\n\
                 } else if x == 0 {\n\
                     return Ok(0);\n\
                 } else {\n\
                     return Err(());\n\
                 }\n\
                 Ok(1)\n\
             }\n",
        );

        assert_eq!(
            result,
            Complexity {
                cyclomatic: 7,
                cognitive: 7,
            }
        );
    }

    #[test]
    fn ignores_zero_argument_closures_as_logical_or() {
        let result = measure_first_function(
            "fn run(value: Option<i32>) -> i32 {\n\
                 let _task = move || 1;\n\
                 value.unwrap_or_else(|| 0)\n\
             }\n",
        );

        assert_eq!(
            result,
            Complexity {
                cyclomatic: 1,
                cognitive: 0,
            }
        );
    }

    #[test]
    fn counts_match_guards_and_branches() {
        let result = measure_first_function(
            "fn check(value: Option<i32>) -> i32 {\n\
                 match value {\n\
                     Some(x) if x > 0 => x,\n\
                     Some(x) => -x,\n\
                     None => 0,\n\
                 }\n\
             }\n",
        );

        assert_eq!(
            result,
            Complexity {
                cyclomatic: 4,
                cognitive: 1,
            }
        );
    }

    #[test]
    fn counts_let_else_and_labeled_breaks() {
        let result = measure_first_function(
            "fn find(items: &[Option<i32>]) -> i32 {\n\
                 'outer: for item in items {\n\
                     let Some(value) = item else { continue 'outer; };\n\
                     if *value > 0 { break 'outer; }\n\
                 }\n\
                 0\n\
             }\n",
        );

        assert_eq!(
            result,
            Complexity {
                cyclomatic: 4,
                cognitive: 6,
            }
        );
    }
}
