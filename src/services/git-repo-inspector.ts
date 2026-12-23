import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveGitExecutable } from './exec-resolver.js';
import { isPathWithinRoots, resolveSafeRealPath } from './local-folder-browser.js';

export interface GitInspectionResult {
    repoRoot: string;
    name: string;
    currentBranch: string;
    defaultBranch: string;
    currentBaseCommit: string;
    remoteUrl: string | null;
    githubOwnerRepo: string | null;
    isDirty: boolean;
    dirtyFiles: string[];
    warnings: string[];
    hasOriginRemote: boolean;
    publishingEnabled: boolean;
}

export interface ParsedGitHubUrl {
    normalizedUrl: string;
    owner: string;
    repo: string;
    ownerRepo: string;
}

export function parseGitHubUrl(rawUrl: string): ParsedGitHubUrl | null {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();

    // Reject embedded credentials in HTTPS URLs (e.g., https://user:token@github.com/...)
    if (/^https?:\/\/[^/@]+@/i.test(trimmed)) {
        throw new Error('Security violation: Remote URL must not contain embedded credentials or tokens.');
    }

    // Match HTTPS: https://github.com/owner/repo(.git)?
    const httpsMatch = trimmed.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i);
    if (httpsMatch) {
        const owner = httpsMatch[1];
        const repo = httpsMatch[2];
        return {
            normalizedUrl: `https://github.com/${owner}/${repo}.git`,
            owner,
            repo,
            ownerRepo: `${owner}/${repo}`,
        };
    }

    // Match SSH: git@github.com:owner/repo(.git)?
    const sshMatch = trimmed.match(/^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i);
    if (sshMatch) {
        const owner = sshMatch[1];
        const repo = sshMatch[2];
        return {
            normalizedUrl: `git@github.com:${owner}/${repo}.git`,
            owner,
            repo,
            ownerRepo: `${owner}/${repo}`,
        };
    }

    return null;
}

export function sanitizeRemoteUrl(rawUrl: string): string {
    // Strip any embedded credentials if reading an existing local git remote
    return rawUrl.replace(/^(https?:\/\/)([^/@]+@)/i, '$1').trim();
}

function runGit(args: string[], cwd: string, extraEnv?: Record<string, string>): string {
    return execFileSync(resolveGitExecutable(), args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    }).trim();
}

