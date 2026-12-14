import { create } from 'zustand'
import {
  AI_SIDEBAR_MAX_WIDTH,
  AI_SIDEBAR_MIN_WIDTH,
  conversationTitle,
  type AiProviderId,
  type AiSendMessageInput,
  type AiSettings,
  type AiSidebarState,
  type AiStreamEvent
} from '@shared/ai'
import { t } from '@shared/i18n'

type AiView = 'chat' | 'history' | 'settings'

interface AiStore {
  state: AiSidebarState | null
  loading: boolean
  sending: boolean
  view: AiView
  modelListLoading: boolean
  /** A sign-in, sign-out or account check is in flight. */
  authBusy: boolean
  error: string | null
  localWidth: number | null
  init: () => () => void
  setView: (view: AiView) => void
  toggle: () => Promise<boolean>
  setOpen: (open: boolean) => Promise<boolean>
  setWidth: (width: number | null, persist: boolean) => void
  setSettings: (patch: Partial<AiSettings>) => Promise<boolean>
  setApiKey: (providerId: AiProviderId, key: string) => Promise<boolean>
  clearApiKey: (providerId: AiProviderId) => Promise<boolean>
  listModels: (providerId: AiProviderId) => Promise<string[] | null>
  login: (providerId: AiProviderId) => Promise<boolean>
  logout: (providerId: AiProviderId) => Promise<boolean>
  refreshAuth: (providerId: AiProviderId) => Promise<boolean>
  newConversation: () => Promise<boolean>
  selectConversation: (id: string) => Promise<boolean>
  deleteConversation: (id: string) => Promise<boolean>
  clearHistory: () => Promise<boolean>
  sendMessage: (input: AiSendMessageInput) => Promise<boolean>
  cancel: () => Promise<void>
  /** « Contrôler l'onglet » of this window (never saved). */
  setControlTab: (enabled: boolean) => Promise<boolean>
  /** The user's answer to the step waiting in the confirmation card. */
  confirmAction: (confirmationId: string, allow: boolean) => Promise<void>
}

export function applyAiStreamEvent(state: AiSidebarState, event: AiStreamEvent): AiSidebarState {
  const { conversation } = state
  if (event.type === 'start') {
    const { userMessage, assistantMessage, conversationId } = event
    const existing = conversation?.id === conversationId ? conversation : null
    return {
      ...state,
      streaming: { conversationId, messageId: assistantMessage.id },
      conversation: {
        id: conversationId,
        title: existing?.title ?? conversationTitle(userMessage.content),
        createdAt: existing?.createdAt ?? userMessage.createdAt,
        updatedAt: userMessage.createdAt,
        providerId: assistantMessage.providerId ?? state.settings.activeProviderId,
        model: assistantMessage.model ?? '',
        messages: [...(existing?.messages.filter(({ id }) => id !== userMessage.id && id !== assistantMessage.id) ?? []), userMessage, assistantMessage]
      }
    }
  }

  const streaming = event.type === 'end' && state.streaming?.messageId === event.message.id ? null : state.streaming
  if (conversation?.id !== event.conversationId) return streaming === state.streaming ? state : { ...state, streaming }
  const id = event.type === 'end' ? event.message.id : event.messageId
  const messages = conversation.messages.map((message) => {
    if (message.id !== id) return message
    if (event.type === 'context' && message.role === 'user') return { ...message, contextTabs: event.tabs }
    if (event.type === 'end') return event.message
    if (event.type === 'action') {
      if (message.role !== 'assistant') return message
      const actions = message.actions ?? []
      const index = actions.findIndex(({ id }) => id === event.action.id)
      return { ...message, actions: index === -1 ? [...actions, event.action] : actions.map((action, i) => (i === index ? event.action : action)) }
    }
    if (event.type !== 'delta' || message.status !== 'streaming') return message
    return {
      ...message,
      content: message.content + event.text,
      reasoning: event.reasoning ? (message.reasoning ?? '') + event.reasoning : message.reasoning
    }
  })
  return { ...state, streaming, conversation: { ...conversation, messages } }
}

/** Main persists the final answer. Settings/history broadcasts during a stream still carry its placeholder. */
export function mergeAiSnapshot(current: AiSidebarState | null, next: AiSidebarState): AiSidebarState {
  if (!next.streaming || current?.streaming?.messageId !== next.streaming.messageId
    || !next.conversation || current.conversation?.id !== next.conversation.id) return next

  const live = new Map(current.conversation.messages.map((message) => [message.id, message]))
  const messages = next.conversation.messages.map((message) => {
    const streamed = live.get(message.id)
    if (!streamed) return message
    if (message.id === next.streaming?.messageId && message.status === 'streaming') return streamed
    if (streamed.contextTabs.some((tab) => tab.charCount > 0 || tab.blocked || tab.truncated)) {
      return { ...message, contextTabs: streamed.contextTabs }
    }
    return message
  })
  return { ...next, conversation: { ...next.conversation, messages } }
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : ''
  return message || t('Impossible de joindre l’assistant.')
}

