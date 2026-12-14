import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { AI_MAX_CONTEXT_TABS, AI_MAX_USER_TEXT } from '@shared/ai'
import { filterMentionTabs, findMentionTrigger, mentionTabHost, removeMentionTrigger } from '@shared/aiMentions'
import { plural, t } from '@shared/i18n'
import type { TabId, TabInfo } from '@shared/types'
import { ToolIcon } from '../../tools/icons'
import { IconButton } from '../../tools/ui'

export function AiTabIcon({ favicon }: { favicon: string | null }): JSX.Element {
  const [failed, setFailed] = useState<string | null>(null)
  if (favicon && failed !== favicon) {
    return <img src={favicon} alt="" draggable={false} onError={() => setFailed(favicon)} className="size-[14px] shrink-0 rounded-sm" />
  }
  return <ToolIcon name="globe" size={14} className="text-cream-sub" />
}

interface ComposerProps {
  tabs: TabInfo[]
  activeTab: TabInfo | undefined
  activeTabShareable: boolean
  includeActiveTab: boolean
  /** « Contrôler l'onglet » armed, and whether it can be (ChatGPT / Codex on a web page). */
  controlTab: boolean
  controlAvailable: boolean
  controlUnavailableReason: string
  setControlTab: (on: boolean) => void
  mentionedTabs: TabInfo[]
  attachmentCount: number
  setIncludeActiveTab: (on: boolean) => void
  addTab: (id: TabId) => void
  removeTab: (id: TabId) => void
  streaming: boolean
  sending: boolean
  ready: boolean
  send: (text: string) => Promise<boolean>
  cancel: () => void
}

