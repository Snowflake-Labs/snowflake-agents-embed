import { vi } from 'vitest'
import type { CommentInfo, IssueInfo, JiraClient, ProjectSettings } from '../jira/rest.js'

export const ISSUE: IssueInfo = { id: '10007', key: 'SAM1-7', projectId: '10000', projectKey: 'SAM1', summary: 'West revenue', status: 'To Do', labels: [] }

export function fakeJira(opts: { comment?: CommentInfo; settings?: ProjectSettings; granted?: string[]; issue?: IssueInfo } = {}) {
  return {
    getComment: vi.fn(async (): Promise<CommentInfo> => ({ authorType: 'atlassian', ...(opts.comment ?? { authorId: 'u1', text: '/snowflake how did west do?' }) })),
    getIssue: vi.fn(async () => opts.issue ?? ISSUE),
    getProjectSettings: vi.fn(async () => opts.settings ?? { allowWriteback: false, writebackKinds: [] }),
    addComment: vi.fn(async () => '20001'),
    attach: vi.fn(async () => {}),
    permittedFor: vi.fn(async () => new Set(opts.granted ?? [])),
    updateFields: vi.fn(async () => {}),
    createIssue: vi.fn(async () => 'SAM1-8'),
    linkIssues: vi.fn(async () => {}),
    transitions: vi.fn(async () => [{ id: '31', name: 'Finish', to: 'Done' }]),
    transition: vi.fn(async () => {}),
  } satisfies JiraClient
}
