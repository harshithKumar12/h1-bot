import type { RunbookDefinition } from '../types.js'

/** Triage to postmortem, with containment and recovery kept separate. */
export const INCIDENT_RESPONSE_RUNBOOK: RunbookDefinition = {
  id: 'incident-response',
  name: 'Incident Response',
  goalPrompt:
    'What is failing, when did it start, who is affected, and what does normal look like?',
  summary:
    'Declares the incident, assesses impact, contains and restores service, verifies recovery, then writes the postmortem. Every phase ends at a checkpoint.',
  phases: [
    {
      id: 'triage',
      title: 'Triage',
      summary: 'Declare the incident and bound the blast radius before changing anything.',
      checkpoint: true,
      steps: [
        {
          id: 'declare',
          title: 'Declare the incident and build the timeline',
          detail:
            'Write the incident record: severity, start time, customer impact, current owner, what is known and what is still unknown. Goal: {{goal}}',
          roleId: 'engineering-incident-response-commander',
          toolNeeds: ['workspace_read'],
        },
        {
          id: 'impact',
          title: 'Assess blast radius',
          detail:
            'Work out which services, regions and customers are affected, and which signals prove it. Do not change anything yet. Goal: {{goal}}',
          roleId: 'engineering-sre',
          toolNeeds: ['workspace_read'],
        },
      ],
    },
    {
      id: 'mitigate',
      title: 'Mitigate',
      summary: 'Stop the bleeding, then restore the service path.',
      checkpoint: true,
      steps: [
        {
          id: 'contain',
          title: 'Contain the failure',
          detail:
            'Stop the failure spreading: disable the failing path, roll back the suspect change or shed load. Record every action with a timestamp. Goal: {{goal}}',
          roleId: 'engineering-devops-automator',
          toolNeeds: ['workspace_read', 'workspace_write', 'shell'],
        },
        {
          id: 'restore',
          title: 'Restore service',
          detail:
            'Restore the service to a known-good state and confirm the customer-facing path works again. Note what is still degraded. Goal: {{goal}}',
          roleId: 'engineering-devops-automator',
          toolNeeds: ['workspace_read', 'workspace_write', 'shell'],
        },
      ],
    },
    {
      id: 'recover',
      title: 'Recover and verify',
      summary: 'Prove data integrity and that the fix holds.',
      checkpoint: true,
      steps: [
        {
          id: 'integrity',
          title: 'Check data integrity',
          detail:
            'Check the data the incident could have touched: missing writes, partial migrations and duplicates. Record what was repaired and what is still suspect. Goal: {{goal}}',
          roleId: 'engineering-database-reliability-engineer',
          toolNeeds: ['workspace_read', 'shell'],
        },
        {
          id: 'verify',
          title: 'Verify recovery',
          detail:
            'Verify recovery against the service level objective: error rate, latency and the key user journeys. Say plainly whether the incident is over. Goal: {{goal}}',
          roleId: 'engineering-sre',
          toolNeeds: ['workspace_read'],
        },
      ],
    },
    {
      id: 'postmortem',
      title: 'Postmortem',
      summary: 'A blameless report and a review that produces owned actions.',
      checkpoint: true,
      steps: [
        {
          id: 'write',
          title: 'Write the incident report',
          detail:
            'Write the blameless postmortem: timeline, impact, detection, response, root cause and contributing factors, with evidence for each claim. Goal: {{goal}}',
          roleId: 'engineering-technical-writer',
          toolNeeds: ['workspace_write'],
        },
        {
          id: 'review',
          title: 'Run the post-incident review',
          detail:
            'Review the response and turn the findings into a short list of owned actions with dates, acceptance checks and the signal that would have caught this earlier. Goal: {{goal}}',
          roleId: 'engineering-incident-response-commander',
          toolNeeds: ['workspace_read'],
        },
      ],
    },
  ],
}