export function inspectLocalRepository(targetPath: string, allowedRoots: string[]): GitInspectionResult {
    const safeTarget = resolveSafeRealPath(targetPath, allowedRoots);
    const stats = fs.statSync(safeTarget);
    if (!stats.isDirectory()) {
        throw new Error(`Selected path is not a directory: ${safeTarget}`);
    }

    // 1. Resolve actual Git root (handles nested directories inside a repo)
    let repoRootRaw: string;
    try {
        repoRootRaw = runGit(['rev-parse', '--show-toplevel'], safeTarget);
    } catch {
        throw new Error(`Selected folder is not a valid Git repository: ${safeTarget}`);
    }

    const repoRoot = resolveSafeRealPath(repoRootRaw, allowedRoots);

    // 2. Get HEAD commit
    let currentBaseCommit = 'UNBORN';
    const warnings: string[] = [];
    try {
        currentBaseCommit = runGit(['rev-parse', 'HEAD'], repoRoot);
    } catch {
        warnings.push('Repository has no commits yet (unborn HEAD).');
    }

    // 3. Get current branch & default branch
    let currentBranch = '';
    try {
        currentBranch = runGit(['branch', '--show-current'], repoRoot);
    } catch {
        currentBranch = '';
    }

    let defaultBranch = currentBranch || 'main';
    try {
        const originHead = runGit(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], repoRoot);
        if (originHead.startsWith('origin/')) {
            defaultBranch = originHead.slice('origin/'.length);
        }
    } catch {
        // Fallback to currentBranch or 'main'
    }
    if (!currentBranch) {
        currentBranch = defaultBranch;
    }

    // 4. Parse git remote -v for origin
    let remoteUrl: string | null = null;
    let githubOwnerRepo: string | null = null;
    try {
        const remotesOutput = runGit(['remote', '-v'], repoRoot);
        const lines = remotesOutput.split(/\r?\n/).filter(Boolean);
        const originLine = lines.find(l => l.startsWith('origin\t') && l.includes('(fetch)'))
            || lines.find(l => l.startsWith('origin\t'));
        if (originLine) {
            const parts = originLine.split(/\s+/);
            if (parts[1]) {
                remoteUrl = sanitizeRemoteUrl(parts[1]);
                try {
                    const parsed = parseGitHubUrl(remoteUrl);
                    if (parsed) {
                        githubOwnerRepo = parsed.ownerRepo;
                    }
                } catch {
                    // Non-standard or credentialed remote
                }
            }
        }
    } catch {
        // No remotes configured
    }

    const hasOriginRemote = Boolean(remoteUrl);
    if (!hasOriginRemote) {
        warnings.push('No "origin" Git remote configured. GitHub publication will be disabled until a remote is configured.');
    }

    // 5. Check dirty working tree
    let dirtyFiles: string[] = [];
    try {
        const statusOutput = runGit(['status', '--short'], repoRoot);
        dirtyFiles = statusOutput.split(/\r?\n/).filter(l => l.trim().length > 0);
    } catch {
        dirtyFiles = [];
    }

    const isDirty = dirtyFiles.length > 0;
    if (isDirty) {
        warnings.push(`Working tree has ${dirtyFiles.length} uncommitted change(s). NightOwl will not overwrite or discard them.`);
    }

    return {
        repoRoot,
        name: path.basename(repoRoot),
        currentBranch,
        defaultBranch,
        currentBaseCommit,
        remoteUrl,
        githubOwnerRepo,
        isDirty,
        dirtyFiles,
        warnings,
        hasOriginRemote,
        publishingEnabled: Boolean(githubOwnerRepo || remoteUrl),
    };
}

export function cloneGitHubRepository(
    remoteUrl: string,
    managedCloneRoot: string,
    allowedRoots: string[]
): GitInspectionResult {
    const parsed = parseGitHubUrl(remoteUrl);
    if (!parsed) {
        throw new Error('Invalid GitHub repository URL. Expected https://github.com/owner/repo.git or git@github.com:owner/repo.git');
    }

    const resolvedCloneRoot = path.resolve(managedCloneRoot);
    if (!isPathWithinRoots(resolvedCloneRoot, allowedRoots)) {
        throw new Error(`Security violation: Managed clone root ${resolvedCloneRoot} is outside allowed roots.`);
    }

    fs.mkdirSync(resolvedCloneRoot, { recursive: true });
    const safeCloneRoot = resolveSafeRealPath(resolvedCloneRoot, allowedRoots);

    const safeDirName = `${parsed.owner}__${parsed.repo}`.replace(/[^A-Za-z0-9_.-]/g, '_');
    const destPath = path.join(safeCloneRoot, safeDirName);

    if (fs.existsSync(destPath)) {
        throw new Error(`Destination already exists at ${destPath}. Refusing to overwrite existing repository.`);
    }

    try {
        execFileSync(resolveGitExecutable(), ['clone', '--', parsed.normalizedUrl, destPath], {
            cwd: safeCloneRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
                ...process.env,
                GIT_TERMINAL_PROMPT: '0',
            },
            timeout: 120000,
        });
    } catch (err: any) {
        // Clean up partial directory if git clone left an empty/broken folder
        if (fs.existsSync(destPath)) {
            fs.rmSync(destPath, { recursive: true, force: true });
        }
        const stderr = err?.stderr?.toString() || err?.message || 'Unknown git clone error';
        if (/Authentication failed|could not read Username|Permission denied|Repository not found|not found/i.test(stderr)) {
            throw new Error(`Git clone failed (authentication or repository access error): ${stderr.split(/\r?\n/)[0]}`);
        }
        throw new Error(`Git clone failed: ${stderr.split(/\r?\n/)[0]}`);
    }

    return inspectLocalRepository(destPath, allowedRoots);
}
