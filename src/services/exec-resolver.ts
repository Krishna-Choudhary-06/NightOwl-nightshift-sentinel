import fs from 'node:fs';
import path from 'node:path';

let cachedGitPath: string | null = null;

export function resolveGitExecutable(): string {
  if (cachedGitPath) return cachedGitPath;

  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Git\\cmd\\git.exe',
        'C:\\Program Files\\Git\\bin\\git.exe',
        'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
      ]
    : ['/usr/bin/git', '/usr/local/bin/git', '/opt/homebrew/bin/git'];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      cachedGitPath = candidate;
      return candidate;
    }
  }

  cachedGitPath = 'git';
  return cachedGitPath;
}

export function resolveNpmInvocation(args: string[]): { executable: string; execArgs: string[] } {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (candidate.endsWith('.js') && fs.existsSync(candidate)) {
      return { executable: process.execPath, execArgs: [candidate, ...args] };
    }
  }

  if (process.platform === 'win32') {
    return {
      executable: process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe',
      execArgs: ['/d', '/s', '/c', 'npm.cmd', ...args],
    };
  }

  return { executable: '/usr/bin/env', execArgs: ['npm', ...args] };
}
