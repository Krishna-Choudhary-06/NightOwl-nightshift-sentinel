import { GitRunner } from '../../src/integrations/git.runner';
import fs from 'fs';
import path from 'path';
test('worktree creation and file detection', () => {
    const runner = new GitRunner();
    const branchName = 'test-repair-branch';
    const worktreeDir = 'tmp-worktree';
    try {
        const fullPath = runner.createWorktree(branchName, worktreeDir);
        expect(fs.existsSync(fullPath)).toBe(true);
        // Create a dummy file
        fs.writeFileSync(path.join(fullPath, 'test.txt'), 'hello');
        const changed = runner.getChangedFiles(fullPath);
        expect(changed).toContain('test.txt');
        runner.cleanupWorktree(worktreeDir, branchName);
        expect(fs.existsSync(fullPath)).toBe(false);
    }
    finally {
        // Ensure cleanup happens even if test fails
        try {
            if (fs.existsSync(worktreeDir)) {
                // Need to force remove if cleanup failed
                fs.rmSync(worktreeDir, { recursive: true, force: true });
            }
        }
        catch (e) { }
    }
});
