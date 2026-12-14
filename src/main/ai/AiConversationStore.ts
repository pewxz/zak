import {
  isAiProviderId,
  isAiTabToolName,
  type AiConversation,
  type AiConversationSummary,
  type AiMessage,
  type AiMessageRole,
  type AiMessageStatus,
  type AiProviderId,
  type AiTabAction,
  type AiTabActionStatus,
  type AiTabContextRef
} from '@shared/ai'
import type { Db } from '../store/db'

export type AiConversationPatch = Partial<Pick<AiConversationSummary, 'title' | 'providerId' | 'model' | 'updatedAt'>>
export type AiMessagePatch = Partial<Pick<AiMessage, 'content' | 'reasoning' | 'contextTabs' | 'status' | 'error' | 'actions'>>

/**
 * Where a window's assistant conversations live: SQLite for normal windows, memory for a private
 * window (CLAUDE.md §6.3: nothing of a private window is written to disk).
 */
export interface AiChatRepository {
  /** Most recently active first. */
  listConversations(): AiConversationSummary[]
  getConversation(id: string): AiConversation | null
  createConversation(providerId: AiProviderId, model: string, title: string, now?: number): AiConversationSummary
  updateConversationMeta(id: string, patch: AiConversationPatch): void
  deleteConversation(id: string): void
  clearAll(): void
  /** The conversations active since `since` (ms; 0: all of them), with their messages. */
  clearSince(since: number): void
  /** Also marks the conversation active (`updatedAt`). */
  addMessage(message: AiMessage): void
  updateMessage(id: string, patch: AiMessagePatch): void
  /** Answers left « streaming » by a quit or a crash: stopped. */
  markInterrupted(): void
}

const MESSAGE_ROLES: AiMessageRole[] = ['user', 'assistant']
const MESSAGE_STATUSES: AiMessageStatus[] = ['streaming', 'done', 'error', 'cancelled']

interface ConversationRow {
  id: string
  title: string
  provider_id: string
  model: string
  created_at: number
  updated_at: number
}

interface MessageRow {
  id: string
  conversation_id: string
  role: string
  content: string
  reasoning: string | null
  context_tabs: string
  provider_id: string | null
  model: string | null
  status: string
  error: string | null
  created_at: number
  actions: string | null
}

