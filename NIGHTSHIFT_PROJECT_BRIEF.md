# NightShift Project Brief — NightOwl

**Project name:** NightOwl — Autonomous Tech-Debt Night Crew  
**One-line pitch:** NightOwl turns safe SonarQube Cloud findings into tested, review-ready fixes while the developer is away, then delivers an evidence-backed morning report.

## 1. What we are building

NightOwl is a long-running developer-maintenance crew, not a chatbot. A developer points it at a Git repository connected to SonarQube Cloud. Omega coordinates a small team of specialist agents. The crew reads the repository's open SonarQube findings, chooses only low-risk maintainability work, asks Tirion to make the code change, verifies the result with tests and SonarQube, and records what happened. It never silently merges code into `main`.

### Why this idea

The NightShift challenge explicitly calls out tech-debt cleanup as a good overnight chore. More importantly, this idea creates a meaningful tool chain:

1. Omega agents read and reason over live SonarQube findings.
2. Omega delegates the coding task to Tirion's headless CLI.
3. Tests and SonarQube Cloud verify the patch.
4. Omega checkpoints the workflow so a restarted process continues from the last completed step.
5. A morning report shows accepted fixes, rejected fixes, skipped issues, evidence, and the human decisions still needed.

This directly targets the judging dimensions: Tirion/Sonar usage, Omega orchestration and recovery, tool integration, trustworthy developer value, and the demo.

## 2. User story

> As a developer, I want to leave NightOwl running overnight against a repository so it can safely reduce a small queue of code-quality issues, preserve progress if interrupted, and show me exactly what changed and what still needs my approval in the morning.

## 3. Agent team and responsibilities

### Omega orchestrator — Night Manager
- Starts and resumes the durable workflow.
- Maintains the task queue and checkpoint state.
- Enforces retry limits, time budget, and safety policy.
- Hands each issue through triage, repair, and verification in order.

### Agent 1 — Scout / Triage
- Reads unresolved SonarQube findings.
- Normalizes issue key, rule, type, severity/impact, file, line, message, and effort.
- Selects only clearly scoped, low-risk maintainability issues.
- Explains why an issue is safe or why it must be skipped.

### Agent 2 — Fixer
- Receives one approved issue and a bounded task description.
- Creates or uses an isolated Git worktree/branch.
- Calls Tirion in headless mode to implement the fix.
- Captures the Tirion session/result and changed-file list.

### Agent 3 — Verifier / Gatekeeper
- Runs the target repository's configured tests, lint, and typecheck/build commands.
- Triggers or waits for the SonarQube analysis for the repair branch / pull request.
- Checks that the target issue is resolved and that no new unacceptable findings or quality-gate failure were introduced.
- Accepts the patch for human review or rejects/reverts it.

### Reporter
- This can be a deterministic reporting module in v1 rather than another model agent.
- Produces `runs/<run-id>/morning-report.md` from real workflow events and verification results.

## 4. End-to-end workflow

```text
Start / scheduled wake-up
        |
        v
Omega Night Manager (durable workflow)
        |
        v
Scout: fetch SonarQube findings + current quality gate
        |
        v
Triage: classify risk, rank, deduplicate, choose one issue
        |
        v
Safety policy: allowed? ---- no ----> mark skipped + explain
        | yes
        v
Create isolated Git worktree / repair branch
        |
        v
Fixer -> invoke Tirion headlessly with one bounded issue
        |
        v
Verifier: tests + lint + typecheck/build
        |
        v
SonarQube analysis / quality-gate check
        |
    pass? ---------------- no ----------------> reject patch, keep main untouched
        | yes
        v
Record verified patch / optionally open draft PR
        |
        v
Checkpoint state + append timestamped run event
        |
        v
Next eligible issue or scheduled next scan
        |
        v
Morning report
```

## 5. Safety policy — essential, not optional

