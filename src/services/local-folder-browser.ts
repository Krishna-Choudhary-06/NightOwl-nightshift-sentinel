import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config/env.js';

export interface FolderEntry {
    name: string;
    path: string;
    isGitRepo: boolean;
}

export interface FolderListing {
    currentPath: string;
    parentPath: string | null;
    isGitRepo: boolean;
    folders: FolderEntry[];
}

const BLOCKED_WIN_DIR_NAMES = new Set([
    '$recycle.bin',
    'system volume information',
    'recovery',
    'perflogs',
    'windows',
    'program files',
    'program files (x86)',
    'programdata',
]);

function isBlockedSystemPath(p: string): boolean {
    if (process.platform !== 'win32') {
        const normalized = path.resolve(p);
        return ['/proc', '/sys', '/dev', '/etc', '/root', '/boot'].some(
            sys => normalized === sys || normalized.startsWith(sys + path.sep)
        );
    }
    const parsed = path.parse(path.resolve(p));
    const relative = path.resolve(p).slice(parsed.root.length);
    const firstSegment = relative.split(path.sep)[0]?.toLowerCase();
    return Boolean(firstSegment && BLOCKED_WIN_DIR_NAMES.has(firstSegment));
}

function normalizeForCompare(p: string): string {
    const resolved = path.resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function safeRealPath(p: string): string {
    const resolved = path.resolve(p);
    try {
        return typeof fs.realpathSync.native === 'function'
            ? fs.realpathSync.native(resolved)
            : fs.realpathSync(resolved);
    } catch {
        return resolved;
    }
}

export function isPathWithinRoots(targetPath: string, allowedRoots: string[]): boolean {
    const normalizedTarget = normalizeForCompare(targetPath);
    return allowedRoots.some(root => {
        const normalizedRoot = normalizeForCompare(root);
        const prefix = normalizedRoot.endsWith(path.sep) ? normalizedRoot : normalizedRoot + path.sep;
        return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(prefix);
    });
}

export function resolveSafeRealPath(targetPath: string, allowedRoots: string[]): string {
    const resolved = path.resolve(targetPath);
    const realRoots = allowedRoots.map(r => safeRealPath(r));
    const realTarget = typeof fs.realpathSync.native === 'function'
        ? fs.realpathSync.native(resolved)
        : fs.realpathSync(resolved);

    // Allow either exact resolved match or canonical realpath match (handles Windows 8.3 short paths)
    if (!isPathWithinRoots(resolved, allowedRoots) && !isPathWithinRoots(resolved, realRoots)) {
        throw new Error(`Security violation: Path ${resolved} is outside allowed roots.`);
    }

    if (!isPathWithinRoots(realTarget, realRoots)) {
        throw new Error(`Security violation: Symbolic link target ${realTarget} escapes allowed roots.`);
    }

    if (isBlockedSystemPath(realTarget)) {
        throw new Error(`Security violation: System directory ${realTarget} is restricted.`);
    }

    return realTarget;
}

export class LocalFolderBrowser {
    private allowedRoots: string[];

    constructor(allowedRoots: string[] = config.allowedRoots) {
        this.allowedRoots = allowedRoots.map(r => path.resolve(r));
    }

    getAllowedRoots(): string[] {
        return [...this.allowedRoots];
    }

    listRoots(): Array<{ path: string; name: string }> {
        return this.allowedRoots
            .filter(root => fs.existsSync(root))
            .map(root => {
                const real = fs.realpathSync(root);
                return {
                    path: real,
                    name: path.basename(real) || real
                };
            });
    }

    listFolders(targetPath: string): FolderListing {
        if (!targetPath || typeof targetPath !== 'string') {
            throw new Error('Target path is required.');
        }

        const realTarget = resolveSafeRealPath(targetPath, this.allowedRoots);
        const stats = fs.statSync(realTarget);
        if (!stats.isDirectory()) {
            throw new Error('Path is not a directory.');
        }

        const realRoots = this.allowedRoots.map(r => {
            try {
                return fs.realpathSync(r);
            } catch {
                return path.resolve(r);
            }
        });

        const candidateParent = path.dirname(realTarget);
        const parentPath =
            candidateParent !== realTarget && isPathWithinRoots(candidateParent, realRoots)
                ? candidateParent
                : null;

        const entries = fs.readdirSync(realTarget, { withFileTypes: true });
        const folders: FolderEntry[] = [];

        for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.name === 'node_modules') {
                continue;
            }
            const subPath = path.join(realTarget, entry.name);
            try {
                const realSub = fs.realpathSync(subPath);
                if (!isPathWithinRoots(realSub, realRoots) || isBlockedSystemPath(realSub)) {
                    continue;
                }
                const subStats = fs.statSync(realSub);
                if (!subStats.isDirectory()) {
                    continue;
                }
                const isGitRepo = fs.existsSync(path.join(realSub, '.git'));
                folders.push({
                    name: entry.name,
                    path: realSub,
                    isGitRepo
                });
            } catch {
                // Skip unreadable or broken symlinks
            }
        }

        folders.sort((a, b) => {
            if (a.isGitRepo !== b.isGitRepo) return a.isGitRepo ? -1 : 1;
            return a.name.localeCompare(b.name);
        });

        const isCurrentGitRepo = fs.existsSync(path.join(realTarget, '.git'));

        return {
            currentPath: realTarget,
            parentPath,
            isGitRepo: isCurrentGitRepo,
            folders
        };
    }
}