const toSummary = (r: ConversationRow): AiConversationSummary => ({
  id: r.id,
  title: r.title,
  providerId: isAiProviderId(r.provider_id) ? r.provider_id : 'custom',
  model: r.model,
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

function parseTabs(json: string): AiTabContextRef[] {
  try {
    const value: unknown = JSON.parse(json)
    return Array.isArray(value) ? (value as AiTabContextRef[]) : []
  } catch {
    return []
  }
}

const ACTION_STATUSES: readonly AiTabActionStatus[] = ['running', 'done', 'denied', 'error']
const MAX_STORED_ACTIONS = 50

/**
 * The steps saved with an answer, checked: anything malformed is dropped, and a step saved
 * « running » (Zak quit mid-answer) is shown as failed, never as still going.
 */
export function parseActions(json: string | null): AiTabAction[] | null {
  if (!json) return null
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  if (!Array.isArray(value)) return null
  const actions = value.slice(0, MAX_STORED_ACTIONS).flatMap((item): AiTabAction[] => {
    if (typeof item !== 'object' || item === null) return []
    const a = item as Record<string, unknown>
    if (typeof a['id'] !== 'string' || !isAiTabToolName(a['tool']) || typeof a['summary'] !== 'string') return []
    const status = ACTION_STATUSES.includes(a['status'] as AiTabActionStatus) ? (a['status'] as AiTabActionStatus) : 'error'
    return [
      {
        id: a['id'].slice(0, 100),
        tool: a['tool'],
        summary: a['summary'].slice(0, 300),
        status: status === 'running' ? 'error' : status,
        ...(typeof a['detail'] === 'string' ? { detail: a['detail'].slice(0, 300) } : {})
      }
    ]
  })
  return actions.length > 0 ? actions : null
}

const toMessage = (r: MessageRow): AiMessage => {
  const actions = parseActions(r.actions)
  return {
    id: r.id,
    conversationId: r.conversation_id,
    role: MESSAGE_ROLES.includes(r.role as AiMessageRole) ? (r.role as AiMessageRole) : 'assistant',
    content: r.content,
    reasoning: r.reasoning,
    contextTabs: parseTabs(r.context_tabs),
    providerId: r.provider_id !== null && isAiProviderId(r.provider_id) ? r.provider_id : null,
    model: r.model,
    status: MESSAGE_STATUSES.includes(r.status as AiMessageStatus) ? (r.status as AiMessageStatus) : 'done',
    error: r.error,
    createdAt: r.created_at,
    ...(actions ? { actions } : {})
  }
}

/** Normal windows: the conversations survive a restart (migration 13). */
export class SqliteAiConversationStore implements AiChatRepository {
  private readonly stmt

  constructor(private readonly db: Db) {
    this.stmt = {
      list: db.prepare<[], ConversationRow>('SELECT * FROM ai_conversations ORDER BY updated_at DESC, created_at DESC, rowid DESC'),
      get: db.prepare<[string], ConversationRow>('SELECT * FROM ai_conversations WHERE id = ?'),
      messages: db.prepare<[string], MessageRow>('SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY created_at, rowid'),
      create: db.prepare<[string, string, string, string, number, number]>(
        'INSERT INTO ai_conversations (id, title, provider_id, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ),
      delete: db.prepare<[string]>('DELETE FROM ai_conversations WHERE id = ?'),
      clear: db.prepare('DELETE FROM ai_conversations'),
      clearSince: db.prepare<[number]>('DELETE FROM ai_conversations WHERE updated_at >= ?'),
      touch: db.prepare<[number, string]>('UPDATE ai_conversations SET updated_at = MAX(updated_at, ?) WHERE id = ?'),
      addMessage: db.prepare<[string, string, string, string, string | null, string, string | null, string | null, string, string | null, number]>(
        `INSERT INTO ai_messages (id, conversation_id, role, content, reasoning, context_tabs, provider_id, model, status, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ),
      interrupted: db.prepare("UPDATE ai_messages SET status = 'cancelled' WHERE status = 'streaming'")
    }
  }

  listConversations(): AiConversationSummary[] {
    return this.stmt.list.all().map(toSummary)
  }

  getConversation(id: string): AiConversation | null {
    const row = this.stmt.get.get(id)
    if (!row) return null
    return { ...toSummary(row), messages: this.stmt.messages.all(id).map(toMessage) }
  }

  createConversation(providerId: AiProviderId, model: string, title: string, now = Date.now()): AiConversationSummary {
    const id = crypto.randomUUID()
    this.stmt.create.run(id, title, providerId, model, now, now)
    return { id, title, providerId, model, createdAt: now, updatedAt: now }
  }

  updateConversationMeta(id: string, patch: AiConversationPatch): void {
    const columns: Record<keyof AiConversationPatch, string> = { title: 'title', providerId: 'provider_id', model: 'model', updatedAt: 'updated_at' }
    const entries = (Object.keys(columns) as (keyof AiConversationPatch)[]).filter((k) => patch[k] !== undefined)
    if (entries.length === 0) return
    this.db
      .prepare(`UPDATE ai_conversations SET ${entries.map((k) => `${columns[k]} = ?`).join(', ')} WHERE id = ?`)
      .run(...entries.map((k) => patch[k]!), id)
  }

  deleteConversation(id: string): void {
    this.stmt.delete.run(id) // its messages go with it (ON DELETE CASCADE)
  }

  clearAll(): void {
    this.stmt.clear.run()
  }

  clearSince(since: number): void {
    if (since <= 0) this.stmt.clear.run()
    else this.stmt.clearSince.run(since) // their messages go with them (ON DELETE CASCADE)
  }

  addMessage(m: AiMessage): void {
    this.db.transaction(() => {
      this.stmt.addMessage.run(m.id, m.conversationId, m.role, m.content, m.reasoning, JSON.stringify(m.contextTabs), m.providerId, m.model, m.status, m.error, m.createdAt)
      this.stmt.touch.run(m.createdAt, m.conversationId)
    })()
  }

  updateMessage(id: string, patch: AiMessagePatch): void {
    const columns: [string, string | null | undefined][] = [
      ['content', patch.content],
      ['reasoning', patch.reasoning],
      ['context_tabs', patch.contextTabs && JSON.stringify(patch.contextTabs)],
      ['status', patch.status],
      ['error', patch.error],
      ['actions', patch.actions && (patch.actions.length > 0 ? JSON.stringify(patch.actions) : null)]
    ]
    const given = columns.filter(([, value]) => value !== undefined)
    if (given.length === 0) return
    this.db.prepare(`UPDATE ai_messages SET ${given.map(([column]) => `${column} = ?`).join(', ')} WHERE id = ?`).run(...given.map(([, value]) => value), id)
  }

  markInterrupted(): void {
    this.stmt.interrupted.run()
  }
}

/** A private window's conversations: in memory only, dropped with the window. */
export class MemoryAiConversationStore implements AiChatRepository {
  private conversations = new Map<string, AiConversationSummary>()
  private messages = new Map<string, AiMessage[]>()
  /** Creation order, to break ties between conversations active in the same millisecond. */
  private sequence = new Map<string, number>()
  private counter = 0

  listConversations(): AiConversationSummary[] {
    return [...this.conversations.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || this.sequence.get(b.id)! - this.sequence.get(a.id)!)
      .map((c) => ({ ...c }))
  }

  getConversation(id: string): AiConversation | null {
    const summary = this.conversations.get(id)
    if (!summary) return null
    const messages = [...(this.messages.get(id) ?? [])].sort((a, b) => a.createdAt - b.createdAt)
    return { ...summary, messages: messages.map((m) => ({ ...m, contextTabs: [...m.contextTabs] })) }
  }

  createConversation(providerId: AiProviderId, model: string, title: string, now = Date.now()): AiConversationSummary {
    const summary = { id: crypto.randomUUID(), title, providerId, model, createdAt: now, updatedAt: now }
    this.conversations.set(summary.id, summary)
    this.messages.set(summary.id, [])
    this.sequence.set(summary.id, this.counter++)
    return { ...summary }
  }

  updateConversationMeta(id: string, patch: AiConversationPatch): void {
    const summary = this.conversations.get(id)
    if (!summary) return
    const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined))
    this.conversations.set(id, { ...summary, ...given })
  }

  deleteConversation(id: string): void {
    this.conversations.delete(id)
    this.messages.delete(id)
    this.sequence.delete(id)
  }

  clearAll(): void {
    this.conversations.clear()
    this.messages.clear()
    this.sequence.clear()
  }

  clearSince(since: number): void {
    for (const c of [...this.conversations.values()]) if (c.updatedAt >= since) this.deleteConversation(c.id)
  }

  addMessage(message: AiMessage): void {
    const summary = this.conversations.get(message.conversationId)
    // Like the foreign key of SQLite: no message without its conversation.
    if (!summary) throw new Error('Unknown conversation')
    this.messages.get(message.conversationId)!.push({ ...message, contextTabs: [...message.contextTabs] })
    summary.updatedAt = Math.max(summary.updatedAt, message.createdAt)
  }

  updateMessage(id: string, patch: AiMessagePatch): void {
    for (const list of this.messages.values()) {
      const index = list.findIndex((m) => m.id === id)
      if (index === -1) continue
      const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined))
      list[index] = { ...list[index]!, ...given }
      return
    }
  }

  markInterrupted(): void {
    for (const list of this.messages.values()) for (const m of list) if (m.status === 'streaming') m.status = 'cancelled'
  }
}
