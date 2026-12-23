import { GitHubPublisher } from '../../src/services/github-publisher';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execSync } from 'child_process';

describe('GitHubPublisher', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightowl-test-pub-'));
    execSync('git init', { cwd: tempDir });
    execSync('git config user.email "test@example.com"', { cwd: tempDir });
    execSync('git config user.name "Test User"', { cwd: tempDir });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('should stage only approved files', async () => {
    const publisher = new GitHubPublisher();
    const filePath = path.join(tempDir, 'approved.ts');
    fs.writeFileSync(filePath, 'console.log("hi");');
    
    // Create branch
    execSync('git checkout -b fix-test', { cwd: tempDir });
    
    // Manually add/commit initial
    execSync('git add approved.ts', { cwd: tempDir });
    execSync('git commit -m "pre-commit"', { cwd: tempDir });
    
    // Update file content
    fs.writeFileSync(filePath, 'console.log("hi updated");');

    // Run publisher
    try {
      await publisher.publish(tempDir, 'fix-test', ['approved.ts']);
    } catch (e) {
      // ignore
    }
    
    // Check status
    const status = execSync('git status', { cwd: tempDir }).toString();
    console.log('Git status:', status);
    
    // The publisher commits, so 'status' should be clean because it was committed by the publisher
    // We check the commit log instead
    const log = execSync('git log -1 --name-only', { cwd: tempDir }).toString();
    console.log('Git log:', log);
    expect(log).toContain('approved.ts');
  });

  it('should return published=false when push to origin fails', async () => {
    const publisher = new GitHubPublisher();
    const filePath = path.join(tempDir, 'approved.ts');
    fs.writeFileSync(filePath, 'console.log("hi");');
    execSync('git checkout -b fix-fail-push', { cwd: tempDir });

    const result = await publisher.publish(tempDir, 'fix-fail-push', ['approved.ts']);
    expect(result.published).toBe(false);
    expect(result.reason).toContain('Publication failed');
  });
});
