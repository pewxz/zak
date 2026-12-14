import { memo, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import {
  AI_MAX_CONTEXT_TABS,
  AI_SIDEBAR_MAX_WIDTH,
  AI_SIDEBAR_MIN_WIDTH,
  isAiProviderReady,
  type AiMessage,
  type AiPendingConfirmation,
  type AiProviderConfig,
  type AiSidebarState,
  type AiTabAction
} from '@shared/ai'
import { isWebContextTab } from '@shared/aiMentions'
import { locale, t } from '@shared/i18n'
import type { TabId } from '@shared/types'
import { useAiStore } from '../../store/useAiStore'
import { selectActiveTab, useBrowserStore } from '../../store/useBrowserStore'
import { ToolIcon } from '../../tools/icons'
import { IconButton, ToolButton } from '../../tools/ui'
import { AiComposer, AiTabIcon } from './AiComposer'
import { AiHistoryView } from './AiHistoryView'
import { AiSettingsView } from './AiSettingsView'
import { CopyButton, MarkdownMessage } from './MarkdownMessage'

export function AiSidebar(): JSX.Element | null {
  const state = useAiStore((s) => s.state)
  const sending = useAiStore((s) => s.sending)
  const view = useAiStore((s) => s.view)
  const error = useAiStore((s) => s.error)
  const localWidth = useAiStore((s) => s.localWidth)
  const [draftVersion, setDraftVersion] = useState(0)
  const handleRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null)

  useLayoutEffect(() => {
    const handle = handleRef.current
    return () => {
      const current = drag.current
      if (!current) return
      drag.current = null
      if (handle?.hasPointerCapture(current.pointerId)) handle.releasePointerCapture(current.pointerId)
      useAiStore.getState().setWidth(null, false)
    }
  }, [])

  if (!state) return null
  const provider = state.providers.find(({ id }) => id === state.settings.activeProviderId)
  if (!provider) return null
  const model = state.settings.activeModels[provider.id] ?? provider.defaultModels[0]
  const width = localWidth ?? state.settings.width
  const setView = useAiStore.getState().setView
  const busy = sending || state.streaming !== null

  function resize(event: PointerEvent<HTMLDivElement>, persist: boolean): void {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    if (persist) drag.current = null
    useAiStore.getState().setWidth(current.width + current.x - event.clientX, persist)
  }

  return (
    <aside
      role="complementary"
      aria-label={t('Assistant IA')}
      data-testid="ai-sidebar"
      style={{ width }}
      className="tool-surface no-drag relative mb-[7px] flex min-w-0 flex-col rounded-b-[14px] bg-cream text-cream-ink selection:bg-iris-bg selection:text-iris-text"
    >
      <div
        ref={handleRef}
        role="separator"
        tabIndex={0}
        aria-label={t('Largeur du panneau IA')}
        aria-controls="ai-sidebar-content"
        aria-orientation="vertical"
        aria-valuemin={AI_SIDEBAR_MIN_WIDTH}
        aria-valuemax={AI_SIDEBAR_MAX_WIDTH}
        aria-valuenow={width}
        data-testid="ai-resize"
        className="group absolute inset-y-0 -left-[5px] z-20 w-2 cursor-col-resize touch-none select-none focus-visible:outline-2 focus-visible:outline-iris"
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { pointerId: event.pointerId, x: event.clientX, width }
        }}
        onPointerMove={(event) => resize(event, false)}
        onPointerUp={(event) => resize(event, true)}
        onLostPointerCapture={(event) => {
          if (drag.current?.pointerId !== event.pointerId) return
          drag.current = null
          useAiStore.getState().setWidth(null, false)
        }}
        onPointerCancel={(event) => {
          if (drag.current?.pointerId !== event.pointerId) return
          drag.current = null
          useAiStore.getState().setWidth(null, false)
        }}
        onKeyDown={(event) => {
          const widths: Record<string, number> = {
            ArrowLeft: width + 16,
            ArrowRight: width - 16,
            Home: AI_SIDEBAR_MIN_WIDTH,
            End: AI_SIDEBAR_MAX_WIDTH
          }
          const next = widths[event.key]
          if (typeof next !== 'number') return
          event.preventDefault()
          useAiStore.getState().setWidth(next, true)
        }}
      >
        <span className="pointer-events-none absolute top-1/2 left-1 h-8 w-[2px] -translate-y-1/2 rounded-full bg-cream-edge transition-colors group-hover:bg-iris group-focus-visible:bg-iris" />
      </div>
      <div id="ai-sidebar-content" className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-[14px]">
        <header className="shrink-0 border-b border-cream-edge px-3 pt-2 pb-2.5">
          <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-0.5">
            <h2 className="flex min-w-0 items-center gap-1.5 px-0.5 text-[14px] font-semibold">
              <ToolIcon name="sparkles" size={16} className="text-iris-text" />
              {t('Assistant IA')}
            </h2>
            <div className="flex flex-wrap items-center gap-0.5">
              <IconButton
                icon="square-pen"
                label={t('Nouvel échange')}
                testId="ai-new-chat"
                disabled={busy}
                onClick={async () => {
                  if (await useAiStore.getState().newConversation()) setDraftVersion((version) => version + 1)
                }}
              />
              <IconButton icon="history" label={t('Historique des échanges')} testId="ai-history-btn" pressed={view === 'history'} onClick={() => setView(view === 'history' ? 'chat' : 'history')} />
              <IconButton icon="settings-2" label={t('Réglages de l’assistant')} testId="ai-settings-btn" pressed={view === 'settings'} onClick={() => setView(view === 'settings' ? 'chat' : 'settings')} />
              <IconButton icon="x" label={t('Fermer')} testId="ai-close-btn" onClick={() => void useAiStore.getState().setOpen(false)} />
            </div>
          </div>
          <button
            type="button"
            onClick={() => setView('settings')}
            title={t('Choisir le fournisseur et le modèle')}
            className="mt-1 flex max-w-full items-center gap-1.5 rounded-full bg-iris-bg px-2.5 py-0.5 text-[11px] font-medium text-iris-text transition-colors hover:bg-field"
          >
            <span className="truncate">{model ? provider.name + ' · ' + model : provider.name}</span>
            <ToolIcon name="chevron-down" size={12} />
          </button>
        </header>
        {state.private && (
          <p data-testid="ai-private-notice" className="flex shrink-0 items-start gap-2 border-b border-cream-edge bg-raised px-3 py-2 text-[11px] text-cream-sub">
            <ToolIcon name="lock-keyhole" size={14} className="mt-0.5 text-iris-text" />
            {t('Navigation privée — les échanges restent en mémoire et disparaissent à la fermeture.')}
          </p>
        )}
        {error && <p role="alert" className="shrink-0 border-b border-cream-edge bg-raised px-3 py-2 text-[12px] break-words text-pink-button">{error}</p>}
        <AiChat
          key={draftVersion}
          state={state}
          provider={provider}
          ready={isAiProviderReady(provider, model)}
          hidden={view !== 'chat'}
          sending={sending}
        />
        {view === 'settings' && <AiSettingsView state={state} provider={provider} />}
        {view === 'history' && <AiHistoryView state={state} busy={busy} />}
      </div>
    </aside>
  )
}

