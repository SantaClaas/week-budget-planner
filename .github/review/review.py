"""Automated pull request reviewer powered by the Google Antigravity Python SDK.

The pure core (diff parsing, diff filtering, pagination link parsing, prompt assembly,
deduplication, and GitHub review payload construction) uses only the Python standard
library so unit tests run without installing the SDK. The Antigravity SDK and GitHub
API calls live at the edges.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import os
import pathlib
import re
import subprocess
import sys
import urllib.error
import urllib.request
from typing import Any, Callable

DEFAULT_MODEL = "gemini-4-hydrogen"
DEFAULT_THINKING_LEVEL = "high"
DEFAULT_REVIEWER_LOGIN = "github-actions[bot]"
MAXIMUM_DIFF_CHARACTERS = 120_000
MAXIMUM_REVIEW_BODY_CHARACTERS = 65_536
MAXIMUM_EXISTING_COMMENTS = 40
MAXIMUM_PAGES = 50
MAXIMUM_MODEL_CALLS = 40
MAXIMUM_TOOL_CALLS = 80
HTTP_TIMEOUT_SECONDS = 30
GITHUB_API_VERSION = "2022-11-28"

READ_ONLY_TOOL_NAMES: tuple[str, ...] = (
    "view_file",
    "list_directory",
    "search_directory",
    "find_file",
    "finish",
)

OMITTED_DIFF_BASENAMES: frozenset[str] = frozenset(
    {
        "Cargo.lock",
        "package-lock.json",
        "pnpm-lock.yaml",
        "uv.lock",
        "yarn.lock",
    }
)
OMITTED_DIFF_PATHS: frozenset[str] = frozenset(
    {
        "docs/METRICS.md",
        "docs/design/m3-shapes.css",
        "src/icons/iconset.svg",
    }
)
OMITTED_DIFF_PREFIXES: tuple[str, ...] = ("docs/metrics/",)

HUNK_HEADER = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")
DIFF_GIT_HEADER = re.compile(
    r'^diff --git (?:"a/(.+?)"|a/(\S+)) (?:"b/(.+?)"|b/(\S+))$'
)
FRONTMATTER_BLOCK = re.compile(r"\A---\r?\n.*?\r?\n---\r?\n?", re.DOTALL)
NEXT_LINK_PATTERN = re.compile(r'<([^>]+)>;\s*rel="next"')


@dataclasses.dataclass(frozen=True)
class PullRequestMetadata:
    """Fields from a GitHub pull request needed to review it."""

    number: int
    title: str
    body: str
    draft: bool
    author_login: str
    base_sha: str
    head_sha: str
    head_repository_full_name: str


@dataclasses.dataclass(frozen=True)
class ReviewComment:
    """One inline review finding anchored to a right-side diff line."""

    path: str
    line: int
    body: str


@dataclasses.dataclass(frozen=True)
class PullRequestReview:
    """The review returned by the agent before GitHub payload formatting."""

    summary: str
    comments: tuple[ReviewComment, ...]


def strip_frontmatter(markdown: str) -> str:
    """Removes leading YAML frontmatter from a SKILL.md document."""
    return FRONTMATTER_BLOCK.sub("", markdown, count=1).strip()


def truncate_text(text: str, maximum_characters: int, notice: str) -> str:
    """Truncates text to at most maximum_characters, appending notice when shortened."""
    if len(text) <= maximum_characters:
        return text

    if maximum_characters <= len(notice):
        return notice[:maximum_characters]

    kept = maximum_characters - len(notice)
    return text[:kept] + notice


def cap_review_body(body: str, maximum_characters: int = MAXIMUM_REVIEW_BODY_CHARACTERS) -> str:
    """Caps a GitHub review body to stay within GitHub's 65,536-character limit."""
    notice = "\n\n... [review body truncated to fit GitHub's length limit]"
    return truncate_text(body, maximum_characters, notice)


def normalize_diff_path(raw_path: str) -> str:
    """Unquotes a git diff path and strips the leading b/ prefix."""
    path = raw_path.strip()
    if path.startswith('"') and path.endswith('"') and len(path) >= 2:
        path = path[1:-1].replace('\\"', '"').replace("\\\\", "\\")
    if path.startswith("b/"):
        return path[2:]
    return path


