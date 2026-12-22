# NightOwl

NightOwl is an Omega-coordinated maintenance workflow that selects a low-risk SonarQube code smell, asks Tirion to repair it in an isolated Git worktree, and runs the target repository's build and tests. It does not commit, push, or merge repairs.

## Requirements

- Node.js 22.18 or newer
- Git
- Tirion installed and configured
- SonarQube Cloud project credentials

## Setup

```powershell
npm ci
Copy-Item .env.example .env
```

Set `SONAR_TOKEN`, `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY`, and `TARGET_REPO_PATH` in `.env`. The target repository must have the configured default branch and a clean checkout. Repair worktrees are retained outside the target working tree under a sibling `.nightowl-worktrees/` directory; inspect and review changes there.

## Run

```powershell
npm run build
npm test -- --runInBand
npm start
```

Omega persists workflow checkpoints in the ignored `state/` directory and resumes an interrupted run for the same target repository. The target working tree stays clean while repairs happen in a sibling worktree directory. Local build and test success is not a SonarQube branch-analysis result; run SonarQube analysis and review the repair before accepting it.

### Controlled one-issue live smoke

The normal start command runs the nightly workflow. To opt in to a single approved issue, set `TARGET_REPO_PATH` to a separate, clean clone (not this NightOwl checkout), ensure it is on `DEFAULT_BRANCH`, and pass the exact SonarQube issue key:

```powershell
npm start -- --live-smoke --approved-issue-key YOUR_PROJECT_ISSUE_KEY
```

Smoke mode fails before Omega starts if Sonar credentials are missing, the target repository is not separate/clean/on its configured base branch, or Tirion's provider doctor check is not `ok`. Scout must find exactly that unresolved issue and pass the existing safety policy; it will not substitute another issue. Tirion runs only in a new worktree branch. NightOwl does not commit, push, merge, or modify the target's base branch. Review the retained repair branch manually.

Do not treat passing preflight as a live SonarQube connectivity check: Sonar authentication/connectivity is exercised when Scout queries issues. No smoke-mode command is run by tests or by `npm run build`.

Before any real run, complete the checklist in [PROGRESS.md](./PROGRESS.md), including checking SonarQube reanalysis and its quality gate after human review.

## Configuration

See [.env.example](./.env.example) for supported environment variables. Keep `.env` and generated state out of Git.
