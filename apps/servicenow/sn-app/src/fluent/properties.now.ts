import '@servicenow/sdk/global'
import { Property } from '@servicenow/sdk/core'
import { adminRole } from './roles.now'

// Everything an admin tunes per instance. deploy-sn.sh sets the instance-specific values;
// the defaults here are safe: no edge, no write-back, no signing. 'first install' loads them
// once, so an upgrade never resets what an admin (or setup-cert.sh) has set.

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_edge_url'],
    name: 'x_sfagents.edge_url',
    type: 'string',
    value: '',
    description: 'Edge origin that serves the chat, e.g. https://agents.example.com (no path).',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_auth_mode'],
    name: 'x_sfagents.auth_mode',
    type: 'string',
    value: 'external-oauth',
    description: 'Must match the edge SERVICENOW_AUTH_MODE: external-oauth, snowflake-oauth, keypair-service or pat.',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_default_agent'],
    name: 'x_sfagents.default_agent',
    type: 'string',
    value: '',
    description: 'Agent FQN (DB.SCHEMA.AGENT) selected when the page does not name one.',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_allow_record_context'],
    name: 'x_sfagents.allow_record_context',
    type: 'boolean',
    value: true,
    description: 'Send the current record and the author-chosen fields (ACL-filtered) with each question.',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_allow_writeback'],
    name: 'x_sfagents.allow_writeback',
    type: 'boolean',
    value: false,
    description: 'Master switch for write-back. Off: every action is refused.',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_writeback_kinds'],
    name: 'x_sfagents.writeback_kinds',
    type: 'string',
    value: '',
    description: 'Comma-separated kinds allowed on this instance: openRecord, openList, openUrl, addWorkNote, addComment, updateField, createRecord.',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_updatable_fields'],
    name: 'x_sfagents.updatable_fields',
    type: 'string',
    value: '{}',
    description: 'JSON map of table to the fields updateField may set, e.g. {"incident":["urgency","assignment_group"]}.',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_create_tables'],
    name: 'x_sfagents.create_tables',
    type: 'string',
    value: '',
    description: 'Comma-separated tables createRecord may insert into, e.g. incident_task,problem.',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_jwt_provider'],
    name: 'x_sfagents.jwt_provider',
    type: 'string',
    value: '',
    description: 'sys_id of the JWT provider (jwt_provider) that signs Snowflake External OAuth tokens. Set by setup-cert.sh.',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_jwt_user_claim'],
    name: 'x_sfagents.jwt_user_claim',
    type: 'string',
    value: 'user_name',
    description: 'sys_user column sent as the JWT sub: user_name (default), employee_number or email. It must equal the Snowflake LOGIN_NAME. Use email only when users cannot edit it (a write ACL on sys_user.email, or it is mastered by SSO, LDAP or SCIM): a user who can change their own email can sign in to Snowflake as someone else.',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_jwt_ttl_s'],
    name: 'x_sfagents.jwt_ttl_s',
    type: 'integer',
    value: 300,
    description: 'JWT lifetime in seconds (60 to 900).',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_jwt_issuer'],
    name: 'x_sfagents.jwt_issuer',
    type: 'string',
    value: '',
    description: 'JWT iss. Empty: the instance URL. Must equal the Snowflake integration EXTERNAL_OAUTH_ISSUER.',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_snowflake_account_url'],
    name: 'x_sfagents.snowflake_account_url',
    type: 'string',
    value: '',
    description: 'JWT aud: https://<account>.snowflakecomputing.com. Must be in the integration EXTERNAL_OAUTH_AUDIENCE_LIST.',
    roles: { read: [adminRole], write: [adminRole] },
})

Property({
    $meta: { installMethod: 'first install' },
    $id: Now.ID['prop_snowflake_role'],
    name: 'x_sfagents.snowflake_role',
    type: 'string',
    value: '',
    description: 'Snowflake role for the session (scp session:role:<ROLE>). Empty: session:role-any.',
    roles: { read: [adminRole], write: [adminRole] },
})
