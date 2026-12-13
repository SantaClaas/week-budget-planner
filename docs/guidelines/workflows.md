---
paths:
  - ".github/**"
---

# GitHub Actions

How the workflows in [`.github/workflows/`](../../.github/workflows/) are written. It adds to [`docs/guidelines/principles.md`](principles.md), which always applies.

- **Every action is pinned to a commit hash, with its version in a comment at the end of the line:** `uses: actions/checkout@<hash> # v7.0.1`. A moved tag then can't change what runs. A container image is pinned the same way, by digest.
- **CI lints the workflows** with actionlint and zizmor (pedantic, configured in [`.github/zizmor.yml`](../../.github/zizmor.yml)). zizmor also checks that each hash is the commit of the version in its comment, so update both together.
- **Least privilege.** The workflow grants no permissions (`permissions: {}`) and each job asks only for what it needs, with a comment saying why. Checkouts don't keep the token (`persist-credentials: false`).
- **A cache that a pull request could fill must not reach the build that gets deployed**, so the pnpm cache is only used on pull requests.
- **Every job has a time limit** (`timeout-minutes`), a few times what it takes today, so a job that hangs stops instead of running for GitHub's default six hours. The browser tests also stop themselves in CI after five minutes (`globalTimeout` in [`playwright.config.ts`](../../playwright.config.ts)), and still write their report.
- **The browser tests install only Chromium's headless shell** (`--only-shell`), in the version Playwright expects: CI runs them headless, and the shell is a smaller download than the full browser. Playwright advises against caching the browsers, since restoring takes about as long as downloading, and their system packages can't be cached anyway.
- **Dependabot** ([`.github/dependabot.yml`](../../.github/dependabot.yml)) proposes updates to the actions, the npm dependencies, the Rust crates and the review workflow's Python SDK (`uv`) weekly, a week after each release, the same wait that [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml), [`scripts/check-crate-age.ts`](../../scripts/check-crate-age.ts) and [`.github/review/pyproject.toml`](../../.github/review/pyproject.toml) enforce.
- **The Rust checks run in a workflow of their own** ([`.github/workflows/server.yml`](../../.github/workflows/server.yml)), so the app's checks in [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) need no Rust toolchain. The runner's `rustup` installs the toolchain [`rust-toolchain.toml`](../../rust-toolchain.toml) pins. Tools the workflows build, such as cargo-deny, are installed from crates.io at an exact version more than a week old, not downloaded as binaries.
- **Automated pull request reviews** run in [`.github/workflows/review.yml`](../../.github/workflows/review.yml) through [`.github/review/review.py`](../../.github/review/review.py) using `uv` with the Antigravity Python SDK locked in [`.github/review/pyproject.toml`](../../.github/review/pyproject.toml) and [`.github/review/uv.lock`](../../.github/review/uv.lock) (with a one-week `exclude-newer` wait) and the review checklist in [`.agents/skills/pr-review/SKILL.md`](../../.agents/skills/pr-review/SKILL.md). The agent runs read-only inside the repository with `policy.deny_all()` and structured output, and only the workflow script posts a `COMMENT` review. It triggers on `pull_request` (never `pull_request_target`), skips drafts, Dependabot and forks, and skips cleanly when the `GEMINI_API_KEY` secret is not set. Optional repository variables `REVIEW_MODEL` and `REVIEW_THINKING_LEVEL` override the model and thinking depth, and an optional `REVIEW_GITHUB_TOKEN` secret posts as that account instead of `github-actions[bot]`.
- The Node version comes from [`.node-version`](../../.node-version), the same file local tools read.
