import { jest } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SonarClient } from '../../src/integrations/sonar.client.js';
import { NightOwlServer } from '../../src/server/nightowl-server.js';
import { RepositoryRegistry } from '../../src/services/repository-registry.js';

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
    end() {},
  };
  return { res, result };
}

describe('SonarCloud Discovery & Per-Repository Issue Isolation', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('1. Connects automatically when exactly one matching project is found', async () => {
    global.fetch = jest.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/api/projects/search')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            components: [
              { key: 'org_proj-a', name: 'Project A', organization: 'my-org' },
              { key: 'org_proj-b', name: 'Project B', organization: 'my-org' },
            ],
          }),
        } as any;
      }
      if (url.includes('project=org_proj-a')) {
        return { ok: true, status: 200, json: async () => ({ alm: 'github', repository: 'acme/repo-a' }) } as any;
      }
      return { ok: true, status: 200, json: async () => ({ alm: 'github', repository: 'acme/repo-b' }) } as any;
    });

    const client = new SonarClient({ token: 'tok', organization: 'my-org' });
    const res = await client.discoverProjectsForGitHubRepo('acme/repo-a');
    expect(res.status).toBe('connected');
    expect(res.matchedProject?.key).toBe('org_proj-a');
    expect(res.message).toBe('SonarCloud project connected.');
  });

  test('2. Returns multiple_matches when multiple projects match', async () => {
    global.fetch = jest.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/api/projects/search')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            components: [
              { key: 'proj-1', name: 'P1', organization: 'my-org' },
              { key: 'proj-2', name: 'P2', organization: 'my-org' },
            ],
          }),
        } as any;
      }
      return { ok: true, status: 200, json: async () => ({ alm: 'github', repository: 'acme/shared' }) } as any;
    });

    const client = new SonarClient({ token: 'tok', organization: 'my-org' });
    const res = await client.discoverProjectsForGitHubRepo('acme/shared');
    expect(res.status).toBe('multiple_matches');
    expect(res.candidates.length).toBe(2);
  });

  test('3. Returns not_detected when no project matches', async () => {
    global.fetch = jest.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/api/projects/search')) {
        return { ok: true, status: 200, json: async () => ({ components: [{ key: 'proj-x', name: 'PX' }] }) } as any;
      }
      return { ok: true, status: 200, json: async () => ({ alm: 'github', repository: 'acme/other' }) } as any;
    });

    const client = new SonarClient({ token: 'tok', organization: 'my-org' });
    const res = await client.discoverProjectsForGitHubRepo('acme/missing');
    expect(res.status).toBe('not_detected');
    expect(res.message).toBe('No automatically matching SonarCloud project was found.');
  });

  test('4, 5, 6. Handles 401 auth failure, 403 missing permissions, and 429 rate limit', async () => {
    for (const [status, expected] of [
      [401, 'auth_failed'],
      [403, 'auth_failed'],
      [429, 'unavailable'],
    ] as const) {
      global.fetch = jest.fn(async () => ({ ok: false, status, statusText: 'Err' }) as any);
      const client = new SonarClient({ token: 'bad', organization: 'my-org' });
      const res = await client.discoverProjectsForGitHubRepo('acme/repo');
      expect(res.status).toBe(expected);
    }
  });

  test('7 & 8. Different selected repositories retrieve different SonarCloud project issues & persist across restart', async () => {
    process.env.SONAR_TOKEN = 'test-token';
    process.env.SONAR_ORGANIZATION = 'my-org';

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nightowl-sonar-iso-'));
    const repoA = path.join(tempRoot, 'repo-a');
    const repoB = path.join(tempRoot, 'repo-b');
    fs.mkdirSync(repoA);
    fs.mkdirSync(repoB);
    const registryPath = path.join(tempRoot, 'repositories.json');
    const ledgerPath = path.join(tempRoot, 'ledger.json');

    try {
      const reg = new RepositoryRegistry(registryPath, [tempRoot]);
      await reg.init();
      const a = await reg.registerUnifiedRepository({
        name: 'RepoA',
        sourceType: 'local',
        localPath: repoA,
        remoteUrl: 'https://github.com/acme/a.git',
        sonarOrganization: 'my-org',
        sonarProjectKey: 'proj-key-A',
        sonarConnectionStatus: 'connected',
      });
      const b = await reg.registerUnifiedRepository({
        name: 'RepoB',
        sourceType: 'local',
        localPath: repoB,
        remoteUrl: 'https://github.com/acme/b.git',
        sonarOrganization: 'my-org',
        sonarProjectKey: 'proj-key-B',
        sonarConnectionStatus: 'connected',
      });

      global.fetch = jest.fn(async (input: any) => {
        const url = String(input);
        if (url.includes('componentKeys=proj-key-A')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              total: 1,
              issues: [{ key: 'ISSUE-A1', rule: 'ts:S1', severity: 'MINOR', type: 'CODE_SMELL', component: 'a:src/a.ts', line: 1, message: 'A' }],
            }),
          } as any;
        }
        if (url.includes('componentKeys=proj-key-B')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              total: 1,
              issues: [{ key: 'ISSUE-B1', rule: 'ts:S2', severity: 'MINOR', type: 'CODE_SMELL', component: 'b:src/b.ts', line: 2, message: 'B' }],
            }),
          } as any;
        }
        return { ok: true, status: 200, json: async () => ({ total: 0, issues: [] }) } as any;
      });

      // Simulate server restart by creating a new NightOwlServer pointing to same registryPath
      const server = new NightOwlServer({ registryPath, ledgerPath, allowedRoots: [tempRoot] });
      await new Promise(r => setTimeout(r, 50));

      const resA = createMockRes();
      await server.handleRequest({ url: `/api/issues?repositoryId=${a.id}`, method: 'GET' }, resA.res as any);
      expect(resA.result.body.map((i: any) => i.key)).toEqual(['ISSUE-A1']);

      const resB = createMockRes();
      await server.handleRequest({ url: `/api/issues?repositoryId=${b.id}`, method: 'GET' }, resB.res as any);
      expect(resB.result.body.map((i: any) => i.key)).toEqual(['ISSUE-B1']);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