**Allowed in the first version:**
- Clearly scoped `CODE_SMELL` / maintainability findings.
- Low or moderate estimated effort.
- Small changes with an obvious local test or static verification path.
- One issue per isolated branch/worktree.

**Skip and explain:**
- Security vulnerabilities, security hotspots, secrets, authentication/authorization, cryptography, and dependency upgrades.
- Blocker/critical issues or anything requiring architectural decisions.
- Issues with ambiguous locations, generated code, migrations, lockfiles, infrastructure, or broad refactors.
- Any change where the test/build command is unknown or fails before the repair.

**Never do in v1:**
- Push directly to `main`.
- Auto-merge a PR.
- Weaken or change the SonarQube quality gate to get a pass.
- Delete or rewrite user data.
- Treat a model's claim as proof that a fix worked.

Only deterministic checks and SonarQube evidence can mark a patch as verified. A human remains responsible for approving/merging it.

## 6. Persistence and crash recovery

Use Omega's durable workflow/checkpoint pattern. The project must demonstrate that completed steps are not repeated after a restart.

Persist at least:
- `runId` and workflow step.
- Target repository and base commit SHA.
- Sonar issue key and issue fingerprint.
- Triage decision and reason.
- Worktree/branch name.
- Tirion session ID and result status.
- Test command results.
- Sonar analysis / quality-gate result.
- Final disposition: verified, rejected, skipped, or needs human review.

Use an idempotency key such as `issueKey + baseCommitSha`. Before starting a repair, check whether that exact issue/base-revision pair already has a completed result. Keep workflow state in Omega's supported durable store; a small SQLite database or atomic JSON journal can hold application-level queue metadata if needed. Do not invent a custom resume system that bypasses Omega.

Recommended reference patterns from the Omega cookbook:
- Recipe 39: checkpointed workflow and crash recovery.
- Recipe 45: specialist-agent handoffs.
- Recipe 52: supervising CLI coding-agent workers.
- Recipe 41: scheduled/nightly agent runs.

## 7. Integrations

### SonarQube Cloud

Use SonarQube Cloud's Web API first; it is simpler to make deterministic than asking a model to browse the dashboard. Keep API calls in `src/integrations/sonar/`.

- Base URL for the EU instance: `https://sonarcloud.io/api`.
- Authenticate with `Authorization: Bearer <SONAR_TOKEN>`.
- Start with the issue-search operation for unresolved findings and the project quality-gate status operation.
- Confirm exact endpoint parameters against your own instance's Web API documentation at `https://sonarcloud.io/web_api` before implementing them. SonarQube Cloud's Web API is evolving, so keep the endpoint mapping in one client module.
- Respect rate limits: retry 429 responses with exponential backoff and a maximum retry count.

### Tirion

Invoke Tirion as a child process with argument arrays (not a shell-interpolated command string). Use its headless CLI and machine-readable result output. The runner should capture stdout, stderr, exit code, session ID, duration, and final result. Use a non-interactive permission mode that fails closed when Tirion asks for a permission the unattended worker cannot safely grant.

A repair prompt should include only:
- One Sonar issue and its evidence.
- The exact target repository/worktree.
- Allowed files or file scope.
- The repository's test/lint commands.
- A requirement not to change unrelated behavior.
- A request to explain the patch and report changed files.

### Omega

Build the team and durable workflow in TypeScript. Follow the hackathon resource page's package instructions: install `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory`; do not install packages from the `@omega` scope for this event. Read the installed package's current examples/exports before writing imports because public examples and package naming can evolve.

## 8. Repository structure

