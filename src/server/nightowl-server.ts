import path from 'node:path';
import { config } from '../config/env.js';
import { SonarClient } from '../integrations/sonar.client.js';
import { RunFileLogger } from '../logging/run-file-logger.js';
import { IssuePolicy } from '../safety/issue-policy.js';
import { runContinuousRepairWorker } from '../services/continuous-worker.js';
import { recoverInterruptedRuns } from '../services/crash-recovery.js';
import { cloneGitHubRepository, inspectLocalRepository } from '../services/git-repo-inspector.js';
import { LocalFolderBrowser } from '../services/local-folder-browser.js';
import { RegisteredRepository, RepositoryRegistry } from '../services/repository-registry.js';
import { RepairLedger } from '../state/repair-ledger.js';

interface Request {
    url?: string;
    method?: string;
    body?: any;
}

interface Response {
    status(code: number): Response;
    json(data: any): void;
    setHeader(name: string, value: string): Response;
    end(data?: string): void;
}

export class NightOwlServer {
    private registry: RepositoryRegistry;
    private ledger: RepairLedger;
    private browser: LocalFolderBrowser;
    private allowedRoots: string[];
    private managedCloneRoot: string;

    private runStatus: {
        active: boolean;
        runId: string | null;
        state: 'IDLE' | 'RUNNING' | 'PAUSED' | 'STOPPED';
        currentIssue: string | null;
        stage: string;
        startTime: string | null;
        repositoryId: string | null;
        mode: 'SIMULATION' | 'REAL';
        maxConcurrent: number;
        durationHours: number;
    } = {
        active: false,
        runId: null,
        state: 'IDLE',
        currentIssue: null,
        stage: 'None',
        startTime: null,
        repositoryId: null,
        mode: 'SIMULATION',
        maxConcurrent: 1,
        durationHours: 6,
    };

    private logs: Array<{ timestamp: string; message: string; level: string }> = [
        { timestamp: new Date().toISOString(), message: 'NightOwl system initialized.', level: 'INFO' }
    ];

    private initPromise: Promise<void> | null = null;
    private activeWorkerPromise: Promise<void> | null = null;
    private sonarIssueCache: Map<string, { fetchedAt: number; issues: any[] }> = new Map();
    private readonly sonarCacheTtlMs = 30_000;

    private async getCachedIssues(projectKey: string, organization: string | null): Promise<any[]> {
        const now = Date.now();
        const cached = this.sonarIssueCache.get(projectKey);
        if (cached && now - cached.fetchedAt < this.sonarCacheTtlMs) {
            return cached.issues;
        }
        const client = new SonarClient({
            projectKey,
            organization: organization || undefined,
        });
        const issues = await client.getUnresolvedIssues(projectKey);
        this.sonarIssueCache.set(projectKey, { fetchedAt: now, issues });
        return issues;
    }

    constructor(options: {
        registryPath?: string;
        ledgerPath?: string;
        allowedRoots?: string[];
        managedCloneRoot?: string;
    } = {}) {
        this.allowedRoots = (options.allowedRoots ?? config.allowedRoots).map(r => path.resolve(r));
        this.managedCloneRoot = path.resolve(options.managedCloneRoot ?? config.managedCloneRoot);
        this.registry = new RepositoryRegistry(
            options.registryPath ?? path.join(process.cwd(), 'state', 'repositories.json'),
            this.allowedRoots
        );
        this.ledger = new RepairLedger(
            options.ledgerPath ?? path.resolve(process.cwd(), 'state', 'repair-ledger.json')
        );
        this.browser = new LocalFolderBrowser(this.allowedRoots);
    }

    async waitForActiveRun(): Promise<void> {
        if (this.activeWorkerPromise) {
            await this.activeWorkerPromise;
        }
    }

    private ensureInit(): Promise<void> {
        if (!this.initPromise) {
            this.initPromise = this.registry
                .init()
                .then(() =>
                    recoverInterruptedRuns({
                        ledger: this.ledger,
                        onLog: (msg, lvl) => this.addLog(msg, lvl),
                    })
                )
                .then(() => undefined)
                .catch(() => {});
        }
        return this.initPromise;
    }

