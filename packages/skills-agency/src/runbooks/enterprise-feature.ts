import type { RunbookDefinition } from '../types.js'

/** A feature that must survive enterprise review, rollout and observability. */
export const ENTERPRISE_FEATURE_RUNBOOK: RunbookDefinition = {
  id: 'enterprise-feature',
  name: 'Enterprise Feature Build',
  goalPrompt:
    'Which enterprise feature are you shipping, for which customers, and what compliance or rollout constraints apply?',
  summary:
    'Maps the existing system, designs and builds the feature, hardens data handling and access, then rolls it out with SLOs and change notes.',
  phases: [
    {
      id: 'discovery',
      title: 'Discover and design',
      summary: 'Understand the system and write the design before anyone edits code.',
      checkpoint: true,
      steps: [
        {
          id: 'onboard',
          title: 'Map the current system',
          detail:
            'Read the relevant parts of the repository and write a short map of the modules, data stores and boundaries this feature touches. Goal: {{goal}}',
          roleId: 'engineering-codebase-onboarding-engineer',
          toolNeeds: ['workspace_read'],
        },
        {
          id: 'design',
          title: 'Design the feature and its contracts',
          detail:
            'Write the feature design: user-visible behaviour, API and data contracts, failure modes, migration plan and the review gates it must pass. Goal: {{goal}}',
          roleId: 'engineering-software-architect',
          toolNeeds: ['workspace_read', 'workspace_write'],
        },
      ],
    },
    {
      id: 'build',
      title: 'Implement',
      summary: 'Data, service and API in that order, each with tests that fail before the change.',
      checkpoint: true,
      steps: [
        {
          id: 'data',
          title: 'Model the data and migrations',
          detail:
            'Add or change the data model with a forward-only migration, constraints and indexes. Explain how an existing deployment upgrades and how it rolls back. Goal: {{goal}}',
          roleId: 'engineering-database-optimizer',
          toolNeeds: ['workspace_read', 'workspace_write'],
        },
        {
          id: 'service',
          title: 'Implement the service',
          detail:
            'Implement the core service logic behind the design, with unit and integration tests for the happy path and the important failures. Goal: {{goal}}',
          roleId: 'engineering-senior-developer',
          toolNeeds: ['workspace_read', 'workspace_write'],
        },
        {
          id: 'api',
          title: 'Expose and integrate the API',
          detail:
            'Expose the feature through the agreed API, keep the contract exact, and verify one real client integration end to end. Never place a credential in the repository. Goal: {{goal}}',
          roleId: 'engineering-api-platform-engineer',
          toolNeeds: ['workspace_read', 'workspace_write', 'network'],
        },
      ],
    },
    {
      id: 'harden',
      title: 'Harden and review',
      summary: 'Access control, privacy review and an independent code review before rollout.',
      checkpoint: true,
      steps: [
        {
          id: 'access',
          title: 'Add access control',
          detail:
            'Apply least-privilege access control to the new feature and test that an unauthorised caller is refused. Record the roles and what each may do. Goal: {{goal}}',
          roleId: 'engineering-identity-access-engineer',
          toolNeeds: ['workspace_read', 'workspace_write'],
        },
        {
          id: 'privacy',
          title: 'Review privacy and data handling',
          detail:
            'Review what the feature stores about people, where it travels, how long it lives and how it is deleted. List every gap that would block an enterprise security review. Goal: {{goal}}',
          roleId: 'engineering-privacy-engineer',
          toolNeeds: ['workspace_read'],
        },
        {
          id: 'code-review',
          title: 'Review the change',
          detail:
            'Review the whole change for correctness, security, performance and tests. Report blockers first, then suggestions, each with a file and line. Goal: {{goal}}',
          roleId: 'engineering-code-reviewer',
          toolNeeds: ['workspace_read'],
        },
      ],
    },
    {
      id: 'rollout',
      title: 'Roll out',
      summary: 'Repeatable rollout, measurable service levels and honest change notes.',
      checkpoint: true,
      steps: [
        {
          id: 'deploy',
          title: 'Automate staging and rollout',
          detail:
            'Make the feature deployable from CI into staging and then production behind a flag, with a rollback step that was actually exercised. Goal: {{goal}}',
          roleId: 'engineering-devops-automator',
          toolNeeds: ['workspace_read', 'workspace_write', 'shell'],
        },
        {
          id: 'slo',
          title: 'Define SLOs and observability',
          detail:
            'Define the service levels and error budget for the feature, then add the logs, metrics and alerts that answer "is it working?" without guesswork. Goal: {{goal}}',
          roleId: 'engineering-sre',
          toolNeeds: ['workspace_read', 'workspace_write'],
        },
        {
          id: 'notes',
          title: 'Publish the change notes',
          detail:
            'Write the change notes for customers and operators: what changed, who is affected, how to enable it, and how to roll back. Goal: {{goal}}',
          roleId: 'engineering-technical-writer',
          toolNeeds: ['workspace_write'],
        },
      ],
    },
  ],
}
