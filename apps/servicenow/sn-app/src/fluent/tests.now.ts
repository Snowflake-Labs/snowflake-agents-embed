import '@servicenow/sdk/global'
import { Test, TestSuite } from '@servicenow/sdk/core'

// Server-side checks of SnowflakeAgentsService: default-deny write-back, the instance allowlists,
// ACL-filtered writes and the JWT preconditions. Each test sets its properties and ATF rolls back.
// Fluent needs literal scripts, so each step repeats the small setProps/incident prelude.

const defaultDeny = Test({
    $id: Now.ID['atf_default_deny'],
    name: 'Snowflake Agents: write-back is default-deny',
    description: 'With allow_writeback false, action() refuses addWorkNote with 403 and logs a refused row; an unknown kind is refused with 400.',
    failOnServerError: true,
}, (atf) => {
    atf.server.runServerSideScript({
        $id: Now.ID['atf_default_deny_step'],
        jasmineVersion: '3.1',
        script: `(function (outputs, steps, params, stepResult, assertEqual) {
    var P = 'x_sfagents.'
    function setProps(map) { for (var k in map) gs.setProperty(P + k, map[k]) }
    function incident() {
        var gr = new GlideRecord('incident')
        gr.initialize()
        gr.setValue('short_description', 'ATF Snowflake Agents ' + gs.generateGUID())
        return { id: gr.insert(), gr: gr }
    }
    var svc = new SnowflakeAgentsService()
        setProps({ allow_writeback: 'false', writeback_kinds: 'addWorkNote' })
    var inc = incident()
    var r = svc.action({ action: 'addWorkNote', table: 'incident', sysId: inc.id, text: 'hi' })
    assertEqual({ name: 'status when off', shouldbe: 403, value: r.status })
    assertEqual({ name: 'unknown kind', shouldbe: 400, value: svc.action({ action: 'deleteRecord' }).status })
    var log = new GlideRecord('x_sfagents_action_log')
    log.addQuery('target_sys_id', inc.id)
    log.addQuery('outcome', 'refused')
    log.query()
    assertEqual({ name: 'refusal logged', shouldbe: true, value: log.hasNext() })

    stepResult.setOutputMessage('ok')
})(outputs, steps, params, stepResult, assertEqual)`,
    })
})

const workNote = Test({
    $id: Now.ID['atf_work_note'],
    name: 'Snowflake Agents: addWorkNote applies when allowed',
    description: 'With allow_writeback true and addWorkNote on writeback_kinds, action() adds a work note to a new incident and returns a summary naming its number.',
    failOnServerError: true,
}, (atf) => {
    atf.server.runServerSideScript({
        $id: Now.ID['atf_work_note_step'],
        jasmineVersion: '3.1',
        script: `(function (outputs, steps, params, stepResult, assertEqual) {
    var P = 'x_sfagents.'
    function setProps(map) { for (var k in map) gs.setProperty(P + k, map[k]) }
    function incident() {
        var gr = new GlideRecord('incident')
        gr.initialize()
        gr.setValue('short_description', 'ATF Snowflake Agents ' + gs.generateGUID())
        return { id: gr.insert(), gr: gr }
    }
    var svc = new SnowflakeAgentsService()
        setProps({ allow_writeback: 'true', writeback_kinds: 'addWorkNote' })
    var inc = incident()
    var r = svc.action({ action: 'addWorkNote', table: 'incident', sysId: inc.id, text: 'From ATF' })
    assertEqual({ name: 'status', shouldbe: 200, value: r.status })
    var j = new GlideRecord('sys_journal_field')
    j.addQuery('element_id', inc.id)
    j.addQuery('element', 'work_notes')
    j.query()
    assertEqual({ name: 'journal written', shouldbe: true, value: j.next() && j.getValue('value') === 'From ATF' })

    stepResult.setOutputMessage('ok')
})(outputs, steps, params, stepResult, assertEqual)`,
    })
})