def parse_diff_git_path(header_line: str) -> str:
    """Extracts the right-side repository path from a `diff --git` header line."""
    match = DIFF_GIT_HEADER.match(header_line.strip())
    if match is None:
        return ""
    raw_path = match.group(3) or match.group(4) or ""
    return raw_path.replace('\\"', '"').replace("\\\\", "\\")


def is_omitted_diff_path(path: str) -> bool:
    """Returns True for lock files and generated artifacts omitted from the prompt diff."""
    if not path:
        return False
    basename = path.rsplit("/", 1)[-1]
    if basename in OMITTED_DIFF_BASENAMES:
        return True
    if path in OMITTED_DIFF_PATHS:
        return True
    return path.startswith(OMITTED_DIFF_PREFIXES)


def split_diff_sections(diff_text: str) -> list[tuple[str, str]]:
    """Splits a unified diff into (path, section_text) pairs on `diff --git` headers."""
    sections: list[tuple[str, list[str]]] = []
    for line in diff_text.splitlines():
        if line.startswith("diff --git "):
            sections.append((parse_diff_git_path(line), [line]))
            continue
        if sections:
            sections[-1][1].append(line)

    return [(path, "\n".join(lines)) for path, lines in sections]


def filter_diff_for_prompt(
    diff_text: str,
    maximum_characters: int = MAXIMUM_DIFF_CHARACTERS,
) -> str:
    """Drops lock and generated file hunks and applies a fair per-file cap for the prompt."""
    sections = split_diff_sections(diff_text)
    if not sections:
        notice = "\n\n... [diff truncated; inspect full files with view_file] ...\n"
        return truncate_text(diff_text, maximum_characters, notice)

    filtered: list[tuple[str, str, bool]] = []
    for path, section_text in sections:
        if is_omitted_diff_path(path):
            placeholder = (
                f"# Omitted generated/lock file diff: {path} "
                "(inspect with view_file if needed)"
            )
            filtered.append((path, placeholder, True))
            continue
        filtered.append((path, section_text, False))

    combined = "\n".join(text for _, text, _ in filtered)
    if len(combined) <= maximum_characters:
        return combined

    omitted_length = sum(len(text) + 1 for _, text, is_omitted in filtered if is_omitted)
    remaining_budget = max(0, maximum_characters - omitted_length)
    kept_indices = [
        index for index, (_, _, is_omitted) in enumerate(filtered) if not is_omitted
    ]
    if kept_indices:
        # Allocate smaller files in full first, then divide the leftover budget across large files
        # so one oversized file cannot crowd out the remaining files in the pull request.
        ordered = sorted(kept_indices, key=lambda index: len(filtered[index][1]))
        per_file_cap: dict[int, int] = {}
        budget_left = remaining_budget
        for offset, index in enumerate(ordered):
            files_left = len(ordered) - offset
            fair_share = max(1, budget_left // files_left)
            section_length = len(filtered[index][1]) + 1
            if section_length <= fair_share:
                per_file_cap[index] = len(filtered[index][1])
                budget_left = max(0, budget_left - section_length)
                continue
            per_file_cap[index] = max(0, fair_share - 1)
            budget_left = max(0, budget_left - fair_share)

        capped_parts: list[str] = []
        for index, (path, text, is_omitted) in enumerate(filtered):
            if is_omitted:
                capped_parts.append(text)
                continue
            file_notice = f"\n... [diff for {path} truncated; inspect with view_file] ..."
            capped_parts.append(truncate_text(text, per_file_cap[index], file_notice))
        combined = "\n".join(capped_parts)

    final_notice = "\n\n... [diff truncated; inspect full files with view_file] ...\n"
    return truncate_text(combined, maximum_characters, final_notice)


def parse_diff_valid_lines(diff_text: str) -> dict[str, set[int]]:
    """Returns the valid 1-based right-side diff lines for every file in a unified diff."""
    valid_lines: dict[str, set[int]] = {}
    current_path: str | None = None
    right_line: int | None = None
    in_header = False

    for raw_line in diff_text.splitlines():
        if raw_line.startswith("diff --git "):
            current_path = None
            right_line = None
            in_header = True
            continue

        if in_header and raw_line.startswith("+++ "):
            target_path = raw_line[4:].strip()
            if target_path == "/dev/null":
                current_path = None
                right_line = None
                continue
            current_path = normalize_diff_path(target_path)
            valid_lines.setdefault(current_path, set())
            right_line = None
            continue

        if in_header and raw_line.startswith("--- "):
            continue

        if raw_line.startswith("@@ "):
            match = HUNK_HEADER.match(raw_line)
            if match is None or current_path is None:
                right_line = None
                continue
            in_header = False
            right_line = int(match.group(1))
            continue

        if in_header or current_path is None or right_line is None:
            continue

        if raw_line.startswith("+") or raw_line.startswith(" "):
            valid_lines[current_path].add(right_line)
            right_line += 1
            continue

        if raw_line.startswith("-") or raw_line.startswith("\\"):
            continue

    return valid_lines


def parse_next_link(link_header: str | None) -> str | None:
    """Returns the `rel="next"` URL from a GitHub API Link header, or None."""
    if not link_header:
        return None
    match = NEXT_LINK_PATTERN.search(link_header)
    if match is None:
        return None
    return match.group(1)


def already_reviewed_commit(
    reviews: list[dict[str, Any]],
    commit_sha: str,
    reviewer_login: str,
) -> bool:
    """Returns True when reviewer_login already posted a review for commit_sha."""
    target_login = reviewer_login.lower()
    for review in reviews:
        if review.get("commit_id") != commit_sha:
            continue
        user = review.get("user")
        if not isinstance(user, dict):
            continue
        login = user.get("login")
        if isinstance(login, str) and login.lower() == target_login:
            return True
    return False


def is_active_review_comment(comment: dict[str, Any]) -> bool:
    """Returns True for comments still anchored to the current diff or file."""
    if comment.get("subject_type") == "file":
        return True
    if "position" in comment and comment["position"] is None:
        return False
    return True


def format_existing_comments(existing_comments: list[dict[str, Any]]) -> str:
    """Formats the newest active review comments so the reviewer avoids duplicates."""
    active_comments = [
        comment for comment in existing_comments if is_active_review_comment(comment)
    ]
    recent_comments = active_comments[-MAXIMUM_EXISTING_COMMENTS:]

    lines: list[str] = []
    for comment in recent_comments:
        path = comment.get("path")
        line = comment.get("line") or comment.get("original_line")
        body = comment.get("body")
        if not isinstance(path, str) or not isinstance(body, str):
            continue
        cleaned_body = " ".join(body.split())
        if len(cleaned_body) > 240:
            cleaned_body = cleaned_body[:237] + "..."
        location = f"{path}:{line}" if isinstance(line, int) else path
        lines.append(f"- `{location}`: {cleaned_body}")

    if not lines:
        return "None."

    return "\n".join(lines)


def format_review_prompt(
    metadata: PullRequestMetadata,
    diff_text: str,
    existing_comments: list[dict[str, Any]],
    valid_lines: dict[str, set[int]],
) -> str:
    """Builds the user prompt sent to the read-only review agent."""
    changed_files = sorted(valid_lines.keys())
    changed_files_block = (
        "\n".join(f"- `{path}`" for path in changed_files)
        if changed_files
        else "None."
    )
    description = metadata.body.strip() or "(No description provided.)"
    bounded_diff = filter_diff_for_prompt(diff_text, MAXIMUM_DIFF_CHARACTERS)
    prior_comments = format_existing_comments(existing_comments)

    return "\n".join(
        [
            f"Review pull request #{metadata.number}: {metadata.title}",
            f"Head commit: {metadata.head_sha}",
            "",
            "## Pull request description",
            description,
            "",
            "## Changed files",
            changed_files_block,
            "",
            "## Existing review comments (do not repeat unresolved duplicates)",
            prior_comments,
            "",
            "## Unified diff",
            "```diff",
            bounded_diff,
            "```",
            "",
            "Inspect the relevant repository docs and full surrounding source files using "
            "view_file before finalizing your review. Anchor every inline comment to a "
            "repository-relative path and a 1-based right-side line number from the diff.",
        ]
    )


def deduplicate_comments(
    comments: tuple[ReviewComment, ...],
) -> list[tuple[str, int, str]]:
    """Normalizes, strips, and deduplicates review comments in order."""
    unique: list[tuple[str, int, str]] = []
    seen: set[tuple[str, int, str]] = set()
    for comment in comments:
        path = normalize_diff_path(comment.path)
        body = comment.body.strip()
        if not path or not body:
            continue
        key = (path, comment.line, body)
        if key in seen:
            continue
        seen.add(key)
        unique.append(key)
    return unique


def build_review_payload(
    review: PullRequestReview,
    commit_sha: str,
    valid_lines: dict[str, set[int]],
) -> dict[str, Any]:
    """Constructs the GitHub pull request review request body.

    Comments whose (path, line) appear in the unified diff are sent as inline comments.
    Any comment outside the diff hunks is folded into the review body, which is capped
    at GitHub's 65,536-character limit.
    """
    inline_comments: list[dict[str, Any]] = []
    fallback_notes: list[str] = []

    for path, line, body in deduplicate_comments(review.comments):
        file_lines = valid_lines.get(path)
        if file_lines is not None and line in file_lines:
            inline_comments.append(
                {
                    "path": path,
                    "line": line,
                    "side": "RIGHT",
                    "body": body,
                }
            )
            continue

        fallback_notes.append(f"- `{path}:{line}`: {body}")

    summary = review.summary.strip() or f"Reviewed `{commit_sha[:7]}`."
    if fallback_notes:
        summary = "\n\n".join(
            [summary, "### Additional notes", "\n".join(fallback_notes)]
        )

    payload: dict[str, Any] = {
        "commit_id": commit_sha,
        "event": "COMMENT",
        "body": cap_review_body(summary),
    }
    if inline_comments:
        payload["comments"] = inline_comments
    return payload


def build_fallback_review_payload(
    review: PullRequestReview,
    commit_sha: str,
) -> dict[str, Any]:
    """Constructs a body-only review payload used if GitHub rejects inline comments with 422."""
    notes = [
        f"- `{path}:{line}`: {body}"
        for path, line, body in deduplicate_comments(review.comments)
    ]
    summary = review.summary.strip() or f"Reviewed `{commit_sha[:7]}`."
    if notes:
        summary = "\n\n".join([summary, "### Findings", "\n".join(notes)])

    return {
        "commit_id": commit_sha,
        "event": "COMMENT",
        "body": cap_review_body(summary),
    }


def parse_pull_request_metadata(raw: dict[str, Any]) -> PullRequestMetadata:
    """Extracts typed PullRequestMetadata from a GitHub REST pull request object."""
    base = raw["base"]
    head = raw["head"]
    head_repository = head.get("repo") or {}
    user = raw.get("user") or {}
    return PullRequestMetadata(
        number=int(raw["number"]),
        title=str(raw.get("title") or ""),
        body=str(raw.get("body") or ""),
        draft=bool(raw.get("draft", False)),
        author_login=str(user.get("login") or ""),
        base_sha=str(base["sha"]),
        head_sha=str(head["sha"]),
        head_repository_full_name=str(head_repository.get("full_name") or ""),
    )


def request_github_with_headers(
    url: str,
    token: str,
    method: str,
    accept: str = "application/vnd.github+json",
    body: dict[str, Any] | None = None,
) -> tuple[bytes, dict[str, str]]:
    """Sends one authenticated HTTP request to GitHub and returns body bytes plus headers."""
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {
        "Accept": accept,
        "Authorization": f"Bearer {token}",
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
        "User-Agent": "week-budget-planner-review",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"

    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
        response_headers = {key.lower(): value for key, value in response.headers.items()}
        return response.read(), response_headers


def request_github(
    api_url: str,
    token: str,
    method: str,
    path: str,
    accept: str = "application/vnd.github+json",
    body: dict[str, Any] | None = None,
) -> bytes:
    """Sends one authenticated HTTP request to a GitHub REST API path."""
    url = f"{api_url.rstrip('/')}/{path.lstrip('/')}"
    payload, _ = request_github_with_headers(url, token, method, accept=accept, body=body)
    return payload


def fetch_github_json(api_url: str, token: str, path: str) -> Any:
    """Fetches and decodes JSON from a single GitHub REST API endpoint."""
    return json.loads(request_github(api_url, token, "GET", path).decode("utf-8"))


def fetch_github_paginated(api_url: str, token: str, path: str) -> list[dict[str, Any]]:
    """Fetches all pages of a GitHub REST list endpoint following Link rel=next headers."""
    next_url: str | None = f"{api_url.rstrip('/')}/{path.lstrip('/')}"
    collected: list[dict[str, Any]] = []

    for _ in range(MAXIMUM_PAGES):
        if next_url is None:
            break
        raw_body, headers = request_github_with_headers(next_url, token, "GET")
        page = json.loads(raw_body.decode("utf-8"))
        if isinstance(page, list):
            collected.extend(page)
        next_url = parse_next_link(headers.get("link"))

    return collected


def fetch_pull_request_diff(
    api_url: str,
    token: str,
    repository: str,
    pull_request_number: int,
    base_sha: str,
    head_sha: str,
    workspace: str,
) -> str:
    """Fetches the unified diff from GitHub, falling back to local git diff on HTTP 406."""
    try:
        raw_diff = request_github(
            api_url,
            token,
            "GET",
            f"repos/{repository}/pulls/{pull_request_number}",
            accept="application/vnd.github.v3.diff",
        )
    except urllib.error.HTTPError as error:
        if error.code != 406:
            raise
        completed = subprocess.run(
            ["git", "diff", "--unified=3", f"{base_sha}...{head_sha}"],
            cwd=workspace,
            check=True,
            capture_output=True,
            text=True,
        )
        return completed.stdout

    return raw_diff.decode("utf-8", errors="replace")


def resolve_reviewer_login(
    using_custom_token: bool,
    configured_login: str,
    fetch_authenticated_user: Callable[[], dict[str, Any]],
) -> str:
    """Resolves the GitHub login used to check for prior reviews on the head commit.

    For the default GITHUB_TOKEN, the actor is always github-actions[bot]. For a custom
    REVIEW_GITHUB_TOKEN, GET /user resolves personal tokens; GitHub App installation tokens
    fail GET /user and must set REVIEW_LOGIN so duplicate reviews are detected reliably.
    """
    cleaned = configured_login.strip()
    if cleaned:
        return cleaned

    if not using_custom_token:
        return DEFAULT_REVIEWER_LOGIN

    try:
        user = fetch_authenticated_user()
    except urllib.error.HTTPError as error:
        raise RuntimeError(
            "REVIEW_GITHUB_TOKEN could not be resolved via GET /user (for example, a GitHub "
            "App installation token). Set the REVIEW_LOGIN repository variable to the bot "
            "login so already-reviewed commits can be detected."
        ) from error

    login = user.get("login") if isinstance(user, dict) else None
    if isinstance(login, str) and login:
        return login

    raise RuntimeError(
        "GET /user returned no login for REVIEW_GITHUB_TOKEN; set the REVIEW_LOGIN "
        "repository variable."
    )


def post_pull_request_review(
    review: PullRequestReview,
    commit_sha: str,
    valid_lines: dict[str, set[int]],
    submit_payload: Callable[[dict[str, Any]], bytes],
) -> tuple[dict[str, Any], bool]:
    """Posts the review, retrying once without inline comments if GitHub rejects with HTTP 422."""
    payload = build_review_payload(review, commit_sha, valid_lines)
    try:
        submit_payload(payload)
        return payload, False
    except urllib.error.HTTPError as error:
        if error.code != 422 or "comments" not in payload:
            raise
        detail = error.read().decode("utf-8", errors="replace") if error.fp else str(error)
        print(
            f"GitHub rejected inline review comments with HTTP 422 ({detail}); "
            "retrying once with all findings folded into the review body.",
            file=sys.stderr,
        )

    fallback = build_fallback_review_payload(review, commit_sha)
    submit_payload(fallback)
    return fallback, True


def load_skill_instructions(skill_path: pathlib.Path) -> str:
    """Loads the pull request review skill text without its YAML frontmatter."""
    return strip_frontmatter(skill_path.read_text(encoding="utf-8"))


def write_step_summary(markdown: str) -> None:
    """Appends markdown to GITHUB_STEP_SUMMARY when running in GitHub Actions."""
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
    if not summary_path:
        return

    with pathlib.Path(summary_path).open("a", encoding="utf-8") as handle:
        handle.write(markdown + "\n")


def build_agent_policies(workspace: str) -> list[Any]:
    """Builds the read-only, workspace-confined tool policies for the Antigravity SDK."""
    from google.antigravity import policy

    # List specific allows before the wildcard deny_all for clarity; the SDK also sorts by
    # specificity so specific allows outrank wildcard denies.
    return [
        policy.workspace_only([workspace]),
        *[policy.allow(tool_name) for tool_name in READ_ONLY_TOOL_NAMES],
        policy.deny_all(),
    ]


async def run_agent_review(
    workspace: str,
    system_instructions: str,
    prompt: str,
    api_key: str,
    model_name: str,
    thinking_level_name: str,
) -> PullRequestReview:
    """Runs the read-only Antigravity SDK agent and returns its structured review."""
    import pydantic
    from google.antigravity import (
        Agent,
        AgentBehavior,
        BuiltinTools,
        CapabilitiesConfig,
        GeminiAPIEndpoint,
        GeminiModelOptions,
        LocalAgentConfig,
        ModelTarget,
        ModelType,
        ThinkingLevel,
    )
    from google.antigravity.types import BudgetConfig

    class ReviewCommentSchema(pydantic.BaseModel):
        """A single inline review comment anchored to a right-side diff line."""

        path: str = pydantic.Field(
            description="Repository-relative file path from the pull request diff."
        )
        line: int = pydantic.Field(
            ge=1,
            description="1-based line number on the right (new) side of the diff hunk.",
        )
        body: str = pydantic.Field(
            description="Concise finding explaining what is wrong, why, and how to fix it."
        )

    class PullRequestReviewSchema(pydantic.BaseModel):
        """Structured pull request review returned via the finish tool."""

        summary: str = pydantic.Field(
            description="Short overall assessment of the pull request."
        )
        comments: list[ReviewCommentSchema] = pydantic.Field(
            default_factory=list,
            description="Inline findings anchored to changed lines. Empty when clean.",
        )

    thinking_level = ThinkingLevel(thinking_level_name)
    read_only_tools = [BuiltinTools(name) for name in READ_ONLY_TOOL_NAMES]
    model_target = ModelTarget(
        name=model_name,
        types=[ModelType.TEXT],
        endpoint=GeminiAPIEndpoint(
            api_key=api_key,
            options=GeminiModelOptions(thinking_level=thinking_level),
        ),
    )
    config = LocalAgentConfig(
        workspaces=[workspace],
        model=model_target,
        system_instructions=system_instructions,
        capabilities=CapabilitiesConfig(
            agent_behavior=AgentBehavior.AUTONOMOUS,
            enabled_tools=read_only_tools,
            enable_subagents=False,
        ),
        policies=build_agent_policies(workspace),
        response_schema=PullRequestReviewSchema,
        budget_config=BudgetConfig(
            max_model_calls=MAXIMUM_MODEL_CALLS,
            max_tool_calls=MAXIMUM_TOOL_CALLS,
        ),
    )

    async with Agent(config) as agent:
        response = await agent.chat(prompt)
        payload = await response.structured_output()
        if payload is None:
            # Never post partial free text as a final review: doing so would record a review
            # on head_sha and prevent retries after a budget cap or interrupted turn.
            partial_text = (await response.text()).strip()
            if partial_text:
                print(
                    f"Partial agent output before abort:\n{partial_text[:1000]}",
                    file=sys.stderr,
                )
            stop_reason = getattr(response, "stop_reason", None)
            raise RuntimeError(
                f"Review agent did not complete via finish (stop_reason={stop_reason})."
            )

        validated = PullRequestReviewSchema.model_validate(payload)
        comments = tuple(
            ReviewComment(path=comment.path, line=comment.line, body=comment.body)
            for comment in validated.comments
        )
        return PullRequestReview(summary=validated.summary, comments=comments)


def main() -> int:
    """Entry point invoked by .github/workflows/review.yml."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        message = (
            "Skipped automated review: `GEMINI_API_KEY` secret is not configured "
            "(or this pull request comes from a fork)."
        )
        print(message)
        write_step_summary(message)
        return 0

    github_token = os.environ.get("GITHUB_TOKEN", "").strip()
    repository = os.environ.get("GITHUB_REPOSITORY", "").strip()
    pull_request_raw = os.environ.get("PULL_REQUEST_NUMBER", "").strip()
    if not github_token or not repository or not pull_request_raw.isdigit():
        print(
            "GITHUB_TOKEN, GITHUB_REPOSITORY, and numeric PULL_REQUEST_NUMBER are required.",
            file=sys.stderr,
        )
        return 1

    pull_request_number = int(pull_request_raw)
    api_url = os.environ.get("GITHUB_API_URL", "https://api.github.com").strip()
    workspace = os.path.abspath(os.environ.get("REVIEW_WORKSPACE", os.getcwd()))
    skill_path = pathlib.Path(
        os.environ.get(
            "REVIEW_SKILL_PATH",
            os.path.join(workspace, ".agents", "skills", "pr-review", "SKILL.md"),
        )
    )
    model_name = os.environ.get("REVIEW_MODEL", "").strip() or DEFAULT_MODEL
    thinking_level_name = (
        os.environ.get("REVIEW_THINKING_LEVEL", "").strip().lower()
        or DEFAULT_THINKING_LEVEL
    )
    force_review = os.environ.get("FORCE_REVIEW", "").strip().lower() in ("1", "true")
    using_custom_token = os.environ.get("USING_CUSTOM_GITHUB_TOKEN", "").strip().lower() in (
        "1",
        "true",
    )
    configured_login = os.environ.get("REVIEW_LOGIN", "")

    raw_pull_request = fetch_github_json(
        api_url, github_token, f"repos/{repository}/pulls/{pull_request_number}"
    )
    metadata = parse_pull_request_metadata(raw_pull_request)

    if not force_review and metadata.draft:
        print(f"Skipping draft pull request #{metadata.number}.")
        return 0

    if not force_review and metadata.author_login in (
        "dependabot[bot]",
        "app/dependabot",
    ):
        print(f"Skipping Dependabot pull request #{metadata.number}.")
        return 0

    if (
        metadata.head_repository_full_name
        and metadata.head_repository_full_name.lower() != repository.lower()
    ):
        message = (
            f"Skipped pull request #{metadata.number} from fork "
            f"`{metadata.head_repository_full_name}`."
        )
        print(message)
        write_step_summary(message)
        return 0

    reviewer_login = resolve_reviewer_login(
        using_custom_token=using_custom_token,
        configured_login=configured_login,
        fetch_authenticated_user=lambda: fetch_github_json(api_url, github_token, "user"),
    )
    existing_reviews = fetch_github_paginated(
        api_url,
        github_token,
        f"repos/{repository}/pulls/{pull_request_number}/reviews?per_page=100",
    )
    if not force_review and already_reviewed_commit(
        existing_reviews, metadata.head_sha, reviewer_login
    ):
        message = (
            f"Pull request #{metadata.number} commit `{metadata.head_sha[:7]}` "
            f"was already reviewed by `{reviewer_login}`."
        )
        print(message)
        write_step_summary(message)
        return 0

    existing_comments = fetch_github_paginated(
        api_url,
        github_token,
        f"repos/{repository}/pulls/{pull_request_number}/comments?per_page=100",
    )
    diff_text = fetch_pull_request_diff(
        api_url,
        github_token,
        repository,
        pull_request_number,
        metadata.base_sha,
        metadata.head_sha,
        workspace,
    )
    valid_lines = parse_diff_valid_lines(diff_text)
    if not valid_lines:
        print(f"Pull request #{metadata.number} has no reviewable diff hunks.")
        return 0

    instructions = load_skill_instructions(skill_path)
    prompt = format_review_prompt(metadata, diff_text, existing_comments, valid_lines)
    review = asyncio.run(
        run_agent_review(
            workspace=workspace,
            system_instructions=instructions,
            prompt=prompt,
            api_key=api_key,
            model_name=model_name,
            thinking_level_name=thinking_level_name,
        )
    )
    posted_payload, used_fallback = post_pull_request_review(
        review=review,
        commit_sha=metadata.head_sha,
        valid_lines=valid_lines,
        submit_payload=lambda payload: request_github(
            api_url,
            github_token,
            "POST",
            f"repos/{repository}/pulls/{pull_request_number}/reviews",
            body=payload,
        ),
    )

    inline_count = len(posted_payload.get("comments", []))
    fallback_note = " (fallback body-only after HTTP 422)" if used_fallback else ""
    summary_line = (
        f"Posted review on pull request #{metadata.number} at `{metadata.head_sha[:7]}` "
        f"with {inline_count} inline comment(s) using `{model_name}`{fallback_note}."
    )
    print(summary_line)
    write_step_summary(summary_line)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
