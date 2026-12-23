import fs from 'node:fs';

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