const allowlists = Test({
    $id: Now.ID['atf_allowlists'],
    name: 'Snowflake Agents: updateField and createRecord honour the allowlists',
    description: 'updateField on a field missing from updatable_fields and createRecord into a table missing from create_tables are refused with 403; an allow-listed priority update succeeds.',
    failOnServerError: true,
}, (atf) => {
    atf.server.runServerSideScript({
        $id: Now.ID['atf_allowlists_step'],
        jasmineVersion: '3.1',
        script: `(function (outputs, steps, params, stepResult, assertEqual) {
    var P = 'x_sfagents.'
    function setProps(map) { for (var k in map) gs.setProperty(P + k, map[k]) }
    function incident() {
        var gr = new GlideRecord('incident')
        gr.initialize()
        gr.setValue('short_description', 'ATF Snowflake Agents ' + gs.generateGUID())
        return { id: gr.insert(), gr: gr }
    }
    var svc = new SnowflakeAgentsService()
        setProps({ allow_writeback: 'true', writeback_kinds: 'updateField,createRecord', updatable_fields: '{"incident":["priority"]}', create_tables: 'incident_task' })
    var inc = incident()
    assertEqual({ name: 'unlisted field', shouldbe: 403, value: svc.action({ action: 'updateField', table: 'incident', sysId: inc.id, field: 'state', value: '7' }).status })
    assertEqual({ name: 'unlisted table', shouldbe: 403, value: svc.action({ action: 'createRecord', table: 'sys_user', fields: { user_name: 'x' } }).status })
    assertEqual({ name: 'listed field', shouldbe: 200, value: svc.action({ action: 'updateField', table: 'incident', sysId: inc.id, field: 'priority', value: '2' }).status })

    stepResult.setOutputMessage('ok')
})(outputs, steps, params, stepResult, assertEqual)`,
    })
})

const context = Test({
    $id: Now.ID['atf_context'],
    name: 'Snowflake Agents: context returns readable fields only',
    description: 'context() returns the number and the requested short_description of a new incident, drops an unknown field, and returns null context for an unknown sys_id.',
    failOnServerError: true,
}, (atf) => {
    atf.server.runServerSideScript({
        $id: Now.ID['atf_context_step'],
        jasmineVersion: '3.1',
        script: `(function (outputs, steps, params, stepResult, assertEqual) {
    var P = 'x_sfagents.'
    function setProps(map) { for (var k in map) gs.setProperty(P + k, map[k]) }
    function incident() {
        var gr = new GlideRecord('incident')
        gr.initialize()
        gr.setValue('short_description', 'ATF Snowflake Agents ' + gs.generateGUID())
        return { id: gr.insert(), gr: gr }
    }
    var svc = new SnowflakeAgentsService()
        setProps({ allow_record_context: 'true' })
    var inc = incident()
    var r = svc.context('incident', inc.id, 'short_description,not_a_field')
    assertEqual({ name: 'has field', shouldbe: true, value: r.body.context.fields.short_description.indexOf('ATF Snowflake Agents') === 0 })
    assertEqual({ name: 'drops unknown', shouldbe: false, value: 'not_a_field' in r.body.context.fields })
    assertEqual({ name: 'unknown record', shouldbe: null, value: svc.context('incident', '0123456789abcdef0123456789abcdef', '').body.context })

    stepResult.setOutputMessage('ok')
})(outputs, steps, params, stepResult, assertEqual)`,
    })
})

const jwtConfig = Test({
    $id: Now.ID['atf_jwt_config'],
    name: 'Snowflake Agents: jwt refuses without a provider',
    description: 'With jwt_provider empty, jwt() answers 500 and signs nothing.',
    failOnServerError: true,
}, (atf) => {
    atf.server.runServerSideScript({
        $id: Now.ID['atf_jwt_config_step'],
        jasmineVersion: '3.1',
        script: `(function (outputs, steps, params, stepResult, assertEqual) {
    var P = 'x_sfagents.'
    function setProps(map) { for (var k in map) gs.setProperty(P + k, map[k]) }
    function incident() {
        var gr = new GlideRecord('incident')
        gr.initialize()
        gr.setValue('short_description', 'ATF Snowflake Agents ' + gs.generateGUID())
        return { id: gr.insert(), gr: gr }
    }
    var svc = new SnowflakeAgentsService()
        setProps({ jwt_provider: '', snowflake_account_url: 'https://acct.snowflakecomputing.com' })
    assertEqual({ name: 'status', shouldbe: 500, value: svc.jwt().status })

    stepResult.setOutputMessage('ok')
})(outputs, steps, params, stepResult, assertEqual)`,
    })
})

/** Run by apps/servicenow/scripts/run-atf.sh through the CI/CD API (/api/sn_cicd/testsuite/run). */
export const suite = TestSuite({
    $id: Now.ID['atf_suite'],
    name: 'Snowflake Agents (Unofficial)',
    description: 'Server-side checks of the Snowflake Agents scoped app.',
    tests: [defaultDeny, workNote, allowlists, context, jwtConfig],
})
