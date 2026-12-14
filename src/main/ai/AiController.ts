import { t } from '@shared/i18n'
import {
  AI_EDITABLE_BASE_URL_PROVIDERS,
  AI_MAX_CONTEXT_TABS,
  AI_MAX_USER_TEXT,
  AI_PROVIDER_IDS,
  AI_PROVIDERS,
  aiBaseUrlOrigin,
  aiProviderBaseUrl,
  buildPromptMessages,
  conversationTitle,
  createPromptNonce,
  isAiProviderId,
  isSelectableAiProvider,
  type AiMessage,
  type AiPendingConfirmation,
  type AiProviderConfig,
  type AiProviderId,
  type AiPromptTab,
  type AiSendMessageInput,
  type AiSettings,
  type AiSidebarState,
  type AiStreamEvent,
  type AiSubscriptionStatus,
  type AiTabAction,
  type AiTabContextRef
} from '@shared/ai'
import type { EventChannels } from '@shared/ipc'
import type { ClearPeriod, TabId } from '@shared/types'
import { periodStart } from '../store/history'
import type { BrowserWindowHandle } from '../windows/WindowManager'
import type { AiKeyStore } from './AiKeyStore'
import { MemoryAiConversationStore, type AiChatRepository } from './AiConversationStore'
import { extractTabContent, hostOf, isExtractableUrl } from './pageContext'
import { AiProviderError, type ProviderRegistry } from './providers/registry'
import { TabController } from './tabControl'

/** What the controller needs of the window manager (an interface: unit tests give a fake). */
export interface AiWindows {
  all(): BrowserWindowHandle[]
  send<C extends 'ai:state' | 'ai:stream'>(handle: BrowserWindowHandle, channel: C, payload: EventChannels[C]): void
}

export interface AiControllerDeps {
  windows: AiWindows
  settings: { getAi(): AiSettings; setAi(patch: Partial<AiSettings>): AiSettings }
  keys: AiKeyStore
  /** Normal windows' conversations (SQLite). */
  persistent: AiChatRepository
  registry: ProviderRegistry
  keychainAvailable: () => boolean
  extract?: typeof extractTabContent
}

interface ActiveStream {
  controller: AbortController
  conversationId: string
  messageId: string
}

/** Pieces of an answer are sent to the sidebar at most this often (fewer IPC messages). */
const FLUSH_MS = 40
const LIST_MODELS_TIMEOUT_MS = 15_000

/**
 * The AI assistant sidebar (main side): settings, keys, conversations of each window (private
 * ones in memory only), reading the attached tabs, and streaming the answer to the window that
 * asked. One answer at a time per window; closing the window stops it.
 */
export class AiController {
  private readonly privateStores = new Map<number, MemoryAiConversationStore>()
  /** The conversation each window shows (null: a new one). */
  private readonly selected = new Map<number, string | null>()
  private readonly active = new Map<number, ActiveStream>()
  private readonly extract: typeof extractTabContent
  /** The settings as last sent to the windows. */
  private shownSettings = ''
  /**
   * « Share the tab shown » of each private window: off until turned on there, and never written to
   * the shared setting (a private window does not share a page unless asked to, in that window).
   */
  private readonly privateSharing = new Map<number, boolean>()
  /** The last known account of each subscription provider (never a token). */
  private readonly authStatus = new Map<AiProviderId, AiSubscriptionStatus>()
  private readonly authRefreshing = new Map<AiProviderId, Promise<AiSubscriptionStatus | null>>()
  /** Asked again while a read was running: read once more when it ends (a change is never lost). */
  private readonly authRefreshAgain = new Set<AiProviderId>()
  /** The providers whose account was read once already (read when a sidebar first shows them). */
  private readonly authRequested = new Set<AiProviderId>()
  private readonly offAuthChanged: () => void
  /** « Contrôler l'onglet » of each window: off until turned on there, never saved. */
  private readonly controlTabs = new Map<number, boolean>()
  /** The risky step of each window waiting for « Autoriser » / « Refuser ». */
  private readonly confirmations = new Map<number, { info: AiPendingConfirmation; resolve: (allow: boolean) => void }>()