const EMPTY_MESSAGES: AiMessage[] = []

function AiChat({ state, provider, ready, hidden, sending }: {
  state: AiSidebarState; provider: AiProviderConfig; ready: boolean; hidden: boolean; sending: boolean
}): JSX.Element {
  const [attachedIds, setAttachedIds] = useState<TabId[]>([])
  const [sharingOverride, setSharingOverride] = useState<boolean | null>(null)
  const sharingChange = useRef(0)
  const tabs = useBrowserStore((s) => s.tabs)
  const activeTab = useBrowserStore(selectActiveTab)
  const activeTabShareable = Boolean(activeTab && isWebContextTab(activeTab.url))
  const webTabs = tabs.filter(({ url }) => isWebContextTab(url))
  const orderedTabs = activeTab && activeTabShareable ? [activeTab, ...webTabs.filter(({ id }) => id !== activeTab.id)] : webTabs
  const mentionedTabs = attachedIds.flatMap((id) => {
    const tab = webTabs.find((item) => item.id === id)
    return tab ? [tab] : []
  })
  const includeActiveTab = activeTabShareable && (sharingOverride ?? state.settings.includeCurrentTab) &&
    (mentionedTabs.length < AI_MAX_CONTEXT_TABS || mentionedTabs.some(({ id }) => id === activeTab?.id))
  const tabIds = [...new Set([...(includeActiveTab && activeTab ? [activeTab.id] : []), ...mentionedTabs.map(({ id }) => id)])]
  const messages = state.conversation?.messages ?? EMPTY_MESSAGES
  const scrollRef = useRef<HTMLDivElement>(null)
  const messageListRef = useRef<HTMLDivElement>(null)
  const followsTail = useRef(true)
  const conversationId = state.conversation?.id ?? null
  const streaming = state.streaming !== null
  // « Contrôler l'onglet »: ChatGPT / Codex only (Zak's browser tools), on a web page.
  const controlAvailable = provider.id === 'codex' && activeTabShareable
  const controlUnavailableReason = provider.id !== 'codex' ? t('Disponible avec ChatGPT / Codex') : t('Disponible sur une page web')

  useLayoutEffect(() => {
    followsTail.current = true
  }, [conversationId])

  useLayoutEffect(() => {
    const scroller = scrollRef.current
    const list = messageListRef.current
    if (!scroller || !list || hidden) return
    const follow = (): void => {
      if (followsTail.current) scroller.scrollTop = scroller.scrollHeight
    }
    const observer = new ResizeObserver(follow)
    observer.observe(scroller)
    observer.observe(list)
    follow()
    return () => observer.disconnect()
  }, [hidden, conversationId])

  async function send(text: string): Promise<boolean> {
    // Use the exact tab IDs in the composer, even if the active tab changes during IPC.
    const ok = await useAiStore.getState().sendMessage({ text, conversationId, tabIds, includeActiveTab: false, controlTab: state.controlTab && controlAvailable })
    if (ok) {
      followsTail.current = true
      const scroller = scrollRef.current
      if (scroller) scroller.scrollTop = scroller.scrollHeight
      setAttachedIds([])
    }
    return ok
  }

  const prompts = tabIds.length === 1
    ? [t('Résumer cette page'), t('Points clés')]
    : tabIds.length >= 2 ? [t('Comparer ces onglets'), t('Extraire les informations clés')] : []

  return (
    <div hidden={hidden} className={hidden ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
      {!ready && <SetupBanner provider={provider} />}
      <div
        ref={scrollRef}
        data-testid="ai-messages"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
          followsTail.current = scrollHeight - scrollTop - clientHeight < 28
        }}
      >
        <div ref={messageListRef} className={messages.length ? 'space-y-5 px-4 py-4' : 'flex min-h-full flex-col justify-end px-4 py-5'}>
          {messages.length > 0 ? messages.map((message) => <ChatMessage key={message.id} message={message} />) : (
            <>
              <h3 className="mb-2 font-serif text-[25px] leading-tight tracking-tight">{t('Que veux-tu explorer ?')}</h3>
              <p data-testid="ai-empty-hint" className="mb-3 text-[13px] leading-relaxed text-cream-sub">
                {ready
                  ? t('Pose une question sur cet onglet ou tape @ pour en mentionner d’autres.')
                  : provider.authMode === 'subscription'
                    ? t('Connecte ton compte {provider} pour poser des questions sur tes onglets.', { provider: provider.name })
                    : t('Pose une question ou joins un onglet avec @.')}
              </p>
              {prompts.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {prompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={!ready || streaming || sending}
                      className="flex items-center gap-1.5 rounded-full border border-cream-edge bg-raised px-2.5 py-1.5 text-left text-[11px] font-medium text-iris-text transition-colors hover:bg-iris-bg disabled:text-cream-sub"
                      onClick={() => void send(prompt)}
                    >
                      {prompt} <ToolIcon name="arrow-right" size={12} />
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {state.pendingConfirmation && <ConfirmCard key={state.pendingConfirmation.id} confirmation={state.pendingConfirmation} />}
      <AiComposer
        tabs={orderedTabs}
        controlTab={state.controlTab}
        controlAvailable={controlAvailable}
        controlUnavailableReason={controlUnavailableReason}
        setControlTab={(on) => { void useAiStore.getState().setControlTab(on) }}
        activeTab={activeTab}
        activeTabShareable={activeTabShareable}
        includeActiveTab={includeActiveTab}
        mentionedTabs={mentionedTabs}
        attachmentCount={tabIds.length}
        setIncludeActiveTab={(on) => {
          setSharingOverride(on)
          if (!on && activeTab) setAttachedIds((ids) => ids.filter((id) => id !== activeTab.id))
          const change = ++sharingChange.current
          void useAiStore.getState().setSettings({ includeCurrentTab: on }).then((ok) => {
            if (ok && change === sharingChange.current) setSharingOverride(null)
          })
        }}
        addTab={(id) => setAttachedIds([...mentionedTabs.map((tab) => tab.id), id])}
        removeTab={(id) => setAttachedIds((ids) => ids.filter((item) => item !== id))}
        ready={ready}
        streaming={streaming}
        sending={sending}
        send={send}
        cancel={() => { void useAiStore.getState().cancel() }}
      />
    </div>
  )
}

/** What is missing before the first question: the CLI, the account, or the key. */
function SetupBanner({ provider }: { provider: AiProviderConfig }): JSX.Element {
  const busy = useAiStore((s) => s.authBusy)
  const sub = provider.subscription
  const openSettings = (): void => useAiStore.getState().setView('settings')
  let icon: 'key-round' | 'info' = 'key-round'
  let text: string
  let action: JSX.Element
  if (provider.authMode === 'subscription') {
    icon = 'info'
    if (!sub) text = t('Vérification du compte…')
    else if (!sub.installed) text = provider.id === 'codex' ? t('Codex CLI n’est pas installé.') : t('Gemini CLI n’est pas installé.')
    else if (sub.loggingIn) text = provider.id === 'codex' ? t('Connexion en cours dans un onglet…') : t('Connexion en cours dans le Terminal…')
    else text = t('Connecte ton compte {provider} pour commencer.', { provider: provider.name })
    // A sign-in left unfinished (its tab closed) can always be started again.
    action = sub?.installed && !sub.signedIn
      ? (
        <>
          <ToolButton kind="primary" testId="ai-banner-login" disabled={busy} onClick={() => void useAiStore.getState().login(provider.id)}>{t('Se connecter')}</ToolButton>
          <ToolButton kind="ghost" testId="ai-open-settings" onClick={openSettings}>{t('Ouvrir les réglages')}</ToolButton>
        </>
      )
      : <ToolButton kind="ghost" testId="ai-open-settings" onClick={openSettings}>{t('Ouvrir les réglages')}</ToolButton>
  } else {
    text = provider.requiresApiKey && !provider.hasKey ? t('Une clé API est nécessaire.') : t('Configure ton fournisseur pour commencer.')
    action = (
      <ToolButton kind="ghost" onClick={openSettings}>
        {provider.requiresApiKey && !provider.hasKey ? t('Configurer la clé API') : t('Configurer le fournisseur')}
      </ToolButton>
    )
  }
  return (
    <div data-testid="ai-setup-banner" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-cream-edge px-3 py-2.5">
      <p className="flex min-w-0 items-center gap-1.5 text-[12px] text-cream-sub">
        <ToolIcon name={icon} size={14} className="text-iris-text" />
        {text}
      </p>
      <div className="flex flex-wrap gap-1.5">{action}</div>
    </div>
  )
}

/** A risky step of « Contrôler l'onglet » waiting for the user. */
function ConfirmCard({ confirmation }: { confirmation: AiPendingConfirmation }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const answer = (allow: boolean): void => {
    setBusy(true)
    void useAiStore.getState().confirmAction(confirmation.id, allow).finally(() => setBusy(false))
  }
  return (
    <section
      role="alertdialog"
      aria-labelledby="ai-confirm-title"
      aria-describedby="ai-confirm-reason"
      data-testid="ai-confirm-card"
      className="mx-3 mb-1 shrink-0 rounded-xl border border-iris bg-iris-bg px-3 py-2.5 text-iris-text"
    >
      <p id="ai-confirm-title" className="flex items-start gap-1.5 text-[12px] font-semibold">
        <ToolIcon name="shield-alert" size={15} className="mt-px" />
        <span className="min-w-0 break-words">{t('L’assistant veut : {action}', { action: confirmation.summary })}</span>
      </p>
      <p id="ai-confirm-reason" className="mt-1 text-[11px] leading-snug">{confirmation.reason}</p>
      {confirmation.target && <p className="mt-1 truncate font-mono text-[11px]" title={confirmation.target}>{confirmation.target}</p>}
      <div className="mt-2 flex gap-1.5">
        <ToolButton kind="primary" testId="ai-confirm-allow" disabled={busy} onClick={() => answer(true)}>{t('Autoriser')}</ToolButton>
        <ToolButton kind="ghost" testId="ai-confirm-deny" disabled={busy} onClick={() => answer(false)}>{t('Refuser')}</ToolButton>
      </div>
    </section>
  )
}

const ACTION_ICONS: Record<AiTabAction['status'], 'loader-circle' | 'check' | 'shield-x' | 'triangle-alert'> = {
  running: 'loader-circle',
  done: 'check',
  denied: 'shield-x',
  error: 'triangle-alert'
}

/** The steps the assistant took in the tab for this answer. */
function ActionList({ actions }: { actions: AiTabAction[] }): JSX.Element {
  return (
    <ol aria-label={t('Actions dans l’onglet')} data-testid="ai-action-list" className="mb-2 flex flex-col gap-1">
      {actions.map((action) => (
        <li
          key={action.id}
          data-testid="ai-action"
          data-status={action.status}
          title={action.detail ? action.summary + ' · ' + action.detail : action.summary}
          className={'flex w-fit max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] ' +
            (action.status === 'denied' || action.status === 'error' ? 'bg-raised text-pink-button' : 'bg-iris-bg text-iris-text')}
        >
          <ToolIcon name={ACTION_ICONS[action.status]} size={12} className={action.status === 'running' ? 'motion-safe:animate-spin' : ''} />
          <span className="min-w-0 truncate">{action.summary}</span>
          {action.detail && <span className="min-w-0 truncate text-cream-sub">· {action.detail}</span>}
        </li>
      ))}
    </ol>
  )
}

const ChatMessage = memo(function ChatMessage({ message }: { message: AiMessage }): JSX.Element {
  if (message.role === 'user') {
    return (
      <article aria-label={t('Ta question')} className="ml-auto w-fit max-w-[94%] rounded-2xl bg-iris-bg px-3.5 py-2.5">
        <p className="text-[13px] break-words whitespace-pre-wrap [overflow-wrap:anywhere]">{message.content}</p>
        {message.contextTabs.length > 0 && (
          <ul aria-label={t('Pages jointes')} className="mt-2 flex flex-wrap gap-1.5">
            {message.contextTabs.map((tab) => {
              const title = tab.title || tab.host || tab.url || t('Onglet indisponible')
              const counts = t('{n} caractères', { n: tab.charCount.toLocaleString(locale()) })
              const detail = tab.blocked ? t('Page non partagée') : tab.truncated ? t('{count} · texte abrégé', { count: counts }) : counts
              return (
                <li key={tab.tabId} title={[title, tab.host, detail].filter(Boolean).join(' · ')} className="flex min-w-0 max-w-full items-center gap-1.5 rounded-lg bg-raised px-2 py-1 text-[10px] leading-tight">
                  <AiTabIcon favicon={tab.favicon} />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{title}</span>
                    <span className="block truncate text-cream-sub">{[tab.host, detail].filter(Boolean).join(' · ')}</span>
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </article>
    )
  }

  return (
    <article aria-label={t('Réponse de l’assistant')} className="min-w-0 text-[13px] leading-relaxed">
      {message.actions && message.actions.length > 0 && <ActionList actions={message.actions} />}
      <MarkdownMessage content={message.content} reasoning={message.reasoning} />
      {message.status === 'streaming' && (
        <p role="status" className="mt-2 flex items-center gap-1.5 text-[11px] text-cream-sub">
          <span className="size-1.5 rounded-full bg-iris motion-safe:animate-pulse" aria-hidden />
          {t('Réponse en cours…')}
        </p>
      )}
      {message.status === 'cancelled' && <p role="status" className="mt-2 text-[12px] text-cream-sub">{t('Réponse arrêtée.')}</p>}
      {message.status === 'error' && <p role="alert" className="mt-2 break-words text-pink-button">{message.error || t('L’assistant n’a pas pu répondre.')}</p>}
      {message.content && message.status !== 'streaming' && (
        <div className="mt-1.5 -ml-2 flex"><CopyButton label={t('Copier la réponse')} value={message.content} /></div>
      )}
    </article>
  )
})
