import { Visual } from './visual.js'

declare const powerbi: any
const GUID = 'SnowflakeAgentsPbi3C91D7'

export { Visual }

const g = globalThis as any
const plugin = {
  name: GUID,
  displayName: 'Snowflake Agent',
  class: 'Visual',
  apiVersion: '5.11.0',
  create: (options: unknown) => new Visual(options),
  custom: true,
}
// The service sandbox reads API 3+ visuals from window[guid].default (the pbiviz-tools library shape);
// the plugins registry is what older hosts and the e2e harness read. The service rewrites the GUID literal
// for organizational visuals (<guid>_OrgStore), so both stay keyed by the delivered name.
g[GUID] = { default: plugin }
if (typeof powerbi !== 'undefined' || g.powerbi) {
  const pbi = g.powerbi ?? powerbi
  pbi.visuals = pbi.visuals ?? {}
  pbi.visuals.plugins = pbi.visuals.plugins ?? {}
  pbi.visuals.plugins[GUID] = plugin
}
