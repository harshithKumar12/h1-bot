import type { RunbookDefinition } from '../types.js'

/** Idea to shipped MVP: scope, skeleton, build, review, release. */
export const STARTUP_MVP_RUNBOOK: RunbookDefinition = {
  id: 'startup-mvp',
  name: 'Startup MVP Build',
  goalPrompt:
    'What are you building, who is it for, and what must be working at the end of this MVP?',
  summary:
    'Takes an MVP goal through validation and architecture, a working build, an independent review, and a release check. Each phase ends at a checkpoint you approve.',
  phases: [
    {
      id: 'validate',
      title: 'Validate and scope',
      summary: 'Turn the goal into a testable scope and an architecture the rest of the run can build against.',
      checkpoint: true,
      steps: [
        {
          id: 'scope',
          title: 'Scope the MVP',
          detail:
            'Turn this goal into a smallest shippable scope: the user, the one problem, in-scope and out-of-scope features, and acceptance checks. Goal: {{goal}}',
          roleId: 'engineering-software-architect',
          toolNeeds: ['workspace_read'],
        },
        {
          id: 'architecture',
          title: 'Define the architecture',
          detail:
            'Write an architecture note for the scoped MVP: components, data model, API boundaries, the riskiest assumption, and the first vertical slice. Goal: {{goal}}',
          roleId: 'engineering-backend-architect',
          toolNeeds: ['workspace_read', 'workspace_write'],
        },
      ],
    },
    {
      id: 'build',
      title: 'Build the MVP',
      summary: 'Build the smallest working product in the bot workspace, then protect the front door.',
      checkpoint: true,
      steps: [
        {
          id: 'skeleton',
          title: 'Build the walking skeleton',
          detail:
            'Create the running skeleton with one end-to-end path a user can exercise. Keep it minimal and leave runnable checks behind. Goal: {{goal}}',
          roleId: 'engineering-rapid-prototyper',
          toolNeeds: ['workspace_read', 'workspace_write', 'shell'],
        },
        {
          id: 'frontend',
          title: 'Build the core interface',
          detail:
            'Build the main user interface for the MVP, wire it to the skeleton, and verify the primary flow in a browser. Goal: {{goal}}',
          roleId: 'engineering-frontend-developer',
          toolNeeds: ['workspace_read', 'workspace_write', 'shell', 'browser'],
        },
        {
          id: 'access',
          title: 'Secure sign-up and access',
          detail:
            'Add the minimum viable authentication and authorization for the scoped MVP. Document the trust boundary and any secret the operator must provide. Goal: {{goal}}',
          roleId: 'engineering-identity-access-engineer',
          toolNeeds: ['workspace_read', 'workspace_write'],
        },
      ],
    },
    {
      id: 'review',
      title: 'Review and document',
      summary: 'Have someone other than the builder read the work, then leave an operator guide.',
      checkpoint: true,
      steps: [
        {
          id: 'review',
          title: 'Review the MVP',
          detail:
            'Review the MVP for correctness, security, maintainability and missing tests. Report blockers with file and line, then the fixes you would require before release. Goal: {{goal}}',
          roleId: 'engineering-code-reviewer',
          toolNeeds: ['workspace_read'],
        },
        {
          id: 'docs',
          title: 'Write the operator guide',
          detail:
            'Write a short README for this MVP: how to run it, configure it, the main flow, known limits, and what to check after a deploy. Goal: {{goal}}',
          roleId: 'engineering-technical-writer',
          toolNeeds: ['workspace_write'],
        },
      ],
    },
    {
      id: 'ship',
      title: 'Prepare the release',
      summary: 'Make the build repeatable and decide honestly whether it is ready.',
      checkpoint: true,
      steps: [
        {
          id: 'release',
          title: 'Automate the release path',
          detail:
            'Add the scripts or CI steps that build and verify this MVP from a clean checkout, and record the release command in the repository. Goal: {{goal}}',
          roleId: 'engineering-devops-automator',
          toolNeeds: ['workspace_read', 'workspace_write', 'shell'],
        },
        {
          id: 'readiness',
          title: 'Gate production readiness',
          detail:
            'Check the MVP against a production-readiness list: build, tests, secrets, error reporting, backups and rollback. Give a GO or NO-GO with evidence for each item. Goal: {{goal}}',
          roleId: 'engineering-sre',
          toolNeeds: ['workspace_read'],
        },
      ],
    },
  ],
}
