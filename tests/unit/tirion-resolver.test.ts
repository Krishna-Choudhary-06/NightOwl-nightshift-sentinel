import { resolveTirionExecutable } from '../../src/integrations/tirion.resolver.js';
import fs from 'fs';
import path from 'path';

jest.mock('fs');
jest.mock('path');

describe('resolveTirionExecutable', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    jest.clearAllMocks();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  test('valid absolute path returns path', () => {
    process.env.TIRION_EXECUTABLE = '/usr/bin/tirion';
    (path.isAbsolute as jest.Mock).mockReturnValue(true);
    (fs.existsSync as jest.Mock).mockReturnValue(true);
    (fs.statSync as jest.Mock).mockReturnValue({ isFile: () => true, mode: 0o100755 });
    Object.defineProperty(process, 'platform', { value: 'linux' });

    expect(resolveTirionExecutable()).toBe('/usr/bin/tirion');
  });

  test('missing TIRION_EXECUTABLE throws error', () => {
    delete process.env.TIRION_EXECUTABLE;
    expect(() => resolveTirionExecutable()).toThrow('TIRION_EXECUTABLE environment variable is required');
  });

  test('relative path throws error', () => {
    process.env.TIRION_EXECUTABLE = './tirion';
    (path.isAbsolute as jest.Mock).mockReturnValue(false);
    expect(() => resolveTirionExecutable()).toThrow('TIRION_EXECUTABLE must be an absolute path');
  });

  test('non-existent file throws error', () => {
    process.env.TIRION_EXECUTABLE = '/nonexistent';
    (path.isAbsolute as jest.Mock).mockReturnValue(true);
    (fs.existsSync as jest.Mock).mockReturnValue(false);
    expect(() => resolveTirionExecutable()).toThrow(/Tirion executable not found/);
  });
});