export function AiComposer(props: ComposerProps): JSX.Element {
  const { activeTab, includeActiveTab, mentionedTabs, streaming, sending, ready } = props
  const [draft, setDraft] = useState('')
  const [caret, setCaret] = useState<number | null>(null)
  const [dismissedText, setDismissedText] = useState<string | null>(null)
  const [selection, setSelection] = useState(0)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const pendingCaret = useRef<number | null>(null)
  const optionRef = useRef<HTMLLIElement>(null)
  const menuId = useId()
  const atLimit = props.attachmentCount >= AI_MAX_CONTEXT_TABS
  const trigger = caret === null || draft === dismissedText || atLimit ? null : findMentionTrigger(draft, caret)
  const candidates = trigger
    ? filterMentionTabs(props.tabs, trigger.query, new Set([
      ...mentionedTabs.map(({ id }) => id),
      ...(includeActiveTab && activeTab ? [activeTab.id] : [])
    ])).slice(0, 12)
    : []
  const activeOption = Math.min(selection, Math.max(0, candidates.length - 1))
  const optionId = (id: TabId): string => menuId + '-' + id

  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = input.scrollHeight + 'px'
    if (pendingCaret.current !== null) {
      input.focus()
      input.setSelectionRange(pendingCaret.current, pendingCaret.current)
      pendingCaret.current = null
    }
  }, [draft])

  useLayoutEffect(() => {
    optionRef.current?.scrollIntoView({ block: 'nearest' })
  }, [activeOption, trigger?.query])

  function trackSelection(input: HTMLTextAreaElement): void {
    setCaret(input.selectionStart === input.selectionEnd ? input.selectionStart : null)
  }

  function attach(id: TabId): void {
    if (!trigger) return
    const next = removeMentionTrigger(draft, trigger)
    props.addTab(id)
    setDraft(next.text)
    setCaret(next.caret)
    setDismissedText(next.text)
    pendingCaret.current = next.caret
  }

  async function submit(): Promise<void> {
    if (!draft.trim() || !ready || streaming || sending) return
    if (await props.send(draft.trim())) {
      setDraft('')
      setCaret(null)
      setDismissedText(null)
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (trigger && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setDismissedText(draft)
      return
    }
    if (candidates.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const direction = event.key === 'ArrowDown' ? 1 : -1
        setSelection((activeOption + direction + candidates.length) % candidates.length)
        return
      }
      if (!event.shiftKey && (event.key === 'Enter' || event.key === 'Tab')) {
        event.preventDefault()
        attach(candidates[activeOption]!.id)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (trigger) setDismissedText(draft)
      else void submit()
    }
  }

  function startMention(): void {
    const input = inputRef.current
    if (!input) return
    const before = draft.slice(0, input.selectionStart)
    const inserted = before && !/\s$/.test(before) ? ' @' : '@'
    const after = draft.slice(input.selectionEnd)
    const next = before + inserted + after
    if (next.length > AI_MAX_USER_TEXT) return
    pendingCaret.current = before.length + inserted.length
    setCaret(pendingCaret.current)
    setSelection(0)
    setDismissedText(null)
    if (next === draft) {
      input.focus()
      input.setSelectionRange(pendingCaret.current, pendingCaret.current)
      pendingCaret.current = null
    }
    setDraft(next)
  }

  const activeTitle = activeTab?.title || (activeTab && mentionTabHost(activeTab.url))
  const activeLabel = props.activeTabShareable
    ? t('Partager l’onglet actif')
    : t('Cet onglet ne peut pas être partagé')
  const activeAtLimit = atLimit && !includeActiveTab && !mentionedTabs.some(({ id }) => id === activeTab?.id)

  return (
    <form
      className="relative shrink-0 border-t border-cream-edge px-3 pt-2.5 pb-3.5"
      onSubmit={(event) => { event.preventDefault(); void submit() }}
    >
      {trigger && (
        <ul
          id={menuId}
          role="listbox"
          aria-label={t('Onglets à joindre')}
          data-testid="ai-mention-menu"
          className="absolute inset-x-3 bottom-full z-10 mb-1.5 max-h-[224px] overflow-y-auto rounded-xl border border-cream-edge bg-cream p-1.5"
        >
          {candidates.map((tab, index) => (
            <li
              id={optionId(tab.id)}
              key={tab.id}
              ref={index === activeOption ? optionRef : undefined}
              role="option"
              aria-selected={index === activeOption}
              onMouseMove={() => setSelection(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => attach(tab.id)}
              className={'flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 ' + (index === activeOption ? 'bg-iris-bg text-iris-text' : '')}
            >
              <AiTabIcon favicon={tab.favicon} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-medium">{tab.title || mentionTabHost(tab.url)}</span>
                <span className="block truncate text-[11px] text-cream-sub">{mentionTabHost(tab.url)}</span>
              </span>
              {tab.id === activeTab?.id && <span className="shrink-0 text-[11px] text-cream-sub">{t('Onglet actif')}</span>}
            </li>
          ))}
          {candidates.length === 0 && <li role="presentation" className="px-2.5 py-2 text-[12px] text-cream-sub">{t('Aucun onglet correspondant')}</li>}
        </ul>
      )}
      <div className="mb-2 flex max-h-[92px] flex-wrap items-center gap-1.5 overflow-auto p-0.5">
        <button
          type="button"
          data-testid="ai-current-tab-toggle"
          aria-pressed={includeActiveTab}
          aria-label={activeTitle ? activeLabel + ' · ' + activeTitle : activeLabel}
          title={activeAtLimit ? t('Limite d’onglets atteinte') : activeLabel}
          disabled={!props.activeTabShareable || activeAtLimit}
          onClick={() => props.setIncludeActiveTab(!includeActiveTab)}
          className={'flex min-h-[26px] max-w-full items-center gap-1.5 rounded-full border border-cream-edge px-2 text-[11px] font-medium transition-colors disabled:cursor-default disabled:text-cream-sub ' + (includeActiveTab ? 'bg-iris-bg text-iris-text' : 'bg-raised text-cream-sub enabled:hover:bg-field')}
        >
          <AiTabIcon favicon={activeTab?.favicon ?? null} />
          <span className="min-w-0 truncate">{props.activeTabShareable ? activeTitle : activeLabel}</span>
          {props.activeTabShareable && <ToolIcon name={includeActiveTab ? 'check' : 'circle'} size={12} />}
        </button>
        <button
          type="button"
          data-testid="ai-control-tab-toggle"
          aria-pressed={props.controlTab && props.controlAvailable}
          aria-label={t('Contrôler l’onglet')}
          title={props.controlAvailable ? t('Laisser l’assistant cliquer, écrire et naviguer dans l’onglet affiché') : props.controlUnavailableReason}
          disabled={!props.controlAvailable}
          onClick={() => props.setControlTab(!props.controlTab)}
          className={'flex min-h-[26px] shrink-0 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium transition-colors disabled:cursor-default disabled:border-cream-edge disabled:bg-raised disabled:text-cream-sub ' +
            (props.controlTab && props.controlAvailable ? 'border-iris bg-iris text-iris-ink' : 'border-cream-edge bg-raised text-cream-sub enabled:hover:bg-field')}
        >
          <ToolIcon name="mouse-pointer-click" size={13} />
          <span>{t('Contrôler l’onglet')}</span>
        </button>
        {mentionedTabs.filter(({ id }) => !(includeActiveTab && id === activeTab?.id)).map((tab) => (
          <span key={tab.id} data-testid="ai-context-pill" className="flex min-h-[26px] max-w-full items-center gap-1.5 rounded-full border border-cream-edge bg-iris-bg pl-2 text-[11px] text-iris-text">
            <AiTabIcon favicon={tab.favicon} />
            <span className="truncate" title={tab.title || tab.url}>{tab.title || mentionTabHost(tab.url)}</span>
            <button
              type="button"
              aria-label={t('Retirer l’onglet {tab}', { tab: tab.title || mentionTabHost(tab.url) })}
              className="grid size-6 shrink-0 place-items-center rounded-full hover:bg-cream"
              onClick={() => props.removeTab(tab.id)}
            >
              <ToolIcon name="x" size={12} />
            </button>
          </span>
        ))}
      </div>
      <p className="mb-2 px-0.5 text-[11px] text-cream-sub">
        {props.attachmentCount === 0 ? t('Aucune page partagée') : plural(props.attachmentCount, '{n} page à partager', '{n} pages à partager')}
      </p>
      <div className="ai-input-frame rounded-xl border border-cream-edge bg-raised">
        <textarea
          ref={inputRef}
          data-testid="ai-input"
          aria-label={t('Écris ta question')}
          placeholder={t('Écris ta question')}
          aria-autocomplete="list"
          aria-controls={trigger ? menuId : undefined}
          aria-activedescendant={candidates[activeOption] ? optionId(candidates[activeOption].id) : undefined}
          value={draft}
          readOnly={sending}
          rows={1}
          maxLength={AI_MAX_USER_TEXT}
          onChange={(event) => {
            setDraft(event.currentTarget.value)
            trackSelection(event.currentTarget)
            setSelection(0)
            setDismissedText(null)
          }}
          onSelect={(event) => trackSelection(event.currentTarget)}
          onFocus={(event) => trackSelection(event.currentTarget)}
          onBlur={() => setCaret(null)}
          onKeyDown={onKeyDown}
          className="block min-h-9 w-full max-h-[128px] resize-none rounded-t-xl border-0 bg-transparent px-3 pt-2.5 text-[13px] leading-5 text-cream-ink caret-iris-text placeholder:text-cream-sub"
        />
        <div className="flex items-center justify-between px-1.5 py-1.5">
          <IconButton
            icon="at-sign"
            label={atLimit ? t('Limite d’onglets atteinte') : t('Joindre un onglet')}
            onClick={startMention}
            disabled={atLimit || sending}
          />
          <button
            type={streaming ? 'button' : 'submit'}
            data-testid={streaming ? 'ai-stop' : 'ai-send'}
            title={streaming ? t('Arrêter la réponse') : t('Envoyer')}
            aria-label={streaming ? t('Arrêter la réponse') : t('Envoyer')}
            disabled={!streaming && (!ready || !draft.trim() || sending)}
            onClick={streaming ? props.cancel : undefined}
            className={'grid size-8 shrink-0 place-items-center rounded-lg transition-colors disabled:cursor-default disabled:bg-field disabled:text-cream-sub ' +
              (streaming ? 'bg-iris-bg text-iris-text hover:bg-field' : 'bg-iris text-iris-ink hover:brightness-105')}
          >
            <ToolIcon name={streaming ? 'square' : 'send'} size={16} />
          </button>
        </div>
      </div>
    </form>
  )
}
