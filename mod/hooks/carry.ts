// A note for going on in a new conversation, once the personal account may not
// go on with one that Ajou has answered (DESIGN.md §3.5). It is made here from
// the conversation, without a model: no credits are left to ask one. Pure, so
// plain Node can test it (mod/test/carry.unit.mjs).

import type { Carry } from '../types/index'
export type { Carry }

/** What is read of a row of `$.session.messages()`. */
export type Row = { role: string; text: string; toolUses?: readonly { tool: string; input: Record<string, unknown>; isError?: true }[] }

/** A note older than this is no longer offered. */
export const CARRY_FOR_MS = 7 * 24 * 60 * 60 * 1000
export const ASKS_MAX = 10
export const ASK_CHARS = 1000
export const ANSWER_CHARS = 4000
export const FILES_MAX = 30

const EDITS = new Set(['Edit', 'Write', 'NotebookEdit'])

export const carryKey = (root: string): string => `carry:${root}`

/** The stored note, if it is one and not too old. */
export function parseCarry(value: unknown, now: number): Carry | null {
  const v = value as Partial<Carry> | null | undefined
  if (typeof v?.from !== 'string' || typeof v.text !== 'string' || typeof v.first !== 'string' || typeof v.at !== 'number') return null
  if (now - v.at >= CARRY_FOR_MS) return null
  return { from: v.from, at: v.at, first: v.first, text: v.text, hasEnded: v.hasEnded === true, isTold: v.isTold === true }
}

/** At most `max` characters, never half of an emoji. */
const cut = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')}… (줄임)`)

/** What the person typed in a user row; '' for what the engine or a plugin put there. */
function asked(text: string): string {
  const plain = text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<\/?pasted_content[^>]*>/g, '')
    .replace(/^\s*The \S+ plugin sent a message:/, '')
    .trim()
  // The engine's own tags have a hyphen; markup the person typed is theirs.
  return /^(<[a-z]+(?:-[a-z]+)+[\s>]|\[Request interrupted|\[Image: source:|Base directory for this skill:|This session is being continued)/.test(plain) ? '' : plain
}

/** A path as the note names it: from the project's folder where it is inside. */
function named(path: string, root: string): string {
  const [p, r] = [path.replace(/\\/g, '/'), `${root.replace(/\\/g, '/').replace(/\/+$/, '')}/`]
  return p.toLowerCase().startsWith(r.toLowerCase()) ? p.slice(r.length) : p
}

/**
 * The note, or undefined where the person has asked nothing yet. With
 * `isPrivate` the last answer stays out: it may quote what a blocked path held,
 * and the new conversation may go to Ajou.
 */
export function carryNote(rows: readonly Row[], root: string, isPrivate: boolean): { first: string; text: string } | undefined {
  const asks = rows.filter(r => r.role === 'user').map(r => asked(r.text)).filter(Boolean)
  const first = asks[0]
  if (first === undefined) return undefined
  // An error the engine shows as an answer is none.
  const answer = rows.filter(r => r.role === 'assistant' && r.text.trim() && !/^\s*API Error/.test(r.text)).at(-1)?.text.trim()
  const edited = rows.flatMap(r => r.toolUses ?? []).flatMap(u => {
    const path = u.input.file_path ?? u.input.notebook_path
    return EDITS.has(u.tool) && !u.isError && typeof path === 'string' ? [named(path, root)] : []
  })
  const files = [...new Set(edited.reverse())]
  const shown = asks.length > ASKS_MAX ? [first, ...asks.slice(1 - ASKS_MAX)] : asks
  const list = shown.map((a, i) => `${i === 1 && shown.length < asks.length ? `(중간의 요청 ${asks.length - shown.length}개는 뺌)\n\n` : ''}- ${cut(a, ASK_CHARS).replace(/\n/g, '\n  ')}`)
  const parts = [
    '지난 대화를 이어서 하려고 합니다. 아래는 그 대화에서 옮긴 내용입니다. 파일과 git에서 지금 상태를 먼저 확인한 뒤, 끝나지 않은 일을 이어서 해 주십시오.',
    `## 내가 요청한 것 (오래된 순서)\n\n${list.join('\n')}`,
  ]
  if (answer && !isPrivate) parts.push(`## 마지막 답\n\n${cut(answer, ANSWER_CHARS)}`)
  if (isPrivate) parts.push('(차단 경로를 쓴 대화라 마지막 답은 뺐습니다.)')
  if (files.length) parts.push(`## 고친 파일\n\n${files.slice(0, FILES_MAX).map(f => `- ${f}`).join('\n')}${files.length > FILES_MAX ? `\n- 외 ${files.length - FILES_MAX}개` : ''}`)
  return { first: cut(first.replace(/\s+/g, ' '), 60), text: `${parts.join('\n\n')}\n` }
}
