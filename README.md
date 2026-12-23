# NightOwl

NightOwl is an autonomous technical-debt night crew built with **Omega**, **Tirion**, and **SonarQube Cloud**. It discovers low-risk code smells, repairs them in isolated Git worktrees, verifies local tests and builds, and publishes verified fix branches for human review.

## Architecture & Agents

NightOwl coordinates three specialized agent roles (`src/agents/`):

1. **Scout (`scout.agent.ts`)**: Queries SonarQube Cloud (`SonarClient`) for unresolved issues and filters them through `IssuePolicy` (`CODE_SMELL` with `INFO` or `MINOR` severity only), skipping any `issueKey@baseCommitSha` already recorded in `RepairLedger`.
2. **Fixer (`fixer.agent.ts` / `TirionRunner`)**: Creates an isolated linked Git worktree (`WorktreeManager`) on a dedicated `fix-<issueKey>` branch and invokes **Tirion** (`tirion.exe`) with bounded exponential backoff, overall deadline, and `--build-base-model` fallback.
3. **Verifier (`verifier.agent.ts` / `VerificationService`)**: Runs the target repository's `npm test` and `npm run build` inside the isolated worktree, captures exit codes and output, and only allows `GitHubPublisher` to commit and push `fix-<issueKey>` after both checks pass.

### Omega, Tirion, and SonarQube Cloud Integration
* **Omega (`@future-agi/omega-core`)**: `src/workflows/nightly.workflow.ts` (`runNightlyWorkflow`) executes `ScoutTool -> FixerTool -> VerifierTool` with `FileWorkflowRunStore` checkpoints and `FileOmegaDurableTaskJournalStore` durable tool journaling (`src/workflows/journal-setup.ts`).
* **Tirion (`src/integrations/tirion.runner.ts`)**: Headless coding agent invoked in `--mode build --prompt-permission-mode auto-approve-ask` with persistent operation journaling (`state/tirion-journal.json`).
* **SonarQube Cloud (`src/integrations/sonar.client.ts`)**: Per-repository project discovery and issue retrieval with 30-second server-side caching in the dashboard API.

### Six-Hour Unattended Infrastructure
* `ContinuousRepairWorker` (`src/services/continuous-worker.ts`): Bounded multi-cycle polling loop honoring `POLL_INTERVAL_MINUTES`, `MAX_REPAIRS_PER_RUN`, `durationHours`, `Pause`/`Resume`/`Stop`, and `409 Conflict` overlap prevention.
* `RunFileLogger` (`src/logging/run-file-logger.ts`): Appends durable JSONL execution events to `runs/<runId>.jsonl`.
* `recoverInterruptedRuns` (`src/services/crash-recovery.ts`): Runs on startup to recover interrupted `'started'` `RepairLedger` entries and clean orphaned worktrees.

## AI Tools Used (Besides Tirion)
* **Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`)** for workflow orchestration, durable tool journaling, and crash-recovery checkpointing.
* **Google Gemini models** (`gemini-helium`, `gemini-3.5-flash-lite`) via Tirion's provider routing.

## Requirements
* Node.js 22.18+
* Git
* Tirion CLI installed and authenticated (`tirion doctor`)
* SonarQube Cloud token and organization

## Setup

```powershell
npm ci
Copy-Item .env.example .env
```

Configure `.env` (see `.env.example` for all supported variables: `SONAR_HOST_URL`, `SONAR_TOKEN`, `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY`, `TARGET_REPO_PATH`, `DEFAULT_BRANCH`, `MAX_REPAIRS_PER_RUN`, `MAX_TIRION_SECONDS`, `POLL_INTERVAL_MINUTES`, `TIRION_EXECUTABLE`, `ALLOWED_ROOTS`, `MANAGED_CLONE_ROOT`).

## Build, Test, and Run

```powershell
npm run build
npm test -- --runInBand
```

### Start the Dashboard
```powershell
npm run dashboard
```
Open [http://localhost:3000](http://localhost:3000) to browse local Git repositories, clone from GitHub, map SonarCloud projects, and control Simulation or Real Repair runs.

### Start the CLI Omega Workflow
```powershell
npm start
```

### Controlled One-Issue Live Smoke
```powershell
npm start -- --live-smoke --approved-issue-key YOUR_PROJECT_ISSUE_KEY
```

## License
MIT — see [LICENSE](./LICENSE).
