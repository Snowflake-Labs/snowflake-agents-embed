// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
//
// Server side of the Snowflake Agents bridge page. Every method runs as the signed-in user:
// record reads and writes use GlideRecordSecure, so the user's ACLs always apply. Write-back is
// default-deny: a kind must be on the writeback_kinds property here AND on the edge ceiling AND
// in the page author's settings; this class enforces the instance side and logs every attempt.
var SnowflakeAgentsService = Class.create()

SnowflakeAgentsService.SCOPE = 'x_sfagents'
SnowflakeAgentsService.KINDS = ['openRecord', 'openList', 'openUrl', 'addWorkNote', 'addComment', 'updateField', 'createRecord']
SnowflakeAgentsService.WRITE_KINDS = ['addWorkNote', 'addComment', 'updateField', 'createRecord']
SnowflakeAgentsService.NAME = /^[a-z][a-z0-9_]{0,79}$/
SnowflakeAgentsService.SYS_ID = /^[0-9a-f]{32}$/
SnowflakeAgentsService.MAX_FIELDS = 25
SnowflakeAgentsService.MAX_TEXT = 4000
SnowflakeAgentsService.MAX_VALUE = 2000
SnowflakeAgentsService.CLAIMS = ['email', 'user_name', 'employee_number']

SnowflakeAgentsService.prototype = {
    initialize: function () {},

    prop: function (name, fallback) {
        return gs.getProperty(SnowflakeAgentsService.SCOPE + '.' + name, fallback)
    },

    csv: function (value) {
        var out = []
        var parts = String(value || '').split(',')
        for (var i = 0; i < parts.length; i++) {
            var p = parts[i].trim()
            if (p && out.indexOf(p) < 0) out.push(p)
        }
        return out
    },

    /** The instance ceiling: writeback_kinds ∩ known kinds; empty unless allow_writeback is true. */
    ceilingKinds: function () {
        if (this.prop('allow_writeback', 'false') !== 'true') return []
        var listed = this.csv(this.prop('writeback_kinds', ''))
        return listed.filter(function (k) { return SnowflakeAgentsService.KINDS.indexOf(k) >= 0 })
    },

    updatableFields: function () {
        try {
            var parsed = JSON.parse(this.prop('updatable_fields', '{}'))
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
        } catch (e) {
            return {}
        }
    },

    createTables: function () {
        return this.csv(this.prop('create_tables', '')).filter(function (t) { return SnowflakeAgentsService.NAME.test(t) })
    },

    /** GET config: what the bridge page needs to frame the edge and clamp the author's settings. */
    config: function () {
        return {
            status: 200,
            body: {
                edgeUrl: this.prop('edge_url', ''),
                authMode: this.prop('auth_mode', 'external-oauth'),
                defaultAgent: this.prop('default_agent', ''),
                allowRecordContext: this.prop('allow_record_context', 'true') === 'true',
                writebackKinds: this.ceilingKinds(),
                updatableFields: this.updatableFields(),
                createTables: this.createTables(),
                user: { name: gs.getUserDisplayName(), locale: gs.getSession().getLanguage() },
            },
        }
    },

    /** GET context: the record and the author's fields, filtered by what this user may read. */
    context: function (table, sysId, fieldsCsv) {
        if (this.prop('allow_record_context', 'true') !== 'true') return { status: 200, body: { context: null } }
        if (!SnowflakeAgentsService.NAME.test(table || '') || !SnowflakeAgentsService.SYS_ID.test(sysId || '')) {
            return { status: 400, body: { error: 'table and sys_id are required' } }
        }
        var gr = new GlideRecordSecure(table)
        if (!gr.isValid() || !gr.get(sysId)) return { status: 200, body: { context: null } }
        var fields = {}
        var requested = this.csv(fieldsCsv).slice(0, SnowflakeAgentsService.MAX_FIELDS)
        for (var i = 0; i < requested.length; i++) {
            var f = requested[i]
            if (!SnowflakeAgentsService.NAME.test(f) || !gr.isValidField(f) || !gr[f].canRead()) continue
            var v = gr.getDisplayValue(f)
            fields[f] = v === '' || v === null ? null : String(v).substring(0, SnowflakeAgentsService.MAX_VALUE)
        }
        return {
            status: 200,
            body: {
                context: {
                    table: table,
                    sysId: sysId,
                    number: gr.isValidField('number') ? gr.getValue('number') : undefined,
                    displayValue: gr.getDisplayValue(),
                    fields: fields,
                },
            },
        }
    },

    subject: function () {
        // user_name by default: email is often user-editable on the profile, so it is opt-in.
        var claim = this.prop('jwt_user_claim', 'user_name')
        if (SnowflakeAgentsService.CLAIMS.indexOf(claim) < 0) claim = 'user_name'
        var user = new GlideRecord('sys_user')
        if (!user.get(gs.getUserID())) return { claim: claim, value: '' }
        return { claim: claim, value: String(user.getValue(claim) || '') }
    },

    /** POST jwt: an RS256 JWT for Snowflake External OAuth, signed by the configured JWT provider. */
    jwt: function () {
        var provider = this.prop('jwt_provider', '')
        var audience = this.prop('snowflake_account_url', '')
        if (!provider || !audience) return { status: 500, body: { error: 'JWT provider or Snowflake account URL is not configured' } }
        var sub = this.subject()
        if (!sub.value) return { status: 409, body: { error: 'Your ServiceNow user has no ' + sub.claim } }
        var ttl = parseInt(this.prop('jwt_ttl_s', '300'), 10)
        if (!(ttl >= 60 && ttl <= 900)) ttl = 300
        var role = this.prop('snowflake_role', '')
        var issuer = this.prop('jwt_issuer', '') || String(gs.getProperty('glide.servlet.uri', '')).replace(/\/$/, '')
        var now = Math.floor(new Date().getTime() / 1000)
        var payload = {
            iss: issuer,
            sub: sub.value,
            aud: audience,
            iat: now,
            exp: now + ttl,
            jti: gs.generateGUID(),
            scp: role ? 'session:role:' + role : 'session:role-any',
        }
        var token = new sn_auth.GlideJWTAPI().generateJWT(provider, JSON.stringify({ alg: 'RS256', typ: 'JWT' }), JSON.stringify(payload))
        if (!token) return { status: 500, body: { error: 'The JWT provider did not sign a token' } }
        return { status: 200, body: { jwt: token, expiresIn: ttl } }
    },

    log: function (kind, table, sysId, ok, detail) {
        var row = new GlideRecord(SnowflakeAgentsService.SCOPE + '_action_log')
        if (!row.isValid()) return
        row.initialize()
        row.setValue('user', gs.getUserID())
        row.setValue('kind', kind)
        row.setValue('target_table', table || '')
        row.setValue('target_sys_id', sysId || '')
        row.setValue('outcome', ok ? 'applied' : 'refused')
        row.setValue('detail', String(detail || '').substring(0, 255))
        row.insert()
    },

    fail: function (status, message, kind, table, sysId) {
        this.log(kind, table, sysId, false, message)
        return { status: status, body: { error: message } }
    },

    /** Reads the current record for a write; null when it is missing or unreadable. */
    target: function (table, sysId) {
        if (!SnowflakeAgentsService.NAME.test(table || '') || !SnowflakeAgentsService.SYS_ID.test(sysId || '')) return null
        var gr = new GlideRecordSecure(table)
        return gr.isValid() && gr.get(sysId) ? gr : null
    },

    scalar: function (v) {
        if (v === null || v === undefined) return ''
        if (typeof v === 'boolean') return v ? 'true' : 'false'
        if (typeof v === 'number' && isFinite(v)) return String(v)
        if (typeof v === 'string' && v.length <= SnowflakeAgentsService.MAX_VALUE) return v
        return undefined
    },

    /** POST action: one write-back action, re-checked against the instance ceiling. */
    action: function (body) {
        var a = body && typeof body === 'object' ? body : {}
        var kind = String(a.action || '')
        if (SnowflakeAgentsService.WRITE_KINDS.indexOf(kind) < 0) return this.fail(400, 'Unsupported action', kind)
        if (this.ceilingKinds().indexOf(kind) < 0) return this.fail(403, 'This action is turned off on this instance', kind, a.table, a.sysId)
        if (kind === 'addWorkNote' || kind === 'addComment') return this.journal(kind, a)
        if (kind === 'updateField') return this.updateField(a)
        return this.createRecord(a)
    },

    journal: function (kind, a) {
        var field = kind === 'addWorkNote' ? 'work_notes' : 'comments'
        var text = typeof a.text === 'string' ? a.text.trim() : ''
        if (!text || text.length > SnowflakeAgentsService.MAX_TEXT) return this.fail(400, 'text is required (max 4000 characters)', kind, a.table, a.sysId)
        var gr = this.target(a.table, a.sysId)
        if (!gr) return this.fail(404, 'Record not found', kind, a.table, a.sysId)
        if (!gr.isValidField(field)) return this.fail(400, 'This record has no ' + field, kind, a.table, a.sysId)
        if (!gr[field].canWrite()) return this.fail(403, 'You cannot add ' + field + ' to this record', kind, a.table, a.sysId)
        gr[field] = text
        if (!gr.update()) return this.fail(409, 'The update was rejected', kind, a.table, a.sysId)
        var label = kind === 'addWorkNote' ? 'Work note' : 'Comment'
        this.log(kind, a.table, a.sysId, true, field)
        return { status: 200, body: { summary: label + ' added to ' + (gr.getValue('number') || gr.getDisplayValue()) } }
    },

    updateField: function (a) {
        var kind = 'updateField'
        var allowed = this.updatableFields()[a.table] || []
        if (!Array.isArray(allowed) || allowed.indexOf(a.field) < 0) return this.fail(403, 'This field cannot be changed here', kind, a.table, a.sysId)
        var value = this.scalar(a.value)
        if (value === undefined) return this.fail(400, 'value must be a string, number, boolean or null', kind, a.table, a.sysId)
        var gr = this.target(a.table, a.sysId)
        if (!gr) return this.fail(404, 'Record not found', kind, a.table, a.sysId)
        if (!gr.isValidField(a.field)) return this.fail(400, 'Unknown field', kind, a.table, a.sysId)
        if (!gr[a.field].canWrite()) return this.fail(403, 'You cannot change ' + a.field + ' on this record', kind, a.table, a.sysId)
        // References take a display value; a choice takes its stored value, or its label as a fallback.
        var type = gr.getElement(a.field).getED().getInternalType()
        if (type === 'reference') gr[a.field].setDisplayValue(value)
        else gr.setValue(a.field, value)
        if (type === 'choice' && gr.getValue(a.field) !== value) gr[a.field].setDisplayValue(value)
        if (!gr.update()) return this.fail(409, 'The update was rejected', kind, a.table, a.sysId)
        this.log(kind, a.table, a.sysId, true, a.field)
        return { status: 200, body: { summary: 'Set ' + a.field + ' to ' + gr.getDisplayValue(a.field) + ' on ' + (gr.getValue('number') || gr.getDisplayValue()) } }
    },

    createRecord: function (a) {
        var kind = 'createRecord'
        var table = String(a.table || '')
        if (this.createTables().indexOf(table) < 0) return this.fail(403, 'Records cannot be created in this table here', kind, table)
        var fields = a.fields && typeof a.fields === 'object' && !Array.isArray(a.fields) ? a.fields : null
        var names = fields ? Object.keys(fields) : []
        if (!names.length || names.length > 20) return this.fail(400, 'fields must hold 1 to 20 values', kind, table)
        var gr = new GlideRecordSecure(table)
        if (!gr.isValid()) return this.fail(400, 'Unknown table', kind, table)
        if (!gr.canCreate()) return this.fail(403, 'You cannot create records in ' + table, kind, table)
        gr.initialize()
        for (var i = 0; i < names.length; i++) {
            var f = names[i]
            var v = this.scalar(fields[f])
            if (!SnowflakeAgentsService.NAME.test(f) || !gr.isValidField(f) || v === undefined) return this.fail(400, 'Invalid field ' + f, kind, table)
            gr.setValue(f, v)
        }
        var parent = this.target(a.parentTable, a.parentSysId)
        if (parent) {
            if (gr.isValidField(a.parentTable)) gr.setValue(a.parentTable, a.parentSysId)
            else if (gr.isValidField('parent')) gr.setValue('parent', a.parentSysId)
        }
        var id = gr.insert()
        if (!id) return this.fail(409, 'The insert was rejected', kind, table)
        this.log(kind, table, id, true, names.join(','))
        return { status: 200, body: { summary: 'Created ' + (gr.getValue('number') || gr.getDisplayValue()) + ' in ' + table, sysId: id } }
    },

    type: 'SnowflakeAgentsService',
}
