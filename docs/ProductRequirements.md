# PRD: Agentic Dependency Upgrade Bot for Node Repos
 
**Status:** Draft  
**Target users:** Repo maintainers (internal teams)  
**Platforms:** GitHub Actions, GitLab CI  
**Package managers:** Auto-detect per repo (npm or pnpm in v1)
 
---
 
## 1. Overview

Build an internal automation (“bot”) that keeps Node.js repository dependencies up-to-date with minimal human effort. On a fixed schedule (daily/weekly), the bot will:
 
1. Check out the repository in CI.
2. Detect the repo’s package manager (npm or pnpm).
3. Identify outdated dependencies.
4. Upgrade dependencies **one at a time**, running install + unit tests after each upgrade.
5. If an upgrade introduces failures, invoke a Bedrock-hosted LLM to propose a minimal patch.
6. Apply patch(es) and re-run validation in a bounded loop.
7. When all targeted upgrades pass tests, create a PR/MR back to the repo.
 
This produces small, reviewable changes and avoids large “everything broke” upgrade PRs.
 
---
 
## 2. Goals
 
### Goals
 
- Keep dependencies current via scheduled PRs/MRs.
- Ensure correctness: **PR/MR is created only when required validations pass**.
- Upgrade dependencies incrementally (one dependency per step).
- Auto-fix common breakages by generating and applying small patches via **Amazon Bedrock**.
- Support both GitHub Actions and GitLab CI using a shared core implementation.
 
---
 
## 3. Assumptions & Constraints
 
- Tool is internal; repos are company-owned.
- Bot runs in CI (GitHub Actions / GitLab CI) and uses least-privilege tokens:
  - Create branch, push commits, open PR/MR.
  - No direct pushes to default branch.
- LLM calls go through Amazon Bedrock; only sanitized, bounded logs are shared.
- Tests are defined by repository scripts; bot does not invent new test suites.
 
---
 
## 4. Functional Requirements (MVP)
 
### FR1 — Scheduled execution
 
- Run on a schedule (daily/weekly) plus manual trigger.
- No-op cleanly when no dependencies are outdated.
 
### FR2 — Repo checkout and baseline validation
 
- Checkout repository and set Node version (prefer `.nvmrc` or `package.json#engines.node` if present).
- Baseline install + baseline test:
  - If baseline install or tests fail, stop and report (do not create PR/MR).
 
### FR3 — Package manager auto-detection (npm/pnpm)
 
Detect using (in order):
 
1. `package.json#packageManager` (preferred)
2. Lockfile:
   - `package-lock.json` → npm
   - `pnpm-lock.yaml` → pnpm
 
### FR4 — Outdated dependency detection
 
- Generate a list of outdated dependencies (deps and devDeps).
- Configuration supports:
  - allowlist/denylist of packages
  - semver policy: patch/minor only (default) vs include majors (optional)
 
### FR5 — One-at-a-time upgrade loop
 
For each candidate dependency:
 
1. Upgrade a single dependency to the selected target version.
2. Install (ensuring lockfile updated appropriately).
3. Run configured validations (default: unit tests).
4. If pass: commit and continue to next dependency.
5. If fail: enter FR6 (LLM fix loop).
 
### FR6 — LLM-assisted fix loop (bounded)
 
On failure after an upgrade:
 
- Collect context (bounded and sanitized):
  - failed command + exit code
  - last N lines of logs (configurable, default 200)
  - diff of changes since last passing commit
- Send prompt to Bedrock model and request **unified diff patch** output.
- Apply patch and rerun validations.
- Repeat up to **MaxFixAttempts** per dependency (default 3).
- If still failing:
  - Revert that dependency upgrade OR mark it as blocked and continue (configurable).
  - Record details for PR/MR summary.
 
### FR7 — PR/MR creation
 
- If at least one dependency upgrade succeeded and final validations pass:
  - Push branch
  - Create PR/MR with:
    - list of upgraded packages (from → to)
    - summary of auto-fixes (files touched + short note)
    - blocked/skipped dependencies and reasons
    - CI run link / artifact references (where available)
- If nothing changed, do not create PR/MR.
 
---
 
## 5. Non-Functional Requirements
 
### Security & Privacy
 
- Redact secrets from logs (tokens, known secret env vars, common patterns).
- LLM context must exclude:
  - credentials
  - full environment dumps
  - large file contents beyond configured bounds
- Patch safety:
  - allowlist file paths (default: `src/**`, `test/**`, `*.js/ts`, config files)
  - denylist sensitive paths (default: `.github/**/secrets*`, `.env*`, credential files)
  - cap on patch size (max changed lines and max files)
 
### Reliability
 
- Idempotent behavior:
  - If a working branch already exists for the current run window, update it rather than creating duplicates (configurable).
- Timeouts per step:
  - install timeout
  - test timeout
  - overall job timeout
 
### Observability
 
- Structured logs per dependency:
  - package name, versions, outcome, attempts, duration
- Attach artifacts:
  - failure logs (truncated)
  - applied patch diffs
 
---
 
## 6. Acceptance Criteria (Definition of Done)
 
- Runs on schedule in GitHub Actions and GitLab CI.
- Auto-detects npm vs pnpm and uses correct install/upgrade commands.
- Produces correct dependency list from “outdated” results.
- Upgrades dependencies one at a time with install + tests after each.
- On failure, calls Bedrock and applies unified diff patches with safety checks.
- Stops after bounded attempts and records blocked dependencies.
- Creates PR/MR only when final validations pass.
- PR/MR includes a clear summary (upgrades, auto-fixes, blocked/skipped).
- Logs/artifacts do not expose secrets.