import type { RunbookDefinition } from '../types.js'

/** One campaign from audience to measured result, run by engineering roles. */
export const MULTI_CHANNEL_MARKETING_RUNBOOK: RunbookDefinition = {
  id: 'multi-channel-marketing',
  name: 'Multi-Channel Marketing Campaign',
  goalPrompt:
    'What are you launching, who is the audience, which channels matter, and what does success look like?',
  summary:
    'Plans the audience and message, creates the landing page and assets, automates channel delivery, then measures and reports the result.',
  phases: [
    {
      id: 'plan',
      title: 'Plan the campaign',
      summary: 'Audience, offer and copy before a single asset is produced.',
      checkpoint: true,
      steps: [
        {
          id: 'audience',
          title: 'Define the audience and message',
          detail:
            'Write the campaign brief: audience segments, the problem each feels, the one message, channel fit and the metric that decides success. Goal: {{goal}}',
          roleId: 'engineering-ai-engineer',
          toolNeeds: ['workspace_read'],
        },
        {
          id: 'copy',
          title: 'Draft the campaign copy',
          detail:
            'Write the copy set for every planned channel: headline, short post, email, call to action and one variant to test. Keep claims factual. Goal: {{goal}}',
          roleId: 'engineering-technical-writer',
          toolNeeds: ['workspace_write'],
        },
      ],
    },
    {
      id: 'create',
      title: 'Create the assets',
      summary: 'A landing page and channel visuals that match the brief.',
      checkpoint: true,
      steps: [
        {
          id: 'landing',
          title: 'Build the campaign landing page',
          detail:
            'Build the campaign landing page in the workspace: one promise, one call to action, fast load and a working conversion event. Goal: {{goal}}',
          roleId: 'engineering-frontend-developer',
          toolNeeds: ['workspace_read', 'workspace_write', 'shell', 'browser'],
        },
        {
          id: 'visuals',
          title: 'Produce the visual assets',
          detail:
            'Produce the visual assets the channels need, sized for each placement, with accessible contrast and text that survives a small preview. Goal: {{goal}}',
          roleId: 'engineering-data-visualization-engineer',
          toolNeeds: ['workspace_write', 'browser'],
        },
      ],
    },
    {
      id: 'launch',
      title: 'Launch and measure',
      summary: 'Scheduled delivery, attribution and a dashboard the team can read.',
      checkpoint: true,
      steps: [
        {
          id: 'schedule',
          title: 'Automate scheduling and follow-up',
          detail:
            'Write the delivery plan and the automation that schedules each channel and sends the follow-up. Record how to pause the campaign. Goal: {{goal}}',
          roleId: 'engineering-devops-automator',
          toolNeeds: ['workspace_read', 'workspace_write', 'shell'],
        },
        {
          id: 'attribution',
          title: 'Instrument attribution',
          detail:
            'Add the tracking needed to attribute sign-ups and conversions per channel without collecting more personal data than the brief allows. Goal: {{goal}}',
          roleId: 'engineering-data-engineer',
          toolNeeds: ['workspace_read', 'workspace_write', 'shell'],
        },
        {
          id: 'dashboard',
          title: 'Build the performance dashboard',
          detail:
            'Build a dashboard for reach, click-through, conversion and cost per channel, with the campaign dates marked. Goal: {{goal}}',
          roleId: 'engineering-data-visualization-engineer',
          toolNeeds: ['workspace_write', 'browser'],
        },
      ],
    },
    {
      id: 'review',
      title: 'Review and report',
      summary: 'An independent check of claims and assets, then the result.',
      checkpoint: true,
      steps: [
        {
          id: 'asset-review',
          title: 'Review the campaign assets',
          detail:
            'Check every asset and link for factual claims, accessibility, broken destinations and policy problems. Report blockers with the exact file or URL. Goal: {{goal}}',
          roleId: 'engineering-code-reviewer',
          toolNeeds: ['workspace_read'],
        },
        {
          id: 'report',
          title: 'Report results and next actions',
          detail:
            'Write the campaign report: what ran, the measured result against the success metric, what to keep, what to stop, and the next experiment. Goal: {{goal}}',
          roleId: 'engineering-technical-writer',
          toolNeeds: ['workspace_write'],
        },
      ],
    },
  ],
}
