# Progress — NightOwl Durable Recovery Verification

## Verification Status
1. **Build**: PASS (`npm run build`, `tsc -p tsconfig.build.json`).
2. **Live smoke tests**: PASS (1 suite, 5 tests; CLI opt-in, required configuration, Tirion doctor response, separate clean target, and exact issue selection/no fallback).
3. **Workflow tests**: PASS independently (1 suite, 1 test; includes approved issue key propagation, tool order, journal/checkpoint persistence, and completion).
4. **Recovery tests**: PASS independently (1 suite, 7 tests; child-process crash/resume after Scout, hard process exit during Tirion, journal replay, fail-closed behavior, and RepairLedger idempotency).
5. **Worktree isolation test**: PASS independently (1 test; target checkout stays on the base branch with unchanged base SHA and clean status while repair files exist in the separate worktree).
6. **Full suite**: PASS (7 suites, 23 tests; 0 failures).
7. **Diff check**: PASS (`git diff --check`).
8. **Live integrations**: Not run. No repair, commit, push, merge, or six-hour run was started.

The workflow and recovery tests were discovered by Jest from `tests/**/*.ts`. The Omega APIs used by the implementation are exported by the installed `@future-agi/omega-core` 1.5.0 package; build and runtime tests passed.

The tests ran in an isolated worktree at `D:\Ai Agent Project\NightOwl Workflow Verification`, based on `test-repair-branch`. The current `main` worktree and its pre-existing uncommitted/untracked files were left untouched.
The verified worktree explicitly maps `nodes.scout.content` into Fixer and `nodes.fixer.content` into Verifier; a process crash during Tirion leaves the ledger at `started` and fails the resumed run without repeating the Fixer.

## Files Changed / Added
- `src/workflows/journal-setup.ts`
- `src/state/repair-ledger.ts`
- `src/workflows/nightly.workflow.ts`
- `src/agents/scout.agent.ts`
- `src/agents/fixer.agent.ts`
- `src/agents/verifier.agent.ts`
- `src/main.ts`
- `src/config/cli.ts`
- `src/safety/live-smoke.ts`
- `tests/recovery/crash-recovery.test.ts`
- `tests/integration/git-worktree.test.ts`
- `tests/unit/live-smoke.test.ts`
- `tests/unit/workflow.test.ts`
- `src/state/repair-ledger.ts` (carried forward from the original worktree)
- `tests/unit/repair-ledger.test.ts` (carried forward from the original worktree)
- `.gitignore` (scope runtime `state/` exclusion to the repository root so `src/state/` remains visible)
- `PROGRESS.md` (this verification record)

## Controlled Live Smoke Preparation
- Added explicit `--live-smoke --approved-issue-key <key>` mode; no live command or repair was run.
- Smoke-mode startup checks required Sonar configuration, a separate clean target repository on `DEFAULT_BRANCH`, and Tirion provider doctor status before Omega starts.
- Scout now requires the exact approved issue to be unresolved and eligible, with no fallback; previously processed issues are rejected by the ledger.
- Fixer remains the only Tirion repair invocation path and runs it in a new Git worktree branch outside the target working tree. The base checkout is checked for clean status and branch/ref alignment before smoke mode starts; smoke workflow state is isolated by the approved issue key.
- Added role-specific logs for Scout, Fixer, Verifier, Omega, Tirion, Git worktree creation, and RepairLedger state recording.
- Live integration status remains **NOT READY** in the current environment: `SONAR_TOKEN`, `SONAR_ORGANIZATION`, and `SONAR_PROJECT_KEY` are unset, and the previously checked Tirion provider doctor status was `warn`. Tests validate these checks with mocked inputs only.

### One-Issue Live Checklist (not yet executed)
- [ ] Configure `SONAR_TOKEN`, `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY`, and `SONAR_HOST_URL`; confirm the token has least-privilege read access to the intended project.
- [ ] Configure `TARGET_REPO_PATH` to a separate clean clone; confirm `DEFAULT_BRANCH` and target `HEAD` match.
- [ ] Run `tirion doctor --json --only provider --no-repo-profile --no-update-check`; every returned provider check must report `ok`.
- [ ] Confirm Git worktree support and that the generated repair branch/worktree is isolated from the target base branch.
- [ ] Obtain explicit approval for one unresolved, low-risk issue and use only its exact issue key in `--live-smoke --approved-issue-key`.
- [ ] Review Fixer output and changed files; confirm the target base branch remains unchanged.
- [ ] Run the target build and tests (Verifier does this in the repair worktree); inspect complete output and failures.
- [ ] Trigger SonarQube branch reanalysis for the repair branch; confirm the issue/quality-gate result after analysis.
- [ ] Complete human review. Do not merge or accept the repair automatically.

## First Issue Outcome
- The inefficient path-policy regexes were manually changed to non-capturing groups in `src/safety/issue-policy.ts`.
- Sonar triage integration tests passed 6/6 after the change; the existing test file was unchanged.
- `src/state/repair-ledger.json` is runtime-generated state with one `verified` entry and is intentionally not staged.
- This repair was not completed through Omega -> Fixer -> TirionRunner; it is not evidence of an autonomous NightOwl repair.
