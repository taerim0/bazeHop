/** Where requests go while bhop is on. */
export type Route =
  | { kind: 'ajou' }
  | { kind: 'exhausted'; at: number }
  | { kind: 'key-error'; status: number }
  | { kind: 'no-key' }

/** One line of the recent-switch log the pane shows. */
export type Switch = { at: number; text: string }

/** Which baze.md files the next Ajou request will carry. */
export type RulesInfo = { common: string | null; hasCommon: boolean; hasProject: boolean }

declare module 'claude-code' {
  interface PluginState {
    bazehop: {
      isOn: boolean
      route: Route
      balance: number | null
      connectorTools: string[]
      isExpanded: boolean
      switches: Switch[]
      rules: RulesInfo | null
    }
  }
}
