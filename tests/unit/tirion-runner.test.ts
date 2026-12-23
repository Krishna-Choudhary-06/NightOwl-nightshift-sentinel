import { TirionResult, TirionRunner } from '../../src/integrations/tirion.runner.js';

class MockTirionRunner extends TirionRunner {
  public recordedArgs: string[][] = [];
  private responses: TirionResult[];

  constructor(responses: TirionResult[], options = {}) {
    super(options);
    this.responses = responses;
  }

  protected override async spawnTirion(args: string[]): Promise<TirionResult> {
    this.recordedArgs.push(args);
    const next = this.responses.shift();
    if (!next) {
      return { exitCode: 1, stdout: '', stderr: 'No more mock responses' };
    }
    return next;
  }
}

describe('TirionRunner Provider Reliability & Retry Logic', () => {
  test('retries on high-demand error with bounded backoff and switches to --build-base-model fallback', async () => {
    const runner = new MockTirionRunner(
      [
        {
          exitCode: 143,
          stdout: '',
          stderr: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.',
        },
        {
          exitCode: 0,
          stdout: 'Patched src/utils/validation.ts',
          stderr: '',
        },
      ],
      {
        fallbackModel: 'gemini-3.5-flash-lite',
        maxRetries: 2,
        initialBackoffMs: 10,
        maxBackoffMs: 50,
        perAttemptTimeoutSeconds: 60,
      }
    );

    const result = await runner.run('Fix issue', process.cwd(), 120);

    expect(result.exitCode).toBe(0);
    expect(result.attempts).toBe(2);
    expect(result.modelUsed).toBe('gemini-3.5-flash-lite');
    expect(runner.recordedArgs.length).toBe(2);
    expect(runner.recordedArgs[0]).toContain('--prompt-permission-mode');
    expect(runner.recordedArgs[0]).toContain('auto-approve-ask');
    expect(runner.recordedArgs[0]).not.toContain('--build-base-model');
    expect(runner.recordedArgs[1]).toContain('--build-base-model');
    expect(runner.recordedArgs[1]).toContain('gemini-3.5-flash-lite');
  });

  test('stops retrying after maxRetries is exhausted', async () => {
    const runner = new MockTirionRunner(
      [
        { exitCode: 75, stdout: '', stderr: 'connection lost' },
        { exitCode: 75, stdout: '', stderr: 'connection lost' },
        { exitCode: 75, stdout: '', stderr: 'connection lost' },
      ],
      { maxRetries: 2, initialBackoffMs: 5, maxBackoffMs: 10 }
    );

    const result = await runner.run('Fix issue', process.cwd(), 60);
    expect(result.exitCode).toBe(75);
    expect(result.attempts).toBe(3);
    expect(runner.recordedArgs.length).toBe(3);
  });

  test('does not retry non-transient usage errors (exitCode 2)', async () => {
    const runner = new MockTirionRunner(
      [{ exitCode: 2, stdout: '', stderr: 'unknown option' }],
      { maxRetries: 2, initialBackoffMs: 5 }
    );

    const result = await runner.run('Fix issue', process.cwd(), 60);
    expect(result.exitCode).toBe(2);
    expect(result.attempts).toBe(1);
    expect(runner.recordedArgs.length).toBe(1);
  });
});
