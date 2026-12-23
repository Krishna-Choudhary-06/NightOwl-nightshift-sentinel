# NightOwl

NightOwl is an Omega-coordinated autonomous technical-debt maintenance system that selects low-risk SonarQube code smells, asks Tirion to repair them in isolated Git worktrees, runs the target repository's build and tests, and publishes verified fix branches.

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

Set `SONAR_TOKEN`, `SONAR_ORGANIZATION`, and optionally `SONAR_PROJECT_KEY`, `TARGET_REPO_PATH`, `ALLOWED_ROOTS`, and `MANAGED_CLONE_ROOT` in `.env`.

## Run the Dashboard

```powershell
npm run build
npm run dashboard
```

Open [http://localhost:3000](http://localhost:3000) to browse local Git repositories, clone from GitHub, auto-discover SonarCloud projects, and run Simulation or Real Repair workflows.

## Run CLI / Tests

```powershell
npm run build
npm test -- --runInBand
npm start
```

### Controlled one-issue live smoke

```powershell
npm start -- --live-smoke --approved-issue-key YOUR_PROJECT_ISSUE_KEY
```

Before any real run, complete the checklist in [PROGRESS.md](./PROGRESS.md), including checking SonarQube reanalysis and its quality gate after human review.

## Configuration

See [.env.example](./.env.example) for supported environment variables. Keep `.env` and generated state out of Git.
