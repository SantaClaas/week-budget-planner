---
paths:
  - ".github/**"
---

<!-- Copied from @claas.dev/guidelines by `claas-dev-guidelines sync`; don't edit it here.
Change the shared text in claas.dev (packages/guidelines/guidelines/workflows.md), and this project's
additions in workflows.in-this-project.md beside this file. -->

# GitHub Actions

How the workflows in `.github/workflows/` are written. It adds to [`principles.md`](principles.md), which always applies.

- **Every action is pinned to a commit hash, with its version in a comment at the end of the line:** `uses: actions/checkout@<hash> # v7.0.1`. A moved tag then can't change what runs. A container image is pinned the same way, by digest, and so is a shared workflow from another repository.
- **The shared workflows come first.** claas.dev's reusable workflows ([`.github/workflows/`](https://github.com/SantaClaas/claas.dev/tree/main/.github/workflows) in claas.dev) check the JavaScript, the Rust, the Rust dependencies and the workflows themselves. A project calls them by commit hash and passes what differs as inputs, and keeps a job of its own only for what they don't do, such as a build that gets deployed.
- **CI lints the workflows** with actionlint and zizmor (pedantic, configured in `.github/zizmor.yml`). zizmor also checks that each hash is the commit of the version in its comment, so update both together.
- **Least privilege.** The workflow grants no permissions (`permissions: {}`) and each job asks only for what it needs, with a comment saying why. A job that calls a shared workflow grants what that workflow's jobs ask for, which they can't raise. Checkouts don't keep the token (`persist-credentials: false`).
- **A cache that a pull request could fill must not reach the build that gets deployed**, so the pnpm cache is only used on pull requests, and a job that builds what gets deployed uses none.
- **Every job has a time limit** (`timeout-minutes`), a few times what it takes today, so a job that hangs stops instead of running for GitHub's default six hours.
- **Dependabot** (`.github/dependabot.yml`) proposes updates to the actions, the npm dependencies and the Rust crates weekly, a week after each release, the same wait that the package managers enforce, so they accept every version it proposes.
- **The Node version comes from `.node-version`**, the same file local tools read, and the Rust toolchain from `rust-toolchain.toml`.

## In this project

- **The workflows:** [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) checks and deploys the app, and needs no Rust toolchain; [`.github/workflows/server.yml`](../../.github/workflows/server.yml) runs the Rust checks; both call claas.dev's shared workflows for what those cover.
- **The browser tests** stop themselves in CI after five minutes (`globalTimeout` in [`playwright.config.ts`](../../playwright.config.ts)), and still write their report. They install only Chromium's headless shell (`--only-shell`), in the version Playwright expects: CI runs them headless, and the shell is a smaller download than the full browser. Playwright advises against caching the browsers, since restoring takes about as long as downloading, and their system packages can't be cached anyway.
- **Dependabot** ([`.github/dependabot.yml`](../../.github/dependabot.yml)) also proposes updates to the review workflow's Python SDK (`uv`), whose week's wait is in [`.github/review/pyproject.toml`](../../.github/review/pyproject.toml).
- **Automated pull request reviews** run in [`.github/workflows/review.yml`](../../.github/workflows/review.yml) through [`.github/review/review.py`](../../.github/review/review.py), using `uv` with the Antigravity Python SDK locked in [`.github/review/pyproject.toml`](../../.github/review/pyproject.toml) and [`.github/review/uv.lock`](../../.github/review/uv.lock) (with a one-week `exclude-newer` wait), and the review checklist in [`.agents/skills/pr-review/SKILL.md`](../../.agents/skills/pr-review/SKILL.md). The agent runs read-only inside the repository with `policy.deny_all()` and structured output, and only the workflow script posts a `COMMENT` review. It triggers on `pull_request` (never `pull_request_target`), skips drafts, Dependabot and forks, and skips cleanly when the `GEMINI_API_KEY` secret is not set. Optional repository variables `REVIEW_MODEL` and `REVIEW_THINKING_LEVEL` override the model and thinking depth, and an optional `REVIEW_GITHUB_TOKEN` secret posts as that account instead of `github-actions[bot]` (set the `REVIEW_LOGIN` variable too when `REVIEW_GITHUB_TOKEN` is a GitHub App installation token).
