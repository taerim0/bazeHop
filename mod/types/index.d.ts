/** Where requests go while bhop is on. */
export type Route =
  | { kind: 'ajou' }
  /** `left`: the balance last read before Ajou refused. */
  | { kind: 'exhausted'; at: number; left?: number | null }
  /** `isOpen`: the balance could be read all the same, so reading it again proves nothing. */
  | { kind: 'key-error'; status: number; isOpen?: boolean }
  /** `label`: what is missing, in a few words. */
  | { kind: 'no-key'; label: string }
  /** For show only: the route is `ajou`, but it does not serve main's model. */
  | { kind: 'unserved'; model: string }

/** One line of the recent-switch log the pane shows. */
export type Switch = { at: number; text: string }

/** Which baze.md files the next Ajou request will carry. */
export type RulesInfo = { common: string | null; hasCommon: boolean; hasProject: boolean }

/** What the pane shows of `/bhop scan` or its kin. */
export type ScanView = {
  /** `ScanKind` of hooks/scan.ts. */
  kind: 'scan' | 'refactor' | 'bugs' | 'tests' | 'docs' | 'map'
  phase: 'ask' | 'run' | 'done'
  target: string
  /** With `--changed`: what the files changed since. */
  since: string | null
  files: number
  groups: number
  blocked: number
  large: number
  /** Source files git does not track yet; none in a view kept from before 0.12.2. */
  added?: number
  /** Candidates main judged false before, which the agents are told not to repeat. */
  known: number
  low: number
  high: number
  done: number
  found: number
  /** Main gets a file map to judge, also where nothing was found. */
  hasMap: boolean
  /** Files no agent finished. */
  unread: number
  /** Why it stopped early. */
  stopped: string | null
  /** Why an agent failed, the first one's. */
  problem: string | null
}

/** A model Ajou serves to Claude Code; prices are credits per 1,000 tokens. */
export type Model = { id: string; name: string; input: number | null; output: number | null; cacheWrite: number | null; cacheWrite1h: number | null }

/** What sending a conversation to Ajou for the first time takes; no credits where the model's price is not known. */
export type FirstCost = { tokens: number; low: number | null; high: number | null }

/** What a new conversation needs to go on with an earlier one of the same project. */
export type Carry = {
  /** The session it was made from. */
  from: string
  at: number
  /** That conversation's first request, short, to tell it by. */
  first: string
  text: string
  /** Whether the personal account has refused that conversation. */
  hasEnded: boolean
  /** Whether a new conversation was told of it. */
  isTold: boolean
}

declare module 'claude-code' {
  interface PluginState {
    bazehop: {
      isOn: boolean
      route: Route
      balance: number | null
      /** Main's model, where Ajou does not serve it: those requests go personal. */
      unserved: string | null
      connectorTools: string[]
      switches: Switch[]
      rules: RulesInfo | null
      scan: ScanView | null
      /** `Mode` of hooks/mode.ts, spelled out: this file may import nothing. */
      mode: 'ajou-first' | 'subagents' | 'subagents-auto'
      /** Blocked paths an ON press or a mode change found, awaiting the pane's answer. */
      confirm: string[] | null
      /** With `confirm`: what the first request takes, where that is much. */
      confirmCost: FirstCost | null
      /** The model for subagents that name none; null leaves it to the engine. */
      subagentModel: string | null
      /** What Ajou serves to Claude Code, once asked. */
      models: Model[]
      /** The session whose credits were last found low. */
      lowIn: string | null
      /** The session the personal account did not go on with. */
      endedIn: string | null
      /** The note an earlier conversation of this project left, if any. */
      carry: Carry | null
    }
  }
}
