import { GitHubPublisher } from '../../src/services/github-publisher';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execSync, execFileSync } from 'child_process';

describe('GitHubPublisher Integration', () => {
  let bareRepo: string;
  let workRepo: string;

  beforeEach(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nightowl-test-'));
    bareRepo = path.join(root, 'bare');
    workRepo = path.join(root, 'work');
    fs.mkdirSync(bareRepo);
    execSync('git init --bare', { cwd: bareRepo });
    
    fs.mkdirSync(workRepo);
    execSync('git init', { cwd: workRepo });
    execFileSync('git', ['remote', 'add', 'origin', bareRepo], { cwd: workRepo });
    execSync('git config user.email "test@example.com"', { cwd: workRepo });
    execSync('git config user.name "Test User"', { cwd: workRepo });
    execSync('git commit --allow-empty -m "initial"', { cwd: workRepo });
    // No initial push; the tests will push their own branches.
  });

  afterEach(() => {
    fs.rmSync(path.dirname(bareRepo), { recursive: true, force: true });
  });

  it('should push branch successfully', async () => {
    const publisher = new GitHubPublisher();
    execSync('git checkout -b fix-test', { cwd: workRepo });
    const filePath = path.join(workRepo, 'approved.ts');
    fs.writeFileSync(filePath, 'console.log("hi");');
    
    const result = await publisher.publish(workRepo, 'fix-test', ['approved.ts']);
    expect(result.published).toBe(true);
  });

  it('should reject main branch', async () => {
    const publisher = new GitHubPublisher();
    const result = await publisher.publish(workRepo, 'main', []);
    expect(result.published).toBe(false);
    expect(result.reason).toContain('protected branch');
  });
});