```text
nightowl/
├── docs/
│   ├── PROJECT_BRIEF.md
│   ├── ARCHITECTURE.md
│   ├── AGENT_ROLES.md
│   ├── SAFETY_POLICY.md
│   ├── EXECUTION_PLAN.md
│   └── DEMO_SCRIPT.md
├── src/
│   ├── agents/
│   │   ├── scout.agent.ts
│   │   ├── fixer.agent.ts
│   │   └── verifier.agent.ts
│   ├── workflows/
│   │   ├── nightly.workflow.ts
│   │   └── repair-issue.workflow.ts
│   ├── integrations/
│   │   ├── sonar.client.ts
│   │   ├── tirion.runner.ts
│   │   ├── git.runner.ts
│   │   └── test.runner.ts
│   ├── safety/
│   │   ├── issue-policy.ts
│   │   └── path-allowlist.ts
│   ├── state/
│   │   ├── checkpoint-store.ts
│   │   └── issue-queue.ts
│   ├── reporting/
│   │   └── morning-report.ts
│   ├── logging/
│   │   └── run-logger.ts
│   ├── config/
│   │   └── env.ts
│   └── index.ts
├── tests/
│   ├── unit/
│   ├── integration/
│   └── recovery/
├── runs/                  # Real, timestamped hackathon run evidence
├── state/                 # Local runtime state; gitignored
├── scripts/
├── .env.example
├── .gitignore
├── LICENSE
├── package.json
├── tsconfig.json
├── sonar-project.properties
└── README.md
```

Keep real credentials, local state, worktrees, and temporary Tirion output out of Git. Commit only redacted run evidence and the final report.

## 9. Environment variables

Use `.env.example` with placeholders only. Put real values in `.env` and add `.env` to `.gitignore`.

```dotenv
# Model used by Omega, format depends on the provider configured in Omega
OMEGA_MODEL=

# SonarQube Cloud (EU example)
SONAR_HOST_URL=https://sonarcloud.io
SONAR_TOKEN=
SONAR_ORGANIZATION=
SONAR_PROJECT_KEY=

# Repository to inspect and repair
TARGET_REPO_PATH=.
DEFAULT_BRANCH=main

# Runtime guardrails
MAX_REPAIRS_PER_RUN=3
MAX_TIRION_SECONDS=900
POLL_INTERVAL_MINUTES=15
```

Tirion's saved provider credentials and Omega's model-provider configuration are separate concerns. A key configured in Tirion does not automatically prove that Omega can call the same model. Run Omega's setup or configure the provider/key through the documented environment path. Never paste keys into prompts, commit them, or print them in logs.

## 10. MVP definition — build this before adding extras

A complete MVP must do these things end-to-end:

1. Start an Omega durable workflow.
2. Connect to SonarQube Cloud and fetch unresolved findings.
3. Triage findings into `safe`, `skip`, and `needs-human` with reasons.
4. Select one safe issue and create an isolated worktree/branch.
5. Call Tirion headlessly to attempt the fix.
6. Run the repository's tests/lint/typecheck/build commands.
7. Trigger or read a SonarQube analysis/quality-gate result for the candidate change.
8. Accept the change only when deterministic checks and the Sonar result meet policy; otherwise reject it and preserve the main branch.
9. Save checkpoints and timestamped events.
10. Stop the process mid-workflow, restart it, and prove it resumes without repeating already completed steps.
11. Generate a truthful morning report from the event log.

Do not start with a dashboard, Slack bot, voice report, automatic merge, dependency-upgrade agent, or Kubernetes deployment. Those are distractions until the MVP is proven.

## 11. Execution roadmap (December 18–23, 2026)

### Phase 1 — December 18: project foundation
- Create the public GitHub repo during the hackathon and add an open-source license.
- Confirm Node.js is at least `22.18.0`, Tirion works headlessly, and Omega runs a starter workflow.
- Create the SonarQube Cloud project for this repository and connect the GitHub repo.
- Scaffold TypeScript, environment validation, logging, test runner, and the initial README.
- Run the first Sonar analysis and record the baseline quality gate. Do not alter the gate to force a pass.

**Exit condition:** the empty-to-running skeleton works; GitHub and SonarQube are connected; secrets are not in Git.

### Phase 2 — December 19: Sonar intake and triage
- Implement a small Sonar API client.
- Fetch and normalize unresolved findings.
- Add strict issue allowlist/denylist rules.
- Add unit tests for classification, sorting, deduplication, pagination, and 429 retry behavior.
- Store a queue item with issue key and base commit SHA.

