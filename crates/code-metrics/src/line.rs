//! Which lines of a file hold code and which hold comments, read from the parser's tokens, so text
//! inside a string is never mistaken for a comment.

use ra_ap_syntax::{SyntaxKind, SyntaxNode, TextRange, TextSize};
use serde::Serialize;

/// An inclusive range of lines, counted from 1.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct LineRange {
    pub(crate) start: usize,
    pub(crate) end: usize,
}

impl LineRange {
    pub(crate) const fn contains(self, line: usize) -> bool {
        self.start <= line && line <= self.end
    }
}

/// For each line, whether it holds code and whether it holds a comment. A line with code and a
/// trailing comment holds both, and a line inside a block comment with nothing on it holds neither.
pub(crate) struct LineMask {
    /// The offset each line starts at.
    starts: Vec<usize>,
    code: Vec<bool>,
    comment: Vec<bool>,
}

/// Whether a syntax token is any kind of Rust comment (regular or inner/outer doc comment).
pub(crate) const fn is_comment_token(token: SyntaxKind) -> bool {
    matches!(
        token,
        SyntaxKind::COMMENT | SyntaxKind::INNER_DOC_COMMENT | SyntaxKind::OUTER_DOC_COMMENT
    )
}

impl LineMask {
    pub(crate) fn new(text: &str, root: &SyntaxNode) -> Self {
        let starts: Vec<usize> = std::iter::once(0)
            .chain(text.match_indices('\n').map(|(offset, _)| offset + 1))
            .collect();
        let mut mask = Self {
            code: vec![false; starts.len()],
            comment: vec![false; starts.len()],
            starts,
        };

        for token in root
            .descendants_with_tokens()
            .filter_map(ra_ap_syntax::NodeOrToken::into_token)
        {
            if token.kind() == SyntaxKind::WHITESPACE {
                continue;
            }

            let first = mask.line_of(token.text_range().start());
            let marks = if is_comment_token(token.kind()) {
                &mut mask.comment
            } else {
                &mut mask.code
            };
            for (offset, segment) in token.text().split('\n').enumerate() {
                if segment.trim().is_empty() {
                    continue;
                }

                if let Some(mark) = marks.get_mut(first - 1 + offset) {
                    *mark = true;
                }
            }
        }

        mask
    }

    /// How many lines the file has.
    pub(crate) const fn len(&self) -> usize {
        self.starts.len()
    }

    /// The line an offset is on, counted from 1.
    pub(crate) fn line_of(&self, offset: TextSize) -> usize {
        let offset = usize::from(offset);
        self.starts.partition_point(|start| *start <= offset)
    }

    /// The lines a node or token spans, from its first character to its last.
    pub(crate) fn range_of(&self, range: TextRange) -> LineRange {
        let last = if range.is_empty() {
            range.start()
        } else {
            range.end() - TextSize::from(1)
        };
        LineRange {
            start: self.line_of(range.start()),
            end: self.line_of(last),
        }
    }

    pub(crate) fn is_code(&self, line: usize) -> bool {
        self.code.get(line - 1).copied().unwrap_or(false)
    }

    pub(crate) fn is_comment(&self, line: usize) -> bool {
        self.comment.get(line - 1).copied().unwrap_or(false)
    }

    /// How many lines in the range hold code.
    pub(crate) fn count_code(&self, range: LineRange) -> usize {
        (range.start..=range.end)
            .filter(|line| self.is_code(*line))
            .count()
    }
}

#[cfg(test)]
mod test {
    use ra_ap_syntax::{AstNode, Edition, SourceFile};

    use super::{LineMask, LineRange};

    fn build(text: &str) -> LineMask {
        let parse = SourceFile::parse(text, Edition::Edition2024);
        LineMask::new(text, parse.tree().syntax())
    }

    #[test]
    fn tells_code_from_comments() {
        let mask =
            build("// one\nfn a() {} // two\n\n/*\n\n*/\nconst B: &str = \"// not a comment\";\n");

        let code: Vec<bool> = (1..=mask.len()).map(|line| mask.is_code(line)).collect();
        let comment: Vec<bool> = (1..=mask.len()).map(|line| mask.is_comment(line)).collect();
        assert_eq!(code, [false, true, false, false, false, false, true, false]);
        assert_eq!(
            comment,
            [true, true, false, true, false, true, false, false]
        );
    }

    #[test]
    fn counts_every_line_a_string_spans() {
        let mask = build("const A: &str = \"one\ntwo\n\nthree\";\n");

        assert_eq!(mask.count_code(LineRange { start: 1, end: 4 }), 3);
    }
}
