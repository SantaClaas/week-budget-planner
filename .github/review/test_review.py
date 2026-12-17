"""Unit tests for .github/review/review.py."""

from __future__ import annotations

import asyncio
import importlib.util
import io
import pathlib
import sys
import unittest
import urllib.error

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import review  # noqa: E402

HAS_ANTIGRAVITY_SDK = (
    importlib.util.find_spec("google") is not None
    and importlib.util.find_spec("google.antigravity") is not None
)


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

    def test_does_not_treat_added_plus_plus_or_removed_minus_minus_lines_as_headers(
        self,
    ) -> None:
        diff_text = "\n".join(
            [
                "diff --git a/src/counter.ts b/src/counter.ts",
                "--- a/src/counter.ts",
                "+++ b/src/counter.ts",
                "@@ -1,3 +1,3 @@",
                " let value = 0;",
                "--- value;",
                "+++ value;",
                " return value;",
            ]
        )

        valid = review.parse_diff_valid_lines(diff_text)

        self.assertEqual(valid, {"src/counter.ts": {1, 2, 3}})


class FilterDiffForPromptTest(unittest.TestCase):
    def test_omits_lock_and_generated_files_so_real_changes_remain(self) -> None:
        huge_lock = "\n".join(["+hash = 'abcdef'" for _ in range(500)])
        diff_text = "\n".join(
            [
                "diff --git a/.github/review/uv.lock b/.github/review/uv.lock",
                "--- /dev/null",
                "+++ b/.github/review/uv.lock",
                "@@ -0,0 +1,500 @@",
                huge_lock,
                "diff --git a/docs/metrics/history.jsonl b/docs/metrics/history.jsonl",
                "--- a/docs/metrics/history.jsonl",
                "+++ b/docs/metrics/history.jsonl",
                "@@ -1,1 +1,2 @@",
                "+{}",
                "diff --git a/.github/workflows/review.yml b/.github/workflows/review.yml",
                "--- /dev/null",
                "+++ b/.github/workflows/review.yml",
                "@@ -0,0 +1,2 @@",
                "+name: Review pull request",
            ]
        )

        filtered = review.filter_diff_for_prompt(diff_text, maximum_characters=1000)

        self.assertIn("Omitted generated/lock file diff: .github/review/uv.lock", filtered)
        self.assertIn("Omitted generated/lock file diff: docs/metrics/history.jsonl", filtered)
        self.assertIn("+name: Review pull request", filtered)

    def test_caps_one_oversized_file_so_later_files_still_appear(self) -> None:
        large_body = "\n".join([f"+line {index}" for index in range(300)])
        diff_text = "\n".join(
            [
                "diff --git a/src/big.ts b/src/big.ts",
                "--- /dev/null",
                "+++ b/src/big.ts",
                "@@ -0,0 +1,300 @@",
                large_body,
                "diff --git a/src/small.ts b/src/small.ts",
                "--- /dev/null",
                "+++ b/src/small.ts",
                "@@ -0,0 +1,1 @@",
                "+export const ok = true;",
            ]
        )

        filtered = review.filter_diff_for_prompt(diff_text, maximum_characters=600)

        self.assertLessEqual(len(filtered), 600)
        self.assertIn("diff for src/big.ts truncated", filtered)
        self.assertIn("+export const ok = true;", filtered)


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

    def test_caps_review_body_to_github_maximum(self) -> None:
        result = review.PullRequestReview(
            summary="Summary",
            comments=(
                review.ReviewComment(
                    path="src/other.ts", line=1, body="x" * 70_000
                ),
            ),
        )

        payload = review.build_review_payload(
            result, commit_sha="abcdef1234567890", valid_lines={}
        )

        self.assertLessEqual(len(payload["body"]), review.MAXIMUM_REVIEW_BODY_CHARACTERS)
        self.assertIn("truncated to fit GitHub's length limit", payload["body"])