**Exit condition:** a real SonarQube issue becomes a structured queue item with a clear accept/skip reason.

### Phase 3 — December 20: Tirion repair worker
- Implement the Tirion child-process runner.
- Create isolated worktrees and a clean branch for each repair.
- Generate a bounded prompt file for one issue at a time.
- Capture machine-readable results, exit code, session ID, changed files, and errors.
- Add timeouts, output redaction, and cleanup for failed worktrees.

**Exit condition:** one safe issue can be given to Tirion, and the patch is created only in an isolated branch.

### Phase 4 — December 21: verification and agent handoffs
- Wire Scout → Fixer → Verifier in Omega.
- Run tests, lint, typecheck, and build commands.
- Trigger/read the branch or PR analysis in SonarQube Cloud.
- Reject changes that fail checks or worsen the quality gate.
- Keep successful changes as review-ready branches or draft PRs; never auto-merge.

**Exit condition:** a real finding can move through the entire pipeline and is accepted only with evidence.

### Phase 5 — December 22: durability, six-hour run, and report
- Add durable workflow checkpoints and idempotency protection.
- Kill the process during a known step; restart it and prove completed steps are not rerun.
- Run the real system unattended for at least six hours during the hackathon. Do not fabricate timestamps, pad the log, or stage results.
- Make the run log readable and redact secrets.
- Generate the morning report with outcomes, links, evidence, failures, and human approvals needed.

**Exit condition:** six hours of genuine unattended operation and a recorded successful pull-the-plug recovery.

### Phase 6 — December 23: submission buffer
- Freeze features.
- Ensure the main branch SonarQube quality gate passes.
- Verify public repo, license, README, run log, demo video (≤3 minutes), and Tirion/Omega feedback form.
- Submit before 11:59 PM IST. Aim to submit several hours before the deadline.

## 12. Six-hour run requirements

The six-hour run must be real, unattended, and reproducible. The scheduler can wake periodically to check for new Sonar findings while the queue is being processed. If no eligible work remains, it should log a genuine idle/monitoring cycle and wait for the next configured scan; do not invent work just to fill the clock. Preserve actual start/end timestamps, issue keys, agent handoffs, command outcomes, quality-gate status, errors, and checkpoint events.

Suggested run evidence:
- `runs/<run-id>/night-shift.log`
- `runs/<run-id>/events.jsonl`
- `runs/<run-id>/morning-report.md`
- `runs/<run-id>/recovery-proof.md`

## 13. Morning report format

```markdown
# NightOwl Morning Report
- Run ID:
- Started / ended:
- Runtime:
- Repository / base commit:
- SonarQube quality gate:

## At a glance
- Findings discovered:
- Eligible:
- Fixes verified:
- Fixes rejected:
- Skipped / needs human:

## Verified changes
For each: issue key, file, summary, test evidence, Sonar evidence, branch/PR link.

## Rejected or skipped
For each: issue key, reason, and recommended human action.

## Recovery
- Stop point:
- Restart point:
- Completed steps not repeated:

## Needs your approval
- List review-ready branches / draft PRs.
```

## 14. Demo video (maximum 3 minutes)

1. **0:00–0:25 — The problem:** show a SonarQube issue backlog and explain that developers return to the same code-quality chores every day.
2. **0:25–0:55 — The crew:** show Omega roles and the Scout → Fixer → Verifier handoff. Show Tirion being invoked as the coding worker.
3. **0:55–1:35 — Real work:** show one real issue, the Tirion patch, tests, and SonarQube result.
4. **1:35–2:15 — Pull the plug:** stop the process during a workflow step, restart it, and show it resuming from the saved checkpoint without repeating completed steps.
5. **2:15–2:50 — Morning report:** show actual runtime, timestamps, accepted/rejected work, quality-gate status, and the review-ready change.

