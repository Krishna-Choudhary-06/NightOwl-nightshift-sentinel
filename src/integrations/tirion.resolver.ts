import fs from 'fs';
import path from 'path';

export function resolveTirionExecutable(): string {
  const exePath = process.env.TIRION_EXECUTABLE;

  if (!exePath) {
    throw new Error('TIRION_EXECUTABLE environment variable is required');
  }

  if (!path.isAbsolute(exePath)) {
    throw new Error('TIRION_EXECUTABLE must be an absolute path');
  }

  if (!fs.existsSync(exePath)) {
    throw new Error(`Tirion executable not found at: ${exePath}`);
  }

  const stats = fs.statSync(exePath);
  if (!stats.isFile()) {
    throw new Error(`Configured Tirion path is not a file: ${exePath}`);
  }

  if (process.platform === 'win32') {
    if (!exePath.toLowerCase().endsWith('.exe')) {
      throw new Error(`Tirion executable must have .exe extension on Windows: ${exePath}`);
    }
  } else {
    // Check for user/group/others execute bit
    // 0o111 = 73 in decimal
    if (!(stats.mode & 0o111)) {
      throw new Error(`Tirion file at ${exePath} is not executable`);
    }
  }

  return exePath;
}