class PostPullRequestReviewTest(unittest.TestCase):
    def test_retries_once_without_inline_comments_on_http_422(self) -> None:
        attempts: list[dict[str, object]] = []

        def fake_submit(payload: dict[str, object]) -> bytes:
            attempts.append(payload)
            if len(attempts) == 1:
                raise urllib.error.HTTPError(
                    url="https://api.github.com/repos/o/r/pulls/1/reviews",
                    code=422,
                    msg="Unprocessable Entity",
                    hdrs=None,  # type: ignore[arg-type]
                    fp=io.BytesIO(b'{"message":"Unprocessable Entity"}'),
                )
            return b"{}"

        result = review.PullRequestReview(
            summary="One finding.",
            comments=(
                review.ReviewComment(path="src/example.ts", line=5, body="Fix edge case."),
            ),
        )

        posted, used_fallback = review.post_pull_request_review(
            review=result,
            commit_sha="abcdef1234567890",
            valid_lines={"src/example.ts": {5}},
            submit_payload=fake_submit,
        )

        self.assertTrue(used_fallback)
        self.assertEqual(len(attempts), 2)
        self.assertIn("comments", attempts[0])
        self.assertNotIn("comments", posted)
        self.assertIn("`src/example.ts:5`: Fix edge case.", posted["body"])


class PaginationAndLoginTest(unittest.TestCase):
    def test_parse_next_link_extracts_next_url(self) -> None:
        header = (
            '<https://api.github.com/repos/o/r/pulls/1/reviews?page=2>; rel="next", '
            '<https://api.github.com/repos/o/r/pulls/1/reviews?page=4>; rel="last"'
        )
        self.assertEqual(
            review.parse_next_link(header),
            "https://api.github.com/repos/o/r/pulls/1/reviews?page=2",
        )
        self.assertIsNone(
            review.parse_next_link(
                '<https://api.github.com/repos/o/r/pulls/1/reviews?page=1>; rel="prev"'
            )
        )

    def test_format_existing_comments_picks_newest_active_comments(self) -> None:
        comments = [
            {
                "path": "a.ts",
                "line": None,
                "original_line": 1,
                "position": None,
                "body": "Outdated note",
            },
            *[
                {"path": "a.ts", "line": index, "position": index, "body": f"Note {index}"}
                for index in range(1, 51)
            ],
        ]

        formatted = review.format_existing_comments(comments)

        self.assertNotIn("Outdated note", formatted)
        self.assertNotIn("Note 10", formatted)
        self.assertIn("Note 11", formatted)
        self.assertIn("Note 50", formatted)

    def test_resolve_reviewer_login_handles_default_pat_and_app_tokens(self) -> None:
        self.assertEqual(
            review.resolve_reviewer_login(
                using_custom_token=True,
                configured_login="my-app[bot]",
                fetch_authenticated_user=lambda: {"login": "ignored"},
            ),
            "my-app[bot]",
        )
        self.assertEqual(
            review.resolve_reviewer_login(
                using_custom_token=False,
                configured_login="",
                fetch_authenticated_user=lambda: (_ for _ in ()).throw(
                    AssertionError("must not call GET /user for default token")
                ),
            ),
            "github-actions[bot]",
        )
        self.assertEqual(
            review.resolve_reviewer_login(
                using_custom_token=True,
                configured_login="",
                fetch_authenticated_user=lambda: {"login": "c1a45"},
            ),
            "c1a45",
        )

        def forbidden() -> dict[str, object]:
            raise urllib.error.HTTPError(
                url="https://api.github.com/user",
                code=403,
                msg="Forbidden",
                hdrs=None,  # type: ignore[arg-type]
                fp=io.BytesIO(b"{}"),
            )

        with self.assertRaisesRegex(RuntimeError, "REVIEW_LOGIN"):
            review.resolve_reviewer_login(
                using_custom_token=True,
                configured_login="",
                fetch_authenticated_user=forbidden,
            )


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


@unittest.skipUnless(HAS_ANTIGRAVITY_SDK, "google-antigravity SDK is not installed")
class PolicyEnforcementTest(unittest.TestCase):
    def test_allows_read_only_tools_and_finish_while_denying_writes_and_shell(
        self,
    ) -> None:
        from google.antigravity import types
        from google.antigravity.hooks import hooks
        from google.antigravity.hooks.policy import enforce

        hook = enforce(review.build_agent_policies("/tmp/workspace"))
        context = hooks.HookContext()

        async def decide(tool_name: str) -> object:
            return await hook.run(
                context,
                types.ToolCall(name=tool_name, args={}),
            )

        for allowed in review.READ_ONLY_TOOL_NAMES:
            result = asyncio.run(decide(allowed))
            self.assertTrue(result.allow, allowed)

        for denied in ("run_command", "edit_file", "create_file", "read_url_content"):
            result = asyncio.run(decide(denied))
            self.assertFalse(result.allow, denied)


if __name__ == "__main__":
    unittest.main()
