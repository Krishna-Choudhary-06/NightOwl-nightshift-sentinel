import type { AgentContract } from '@future-agi/omega-core/agent-contract';
import { SonarIssue } from '../integrations/sonar.types.js';

export interface FixerInput {
  issue: SonarIssue;
  baseCommit: string;
}

export interface FixerOutput {
  success: boolean;
  branchName: string;
  changedFiles: string[];
  errorMessage?: string;
}

export const FixerContract: AgentContract = {
  id: 'fixer-agent',
  agentId: 'fixer' as any,
  agentName: 'FixerAgent',
  version: '1.0.0',
  fingerprint: 'fixer-fp',
  status: 'ready',
  generatedAt: new Date().toISOString(),
  model: { id: 'gemini-3.5-flash', status: 'declared' },
  modalities: [],
  tools: [],
  skills: [],
  handoffs: [],
  memory: { enabled: false, scopes: [], kinds: [], sharedBlockIds: [], writesUserMessages: false, writesAssistantMessages: false },
  learning: { mode: 'off' as any, scopes: [], reviewRequiredFor: [] },
  sandbox: { mode: 'none' },
  permissions: { maxRisk: 'none', approvalRequiredTools: [], permissionRequirements: [], authRequirements: [], evidenceRequiredTools: [], dataClasses: [] },
  issues: []
};
