import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SonarIssue } from '../../src/integrations/sonar.types.js';
import { VerificationService } from '../../src/services/verification-service.js';

describe('VerificationService', () => {
  let tempDir: string;
  const issue: SonarIssue = {
    key: 'TEST',
    rule: 'RULE',
    severity: 'MINOR',
    type: 'CODE_SMELL',
    file: 'file.ts',
    line: 1,
    message: 'test',
    effort: '1min',
  };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightowl-test-'));
    execSync('git init', { cwd: tempDir, stdio: 'ignore' });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('passes when npm test and npm run build both succeed cross-platform', async () => {
    fs.writeFileSync(
      path.join(tempDir, 'package.json'),
      JSON.stringify({
        name: 'verify-pass-fixture',
        version: '1.0.0',
        scripts: {
          test: 'node -e "console.log(\'TEST_OK\'); process.exit(0)"',
          build: 'node -e "console.log(\'BUILD_OK\'); process.exit(0)"',
        },
      })
    );

    const service = new VerificationService();
    const result = await service.verify(tempDir, tempDir, issue);

    expect(result.verified).toBe(true);
    expect(result.testExitCode).toBe(0);
    expect(result.buildExitCode).toBe(0);
    expect(result.testResult?.commandStarted).toBe(true);
    expect(result.buildResult?.commandStarted).toBe(true);
    expect(result.stdout).toContain('TEST_OK');
    expect(result.stdout).toContain('BUILD_OK');
  });

  it('captures real exit code and stderr when npm test fails', async () => {
    fs.writeFileSync(
      path.join(tempDir, 'package.json'),
      JSON.stringify({
        name: 'verify-fail-fixture',
        version: '1.0.0',
        scripts: {
          test: 'node -e "console.error(\'ASSERT_FAIL\'); process.exit(2)"',
          build: 'node -e "process.exit(0)"',
        },
      })
    );

    const service = new VerificationService();
    const result = await service.verify(tempDir, tempDir, issue);

    expect(result.verified).toBe(false);
    expect(result.reason).toContain('Tests failed (exit code 2)');
    expect(result.testResult?.commandStarted).toBe(true);
    expect(result.testExitCode).toBe(2);
    expect(result.stderr).toContain('ASSERT_FAIL');
  });

  it('distinguishes command launch failure from test failure', () => {
    const service = new VerificationService();
    const missingDir = path.join(tempDir, 'does-not-exist');
    const result = service.runNpmCommand(['test'], missingDir);

    expect(result.commandStarted).toBe(false);
    expect(result.launchError).toBeDefined();
  });
});
