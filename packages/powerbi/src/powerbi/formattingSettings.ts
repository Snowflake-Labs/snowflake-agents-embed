import { formattingSettings, FormattingSettingsService } from 'powerbi-visuals-utils-formattingmodel'
import { DEFAULT_SETTINGS, type VisualSettings } from './settings.js'

const S = formattingSettings

class AgentCard extends S.SimpleCard {
  name = 'agent'
  displayName = 'Agent'
  agentFqn = new S.TextInput({ name: 'agentFqn', displayName: 'Agent (DB.SCHEMA.NAME)', value: DEFAULT_SETTINGS.agentFqn, placeholder: 'DB.SCHEMA.AGENT' })
  slices = [this.agentFqn]
}

class ContextCard extends S.SimpleCard {
  name = 'context'
  displayName = 'Context sent to agent'
  includeSchema = new S.ToggleSwitch({ name: 'includeSchema', displayName: 'Field schema', value: true })
  includeFilters = new S.ToggleSwitch({ name: 'includeFilters', displayName: 'Active filters', value: true })
  includeSelection = new S.ToggleSwitch({ name: 'includeSelection', displayName: 'Selection', value: true })
  includeReportContext = new S.ToggleSwitch({ name: 'includeReportContext', displayName: 'Report info (view mode, size)', value: false })
  includeSummaryData = new S.ToggleSwitch({ name: 'includeSummaryData', displayName: 'Data rows', value: false })
  maxSummaryRows = new S.NumUpDown({ name: 'maxSummaryRows', displayName: 'Max rows', value: DEFAULT_SETTINGS.maxSummaryRows })
  customNotes = new S.TextInput({ name: 'customNotes', displayName: 'Notes for the agent', value: '', placeholder: 'What this report shows' })
  slices = [this.includeSchema, this.includeFilters, this.includeSelection, this.includeReportContext, this.includeSummaryData, this.maxSummaryRows, this.customNotes]
}

class WritebackCard extends S.SimpleCard {
  name = 'writeback'
  displayName = 'Agent actions'
  applyFilter = new S.ToggleSwitch({ name: 'applyFilter', displayName: 'Filter the report', value: true })
  selectMarks = new S.ToggleSwitch({ name: 'selectMarks', displayName: 'Highlight marks', value: true })
  changeParameter = new S.ToggleSwitch({ name: 'changeParameter', displayName: 'Change what-if values', value: true })
  openUrl = new S.ToggleSwitch({ name: 'openUrl', displayName: 'Open links', value: true })
  promptApplyFilter = new S.ToggleSwitch({ name: 'promptApplyFilter', displayName: 'Ask before applying', value: false })
  slices = [this.applyFilter, this.selectMarks, this.changeParameter, this.openUrl, this.promptApplyFilter]
}

export class VisualFormattingSettingsModel extends S.Model {
  agent = new AgentCard()
  context = new ContextCard()
  writeback = new WritebackCard()
  cards = [this.agent, this.context, this.writeback]
}

export function toFormattingModel(service: FormattingSettingsService, dataView: any, settings: VisualSettings) {
  const model = service.populateFormattingSettingsModel(VisualFormattingSettingsModel, dataView)
  model.agent.agentFqn.value = settings.agentFqn
  model.context.includeSchema.value = settings.includeSchema
  model.context.includeFilters.value = settings.includeFilters
  model.context.includeSelection.value = settings.includeSelection
  model.context.includeReportContext.value = settings.includeReportContext
  model.context.includeSummaryData.value = settings.includeSummaryData
  model.context.maxSummaryRows.value = settings.maxSummaryRows
  model.context.customNotes.value = settings.customNotes
  model.writeback.applyFilter.value = settings.writeback.applyFilter
  model.writeback.selectMarks.value = settings.writeback.selectMarks
  model.writeback.changeParameter.value = settings.writeback.changeParameter
  model.writeback.openUrl.value = settings.writeback.openUrl
  model.writeback.promptApplyFilter.value = settings.promptApplyFilter
  return service.buildFormattingModel(model)
}
