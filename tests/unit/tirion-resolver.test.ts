import { resolveTirionExecutable } from '../../src/integrations/tirion.resolver.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('resolveTirionExecutable', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  test('valid absolute path returns path', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightowl-tirion-'));
    const executable = path.join(tempDir, process.platform === 'win32' ? 'tirion.exe' : 'tirion');
    fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(executable, 0o755);
    process.env.TIRION_EXECUTABLE = executable;

    try {
      expect(resolveTirionExecutable()).toBe(executable);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('missing TIRION_EXECUTABLE throws error', () => {
    delete process.env.TIRION_EXECUTABLE;
    expect(() => resolveTirionExecutable()).toThrow('TIRION_EXECUTABLE environment variable is required');
  });

  test('relative path throws error', () => {
    process.env.TIRION_EXECUTABLE = './tirion';
    expect(() => resolveTirionExecutable()).toThrow('TIRION_EXECUTABLE must be an absolute path');
  });

  test('non-existent file throws error', () => {
    process.env.TIRION_EXECUTABLE = '/nonexistent';
    expect(() => resolveTirionExecutable()).toThrow(/Tirion executable not found/);
  });
});
