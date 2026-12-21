# Final post-reinstallation verification

## Final verification

- `npm test -- --runInBand`: **4 suites passed, 5 tests passed, 0 failed**.
- Independent recovery run (`tests/unit/repair-ledger.test.ts`): **1 suite passed, 2 tests passed**.
  - A new ledger instance recovered the persisted `changed` record using a normalized SHA.
  - A repeated `started` record was rejected as indeterminate, and corrupt JSON failed closed.
- Independent integration run (`git-worktree.test.ts`, `sonar-triage.test.ts`): **2 suites passed, 2 tests passed**.
- `npm run build`: **passed** (`tsc`, exit code 0).
- `git diff --check`: **passed** (exit code 0).
- Dependency manifests were not changed. The pre-existing untracked `src/state/` was preserved.
- No long-duration run was started.

## Initial full-suite failures and complete stack traces

Initial `npm test -- --runInBand` result: **8 suites failed, 1 passed; 2 tests failed, 1 passed**.

### Git worktree test

Cause: the test worked in the repository itself, where `test-repair-branch` already existed. `GitRunner.createWorktree` also checked out a branch in the base worktree before attempting to add that branch as a second worktree.

```text
fatal: a branch named 'test-repair-branch' already exists

Command failed: git checkout -b test-repair-branch
fatal: a branch named 'test-repair-branch' already exists

at GitRunner.createWorktree (D:\Ai Agent Project\Night Shift Hackathon (Tririon+omega)../../src/integrations/git.runner.ts:18:13)
at Object.<anonymous> (D:\Ai Agent Project\Night Shift Hackathon (Tririon+omega)../../tests/integration/git-worktree.test.ts:11:29)
```

### Sonar triage test

Cause: the test constructed `SonarClient` without the three environment values its constructor requires; it does not depend on a live SonarQube service.

```text
SonarQube configuration missing

at new SonarClient (D:\Ai Agent Project\Night Shift Hackathon (Tririon+omega)../../src/integrations/sonar.client.ts:12:13)
at Object.<anonymous> (D:\Ai Agent Project\Night Shift Hackathon (Tririon+omega)../../tests/integration/sonar-triage.test.ts:25:18)
```

### Jest-discovered JavaScript duplicates and generated output

Cause: Jest discovered legacy `.js` duplicates and stale `dist` test output as well as the TypeScript source tests. Each of these six files failed while parsing its first ESM `import`:

- `dist/tests/unit/smoke.test.js:1`
- `dist/tests/integration/sonar-triage.test.js:1`
- `dist/tests/integration/git-worktree.test.js:1`
- `tests/unit/smoke.test.js:1`
- `tests/integration/sonar-triage.test.js:1`
- `tests/integration/git-worktree.test.js:1`

Each reported:

```text
Jest encountered an unexpected token
SyntaxError: Cannot use import statement outside a module
at Runtime.createScriptFromCode (D:\Ai Agent Project\Night Shift Hackathon (Tririon+omega)../../node_modules/jest-runtime/build/index.js:1505:14)
```

The source import reported for each corresponding file was:

```text
dist/tests/unit/smoke.test.js:1: import { sum } from '../../src/index.js';
dist/tests/integration/sonar-triage.test.js:1: import { SonarClient } from '../src/integrations/sonar.client';
dist/tests/integration/git-worktree.test.js:1: import { GitRunner } from '../../src/integrations/git.runner.js';
tests/unit/smoke.test.js:1: import { sum } from '../../src/index';
tests/integration/sonar-triage.test.js:1: import { SonarClient } from '../src/integrations/sonar.client';
tests/integration/git-worktree.test.js:1: import { GitRunner } from '../../src/integrations/git.runner';
```

### Intermediate cleanup failure during integration verification

After isolating the Git test, its changed/untracked fixture file exposed that ordinary worktree removal refuses to remove dirty worktrees:

```text
fatal: 'C:\Users\KRISHN~1\AppData\Local\Temp\nightowl-worktree-test-6puTWU\tmp-worktree' contains modified or untracked files, use --force to delete it

Command failed: git worktree remove C:\Users\KRISHN~1\AppData\Local\Temp\nightowl-worktree-test-6puTWU\tmp-worktree
fatal: 'C:\Users\KRISHN~1\AppData\Local\Temp\nightowl-worktree-test-6puTWU\tmp-worktree' contains modified or untracked files, use --force to delete it

at GitRunner.cleanupWorktree (D:\Ai Agent Project\Night Shift Hackathon (Tririon+omega)../../src/integrations/git.runner.ts:31:13)
at Object.<anonymous> (D:\Ai Agent Project\Night Shift Hackathon (Tririon+omega)../../tests/integration/git-worktree.test.ts:30:12)
```

Fixed by using forced worktree cleanup in the disposable fixture.

## Workflow-suite availability

The provided `file_crash-recovery.test.ts` snapshot is outside the project Jest root. Attempting to run it by absolute path returned `No tests found` / `No files found in D:\Ai Agent Project\Night Shift Hackathon (Tririon+omega)`. Its workflow imports also target modules/exports not present in this worktree (`src/workflows/journal-setup` and `createNightlyWorkflow` / `runNightlyWorkflow`), so no workflow-suite pass is claimed. The in-worktree repair-ledger recovery tests above were run independently and passed.

## Changes made

- Restricted Jest discovery to the maintained TypeScript tests under `tests/`.
- Isolated the Git worktree integration test in a disposable temporary repository.
- Corrected `GitRunner` to create a branch directly as a worktree and force-remove its disposable worktree.
- Supplied test-only Sonar configuration before dynamically importing `SonarClient`.
- Added focused repair-ledger persistence, replay, and corruption tests.
