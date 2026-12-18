import '@servicenow/sdk/global'
import { Acl, SPPage, SPWidget, UiPage } from '@servicenow/sdk/core'
import bridge from '../client/index.html'
import { userRole } from './roles.now'

/**
 * The bridge page. Workspaces place it with UI Builder's iFrame component, e.g.
 *   /x_sfagents_chat.do?table=incident&sys_id=<sys_id>&fields=short_description,priority&kinds=openRecord,addWorkNote
 * The portal widget below frames it with surface=portal.
 */
export const bridgePage = UiPage({
    $id: Now.ID['page_chat'],
    endpoint: 'x_sfagents_chat.do',
    html: bridge,
    direct: true,
    description: 'Snowflake Agents (Unofficial) chat bridge: frames the edge and answers its postMessage requests.',
})

Acl({
    $id: Now.ID['acl_page_chat'],
    type: 'ui_page',
    name: 'x_sfagents_chat',
    operation: 'read',
    roles: [userRole],
    description: 'Only Snowflake Agents users open the chat page.',
})

/** Employee Center / Service Portal widget. On a ticket page it passes the record to the chat. */
export const chatWidget = SPWidget({
    $id: Now.ID['widget_chat'],
    name: 'Snowflake Agents Chat',
    id: 'x-sfagents-chat',
    description: 'Snowflake Agents (Unofficial) chat for portals.',
    roles: [userRole],
    htmlTemplate: `<div class="sfa-widget" ng-style="{height: c.height}"><iframe class="sfa-widget-frame" ng-src="{{c.src}}" title="Snowflake Agents" allow="clipboard-write"></iframe></div>`,
    customCss: `.sfa-widget { width: 100%; } .sfa-widget-frame { width: 100%; height: 100%; border: 0; }`,
    serverScript: `(function () {
        data.table = String($sp.getParameter('table') || options.table || '')
        data.sys_id = String($sp.getParameter('sys_id') || '')
        data.portal = String($sp.getPortalRecord().getValue('url_suffix') || 'esc')
        data.portal_title = String($sp.getPortalRecord().getValue('title') || '')
    })()`,
    clientScript: `api.controller = function ($sce) {
        var c = this
        var o = c.options || {}
        var q = ['surface=portal', 'portal=' + encodeURIComponent(c.data.portal), 'surface_name=' + encodeURIComponent(c.data.portal_title)]
        if (c.data.table && c.data.sys_id) q.push('table=' + encodeURIComponent(c.data.table), 'sys_id=' + encodeURIComponent(c.data.sys_id))
        ;['agent', 'fields', 'kinds', 'updatable', 'create'].forEach(function (k) { if (o[k]) q.push(k + '=' + encodeURIComponent(o[k])) })
        c.height = (parseInt(o.height, 10) || 640) + 'px'
        c.src = $sce.trustAsResourceUrl('/x_sfagents_chat.do?' + q.join('&'))
    }`,
    optionSchema: [
        { name: 'agent', label: 'Agent FQN (DB.SCHEMA.AGENT)', section: 'Data', type: 'string' },
        { name: 'height', label: 'Height in pixels', section: 'Presentation', type: 'integer', defaultValue: 640 },
        { name: 'fields', label: 'Record fields sent as context (comma-separated)', section: 'Data', type: 'string' },
        { name: 'kinds', label: 'Write-back kinds (comma-separated)', section: 'Behavior', type: 'string' },
        { name: 'updatable', label: 'Fields updateField may set (comma-separated)', section: 'Behavior', type: 'string' },
        { name: 'create', label: 'Tables createRecord may insert into (comma-separated)', section: 'Behavior', type: 'string' },
        { name: 'table', label: 'Default table when the page has no table parameter', section: 'Data', type: 'string' },
    ],
})

/**
 * An "Ask Snowflake" portal page with the widget: /esc?id=sfagents_chat in Employee Center (any portal works).
 * Employees can ask the agent and, when the ceiling allows createRecord on incident, raise an incident.
 */
SPPage({
    pageId: 'sfagents_chat',
    title: 'Ask Snowflake',
    shortDescription: 'Snowflake Agents (Unofficial) chat for employees.',
    roles: [userRole],
    containers: [
        {
            $id: Now.ID['portal_page_chat_container'],
            name: 'Snowflake Agents',
            order: 1,
            rows: [
                {
                    $id: Now.ID['portal_page_chat_row'],
                    order: 1,
                    columns: [
                        {
                            $id: Now.ID['portal_page_chat_column'],
                            size: 12,
                            order: 1,
                            instances: [
                                {
                                    $id: Now.ID['portal_page_chat_instance'],
                                    title: 'Ask Snowflake',
                                    id: 'sfagents-chat-main',
                                    widget: chatWidget,
                                    widgetParameters: { height: '680', kinds: 'createRecord,openUrl', create: 'incident' },
                                    order: 1,
                                },
                            ],
                        },
                    ],
                },
            ],
        },
    ],
})
