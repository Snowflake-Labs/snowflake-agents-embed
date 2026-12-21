import '@servicenow/sdk/global'
import { Role } from '@servicenow/sdk/core'

/** Users who may open the chat and call the agents REST API. */
export const userRole = Role({
    $id: Now.ID['role_user'],
    name: 'x_sfagents.user',
    description: 'Can use Snowflake Agents (Unofficial) chat on workspaces and portals.',
})

/** Admins who tune the write-back ceiling, JWT provider and edge settings. */
export const adminRole = Role({
    $id: Now.ID['role_admin'],
    name: 'x_sfagents.admin',
    description: 'Configures Snowflake Agents (Unofficial).',
    containsRoles: [userRole],
})
