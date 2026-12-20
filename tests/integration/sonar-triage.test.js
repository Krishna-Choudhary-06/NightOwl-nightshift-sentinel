import { SonarClient } from '../src/integrations/sonar.client';
import { IssuePolicy } from '../src/safety/issue-policy';
// Mocking fetch globally for testing
global.fetch = jest.fn(() => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({
        total: 1,
        issues: [{
                key: 'issue-1',
                rule: 'java:S123',
                severity: 'MINOR',
                type: 'CODE_SMELL',
                component: 'my-project:src/Main.java',
                line: 10,
                message: 'Test message',
                debt: '5min'
            }]
    })
}));
test('triage identifies safe issues', async () => {
    const client = new SonarClient();
    const issues = await client.getUnresolvedIssues();
    const result = IssuePolicy.triage(issues[0]);
    expect(result.isSafe).toBe(true);
});
