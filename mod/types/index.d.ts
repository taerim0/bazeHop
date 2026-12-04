/** Where requests go while bhop is on. */
export type Route =
  | { kind: 'ajou' }
  | { kind: 'exhausted'; at: number }
  | { kind: 'key-error'; status: number }

declare module 'claude-code' {
  interface PluginState {
    bazehop: {
      isOn: boolean
      route: Route
      balance: number | null
      connectorTools: string[]
    }
  }
}
