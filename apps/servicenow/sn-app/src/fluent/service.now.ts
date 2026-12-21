import '@servicenow/sdk/global'
import { Acl, RestApi, ScriptInclude } from '@servicenow/sdk/core'
import { userRole } from './roles.now'

ScriptInclude({
    $id: Now.ID['si_service'],
    name: 'SnowflakeAgentsService',
    script: Now.include('../server/script-includes/SnowflakeAgentsService.js'),
    description: 'Config, record context, JWT signing and write-back for the Snowflake Agents bridge page.',
    accessibleFrom: 'package_private',
})

const restAcl = Acl({
    $id: Now.ID['acl_rest'],
    type: 'rest_endpoint',
    name: 'x_sfagents.agents',
    operation: 'execute',
    roles: [userRole],
    description: 'Only Snowflake Agents users call the agents API.',
})

// Each handler runs as the signed-in user; the bridge page sends the session's X-UserToken.
// Fluent needs literal scripts here (no helper calls), so each route spells its handler out.
RestApi({
    $id: Now.ID['rest_agents'],
    name: 'Snowflake Agents',
    serviceId: 'agents',
    consumes: 'application/json',
    produces: 'application/json',
    enforceAcl: [restAcl],
    routes: [
        {
            $id: Now.ID['route_config'],
            name: 'config',
            path: '/config',
            method: 'GET',
            script: `(function process(request, response) {
    var r = new SnowflakeAgentsService().config()
    response.setStatus(r.status)
    response.setBody(r.body)
})(request, response)`,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['route_context'],
            name: 'context',
            path: '/context',
            method: 'GET',
            script: `(function process(request, response) {
    var q = request.queryParams
    var r = new SnowflakeAgentsService().context(String(q.table || ''), String(q.sys_id || ''), String(q.fields || ''))
    response.setStatus(r.status)
    response.setBody(r.body)
})(request, response)`,
            parameters: [
                { $id: Now.ID['param_table'], name: 'table' },
                { $id: Now.ID['param_sys_id'], name: 'sys_id' },
                { $id: Now.ID['param_fields'], name: 'fields' },
            ],
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['route_jwt'],
            name: 'jwt',
            path: '/jwt',
            method: 'POST',
            script: `(function process(request, response) {
    var r = new SnowflakeAgentsService().jwt()
    response.setStatus(r.status)
    response.setBody(r.body)
})(request, response)`,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['route_action'],
            name: 'action',
            path: '/action',
            method: 'POST',
            script: `(function process(request, response) {
    var r = new SnowflakeAgentsService().action(request.body ? request.body.data : null)
    response.setStatus(r.status)
    response.setBody(r.body)
})(request, response)`,
            enforceAcl: [restAcl],
        },
    ],
})
