import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NightOwlServer } from '../../src/server/nightowl-server.js';
import { cloneGitHubRepository, parseGitHubUrl } from '../../src/services/git-repo-inspector.js';

function createMockRes() {
  const result: { statusCode: number; body: any } = { statusCode: 200, body: null };
  const res = {
    status(code: number) {
      result.statusCode = code;
      return res;
    },
    json(data: any) {
      result.body = data;
    },
    setHeader() {
      return res;
    },
    end(data?: string) {
      if (data) result.body = data;
    },
  };
  return { res, result };
}

describe('GitHub Clone & Server Onboarding API', () => {
  let allowedRoot: string;
  let cloneRoot: string;
  let registryPath: string;
  let ledgerPath: string;

  beforeEach(() => {
    allowedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nightowl-clone-root-'));
    cloneRoot = path.join(allowedRoot, 'clones');
    registryPath = path.join(allowedRoot, 'repositories.json');
    ledgerPath = path.join(allowedRoot, 'repair-ledger.json');
  });

  afterEach(() => {
    fs.rmSync(allowedRoot, { recursive: true, force: true });
  });

  test('Validates GitHub URLs and rejects embedded credentials', () => {
    const valid = parseGitHubUrl('https://github.com/octocat/Hello-World.git');
    expect(valid?.ownerRepo).toBe('octocat/Hello-World');
    expect(valid?.normalizedUrl).toBe('https://github.com/octocat/Hello-World.git');

    expect(parseGitHubUrl('https://notgithub.com/a/b.git')).toBeNull();
    expect(() => parseGitHubUrl('https://user:secret@github.com/octocat/Hello-World.git')).toThrow(/Security violation/);
  });

  test('Refuses to overwrite existing clone destination', () => {
    fs.mkdirSync(path.join(cloneRoot, 'octocat__Hello-World'), { recursive: true });
    expect(() =>
      cloneGitHubRepository('https://github.com/octocat/Hello-World.git', cloneRoot, [allowedRoot])
    ).toThrow(/Destination already exists/);
  });

  test('Fails cleanly on invalid/private/unreachable clone without hanging', () => {
    expect(() =>
      cloneGitHubRepository('https://github.com/nonexistent-org-99999/nonexistent-repo-99999.git', cloneRoot, [allowedRoot])
    ).toThrow(/Git clone failed/);
  });

  test('Server rejects invalid clone URL via POST /api/repositories/clone', async () => {
    const server = new NightOwlServer({ registryPath, ledgerPath, allowedRoots: [allowedRoot], managedCloneRoot: cloneRoot });
    const { res, result } = createMockRes();

    await server.handleRequest(
      { url: '/api/repositories/clone', method: 'POST', body: { remoteUrl: 'not-a-valid-url' } },
      res as any
    );

    expect(result.statusCode).toBe(400);
    expect(result.body.error).toMatch(/Invalid GitHub repository URL/);
  });
});
