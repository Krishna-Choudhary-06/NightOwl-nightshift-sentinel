import { IssuePolicy } from '../../src/safety/issue-policy.js';
import { SonarClient } from '../../src/integrations/sonar.client.js';

const sonarIssue = {
  key: 'issue-1',
  rule: 'typescript:S123',
  severity: 'MINOR',
  type: 'CODE_SMELL',
  component: 'my-project:src/Main.ts',
  line: 10,
  message: 'Test message',
  effort: '5min',
};

function createClient(payloads: unknown[]) {
  const requests: Array<{ url: URL; init?: RequestInit }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    requests.push({ url: new URL(input.toString()), init });
    const body = payloads.shift();
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => body,
    } as Response;
  };

  return {
    requests,
    client: new SonarClient({
      hostUrl: 'https://sonarcloud.io/',
      token: 'test-token',
      organization: 'test-org',
      projectKey: 'test-project',
      fetcher,
    }),
  };
}

test('paginates Sonar issues with bearer auth and selects a safe code smell', async () => {
  const { client, requests } = createClient([
    { paging: { total: 2 }, issues: [sonarIssue] },
    { paging: { total: 2 }, issues: [{ ...sonarIssue, key: 'issue-2' }] },
  ]);

  const issues = await client.getUnresolvedIssues();

  expect(issues).toHaveLength(2);
  expect(issues[0]).toMatchObject({
    key: 'issue-1',
    file: 'src/Main.ts',
    line: 10,
    effort: '5min',
  });
  expect(IssuePolicy.triage(issues[0]).isSafe).toBe(true);
  expect(requests).toHaveLength(2);
  expect(requests[0].url.searchParams.get('p')).toBe('1');
  expect(requests[1].url.searchParams.get('p')).toBe('2');
  expect(requests[0].init?.headers).toEqual({ Authorization: 'Bearer test-token' });
});

test.each([
  [{ ...sonarIssue, type: 'VULNERABILITY' }, 'Only maintainability code smells are eligible'],
  [{ ...sonarIssue, severity: 'MAJOR' }, 'Only INFO and MINOR severity issues are eligible'],
  [{ ...sonarIssue, line: 0 }, 'Issue does not have a precise source line'],
  [{ ...sonarIssue, file: 'src/auth/session.ts' }, 'Security-sensitive paths require human review'],
  [{ ...sonarIssue, file: 'dist/generated.js' }, 'Issue is in generated, dependency, build, or lockfile content'],
])('rejects unsafe Sonar issues', (issue, expectedReason) => {
  const result = IssuePolicy.triage({
    ...issue,
    file: issue.file ?? 'src/Main.ts',
    line: issue.line ?? 10,
  });

  expect(result.isSafe).toBe(false);
  expect(result.reason).toBe(expectedReason);
});
