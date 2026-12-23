import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRunModeArgs } from '../../src/config/cli.js';
import { validateConfig } from '../../src/config/env.js';
import { assertTirionProviderReady } from '../../src/integrations/tirion.runner.js';
import { SonarClient } from '../../src/integrations/sonar.client.js';
import { assertLiveSmokeTarget } from '../../src/safety/live-smoke.js';
import { scoutIssues } from '../../src/agents/scout.agent.js';

interface SonarIssueFixture {
  key: string;
  rule: string;
  severity: string;
  type: string;
  component: string;
  line: number;
  message: string;
  effort: string;
}

test('live smoke CLI requires exactly one explicit approved issue key', () => {
  expect(parseRunModeArgs(['--live-smoke', '--approved-issue-key', 'PROJECT-123'])).toEqual({
    kind: 'live-smoke',
    approvedIssueKey: 'PROJECT-123',
  });
  expect(parseRunModeArgs([])).toEqual({ kind: 'nightly' });
  expect(() => parseRunModeArgs(['--live-smoke'])).toThrow('--live-smoke requires');
  expect(() => parseRunModeArgs(['--approved-issue-key', 'PROJECT-123'])).toThrow('only be used');
  expect(() => parseRunModeArgs(['--live-smoke', '--approved-issue-key', 'A', '--approved-issue-key', 'B']))
    .toThrow('only once');
});

test('configuration validation rejects missing credentials and invalid Sonar host URLs', () => {
  const validConfig = {
    sonarToken: 'test-token',
    sonarOrganization: 'test-org',
    sonarProjectKey: 'test-project',
    sonarHostUrl: 'https://sonarcloud.io',
    targetRepoPath: 'C:\\target',
    defaultBranch: 'main',
  };
  expect(() => validateConfig(validConfig)).not.toThrow();
  expect(() => validateConfig({ ...validConfig, sonarToken: undefined })).toThrow('SONAR_TOKEN');
  expect(() => validateConfig({ ...validConfig, sonarHostUrl: 'file:///tmp/sonar' })).toThrow('HTTP or HTTPS');
});

test('Tirion provider readiness fails closed unless all doctor checks are ok', () => {
  expect(() => assertTirionProviderReady(JSON.stringify({
    schema: 'tirion.doctor.v1',
    command: 'doctor',
    data: { checks: [{ name: 'provider', status: 'ok' }] },
  }))).not.toThrow();

  expect(() => assertTirionProviderReady(JSON.stringify({
    data: { checks: [{ name: 'provider', status: 'warn' }] },
  }))).toThrow('not ready');
  expect(() => assertTirionProviderReady('{}')).toThrow('invalid response');
});

test('live smoke refuses the application repository and dirty targets', () => {
  const temporaryDirectory = mkdtempSync(path.join(os.tmpdir(), 'nightowl-live-smoke-'));
  const targetRepository = path.join(temporaryDirectory, 'target');
  mkdirSync(targetRepository);

  try {
    execFileSync('git', ['init', '--initial-branch=main'], { cwd: targetRepository, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'NightOwl Test'], { cwd: targetRepository });
    execFileSync('git', ['config', 'user.email', 'nightowl-test@example.invalid'], { cwd: targetRepository });
    writeFileSync(path.join(targetRepository, 'README.md'), 'test target\n');
    execFileSync('git', ['add', 'README.md'], { cwd: targetRepository });
    execFileSync('git', ['commit', '-m', 'Initial target commit'], { cwd: targetRepository, stdio: 'ignore' });

    expect(() => assertLiveSmokeTarget(targetRepository, process.cwd(), 'main')).not.toThrow();
    expect(() => assertLiveSmokeTarget(process.cwd(), process.cwd(), 'main')).toThrow('separate target repository');

    writeFileSync(path.join(targetRepository, 'untracked.txt'), 'dirty\n');
    expect(() => assertLiveSmokeTarget(targetRepository, process.cwd(), 'main')).toThrow('clean working tree');
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test('Scout selects only the explicitly approved eligible Sonar issue and has no fallback', async () => {
  const client = createSonarClient([
    makeIssue('other-issue'),
    makeIssue('approved-issue'),
  ]);
  const selected = await scoutIssues({
    repositoryPath: 'test-repository',
    approvedIssueKey: 'approved-issue',
  }, client);
  expect(selected.selectedIssue?.key).toBe('approved-issue');

  await expect(scoutIssues({
    repositoryPath: 'test-repository',
    approvedIssueKey: 'not-unresolved',
  }, client)).rejects.toThrow('is not unresolved');
});

function createSonarClient(issues: SonarIssueFixture[]): SonarClient {
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({ issues, paging: { total: issues.length } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  return new SonarClient({
    hostUrl: 'https://sonar.example.invalid',
    token: 'test-token',
    organization: 'test-organization',
    projectKey: 'test-project',
    fetcher,
  });
}

function makeIssue(key: string): SonarIssueFixture {
  return {
    key,
    rule: 'typescript:S123',
    severity: 'MINOR',
    type: 'CODE_SMELL',
    component: 'test-project:src/example.ts',
    line: 5,
    message: 'Test maintainability issue',
    effort: '5min',
  };
}
