import fs from 'node:fs';
import { resolveGitExecutable, resolveNpmInvocation } from '../../src/services/exec-resolver.js';

describe('exec-resolver security helpers', () => {
  test('resolveGitExecutable returns an existing binary path or git fallback', () => {
    const gitBin = resolveGitExecutable();
    expect(typeof gitBin).toBe('string');
    expect(gitBin.length).toBeGreaterThan(0);
    if (gitBin !== 'git') {
      expect(fs.existsSync(gitBin)).toBe(true);
    }
  });

  test('resolveNpmInvocation returns a safe non-bare invocation for npm scripts', () => {
    const inv = resolveNpmInvocation(['test']);
    expect(inv.executable.length).toBeGreaterThan(0);
    expect(inv.execArgs).toContain('test');
  });
});