  constructor(private readonly deps: AiControllerDeps) {
    this.extract = deps.extract ?? extractTabContent
    // Answers cut by a quit or a crash: not « streaming » forever.
    deps.persistent.markInterrupted()
    // A sign-in finished (in a Zak tab, in the Terminal) or a sign-out: every sidebar follows.
    this.offAuthChanged = deps.registry.onAuthChanged((id) => void this.refreshAuthStatus(id))
  }

  /** The subscription providers that can be used today. */
  private subscriptionIds(): AiProviderId[] {
    return AI_PROVIDER_IDS.filter((id) => AI_PROVIDERS[id].authMode === 'subscription' && !AI_PROVIDERS[id].comingSoon)
  }

  /** Reads a subscription provider's account again; the windows get it if it changed. */
  refreshAuthStatus(id: AiProviderId): Promise<AiSubscriptionStatus | null> {
    this.authRequested.add(id)
    const running = this.authRefreshing.get(id)
    if (running) {
      // The account may have changed after the running read started: it reads once more.
      this.authRefreshAgain.add(id)
      return running
    }
    const job = (async () => {
      let status: AiSubscriptionStatus | null
      do {
        this.authRefreshAgain.delete(id)
        status = await this.readAuthStatus(id)
      } while (this.authRefreshAgain.has(id))
      return status
    })().finally(() => this.authRefreshing.delete(id))
    this.authRefreshing.set(id, job)
    return job
  }

  private async readAuthStatus(id: AiProviderId): Promise<AiSubscriptionStatus | null> {
    let status: AiSubscriptionStatus | null
    try {
      status = await this.deps.registry.getSubscriptionStatus(id)
    } catch {
      // The CLI is there but did not answer: not signed in, as far as Zak can tell.
      const before = this.authStatus.get(id)
      status = { installed: before?.installed ?? true, signedIn: false, account: null, plan: null, loggingIn: false }
    }
    if (!status) return null
    const before = JSON.stringify(this.authStatus.get(id) ?? null)
    this.authStatus.set(id, status)
    if (JSON.stringify(status) !== before) this.broadcast()
    return status
  }

  /** Every subscription provider's account, read again (in the background). */
  refreshAllAuth(): Promise<void> {
    return Promise.all(this.subscriptionIds().map((id) => this.refreshAuthStatus(id))).then(() => undefined)
  }

  /**
   * The account of the provider the sidebar uses, read again: only that one, so opening the
   * assistant with Gemini chosen never starts `codex app-server` (the others are read when the
   * settings show them).
   */
  private refreshActiveAuth(settings: AiSettings): void {
    const id = settings.activeProviderId
    if (this.subscriptionIds().includes(id)) void this.refreshAuthStatus(id)
  }

  private subscriptionProvider(providerId: AiProviderId): AiProviderId {
    if (!isAiProviderId(providerId) || AI_PROVIDERS[providerId].authMode !== 'subscription' || AI_PROVIDERS[providerId].comingSoon) {
      throw new Error(t('Fournisseur inconnu.'))
    }
    return providerId
  }