export const useAiStore = create<AiStore>((set, get) => {
  let snapshotVersion = 0
  let resizeVersion = 0

  const receive = (next: AiSidebarState): void => {
    set(({ state }) => ({ state: mergeAiSnapshot(state, next), loading: false }))
  }

  async function request<T>(invoke: () => Promise<T>): Promise<T | null> {
    set({ error: null })
    try {
      return await invoke()
    } catch (error) {
      set({ error: errorMessage(error) })
      return null
    }
  }

  async function update(invoke: () => Promise<AiSidebarState>): Promise<boolean> {
    const version = snapshotVersion
    const result = await request(invoke)
    if (!result) return false
    if (version === snapshotVersion) receive(result)
    return true
  }

  async function auth(invoke: () => Promise<AiSidebarState>): Promise<boolean> {
    if (get().authBusy) return false
    set({ authBusy: true })
    try {
      return await update(invoke)
    } finally {
      set({ authBusy: false })
    }
  }

  return {
    state: null,
    loading: true,
    sending: false,
    view: 'chat',
    modelListLoading: false,
    authBusy: false,
    error: null,
    localWidth: null,

    init: () => {
      let disposed = false
      const version = snapshotVersion
      const api = window.zak
      const off = [
        api.on('ai:state', (state) => {
          snapshotVersion++
          receive(state)
        }),
        api.on('ai:stream', (event) => {
          if (event.type === 'start' || event.type === 'end') snapshotVersion++
          set(({ state }) => state ? { state: applyAiStreamEvent(state, event) } : {})
        }),
        api.on('ai:toggle', () => void get().toggle())
      ]
      void api.invoke('ai:getState').then(
        (state) => { if (!disposed && version === snapshotVersion) receive(state) },
        (error) => { if (!disposed && !get().state) set({ error: errorMessage(error), loading: false }) }
      )
      return () => {
        disposed = true
        off.forEach((unsubscribe) => unsubscribe())
      }
    },

    setView: (view) => set({ view, error: null }),
    toggle: async () => {
      const current = get().state
      if (current) return get().setOpen(!current.settings.open)
      const state = await request(() => window.zak.invoke('ai:getState'))
      return state ? get().setOpen(!state.settings.open) : false
    },
    setOpen: (open) => get().setSettings({ open }),
    setWidth: (width, persist) => {
      const version = ++resizeVersion
      const bounded = width === null ? null : Math.round(Math.max(AI_SIDEBAR_MIN_WIDTH, Math.min(AI_SIDEBAR_MAX_WIDTH, width)))
      set({ localWidth: bounded })
      if (persist && bounded !== null) {
        void get().setSettings({ width: bounded }).finally(() => {
          if (version === resizeVersion) set({ localWidth: null })
        })
      }
    },
    setSettings: (patch) => update(() => window.zak.invoke('ai:setSettings', patch)),
    setApiKey: (providerId, key) => update(() => window.zak.invoke('ai:setApiKey', providerId, key)),
    clearApiKey: (providerId) => update(() => window.zak.invoke('ai:clearApiKey', providerId)),
    listModels: async (providerId) => {
      if (get().modelListLoading) return null
      set({ modelListLoading: true })
      try {
        return await request(() => window.zak.invoke('ai:listModels', providerId))
      } finally {
        set({ modelListLoading: false })
      }
    },
    login: (providerId) => auth(() => window.zak.invoke('ai:login', providerId)),
    logout: (providerId) => auth(() => window.zak.invoke('ai:logout', providerId)),
    refreshAuth: (providerId) => auth(() => window.zak.invoke('ai:refreshAuth', providerId)),
    newConversation: async () => {
      const ok = await update(() => window.zak.invoke('ai:newConversation'))
      if (ok) get().setView('chat')
      return ok
    },
    selectConversation: async (id) => {
      const ok = await update(() => window.zak.invoke('ai:selectConversation', id))
      if (ok) get().setView('chat')
      return ok
    },
    deleteConversation: (id) => update(() => window.zak.invoke('ai:deleteConversation', id)),
    clearHistory: () => update(() => window.zak.invoke('ai:clearHistory')),
    sendMessage: async (input) => {
      if (get().sending || get().state?.streaming) return false
      set({ sending: true })
      try {
        return (await request(() => window.zak.invoke('ai:sendMessage', input))) !== null
      } finally {
        set({ sending: false })
      }
    },
    cancel: async () => { await request(() => window.zak.invoke('ai:cancel')) },
    setControlTab: (enabled) => update(() => window.zak.invoke('ai:setControlTab', enabled)),
    confirmAction: async (confirmationId, allow) => { await request(() => window.zak.invoke('ai:confirmAction', confirmationId, allow)) }
  }
})