Use real logs and real results. Be honest about any failed or skipped fixes; that makes the safety story stronger.

## 15. First prompt for Tirion

Open Tirion in the new, empty project folder and use **Plan mode first**. Ask it to read this brief before proposing any implementation. Do not ask it to generate the whole app in one shot.

```text
You are the senior TypeScript engineer helping me build NightOwl for the WeMakeDevs NightShift hackathon.

First read docs/PROJECT_BRIEF.md completely. The product is an autonomous tech-debt night crew: Omega orchestrates Scout, Fixer, and Verifier; Scout reads real SonarQube Cloud findings; Fixer invokes Tirion's headless CLI; Verifier runs deterministic tests and checks SonarQube results; the workflow checkpoints progress and produces a truthful morning report.

IMPORTANT CONSTRAINTS:
- Follow the official NightShift requirements: use Tirion to build the project, run the agent team on Omega, have a real unattended run of at least six hours, save readable timestamped logs, demonstrate process termination and recovery, keep a public GitHub repo, and pass the SonarQube Cloud quality gate on main.
- Use Node.js + TypeScript. Confirm Node.js >= 22.18.0.
- Install only the Omega packages specified by the hackathon resource page: @future-agi/omega-core, @future-agi/omega-sdk, and @future-agi/omega-memory. Do not install packages from the @omega scope. Inspect the installed package exports and current official examples before writing imports.
- Use Omega's durable workflow/checkpoint feature. Study the Omega cookbook patterns for recipe 39 (crash-safe workflow), recipe 45 (agent handoffs), recipe 52 (CLI subagent supervision), and recipe 41 (nightly scheduling).
- Invoke Tirion through a safe child-process wrapper, using argument arrays, machine-readable result output, timeouts, and fail-closed permissions. Never build shell commands by interpolating issue text.
- Use SonarQube Cloud's Web API through one integration module. Authenticate with a Bearer token from environment variables. Verify endpoint parameters against the current Web API documentation.
- Work on one safe maintainability issue at a time in an isolated Git worktree/branch. Do not touch main, do not auto-merge, and do not weaken SonarQube quality-gate conditions.
- Skip security, secrets, blocker/critical, dependency, infrastructure, generated-file, and architecture-level changes in v1.
- Never commit secrets. Keep .env, local state, and temporary worktrees out of Git. Redact credentials from logs.
- Do not fabricate six-hour logs or demo results.

FIRST RESPONSE / PLAN MODE TASK:
1. Inspect the current folder and installed tool versions.
2. Read the brief and identify missing configuration without asking me to repeat details already present.
3. Produce a concise implementation plan, proposed package scripts, folder structure, and a list of exact Omega API examples/files you will follow.
4. Identify any mismatch between the hackathon package instructions and the latest repository examples before choosing imports.
5. Do not write application code yet. Wait for me to review the plan.
```

After reviewing Tirion's plan, build in small vertical slices: (1) boot + logger, (2) Sonar client + triage tests, (3) Tirion runner + isolated worktree, (4) Omega workflow + verification, (5) checkpoint/recovery, (6) six-hour run + report.

## 16. Official references

- NightShift challenge, requirements, judging, and project ideas: https://www.wemakedevs.org/hackathons/nightshift
- NightShift resources: https://www.wemakedevs.org/hackathons/nightshift/resources
- NightShift rules: https://www.wemakedevs.org/hackathons/nightshift/rules
- Omega cookbook: https://github.com/future-agi/omega/tree/main/examples/cookbook
- Omega recipe 39: https://github.com/future-agi/omega/tree/main/examples/cookbook/39-crash-safe-workflow
- Omega recipe 45: https://github.com/future-agi/omega/tree/main/examples/cookbook/45-triage-handoff-desk
- Tirion headless CLI: https://www.tirioncode.com/reference/automate/headless/
- SonarQube Cloud Web API: https://docs.sonarsource.com/sonarqube-cloud/appendices/web-api
