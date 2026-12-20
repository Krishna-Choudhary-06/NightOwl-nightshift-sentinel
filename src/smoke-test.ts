import { AgentWorkflowRunner } from '@future-agi/omega-core/workflow';
import { AgentContract } from '@future-agi/omega-core/agent-contract';

async function runSmokeTest() {
  console.log('Testing Omega Workflow definition...');
  
  // Verify AgentWorkflowRunner exists
  const runner = new AgentWorkflowRunner({
      agents: []
  });
  console.log('AgentWorkflowRunner instantiated:', !!runner);
  
  const contract: AgentContract = { 
    id: 'test', 
    agentId: 'test' as any, 
    agentName: 'Test', 
    fingerprint: 'fp', 
    status: 'declared' as any, 
    generatedAt: 'now', 
    model: { id: 'test', status: 'declared' }, 
    modalities: [], 
    tools: [], 
    skills: [], 
    handoffs: [], 
    memory: { enabled: false, scopes: [], kinds: [], sharedBlockIds: [], writesUserMessages: false, writesAssistantMessages: false }, 
    learning: { mode: 'off' as any, scopes: [], reviewRequiredFor: [] }, 
    sandbox: { mode: 'unspecified' }, 
    permissions: { maxRisk: 'none', approvalRequiredTools: [], permissionRequirements: [], authRequirements: [], evidenceRequiredTools: [], dataClasses: [] }, 
    issues: [] 
  };
  console.log('AgentContract identified:', !!contract);
}

runSmokeTest().catch(console.error);
