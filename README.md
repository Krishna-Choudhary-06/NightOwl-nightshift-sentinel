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

Set `SONAR_TOKEN`, `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY`, and `TARGET_REPO_PATH` in `.env`. The target repository must have the configured default branch and a clean checkout. The workflow retains repair worktrees under `.nightowl/worktrees/`; inspect and review changes there.

## Run

```powershell
npm run build
npm test -- --runInBand
npm start
```

Omega persists workflow checkpoints in the ignored `state/` directory and resumes an interrupted run for the same target repository. Local build and test success is not a SonarQube branch-analysis result; run SonarQube analysis and review the repair before accepting it.

## Configuration

See [.env.example](./.env.example) for supported environment variables. Keep `.env` and generated state out of Git.
