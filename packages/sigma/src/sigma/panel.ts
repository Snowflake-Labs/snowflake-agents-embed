import type { CustomPluginConfigOptions } from '@sigmacomputing/plugin'
import { CONTROL_SLOTS, controlLabelKey } from './state.js'

export const MAX_ROW_CHOICES = ['10', '25', '50', '100'] as const
export const DEFAULT_MAX_ROWS = 25

/** Editor-panel options an author sees when configuring the plugin in a workbook. */
export function editorPanelOptions(): CustomPluginConfigOptions[] {
  return [
    { type: 'group', name: 'dataGroup', label: 'Data' },
    { type: 'element', name: 'source', label: 'Source element' },
    { type: 'column', name: 'columns', label: 'Columns', source: 'source', allowMultiple: true },
    { type: 'group', name: 'controlsGroup', label: 'Controls the agent may read and change' },
    ...CONTROL_SLOTS.flatMap((slot, i): CustomPluginConfigOptions[] => [
      { type: 'variable', name: slot, label: `Control ${i + 1}` },
      { type: 'text', name: controlLabelKey(slot), label: `Control ${i + 1} name`, placeholder: 'Only if the agent cannot see it, e.g. Region or Order-Date | date-range' },
    ]),
    { type: 'group', name: 'agentGroup', label: 'Agent' },
    { type: 'text', name: 'agent', label: 'Agent (DB.SCHEMA.NAME)', placeholder: 'Uses the deployment default when empty' },
    { type: 'text', name: 'notes', label: 'Notes for the agent', multiline: true },
    { type: 'toggle', name: 'includeData', label: 'Share data rows with the agent', defaultValue: true },
    { type: 'dropdown', name: 'maxRows', label: 'Max rows shared', values: [...MAX_ROW_CHOICES], defaultValue: String(DEFAULT_MAX_ROWS) },
    { type: 'toggle', name: 'writeback', label: 'Let the agent change controls', defaultValue: false },
  ]
}

export function configurePanel(client: { config: { configureEditorPanel(o: CustomPluginConfigOptions[]): void } }): void {
  client.config.configureEditorPanel(editorPanelOptions())
}
