"""Unit tests for the pure core of .github/review/review.py."""

from __future__ import annotations

import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import review  # noqa: E402


class ParseDiffValidLinesTest(unittest.TestCase):
    def test_tracks_context_and_added_lines_across_multiple_hunks(self) -> None:
        diff_text = "\n".join(
            [
                "diff --git a/src/example.ts b/src/example.ts",
                "index 1111111..2222222 100644",
                "--- a/src/example.ts",
                "+++ b/src/example.ts",
                "@@ -10,4 +10,5 @@ export function read() {",
                " const a = 1;",
                "-const b = 2;",
                "+const b = 3;",
                "+const c = 4;",
                " return a + b;",
                "@@ -30,3 +31,2 @@ export function write() {",
                " const x = 1;",
                "-const y = 2;",
                " return x;",
                "\\ No newline at end of file",
            ]
        )

        valid = review.parse_diff_valid_lines(diff_text)

        self.assertEqual(valid, {"src/example.ts": {10, 11, 12, 13, 31, 32}})

    def test_ignores_deleted_files_and_handles_quoted_paths(self) -> None:
        diff_text = "\n".join(
            [
                "diff --git a/old.ts b/old.ts",
                "deleted file mode 100644",
                "--- a/old.ts",
                "+++ /dev/null",
                "@@ -1,2 +0,0 @@",
                "-line one",
                "-line two",
                'diff --git "a/docs/my file.md" "b/docs/my file.md"',
                "new file mode 100644",
                "--- /dev/null",
                '+++ "b/docs/my file.md"',
                "@@ -0,0 +1,2 @@",
                "+# Title",
                "+Body",
            ]
        )

        valid = review.parse_diff_valid_lines(diff_text)

        self.assertEqual(valid, {"docs/my file.md": {1, 2}})


class BuildReviewPayloadTest(unittest.TestCase):
    def test_routes_valid_comments_inline_and_folds_out_of_hunk_comments_into_body(
        self,
    ) -> None:
        result = review.PullRequestReview(
            summary="Looks good overall, two small issues.",
            comments=(
                review.ReviewComment(
                    path="src/example.ts", line=12, body="Handle empty input."
                ),
                review.ReviewComment(
                    path="b/src/example.ts", line=12, body="Handle empty input."
                ),
                review.ReviewComment(
                    path="src/example.ts", line=99, body="Caller also needs updating."
                ),
                review.ReviewComment(
                    path="src/other.ts", line=4, body="Unchanged file note."
                ),
            ),
        )

        payload = review.build_review_payload(
            result,
            commit_sha="abcdef1234567890",
            valid_lines={"src/example.ts": {10, 11, 12}},
        )

        self.assertEqual(payload["commit_id"], "abcdef1234567890")
        self.assertEqual(payload["event"], "COMMENT")
        self.assertEqual(
            payload["comments"],
            [
                {
                    "path": "src/example.ts",
                    "line": 12,
                    "side": "RIGHT",
                    "body": "Handle empty input.",
                }
            ],
        )
        self.assertIn("### Additional notes", payload["body"])
        self.assertIn("`src/example.ts:99`: Caller also needs updating.", payload["body"])
        self.assertIn("`src/other.ts:4`: Unchanged file note.", payload["body"])

    def test_omits_comments_key_when_no_inline_comments(self) -> None:
        result = review.PullRequestReview(summary="Clean change.", comments=())

        payload = review.build_review_payload(
            result,
            commit_sha="abcdef1234567890",
            valid_lines={"src/example.ts": {1}},
        )

        self.assertNotIn("comments", payload)
        self.assertEqual(payload["body"], "Clean change.")


class HelpersTest(unittest.TestCase):
    def test_already_reviewed_commit_matches_commit_and_login_case_insensitively(
        self,
    ) -> None:
        reviews = [
            {"commit_id": "oldsha", "user": {"login": "github-actions[bot]"}},
            {"commit_id": "newsha", "user": {"login": "OtherUser"}},
            {"commit_id": "newsha", "user": {"login": "GitHub-Actions[bot]"}},
        ]

        self.assertTrue(
            review.already_reviewed_commit(reviews, "newsha", "github-actions[bot]")
        )
        self.assertFalse(
            review.already_reviewed_commit(reviews, "other", "github-actions[bot]")
        )

    def test_strip_frontmatter_removes_leading_yaml_only(self) -> None:
        markdown = "---\nname: pr-review\ndescription: Review.\n---\n\n# Heading\nBody"
        self.assertEqual(review.strip_frontmatter(markdown), "# Heading\nBody")

    def test_truncate_text_preserves_short_text_and_caps_long_text(self) -> None:
        self.assertEqual(review.truncate_text("short", 20), "short")
        truncated = review.truncate_text("a" * 500, 100)
        self.assertLessEqual(len(truncated), 100)
        self.assertIn("diff truncated", truncated)


if __name__ == "__main__":
    unittest.main()
