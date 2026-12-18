import '@servicenow/sdk/global'
import { Acl, ReferenceColumn, StringColumn, Table } from '@servicenow/sdk/core'
import { adminRole } from './roles.now'

/** One row per write-back attempt, applied or refused. Written by SnowflakeAgentsService only. */
export const x_sfagents_action_log = Table({
    name: 'x_sfagents_action_log',
    label: 'Snowflake Agents action log',
    display: 'kind',
    schema: {
        user: ReferenceColumn({ label: 'User', referenceTable: 'sys_user' }),
        kind: StringColumn({ label: 'Kind', maxLength: 40 }),
        target_table: StringColumn({ label: 'Table', maxLength: 80 }),
        target_sys_id: StringColumn({ label: 'Record sys_id', maxLength: 32 }),
        outcome: StringColumn({ label: 'Outcome', maxLength: 16, choices: { applied: 'Applied', refused: 'Refused' } }),
        detail: StringColumn({ label: 'Detail', maxLength: 255 }),
    },
})

Acl({
    $id: Now.ID['acl_action_log_read'],
    type: 'record',
    operation: 'read',
    table: 'x_sfagents_action_log',
    roles: [adminRole],
    description: 'Only Snowflake Agents admins read the action log.',
})