  /** Starts the provider's own sign-in: ChatGPT's page opens in a new tab of this window. */
  async login(handle: BrowserWindowHandle, providerId: AiProviderId): Promise<AiSidebarState> {
    const id = this.subscriptionProvider(providerId)
    const status = await this.deps.registry.startLogin(id, (url) => {
      if (/^https:\/\//i.test(url) && !handle.window.isDestroyed()) handle.tabs.create(url)
    })
    this.authStatus.set(id, status)
    this.broadcast()
    return this.state(handle)
  }

  async logout(handle: BrowserWindowHandle, providerId: AiProviderId): Promise<AiSidebarState> {
    const id = this.subscriptionProvider(providerId)
    const status = await this.deps.registry.logout(id)
    this.authStatus.set(id, status)
    this.broadcast()
    return this.state(handle)
  }

  /** Asked by the settings (opened, « Check again »): this provider, and the others shown beside it. */
  async refreshAuth(handle: BrowserWindowHandle, providerId: AiProviderId): Promise<AiSidebarState> {
    const id = this.subscriptionProvider(providerId)
    for (const other of this.subscriptionIds()) if (other !== id) void this.refreshAuthStatus(other)
    await this.refreshAuthStatus(id)
    return this.state(handle)
  }

  /** Quitting: the CLIs running in the background stop. */
  dispose(): void {
    this.offAuthChanged()
    this.deps.registry.dispose()
  }

  private repo(handle: BrowserWindowHandle): AiChatRepository {
    if (!handle.private) return this.deps.persistent
    let store = this.privateStores.get(handle.window.id)
    if (!store) {
      store = new MemoryAiConversationStore()
      this.privateStores.set(handle.window.id, store)
    }
    return store
  }

  private providerName(id: AiProviderId, settings: AiSettings): string {
    return id === 'custom' ? settings.customName || t('Personnalisé (compatible OpenAI)') : AI_PROVIDERS[id].name
  }

  /** The origin the provider's key is sent to, with these settings. */
  private origin(settings: AiSettings, id: AiProviderId): string {
    return aiBaseUrlOrigin(aiProviderBaseUrl(settings, id))
  }

  private providers(settings: AiSettings): AiProviderConfig[] {
    const status = this.deps.keys.listStatus((id) => this.origin(settings, id))
    return AI_PROVIDER_IDS.map((id) => {
      const meta = AI_PROVIDERS[id]
      const key = status.get(id)
      return {
        id,
        name: this.providerName(id, settings),
        kind: meta.kind,
        authMode: meta.authMode,
        comingSoon: meta.comingSoon,
        subscription: meta.authMode === 'subscription' ? (this.authStatus.get(id) ?? null) : null,
        baseUrl: aiProviderBaseUrl(settings, id),
        defaultBaseUrl: meta.defaultBaseUrl,
        requiresApiKey: meta.requiresApiKey,
        hasKey: key?.hasKey ?? false,
        keyHint: key?.hint ?? null,
        defaultModels: [...meta.defaultModels],
        models: [...new Set([...meta.defaultModels, ...(settings.customModels[id] ?? [])])]
      }
    })
  }

  /** The settings as this window sees them (a private window has its own « share the tab shown »). */
  private windowSettings(handle: BrowserWindowHandle): AiSettings {
    const settings = this.deps.settings.getAi()
    return handle.private ? { ...settings, includeCurrentTab: this.privateSharing.get(handle.window.id) ?? false } : settings
  }

  state(handle: BrowserWindowHandle): AiSidebarState {
    const settings = this.windowSettings(handle)
    // The accounts are read the first time a sidebar shows (not at launch: nothing runs for
    // someone who never opens the assistant).
    if (settings.open && !this.authRequested.has(settings.activeProviderId)) this.refreshActiveAuth(settings)
    const repo = this.repo(handle)
    const id = this.selected.get(handle.window.id) ?? null
    const conversation = id ? repo.getConversation(id) : null
    if (id && !conversation) this.selected.set(handle.window.id, null)
    const active = this.active.get(handle.window.id)
    return {
      settings,
      providers: this.providers(settings),
      conversations: repo.listConversations(),
      conversation,
      streaming: active ? { conversationId: active.conversationId, messageId: active.messageId } : null,
      private: handle.private,
      keychainAvailable: this.deps.keychainAvailable(),
      controlTab: this.controlTabs.get(handle.window.id) ?? false,
      pendingConfirmation: this.confirmations.get(handle.window.id)?.info ?? null
    }
  }

  /** This window's sidebar gets its state again. */
  private sendState(handle: BrowserWindowHandle): void {
    if (!handle.window.isDestroyed()) this.deps.windows.send(handle, 'ai:state', this.state(handle))
  }

  /** « Contrôler l'onglet », in this window only (never written to config.json). */
  setControlTab(handle: BrowserWindowHandle, enabled: boolean): AiSidebarState {
    this.controlTabs.set(handle.window.id, enabled === true)
    // Turned off while a step waits for the user: that step is refused.
    if (enabled !== true) this.confirmations.get(handle.window.id)?.resolve(false)
    this.sendState(handle)
    return this.state(handle)
  }

  /** The user's « Autoriser » / « Refuser » for the step shown in this window. */
  confirmAction(handle: BrowserWindowHandle, confirmationId: string, allow: boolean): void {
    const pending = this.confirmations.get(handle.window.id)
    if (pending && pending.info.id === confirmationId) pending.resolve(allow === true)
  }

  /** Shows a risky step in the window's sidebar and waits for the user (refused if the answer stops). */
  private requestConfirmation(handle: BrowserWindowHandle, request: Omit<AiPendingConfirmation, 'id'>, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      if (signal.aborted || handle.window.isDestroyed()) return resolve(false)
      const windowId = handle.window.id
      // One question at a time: an older one still shown is refused.
      this.confirmations.get(windowId)?.resolve(false)
      const info: AiPendingConfirmation = { id: crypto.randomUUID(), ...request }
      const finish = (allow: boolean): void => {
        signal.removeEventListener('abort', onAbort)
        if (this.confirmations.get(windowId)?.info.id === info.id) {
          this.confirmations.delete(windowId)
          this.sendState(handle)
        }
        resolve(allow)
      }
      const onAbort = (): void => finish(false)
      this.confirmations.set(windowId, { info, resolve: finish })
      signal.addEventListener('abort', onAbort, { once: true })
      this.sendState(handle)
    })
  }

  /** Every window gets its state again (settings and keys are shared; normal windows share their conversations). */
  broadcast(): void {
    this.shownSettings = JSON.stringify(this.deps.settings.getAi())
    for (const handle of this.deps.windows.all()) this.deps.windows.send(handle, 'ai:state', this.state(handle))
  }

  /** config.json changed (maybe outside Zak: by hand, by an agent): the sidebars follow. */
  settingsChanged(): void {
    if (JSON.stringify(this.deps.settings.getAi()) !== this.shownSettings) this.broadcast()
  }

  /** The windows that show the same conversations as `handle`: all normal ones, or this private one. */
  private broadcastLike(handle: BrowserWindowHandle): void {
    if (handle.private) this.deps.windows.send(handle, 'ai:state', this.state(handle))
    else for (const other of this.deps.windows.all()) if (!other.private) this.deps.windows.send(other, 'ai:state', this.state(other))
  }

  setSettings(handle: BrowserWindowHandle, patch: Partial<AiSettings>): AiSidebarState {
    const rest: Partial<AiSettings> = { ...patch }
    // A provider still « Bientôt » cannot be chosen: the current one stays.
    if ('activeProviderId' in rest && !isSelectableAiProvider(rest.activeProviderId)) delete rest.activeProviderId
    // Opening the sidebar reads the accounts again (a sign-in may have happened outside Zak).
    if (rest.open === true) this.refreshActiveAuth({ ...this.deps.settings.getAi(), ...rest })
    if (handle.private && typeof patch?.includeCurrentTab === 'boolean') {
      // Only this private window: the shared setting stays as it is.
      this.privateSharing.set(handle.window.id, patch.includeCurrentTab)
      delete rest.includeCurrentTab
      this.deps.windows.send(handle, 'ai:state', this.state(handle))
    }
    if (Object.keys(rest).length === 0) return this.state(handle)
    const before = this.deps.settings.getAi()
    const after = this.deps.settings.setAi(rest)
    let keysChanged = false
    for (const id of AI_EDITABLE_BASE_URL_PROVIDERS) {
      const was = this.origin(before, id)
      const now = this.origin(after, id)
      if (was === now) continue
      // The key was given for another server: it is not sent to this one. A custom server that had
      // no address yet takes the key saved meanwhile.
      if (was === '' && now !== '') this.deps.keys.rebind(id, now)
      else this.deps.keys.clearKey(id)
      keysChanged = true
    }
    // config.json's change listener has usually broadcast already: only once more if needed.
    if (keysChanged) this.broadcast()
    else this.settingsChanged()
    return this.state(handle)
  }

  setApiKey(handle: BrowserWindowHandle, providerId: AiProviderId, key: string): AiSidebarState {
    if (!isAiProviderId(providerId)) throw new Error(t('Fournisseur inconnu.'))
    this.deps.keys.setKey(providerId, key, this.origin(this.deps.settings.getAi(), providerId))
    this.broadcast()
    return this.state(handle)
  }

  clearApiKey(handle: BrowserWindowHandle, providerId: AiProviderId): AiSidebarState {
    if (!isAiProviderId(providerId)) throw new Error(t('Fournisseur inconnu.'))
    this.deps.keys.clearKey(providerId)
    this.broadcast()
    return this.state(handle)
  }

  /** Asks the provider which models it has (Ollama: the installed ones); they join its list. */
  async listModels(providerId: AiProviderId): Promise<string[]> {
    if (!isAiProviderId(providerId)) throw new Error(t('Fournisseur inconnu.'))
    const settings = this.deps.settings.getAi()
    const signal = AbortSignal.timeout(LIST_MODELS_TIMEOUT_MS)
    const models = await this.deps.registry.listModels(
      {
        providerId,
        providerName: this.providerName(providerId, settings),
        baseUrl: aiProviderBaseUrl(settings, providerId),
        apiKey: this.deps.keys.getKey(providerId, this.origin(settings, providerId))
      },
      signal
    )
    if (models.length > 0) {
      this.deps.settings.setAi({ customModels: { ...settings.customModels, [providerId]: models } })
      this.broadcast()
    }
    return models
  }

  newConversation(handle: BrowserWindowHandle): AiSidebarState {
    this.selected.set(handle.window.id, null)
    return this.state(handle)
  }

  selectConversation(handle: BrowserWindowHandle, id: string): AiSidebarState {
    this.selected.set(handle.window.id, this.repo(handle).getConversation(id) ? id : null)
    return this.state(handle)
  }

  deleteConversation(handle: BrowserWindowHandle, id: string): AiSidebarState {
    const repo = this.repo(handle)
    for (const [windowId, stream] of this.active) {
      if (stream.conversationId === id && this.sameRepo(windowId, repo)) stream.controller.abort()
    }
    repo.deleteConversation(id)
    for (const [windowId, shown] of this.selected) if (shown === id) this.selected.set(windowId, null)
    this.broadcastLike(handle)
    return this.state(handle)
  }

  clearHistory(handle: BrowserWindowHandle): AiSidebarState {
    const repo = this.repo(handle)
    for (const [windowId, stream] of this.active) if (this.sameRepo(windowId, repo)) stream.controller.abort()
    repo.clearAll()
    for (const other of this.deps.windows.all()) if (this.repo(other) === repo) this.selected.set(other.window.id, null)
    this.broadcastLike(handle)
    return this.state(handle)
  }

  /**
   * « Effacer les données » cleared the browsing history: the normal windows' conversations of
   * that period go too (they hold tab titles, addresses and what was said of the pages).
   */
  clearPersistentHistory(period: ClearPeriod, now = Date.now()): void {
    const repo = this.deps.persistent
    const since = periodStart(period, now)
    for (const [windowId, stream] of this.active) if (this.sameRepo(windowId, repo)) stream.controller.abort()
    repo.clearSince(since)
    for (const other of this.deps.windows.all()) {
      const shown = this.selected.get(other.window.id)
      if (!other.private && shown && !repo.getConversation(shown)) this.selected.set(other.window.id, null)
    }
    for (const other of this.deps.windows.all()) if (!other.private) this.deps.windows.send(other, 'ai:state', this.state(other))
  }

  private sameRepo(windowId: number, repo: AiChatRepository): boolean {
    const handle = this.deps.windows.all().find((h) => h.window.id === windowId)
    return handle !== undefined && this.repo(handle) === repo
  }

  cancel(handle: BrowserWindowHandle): void {
    this.confirmations.get(handle.window.id)?.resolve(false)
    this.active.get(handle.window.id)?.controller.abort()
  }

  /** The window closes: its answer stops; a private window's conversations are gone. */
  windowClosing(handle: BrowserWindowHandle): void {
    const id = handle.window.id
    this.confirmations.get(id)?.resolve(false)
    this.confirmations.delete(id)
    this.active.get(id)?.controller.abort()
    this.active.delete(id)
    this.selected.delete(id)
    this.privateSharing.delete(id)
    this.controlTabs.delete(id)
    if (handle.private) {
      this.privateStores.get(id)?.clearAll()
      this.privateStores.delete(id)
    }
  }

  /** The tabs of this window to attach: the ones asked, the one shown if wanted, at most 8. */
  private contextTabs(handle: BrowserWindowHandle, input: AiSendMessageInput, settings: AiSettings): TabId[] {
    const ids: TabId[] = []
    const add = (id: TabId | null): void => {
      // Only this window's tabs: a renderer cannot read another window's (a private one's) pages.
      if (id !== null && Number.isInteger(id) && !ids.includes(id) && handle.tabs.get(id)) ids.push(id)
    }
    // A private window shares the tab shown only once asked to, in that window.
    const shareShown = handle.private ? (this.privateSharing.get(handle.window.id) ?? false) : settings.includeCurrentTab
    if (input.includeActiveTab ?? shareShown) add(handle.tabs.getActiveId())
    for (const id of Array.isArray(input.tabIds) ? input.tabIds : []) add(id)
    return ids.slice(0, AI_MAX_CONTEXT_TABS)
  }

  /**
   * Starts an answer: the question and an empty answer are saved at once (`start`), then the tabs
   * are read (`context`), then the answer streams (`delta`) until `end`. Resolves once started.
   */
  sendMessage(handle: BrowserWindowHandle, input: AiSendMessageInput): { conversationId: string; userMessageId: string; assistantMessageId: string } {
    const text = typeof input?.text === 'string' ? input.text.trim().slice(0, AI_MAX_USER_TEXT) : ''
    if (text === '') throw new Error(t('Écris une question.'))
    const settings = this.deps.settings.getAi()
    const providerId = isAiProviderId(input.providerId) ? input.providerId : settings.activeProviderId
    if (AI_PROVIDERS[providerId].comingSoon) throw new Error(t('{provider} sera bientôt disponible.', { provider: this.providerName(providerId, settings) }))
    const model = (typeof input.model === 'string' && input.model.trim()) || settings.activeModels[providerId] || AI_PROVIDERS[providerId].defaultModels[0] || ''
    const windowId = handle.window.id
    this.active.get(windowId)?.controller.abort()

    const repo = this.repo(handle)
    const existing = input.conversationId ? repo.getConversation(input.conversationId) : null
    const conversation = existing ?? repo.createConversation(providerId, model, conversationTitle(text))
    if (existing && (existing.providerId !== providerId || existing.model !== model)) repo.updateConversationMeta(existing.id, { providerId, model })
    const history = (existing?.messages ?? [])
      .filter((m) => (m.status === 'done' || m.status === 'cancelled') && m.content.trim() !== '')
      .map((m) => ({ role: m.role, content: m.content }))
    this.selected.set(windowId, conversation.id)

    const tabIds = this.contextTabs(handle, input, settings)
    const controlTabId = this.controlTarget(handle, input, providerId)
    const pending: AiTabContextRef[] = tabIds.map((tabId) => {
      const info = handle.tabs.snapshot(tabId)
      return { tabId, title: info?.title ?? '', url: info?.url ?? '', host: hostOf(info?.url ?? ''), favicon: info?.favicon ?? null, charCount: 0, truncated: false }
    })
    const now = Date.now()
    const userMessage: AiMessage = {
      id: crypto.randomUUID(),
      conversationId: conversation.id,
      role: 'user',
      content: text,
      reasoning: null,
      contextTabs: pending,
      providerId,
      model,
      status: 'done',
      error: null,
      createdAt: now
    }
    const assistantMessage: AiMessage = {
      ...userMessage,
      id: crypto.randomUUID(),
      role: 'assistant',
      content: '',
      contextTabs: [],
      status: 'streaming',
      createdAt: now + 1
    }
    repo.addMessage(userMessage)
    repo.addMessage(assistantMessage)

    const controller = new AbortController()
    this.active.set(windowId, { controller, conversationId: conversation.id, messageId: assistantMessage.id })
    this.emit(handle, { type: 'start', conversationId: conversation.id, userMessage, assistantMessage })
    this.broadcastLike(handle)
    void this.run(handle, repo, { conversationId: conversation.id, userMessage, assistantMessage, history, tabIds, controlTabId, providerId, model, settings }, controller)
    return { conversationId: conversation.id, userMessageId: userMessage.id, assistantMessageId: assistantMessage.id }
  }

  /**
   * The tab this answer may act in: the one shown, when « Contrôler l'onglet » is on, the provider
   * is ChatGPT / Codex (the only one with Zak's browser tools) and the tab is a web page.
   */
  private controlTarget(handle: BrowserWindowHandle, input: AiSendMessageInput, providerId: AiProviderId): TabId | null {
    // Only the window's own switch arms it (main-side): the message can turn it off, never on.
    if (this.controlTabs.get(handle.window.id) !== true || input.controlTab === false || providerId !== 'codex') return null
    const tabId = handle.tabs.getActiveId()
    const wc = tabId !== null ? handle.tabs.get(tabId) : undefined
    // A web page; on the Chrome Web Store the answer is told it cannot act there (tabControl.ts).
    if (!wc || wc.isDestroyed() || !isExtractableUrl(wc.getURL())) return null
    return tabId
  }

  private emit(handle: BrowserWindowHandle, event: AiStreamEvent): void {
    if (!handle.window.isDestroyed()) this.deps.windows.send(handle, 'ai:stream', event)
  }

  private async run(
    handle: BrowserWindowHandle,
    repo: AiChatRepository,
    job: {
      conversationId: string
      userMessage: AiMessage
      assistantMessage: AiMessage
      history: { role: 'user' | 'assistant'; content: string }[]
      tabIds: TabId[]
      controlTabId: TabId | null
      providerId: AiProviderId
      model: string
      settings: AiSettings
    },
    controller: AbortController
  ): Promise<void> {
    const { conversationId, assistantMessage, providerId } = job
    const { signal } = controller
    let content = ''
    let reasoning = ''
    let pendingText = ''
    let pendingReasoning = ''
    let timer: ReturnType<typeof setTimeout> | null = null
    const flush = (): void => {
      if (timer) clearTimeout(timer)
      timer = null
      if (pendingText === '' && pendingReasoning === '') return
      this.emit(handle, { type: 'delta', conversationId, messageId: assistantMessage.id, text: pendingText, ...(pendingReasoning ? { reasoning: pendingReasoning } : {}) })
      pendingText = ''
      pendingReasoning = ''
    }
    let status: AiMessage['status'] = 'done'
    let error: string | null = null
    const actions: AiTabAction[] = []
    try {
      const nonce = createPromptNonce()
      const tabControl = this.tabController(handle, job.controlTabId, nonce, (action) => {
        const index = actions.findIndex(({ id }) => id === action.id)
        if (index === -1) actions.push(action)
        else actions[index] = action
        this.emit(handle, { type: 'action', conversationId, messageId: assistantMessage.id, action })
      })
      const [tabs, snapshot] = await Promise.all([this.readTabs(handle, job.tabIds, signal), tabControl?.initialSnapshot(signal) ?? Promise.resolve(null)])
      const prompt = buildPromptMessages({
        history: job.history,
        userText: job.userMessage.content,
        tabs,
        nonce,
        ...(tabControl ? { control: { snapshot: snapshot ?? 'The tab did not answer yet: call page_snapshot.' } } : {})
      })
      repo.updateMessage(job.userMessage.id, { contextTabs: prompt.tabs })
      this.emit(handle, { type: 'context', conversationId, messageId: job.userMessage.id, tabs: prompt.tabs })
      if (signal.aborted) throw new AiProviderError('cancelled', t('Réponse arrêtée.'))
      await this.deps.registry.streamChat(
        {
          providerId,
          providerName: this.providerName(providerId, job.settings),
          baseUrl: aiProviderBaseUrl(job.settings, providerId),
          apiKey: this.deps.keys.getKey(providerId, this.origin(job.settings, providerId)),
          model: job.model,
          messages: prompt.messages,
          ...(tabControl ? { tools: tabControl.runtime() } : {})
        },
        {
          onDelta: (text, thought) => {
            if (signal.aborted) return
            content += text
            pendingText += text
            if (thought) {
              reasoning += thought
              pendingReasoning += thought
            }
            if (!timer) timer = setTimeout(flush, FLUSH_MS)
          }
        },
        signal
      )
    } catch (err) {
      if (signal.aborted || (err instanceof AiProviderError && err.kind === 'cancelled')) status = 'cancelled'
      else {
        status = 'error'
        error = err instanceof AiProviderError ? err.message : t('L’assistant n’a pas pu répondre.')
      }
    }
    flush()
    // The answer is over: a step still waiting for the user is refused.
    if (this.active.get(handle.window.id)?.controller === controller) this.confirmations.get(handle.window.id)?.resolve(false)
    // No step stays « running » once the answer is over (stopped: refused; otherwise: failed).
    for (const [index, action] of actions.entries()) {
      if (action.status !== 'running') continue
      const ended: AiTabAction = { ...action, status: status === 'cancelled' ? 'denied' : 'error', detail: action.detail ?? (status === 'cancelled' ? t('Réponse arrêtée.') : t('Action impossible.')) }
      actions[index] = ended
      this.emit(handle, { type: 'action', conversationId, messageId: assistantMessage.id, action: ended })
    }
    const final: AiMessage = { ...assistantMessage, content, reasoning: reasoning || null, status, error, ...(actions.length > 0 ? { actions: [...actions] } : {}) }
    // The conversation may have been deleted meanwhile: nothing to save then.
    if (repo.getConversation(conversationId)) {
      repo.updateMessage(assistantMessage.id, { content: final.content, reasoning: final.reasoning, status, error, ...(actions.length > 0 ? { actions: final.actions } : {}) })
      repo.updateConversationMeta(conversationId, { updatedAt: Date.now() })
    }
    const active = this.active.get(handle.window.id)
    if (active?.controller === controller) this.active.delete(handle.window.id)
    this.emit(handle, { type: 'end', conversationId, message: final })
    if (!handle.window.isDestroyed()) this.broadcastLike(handle)
  }

  /** « Contrôler l'onglet »: the browser tools of this answer, locked on the tab shown when it started. */
  private tabController(handle: BrowserWindowHandle, tabId: TabId | null, nonce: string, onAction: (action: AiTabAction) => void): TabController | null {
    if (tabId === null) return null
    const wc = handle.tabs.get(tabId)
    if (!wc || wc.isDestroyed()) return null
    const windowId = handle.window.id
    return new TabController({
      wc,
      nonce,
      isShown: () => !handle.window.isDestroyed() && handle.tabs.getActiveId() === tabId && handle.tabs.get(tabId) === wc,
      // Turned off mid-answer: the next step is refused.
      isEnabled: () => this.controlTabs.get(windowId) === true,
      confirm: (request, signal) => this.requestConfirmation(handle, request, signal),
      onAction,
      // After Enter in a page field: the keyboard goes back to the window (the sidebar's composer).
      restoreFocus: () => {
        if (!handle.window.isDestroyed()) handle.window.webContents.focus()
      }
    })
  }

  /** The attached tabs, read side by side (each one 3 s at most). */
  private async readTabs(handle: BrowserWindowHandle, tabIds: TabId[], signal: AbortSignal): Promise<AiPromptTab[]> {
    return Promise.all(
      tabIds.map(async (tabId) => {
        const wc = handle.tabs.get(tabId)
        const info = handle.tabs.snapshot(tabId) ?? { title: '', url: '', favicon: null }
        if (!wc) return { ref: { tabId, title: info.title, url: info.url, host: hostOf(info.url), favicon: info.favicon, charCount: 0, truncated: false, blocked: true }, text: '' }
        return this.extract(wc, tabId, info, { signal })
      })
    )
  }
}
