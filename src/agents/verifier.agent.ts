import type { AgentContract } from '@future-agi/omega-core/agent-contract';
import { SonarIssue } from '../integrations/sonar.types.js';

export interface VerifierInput {
  issue: SonarIssue;
  branchName: string;
}

export interface VerifierOutput {
  verified: boolean;
  reason: string;
}

export const VerifierContract: AgentContract = {
  id: 'verifier-agent',
  agentId: 'verifier' as any,
  agentName: 'VerifierAgent',
  version: '1.0.0',
  fingerprint: 'verifier-fp',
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