    addLog(message: string, level = 'INFO') {
        this.logs.push({ timestamp: new Date().toISOString(), message, level });
        if (this.logs.length > 500) this.logs.shift();
    }

    private async discoverSonarForRepo(repo: RegisteredRepository) {
        try {
            const client = new SonarClient({ organization: repo.sonarOrganization || undefined });
            const discovery = await client.discoverProjectsForGitHubRepo(repo.githubOwnerRepo);

            let updatedRepo = repo;
            if (discovery.status === 'connected' && discovery.matchedProject) {
                updatedRepo = await this.registry.updateSonarMapping(repo.id, {
                    sonarOrganization: discovery.matchedProject.organization,
                    sonarProjectKey: discovery.matchedProject.key,
                    sonarProjectUrl: discovery.matchedProject.projectUrl,
                    sonarConnectionStatus: 'connected',
                });
                this.addLog(`SonarCloud project connected for ${repo.name}: ${discovery.matchedProject.key}`, 'INFO');
            } else {
                updatedRepo = await this.registry.updateSonarMapping(repo.id, {
                    sonarOrganization: discovery.organization,
                    sonarProjectKey: null,
                    sonarProjectUrl: null,
                    sonarConnectionStatus: discovery.status,
                });
                this.addLog(`SonarCloud discovery for ${repo.name}: ${discovery.message}`, 'WARN');
            }

            return { repository: updatedRepo, sonarDiscovery: discovery };
        } catch (err: any) {
            const status = err?.message?.includes('configuration missing') ? 'unconfigured' : 'unavailable';
            const updatedRepo = await this.registry.updateSonarMapping(repo.id, {
                sonarOrganization: null,
                sonarProjectKey: null,
                sonarProjectUrl: null,
                sonarConnectionStatus: status,
            });
            return {
                repository: updatedRepo,
                sonarDiscovery: {
                    status,
                    organization: null,
                    candidates: [],
                    allProjects: [],
                    message: err?.message || 'SonarCloud configuration missing.',
                },
            };
        }
    }

