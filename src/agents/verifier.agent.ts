import { AgentContract } from '@future-agi/omega-core/agent-contract';
import { SonarIssue } from '../integrations/sonar.types';

export interface VerifierInput {
  issue: SonarIssue;
  branchName: string;
}

export interface VerifierOutput {
  verified: boolean;
  reason: string;
}

export const VerifierContract: AgentContract<VerifierInput, VerifierOutput> = {
  name: 'VerifierAgent',
  version: '1.0.0',
};
