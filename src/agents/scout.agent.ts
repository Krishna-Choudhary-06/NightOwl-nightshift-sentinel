import { AgentContract } from '@future-agi/omega-core/agent-contract';
import { SonarIssue } from '../integrations/sonar.types';

export interface ScoutInput {
  repositoryPath: string;
}

export interface ScoutOutput {
  selectedIssue: SonarIssue | null;
  reason: string;
}

export const ScoutContract: AgentContract<ScoutInput, ScoutOutput> = {
  name: 'ScoutAgent',
  version: '1.0.0',
};