    async handleRequest(req: Request, res: Response) {
        await this.ensureInit();
        const rawUrl = req.url || '/';
        const parsedUrl = new URL(rawUrl, 'http://localhost');
        const urlPath = parsedUrl.pathname;
        const method = (req.method || 'GET').toUpperCase();

        try {
            if (urlPath === '/api/sonar/projects' && method === 'GET') {
                try {
                    const client = new SonarClient();
                    const projects = await client.listAccessibleProjects();
                    res.json({ projects });
                } catch (err: any) {
                    res.status(400).json({ error: err.message, projects: [] });
                }
                return;
            }

            if (urlPath === '/api/local-roots' && method === 'GET') {
                res.json({ roots: this.browser.listRoots() });
                return;
            }

            if (urlPath === '/api/local-folders' && method === 'GET') {
                const targetPath = parsedUrl.searchParams.get('path') || this.browser.listRoots()[0]?.path || '';
                if (!targetPath) {
                    res.status(400).json({ error: 'No allowed root directory available.' });
                    return;
                }
                try {
                    const listing = this.browser.listFolders(targetPath);
                    res.json(listing);
                } catch (err: any) {
                    const statusCode = err?.message?.includes('Security violation') ? 403 : 400;
                    res.status(statusCode).json({ error: err.message });
                }
                return;
            }

            if (urlPath === '/api/repositories/local/inspect' && method === 'POST') {
                const targetPath = req.body?.path;
                if (!targetPath) {
                    res.status(400).json({ error: 'Missing path' });
                    return;
                }
                try {
                    const inspection = inspectLocalRepository(targetPath, this.allowedRoots);
                    const duplicate = this.registry.findDuplicate(inspection.repoRoot, inspection.remoteUrl);
                    res.json({ inspection, duplicate: duplicate || null });
                } catch (err: any) {
                    const statusCode = err?.message?.includes('Security violation') ? 403 : 400;
                    res.status(statusCode).json({ error: err.message });
                }
                return;
            }

            if (urlPath === '/api/repositories/local' && method === 'POST') {
                const targetPath = req.body?.path;
                if (!targetPath) {
                    res.status(400).json({ error: 'Missing local repository path' });
                    return;
                }
                try {
                    const inspection = inspectLocalRepository(targetPath, this.allowedRoots);
                    const repoName = (req.body?.name && String(req.body.name).trim()) || inspection.name;
                    const remoteUrl = inspection.remoteUrl || (req.body?.remoteUrl ? String(req.body.remoteUrl).trim() : null);

                    const repo = await this.registry.registerUnifiedRepository({
                        name: repoName,
                        sourceType: 'local',
                        localPath: inspection.repoRoot,
                        remoteUrl,
                        githubOwnerRepo: inspection.githubOwnerRepo,
                        defaultBranch: inspection.defaultBranch,
                        currentBaseCommit: inspection.currentBaseCommit,
                    });

                    this.addLog(`Registered local repository: ${repo.name} (${repo.localPath})`, 'INFO');
                    const { repository, sonarDiscovery } = await this.discoverSonarForRepo(repo);
                    res.json({ repository, inspection, sonarDiscovery });
                } catch (err: any) {
                    const statusCode = err?.message?.includes('Security violation') ? 403 : 400;
                    res.status(statusCode).json({ error: err.message });
                }
                return;
            }

            if (urlPath === '/api/repositories/clone' && method === 'POST') {
                const remoteUrl = req.body?.remoteUrl;
                if (!remoteUrl) {
                    res.status(400).json({ error: 'Missing GitHub repository URL' });
                    return;
                }
                try {
                    const existingDup = this.registry.findDuplicate(
                        path.join(this.managedCloneRoot, '__placeholder__'),
                        remoteUrl
                    );
                    if (existingDup) {
                        res.status(409).json({ error: `Repository is already registered as "${existingDup.name}".` });
                        return;
                    }

                    const inspection = cloneGitHubRepository(remoteUrl, this.managedCloneRoot, this.allowedRoots);
                    const repoName = (req.body?.name && String(req.body.name).trim()) || inspection.name;

                    const repo = await this.registry.registerUnifiedRepository({
                        name: repoName,
                        sourceType: 'github-clone',
                        localPath: inspection.repoRoot,
                        remoteUrl: inspection.remoteUrl,
                        githubOwnerRepo: inspection.githubOwnerRepo,
                        defaultBranch: inspection.defaultBranch,
                        currentBaseCommit: inspection.currentBaseCommit,
                    });

                    this.addLog(`Cloned and registered repository: ${repo.name} -> ${repo.localPath}`, 'INFO');
                    const { repository, sonarDiscovery } = await this.discoverSonarForRepo(repo);
                    res.json({ repository, inspection, sonarDiscovery });
                } catch (err: any) {
                    const msg = err?.message || 'Clone failed';
                    const statusCode = msg.includes('Security violation') ? 403 : msg.includes('already exists') || msg.includes('Duplicate') ? 409 : 400;
                    this.addLog(`GitHub clone failed: ${msg}`, 'ERROR');
                    res.status(statusCode).json({ error: msg });
                }
                return;
            }

            const pathParts = urlPath.split('/');
            const isRepoSubRoute = pathParts.length === 5 && pathParts[1] === 'api' && pathParts[2] === 'repositories' && pathParts[3].length > 0;
            if (isRepoSubRoute && pathParts[4] === 'sonar' && method === 'POST') {
                const repoId = decodeURIComponent(pathParts[3]);
                const repo = this.registry.getRepository(repoId);
                if (!repo) {
                    res.status(404).json({ error: 'Repository not found' });
                    return;
                }

                if (req.body?.action === 'rediscover') {
                    const result = await this.discoverSonarForRepo(repo);
                    res.json(result);
                    return;
                }

                const projectKey = req.body?.sonarProjectKey;
                if (!projectKey) {
                    res.status(400).json({ error: 'Missing sonarProjectKey' });
                    return;
                }
                const org = req.body?.sonarOrganization || config.sonarOrganization || null;
                const projectUrl = `${config.sonarHostUrl.replace(/\/+$/, '')}/project/overview?id=${encodeURIComponent(projectKey)}`;
                const updated = await this.registry.updateSonarMapping(repoId, {
                    sonarOrganization: org,
                    sonarProjectKey: projectKey,
                    sonarProjectUrl: projectUrl,
                    sonarConnectionStatus: 'connected',
                });
                this.addLog(`Mapped SonarCloud project ${projectKey} to ${updated.name}`, 'INFO');
                res.json({ repository: updated });
                return;
            }

            if (isRepoSubRoute && pathParts[4] === 'remote' && method === 'POST') {
                const repoId = decodeURIComponent(pathParts[3]);
                const remoteUrl = req.body?.remoteUrl;
                if (!remoteUrl) {
                    res.status(400).json({ error: 'Missing remoteUrl' });
                    return;
                }
                try {
                    const updated = await this.registry.updateRemoteUrl(repoId, remoteUrl);
                    this.addLog(`Updated GitHub remote for ${updated.name}: ${updated.remoteUrl}`, 'INFO');
                    const result = await this.discoverSonarForRepo(updated);
                    res.json(result);
                } catch (err: any) {
                    res.status(400).json({ error: err.message });
                }
                return;
            }

            if (urlPath === '/api/overview') {
                const repos = this.registry.listRepositories();
                const selectedRepoId = parsedUrl.searchParams.get('repositoryId') || this.runStatus.repositoryId;
                const selectedRepo = selectedRepoId ? this.registry.getRepository(selectedRepoId) : undefined;

                let issues: any[] = [];
                if (selectedRepo?.sonarProjectKey) {
                    try {
                        issues = await this.getCachedIssues(selectedRepo.sonarProjectKey, selectedRepo.sonarOrganization);
                    } catch (e: any) {
                        this.addLog(`SonarQube fetch error for ${selectedRepo.name}: ${e.message}`, 'WARN');
                    }
                }

                const history = await this.ledger.list();
                const triaged = issues.map(iss => IssuePolicy.triage(iss));
                const eligible = triaged.filter(t => t.isSafe).length;
                const rejected = triaged.filter(t => !t.isSafe).length;
                const successful = history.filter(h => h.status === 'local_checks_passed').length;
                const failed = history.filter(h => h.status === 'failed' || h.status === 'rejected').length;

                res.json({
                    totalRepositories: repos.length,
                    totalIssues: issues.length,
                    eligibleIssues: eligible,
                    rejectedIssues: rejected,
                    successfulRepairs: successful,
                    failedRepairs: failed,
                    activeRun: this.runStatus,
                    selectedRepository: selectedRepo || null,
                });
            } else if (urlPath === '/api/repositories') {
                if (method === 'POST') {
                    const body = req.body || {};
                    if (!body.name || !body.localPath || !body.remoteUrl) {
                        res.status(400).json({ error: 'Missing name, localPath, or remoteUrl' });
                        return;
                    }
                    const repo = await this.registry.registerRepository(body.name, body.localPath, body.remoteUrl, body.branch || 'main');
                    this.addLog(`Registered repository: ${body.name}`, 'INFO');
                    res.json(repo);
                } else {
                    res.json(this.registry.listRepositories());
                }
            } else if (urlPath === '/api/issues') {
                const selectedRepoId = parsedUrl.searchParams.get('repositoryId') || this.runStatus.repositoryId;
                const selectedRepo = selectedRepoId ? this.registry.getRepository(selectedRepoId) : undefined;
                if (!selectedRepo || !selectedRepo.sonarProjectKey) {
                    res.json([]);
                    return;
                }
                try {
                    const issues = await this.getCachedIssues(selectedRepo.sonarProjectKey, selectedRepo.sonarOrganization);
                    const results = issues.map(issue => {
                        const triage = IssuePolicy.triage(issue);
                        return {
                            ...issue,
                            isSafe: triage.isSafe,
                            rejectionReason: triage.reason,
                        };
                    });
                    res.json(results);
                } catch {
                    res.json([]);
                }
            } else if (urlPath === '/api/history') {
                const history = await this.ledger.list();
                res.json(history);
            } else if (urlPath === '/api/control') {
                const action = req.body?.action;
                if (action === 'start') {
                    if (this.runStatus.active || this.runStatus.state === 'RUNNING' || this.runStatus.state === 'PAUSED') {
                        res.status(409).json({ error: 'A repair run is already active or paused. Stop it before starting a new run.' });
                        return;
                    }
                    const repoId = req.body?.repositoryId;
                    const repo = repoId ? this.registry.getRepository(repoId) : undefined;
                    if (!repo) {
                        res.status(400).json({ error: 'Valid repository ID required to start.' });
                        return;
                    }
                    const mode: 'SIMULATION' | 'REAL' = req.body?.mode === 'REAL' ? 'REAL' : 'SIMULATION';
                    if (!repo.sonarProjectKey) {
                        res.status(400).json({ error: `Repository "${repo.name}" has no mapped SonarCloud project.` });
                        return;
                    }
                    if (mode === 'REAL' && !repo.remoteUrl) {
                        res.status(400).json({ error: `Repository "${repo.name}" has no GitHub remote configured for Real Repair.` });
                        return;
                    }

                    const runId = `run-${Date.now()}`;
                    this.runStatus = {
                        active: true,
                        runId,
                        state: 'RUNNING',
                        currentIssue: null,
                        stage: 'DISCOVERY',
                        startTime: new Date().toISOString(),
                        repositoryId: repo.id,
                        mode,
                        maxConcurrent: req.body?.maxConcurrent || 1,
                        durationHours: req.body?.durationHours || 6,
                    };
                    this.addLog(`Run started: ${runId} on ${repo.name} (${mode})`, 'INFO');

                    // Execute continuous worker asynchronously without blocking HTTP response
                    this.activeWorkerPromise = runContinuousRepairWorker({
                        runId,
                        repository: repo,
                        mode,
                        maxRepairsPerRun: req.body?.maxRepairsPerRun || config.maxRepairsPerRun,
                        pollIntervalMinutes: req.body?.pollIntervalMinutes || config.pollIntervalMinutes,
                        durationHours: this.runStatus.durationHours,
                        onLog: (msg, level) => this.addLog(msg, level),
                        onStage: (stage, currentIssue) => {
                            this.runStatus.stage = stage;
                            if (currentIssue !== undefined) this.runStatus.currentIssue = currentIssue;
                        },
                        shouldStop: () => this.runStatus.state === 'STOPPED' || !this.runStatus.active,
                        shouldPause: () => this.runStatus.state === 'PAUSED',
                    })
                        .then(() => {
                            if (this.runStatus.state === 'RUNNING') {
                                this.runStatus.active = false;
                                this.runStatus.state = 'IDLE';
                            }
                        })
                        .catch((err: any) => {
                            this.addLog(`Run failed: ${err?.message || err}`, 'ERROR');
                            this.runStatus.active = false;
                            this.runStatus.state = 'STOPPED';
                            this.runStatus.stage = 'FAILED';
                        });
                } else if (action === 'pause') {
                    if (this.runStatus.state === 'RUNNING') {
                        this.runStatus.state = 'PAUSED';
                        this.addLog(`Run paused: ${this.runStatus.runId}`, 'INFO');
                    }
                } else if (action === 'resume') {
                    if (this.runStatus.state === 'PAUSED') {
                        this.runStatus.state = 'RUNNING';
                        this.addLog(`Run resumed: ${this.runStatus.runId}`, 'INFO');
                    }
                } else if (action === 'stop') {
                    this.runStatus.active = false;
                    this.runStatus.state = 'STOPPED';
                    this.addLog(`Run stopped: ${this.runStatus.runId}`, 'INFO');
                }
                res.json({ success: true, runStatus: this.runStatus });
            } else if (urlPath === '/api/logs') {
                const runId = parsedUrl.searchParams.get('runId');
                if (runId) {
                    res.json(RunFileLogger.readRunLog(runId));
                    return;
                }
                res.json(this.logs);
            } else {
                res.status(404).json({ error: 'Not Found' });
            }
        } catch (error: any) {
            console.error(`Error handling ${urlPath}:`, error);
            res.status(500).json({ error: error.message || 'Internal Server Error' });
        }
    }
}
