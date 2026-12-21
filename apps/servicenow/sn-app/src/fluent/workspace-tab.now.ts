import '@servicenow/sdk/global'
import { Record } from '@servicenow/sdk/core'

// A "Snowflake Agents" tab on every Service Operations Workspace record page, beside Overview, Details and
// Related records, so the chat sits next to the record's Activity and Record Information. It uses the same
// extension point SOW uses for its own record tabs ("SOW - Record tabs left"): a route on the extension point,
// a page collection, and one variant whose page holds UI Builder's iFrame primitive. The iFrame loads the
// bridge page with a fixed URL; the bridge page reads the open record from the Workspace URL (same origin).
// Base-system sys_ids: the extension point, the SRP record macroponent that hosts it, and the Page Template.
const RECORD_TABS_LEFT = '493dc40c43fa2110f20fff53e9b8f238'
const SRP_RECORD = '76a83a645b122010b913030a1d81c780'
const PAGE_TEMPLATE = '19be392623033300f4b4c50947bf65ba'

export const agentsTabCollection = Record({
    $id: Now.ID['sow_tab_screen_type'],
    table: 'sys_ux_screen_type',
    data: { name: 'Snowflake Agents' },
})

export const agentsTabPage = Record({
    $id: Now.ID['sow_tab_macroponent'],
    table: 'sys_ux_macroponent',
    data: {
        name: 'Snowflake Agents Tab',
        category: 'page',
        extends: PAGE_TEMPLATE,
        schema_version: '1.0.0',
        bundles: '[]',
        state_properties: '[]',
        required_translations: '[ ]',
        root_component_config: '{}',
        form_factors: '{}',
        data: '[]',
        props: `[
  { "name": "sysId", "label": "sysId", "fieldType": "string", "valueType": "string", "defaultValue": null, "description": "", "disabled": false, "mandatory": false, "readOnly": false, "selectable": false, "typeMetadata": null },
  { "name": "table", "label": "Table", "fieldType": "string", "valueType": "string", "defaultValue": null, "description": "", "disabled": false, "mandatory": false, "readOnly": false, "selectable": false, "typeMetadata": null }
]`,
        composition: `[
  {
    "definition": { "id": "2eda8d95aae6d05a26d94fbf692ac6f9", "type": "MACROPONENT" },
    "elementId": "snowflake_agents_iframe",
    "elementLabel": "Snowflake Agents",
    "eventMappings": [],
    "isHidden": { "type": "JSON_LITERAL", "value": false },
    "preset": null,
    "propertyValues": {
      "src": { "type": "JSON_LITERAL", "value": "/x_sfagents_chat.do?surface_name=Service%20Operations%20Workspace&fields=number,short_description,state,priority,urgency,impact,assignment_group,category&kinds=openRecord,openList,openUrl,addWorkNote,addComment,updateField,createRecord&updatable=urgency,impact&create=incident_task" },
      "title": { "type": "JSON_LITERAL", "value": "Snowflake Agents" },
      "width": { "type": "JSON_LITERAL", "value": "100%" },
      "height": { "type": "JSON_LITERAL", "value": "700" },
      "disableSandbox": { "type": "JSON_LITERAL", "value": true },
      "allowTopNavigation": { "type": "JSON_LITERAL", "value": true },
      "targetOrigin": { "type": "JSON_LITERAL", "value": "" },
      "data": { "type": "JSON_LITERAL", "value": null }
    },
    "slot": null,
    "styles": null
  }
]`,
        layout: `{
  "default": {
    "children": null,
    "isInline": null,
    "items": [ { "element_id": "snowflake_agents_iframe", "styles": {} } ],
    "root": null,
    "rules": null,
    "styles": { "flex-direction": "column", "width": "" },
    "templateId": "5832fd4d53c31010e6bcddeeff7b12db",
    "type": "flex"
  },
  "version": "3.0.0"
}`,
    },
})

Record({
    $id: Now.ID['sow_tab_screen'],
    table: 'sys_ux_screen',
    data: {
        name: 'Snowflake Agents Tab SOW',
        screen_type: agentsTabCollection,
        macroponent: agentsTabPage,
        parent_macroponent: SRP_RECORD,
        order: 100,
        active: true,
        // Like SOW's own record tabs: shown for any saved record, any table.
        screen_condition: 'controller.sowrecordctrl.inputs.inputSysId!=-1',
        event_mappings: '[]',
        required_translations: '[ ]',
        macroponent_config: `{
  "sysId": { "type": "DATA_OUTPUT_BINDING", "binding": { "address": [ "record", "inputs", "inputSysId" ] } },
  "table": { "type": "DATA_OUTPUT_BINDING", "binding": { "address": [ "record", "inputs", "inputTable" ] } },
  "label": { "type": "JSON_LITERAL", "value": "" },
  "bare": { "type": "JSON_LITERAL", "value": true },
  "scrollable": { "type": "JSON_LITERAL", "value": "y" },
  "headerLevel": { "type": "JSON_LITERAL", "value": "1" },
  "headingOnlyVisibleToScreenReaders": { "type": "JSON_LITERAL", "value": false },
  "interceptNotifications": { "type": "JSON_LITERAL", "value": false },
  "propagateNotifications": { "type": "JSON_LITERAL", "value": false },
  "isSrp": { "type": "JSON_LITERAL", "value": true }
}`,
    },
})

Record({
    $id: Now.ID['sow_tab_route'],
    table: 'sys_ux_app_route',
    data: {
        name: 'Snowflake Agents',
        route_type: 'snowflake-agents',
        extension_point: RECORD_TABS_LEFT,
        parent_macroponent: SRP_RECORD,
        screen_type: agentsTabCollection,
        order: 900,
        fields: '',
        optional_parameters: '',
        interoperable: false,
    },
})
