import type { Appearance, AppearancePatch } from './appearance'
import type { Lang } from './languages'
import type {
  RecordAccess,
  RecorderCommand,
  RecorderSetup,
  RecordRequest,
  RecordSettings,
  RecordSource,
  ScreenshotMode,
  ScreenshotSettings,
  CookiesSettings,
  ToolsSettings,
  ColorsSettings,
  ToolAction,
  TranslateSettings,
  ZakToolId
} from './tools'
import type { BrandFolder, BrandKit, BrandKitSummary, ColorFormat, SavedColor } from './colors'
import type { RecordingsPageState, RecordingUpload, ShareAccount } from './recordings'
import type { MediaAction, MediaState } from './media'
import type { UpdatesState } from './updates'
import type { AiProviderId, AiSendMessageInput, AiSettings, AiSidebarState, AiStreamEvent } from './ai'
import type {
  MiniPlayerAction,
  MiniPlayerState,
  PageScroll,
  Rect,
  NewtabHeadline,
  AgentId,
  AgentStatus,
  ImportProfiles,
  ImportSource,
  McpState,
  McpToolInfo,
  ModInfo,
  ProfileInfo,
  TabGroupInfo,
  OwnExtensionRequest,
  SavePasswordChoice,
  SavedLogin,
  AppearanceState,
  BrowserSettings,
  DownloadAction,
  DownloadInfo,
  FindResult,
  OmniboxSuggestion,
  ClearDataRequest,
  ClearPeriod,
  DefaultBrowserStatus,
  GeneralSettings,
  PermissionKind,
  SitePermission,
  HistoryEntry,
  ExtensionBarSettings,
  ExtensionInfo,
  PipSettings,
  FavoriteInput,
  FolderInput,
  LayoutInsets,
  OpenDisposition,
  OverlayRequest,
  SidebarLayout,
  SidebarState,
  TabId,
  ShareSources,
  TabsState,
  WidevineStatus
} from './types'

/**
 * Single source of truth for IPC channels between main and the chrome renderer.
 * Never use a raw channel string elsewhere (CLAUDE.md §3).
 */

/** renderer → main, request/response (ipcRenderer.invoke / ipcMain.handle). */
export interface InvokeChannels {
  'tabs:create': { args: [url?: string]; result: TabId }
  /** `focusPage` false: keep the keyboard in the tab strip (arrow keys). */
  /** Tab groups: rename, recolor, fold (from the chip in the strip). */
  'tabGroups:update': { args: [groupId: string, changes: Partial<Omit<TabGroupInfo, 'id'>>]; result: void }
  /** Right-click on a group's chip: native menu (rename, colors, ungroup, close). */
  'tabGroups:showMenu': { args: [groupId: string]; result: void }
  'tabs:activate': { args: [id: TabId, focusPage?: boolean]; result: void }
  'tabs:close': { args: [id: TabId]; result: void }
  'tabs:navigate': { args: [id: TabId, input: string]; result: void }
  'tabs:back': { args: [id: TabId]; result: void }
  'tabs:forward': { args: [id: TabId]; result: void }
  'tabs:reload': { args: [id: TabId]; result: void }
  'tabs:stop': { args: [id: TabId]; result: void }
  /** "Tout fermer" (broom): closes every tab but the active and the pinned ones. */
  'tabs:closeAll': { args: []; result: void }
  'tabs:setPinned': { args: [id: TabId, pinned: boolean]; result: void }
  'tabs:toggleMute': { args: [id: TabId]; result: void }
  /** Moves a tab to `index` in the strip; main keeps pinned tabs before the others. */
  'tabs:move': { args: [id: TabId, index: number]; result: void }
  /** Dragged out of the strip: the tab, alive, in a new window under the pointer (screen coordinates). */
  'tabs:detach': { args: [id: TabId, point: { x: number; y: number }]; result: void }
  /** A tab dropped on another one: split view, the two side by side (CLAUDE.md §6.1). */
  'tabs:split': { args: [targetId: TabId, otherId: TabId]; result: void }
  /** The divider of a split view was dragged: share of the width of its left page. */
  'tabs:setSplitRatio': { args: [splitId: string, ratio: number]; result: void }
  /** The scroll indicator next to the page was dragged or clicked: scroll the page to `top` (CSS px). */
  'tabs:scrollTo': { args: [id: TabId, top: number, smooth: boolean]; result: void }
  /** Native context menu of a tab in the strip (épingler, dupliquer, fermer…). */
  'tabs:showContextMenu': { args: [id: TabId]; result: void }
  'tabs:getState': { args: []; result: TabsState }
  'widevine:getStatus': { args: []; result: WidevineStatus }

  'sidebar:getState': { args: []; result: SidebarState }
  'sidebar:setLayout': { args: [layout: Partial<SidebarLayout>]; result: void }
  'favorites:add': { args: [input: FavoriteInput]; result: string }
  /** Drag of a tab from the strip into the sidebar: main knows its title, URL and favicon. */
  /** `row`: in the root, the row of the mosaic (past the last one: a new row). */
  'favorites:addFromTab': { args: [tabId: TabId, folderId: string | null, index: number, row?: number]; result: string }
  'favorites:update': { args: [id: string, input: FavoriteInput]; result: void }
  /** The site's icon for a favorite's URL, as a data: URL (null: none found). */
  'favorites:fetchIcon': { args: [url: string]; result: string | null }
  'favorites:remove': { args: [id: string]; result: void }
  /** `index` within `row` in the root (past the last row: a new row). */
  'favorites:move': { args: [id: string, folderId: string | null, index: number, row?: number]; result: void }
  'favorites:open': { args: [id: string, disposition: OpenDisposition]; result: void }
  'favorites:showContextMenu': { args: [id: string]; result: void }
  'folders:add': { args: [input: FolderInput]; result: string }
  'folders:update': { args: [id: string, input: FolderInput]; result: void }
  'folders:setCollapsed': { args: [id: string, collapsed: boolean]; result: void }
  'folders:move': { args: [id: string, index: number]; result: void }
  'folders:showContextMenu': { args: [id: string]; result: void }

  /** Chrome renderer → main: show a popover in the overlay view. */
  'overlay:open': { args: [request: OverlayRequest]; result: void }
  /** Overlay → main: popover dismissed or done (the focus goes back to the page). */
  'overlay:close': { args: []; result: void }
  /** Hides the overlay if it shows `kind`, without moving the focus (omnibox suggestions). */
  'overlay:hide': { args: [kind: OverlayRequest['kind']]; result: void }
  /** A framed panel whose content changed size (the translation bubble): main fits the view to it. */
  'overlay:resize': { args: [height: number, kind: OverlayRequest['kind']]; result: void }
  /** Translation bubble (CLAUDE.md §6.8): `text` into `target`; the choice is remembered. */
  /**
   * The bubble's translation. `chosen`: the language was picked in the bubble (remembered, kept
   * as is); otherwise a text already in `target` comes back in the next language, given in `target`.
   */
  'tools:translate': { args: [text: string, target: string, chosen: boolean]; result: { text: string; source: string; target: string } }
  /** From the capture mode: takes the screenshot (`rect`, in the page's coordinates, for a region). */
  'tools:screenshot': { args: [mode: ScreenshotMode, rect?: Rect]; result: void }
  /** A Zak tool's icon in the sidebar: the screenshot picker, the page translated, the eyedropper… */
  'tools:run': { args: [tool: ToolAction]; result: void }
  /** « Couleurs » (CLAUDE.md §6.8), its thumbnail: copies a color in `format`. */
  'colors:copy': { args: [hex: string, format: ColorFormat]; result: void }
  'colors:setFavorite': { args: [id: string, favorite: boolean]; result: void }
  /** Opens zak://colors in the window. */
  'colors:open': { args: []; result: void }
  /** The thumbnail's « Ouvrir les Réglages »: macOS's screen recording list. */
  'colors:privacy': { args: []; result: void }
  /** The eyedropper's own windows (one per screen): the screen's picture (PNG) and where the pointer is. */
  'colorpicker:setup': { args: []; result: ColorPickerSetup | null }
  /** The eyedropper's windows: the color clicked (`#RRGGBB`), or null when cancelled (Esc). */
  'colorpicker:pick': { args: [hex: string | null]; result: void }
  /** « Afficher dans le Finder » on the last screenshot. */
  'tools:screenshotReveal': { args: []; result: void }
  /** Copies the last screenshot again (its thumbnail's button); false when the file is gone. */
  'tools:screenshotCopy': { args: []; result: boolean }

  /** Omnibox dropdown for `text`: what Enter does first, then history and favorites. */
  'omnibox:suggest': { args: [text: string]; result: OmniboxSuggestion[] }
  /** Find bar → main: search the tab (Cmd/Ctrl+F). `findNext` continues the current search. */
  'find:query': { args: [tabId: TabId, text: string, forward: boolean, findNext: boolean]; result: void }
  /** Find bar closed: clear the highlights, keep the selection. */
  'find:close': { args: []; result: void }
  /** Permission prompt answered (remembered for the site); null: dismissed, refused this time only. */
  'permission:answer': { args: [requestId: number, granted: boolean | null]; result: void }
  /** The login prompt of a protected page: the user name and password, or null (cancel). */
  'httpAuth:answer': { args: [requestId: number, credentials: { username: string; password: string } | null]; result: void }
  /** The screen share picker (Overlay `screen-share`): screens, windows and the window's tabs. */
  'screenShare:sources': { args: [requestId: number]; result: ShareSources }
  /** The picker's answer (null: refused). `audio`: share the sound too, when the page asked for it. */
  'screenShare:answer': { args: [requestId: number, choice: { sourceId: string; audio: boolean } | null]; result: void }
  /** « Enregistrer le mot de passe ? » answered. */
  'passwords:answer': { args: [promptId: number, choice: SavePasswordChoice]; result: void }
  'downloads:getState': { args: []; result: DownloadInfo[] }
  'downloads:action': { args: [id: string, action: DownloadAction]; result: void }
  /** « Tout afficher » in the panel: zak://downloads in a new tab. */
  'downloads:openPage': { args: []; result: void }
  /** The ⌘T bar: open what was typed (or picked) in a new tab; nothing typed, the new tab page. */
  'launcher:go': { args: [input: string]; result: void }
  /** The spaces (profiles, src/main/profiles/) for the badge's menu; open one, or manage them. */
  'profiles:list': { args: []; result: { current: string; list: ProfileInfo[] } }
  'profiles:open': { args: [id: string]; result: void }
  'profiles:manage': { args: []; result: void }
  /** Toolbar zoom badge: back to 100 %. */
  'tabs:resetZoom': { args: [id: TabId]; result: void }
  /** Sidebar media controls: what plays in this window, if anything. */
  'media:getState': { args: []; result: MediaState | null }
  /** ⏮ ⏯ ⏭, the sound on or off, or « show me the tab ». */
  'media:action': { args: [action: MediaAction]; result: void }
  /** The player's volume, 0–1. */
  'media:setVolume': { args: [volume: number]; result: void }
  /** Zak's floating player (its controls view only): what its buttons show. */
  /** Screen recording (CLAUDE.md §6.8), from its setup panel: screens and windows one can record. */
  'record:sources': { args: []; result: RecordSource[] }
  /** Zak's access to the screen, camera and microphone; `ask`: macOS asks for what is missing. */
  'record:access': { args: [ask: boolean]; result: RecordAccess }
  /** Opens the system's privacy settings at the screen recording, camera or microphone list. */
  'record:openPrivacy': { args: [kind: 'screen' | 'camera' | 'mic']; result: void }
  /** The camera and microphone chosen last (setup panel). */
  'record:settings': { args: []; result: RecordSettings }
  /** The Zak account recording needs (CLAUDE.md §6.8), or null: then zak://account signs in. */
  'record:account': { args: []; result: ShareAccount | null }
  /** Setup panel, signed out: zak://account in a tab (the panel closes when the user goes to their e-mails). */
  'record:openAccount': { args: []; result: void }
  /** « Enregistrer »: the setup panel closes, the bubble and the controls open, the countdown starts. */
  'record:start': { args: [request: RecordRequest]; result: void }
  /** Recorder controls only: what to record. */
  'record:setup': { args: []; result: RecorderSetup | null }
  /** Recorder controls only: recording started, in this container (« mp4 » or « webm »). */
  'record:begin': { args: [extension: 'mp4' | 'webm']; result: void }
  /** Recorder controls only: the file is complete (after the last chunk); its first picture and length (s). */
  'record:finish': { args: [thumbnail: string | null, seconds: number]; result: void }
  /** A recording's thumbnail: share it by a link (hellozak.com/v/…), copied once uploaded. */
  'recordings:share': { args: [id: string]; result: void }
  'recordings:copyLink': { args: [id: string]; result: void }
  /** zak://recordings in the window. */
  'recordings:open': { args: []; result: void }
  /** Recorder controls only: the recording is thrown away (the file goes). */
  'record:discard': { args: []; result: void }
  'miniplayer:state': { args: []; result: MiniPlayerState | null }
  'miniplayer:action': { args: [action: MiniPlayerAction]; result: void }
  /** Its progress bar: to that second of the video. */
  'miniplayer:seek': { args: [time: number]; result: void }
  /** Its window's position, as a drag starts. */
  'miniplayer:position': { args: []; result: [number, number] | null }

  /** AI assistant sidebar (src/main/ai/): everything this window's sidebar shows. Never an API key. */
  'ai:getState': { args: []; result: AiSidebarState }
  'ai:setSettings': { args: [patch: Partial<AiSettings>]; result: AiSidebarState }
  /** The key is encrypted at once (system keychain); only its masked hint comes back. */
  'ai:setApiKey': { args: [providerId: AiProviderId, key: string]; result: AiSidebarState }
  'ai:clearApiKey': { args: [providerId: AiProviderId]; result: AiSidebarState }
  /** The provider's models (Ollama: the installed ones), added to its list. */
  'ai:listModels': { args: [providerId: AiProviderId]; result: string[] }
  /** Subscription providers (ChatGPT / Codex, Gemini): starts the provider's own sign-in. */
  'ai:login': { args: [providerId: AiProviderId]; result: AiSidebarState }
  'ai:logout': { args: [providerId: AiProviderId]; result: AiSidebarState }
  /** Reads the subscription account again (installed? signed in?). */
  'ai:refreshAuth': { args: [providerId: AiProviderId]; result: AiSidebarState }
  /** A new conversation starts with the next question. */
  'ai:newConversation': { args: []; result: AiSidebarState }
  'ai:selectConversation': { args: [id: string]; result: AiSidebarState }
  'ai:deleteConversation': { args: [id: string]; result: AiSidebarState }
  /** Every conversation of this window's kind (normal windows, or this private window). */
  'ai:clearHistory': { args: []; result: AiSidebarState }
  /** Starts an answer; it streams in `ai:stream` events. */
  'ai:sendMessage': { args: [input: AiSendMessageInput]; result: { conversationId: string; userMessageId: string; assistantMessageId: string } }
  /** Stops this window's answer (what was written stays, « cancelled »). */
  'ai:cancel': { args: []; result: void }
  /** « Contrôler l'onglet » of this window, on or off (never saved). */
  'ai:setControlTab': { args: [enabled: boolean]; result: AiSidebarState }
  /** The user's answer to `pendingConfirmation`. */
  'ai:confirmAction': { args: [confirmationId: string, allow: boolean]; result: void }
}

/** renderer → main, fire-and-forget (ipcRenderer.send / ipcMain.on). */
export interface SendChannels {
  'layout:update': LayoutInsets
  /** A completed download dragged out of the panel (webContents.startDrag needs the sender). */
  'downloads:drag': string
  /** The last screenshot's thumbnail dragged out (to a message, the Finder…). */
  'tools:screenshotDrag': null
  /** Zak's floating player dragged by its controls: its window's new position. */
  'miniplayer:move': { x: number; y: number }
  /** Recorder controls: a piece of the video, written to the file in order. */
  'record:chunk': ArrayBuffer
}

/** main → renderer events (webContents.send / ipcRenderer.on). */
export interface EventChannels {
  'tabs:state': TabsState
  /** A page scrolled or changed height (null: new page, nothing known yet). */
  'tabs:scroll': { tabId: TabId; scroll: PageScroll | null }
  /** Cmd/Ctrl+L, new tab: focus and select the omnibox. */
  'omnibox:focus': null
  /** Favorites, folders or sidebar layout changed (sent to every window). */
  'sidebar:state': SidebarState
  /** Cmd/Ctrl+B. */
  'sidebar:toggle': null
  /** « Renommer le groupe » picked in the group's menu: the chip turns into a field. */
  'tabGroups:rename': { groupId: string }
  /** "Modifier…" picked in a native context menu: the renderer opens the editor at the tile. */
  'sidebar:edit': { kind: 'favorite' | 'folder'; id: string }
  /** Overlay view only: the popover to render, or null once hidden. */
  'overlay:show': OverlayRequest | null
  /** Overlay view only: results of the find bar's search. */
  'find:result': FindResult
  /** Downloads list changed (chrome UIs and overlays). */
  'downloads:state': DownloadInfo[]
  /** What plays in the window changed (null: nothing any more). */
  'media:state': MediaState | null
  /** Recorder controls only: stop, pause, resume or throw away (the menu, the sidebar icon). */
  'record:command': RecorderCommand
  /** Overlay: a recording's upload (sharing by a link) moved on. */
  'recordings:upload': RecordingUpload
  /** The assistant's settings, keys or conversations changed. */
  'ai:state': AiSidebarState
  /** An answer being written in this window. */
  'ai:stream': AiStreamEvent
  /** ⌘⇧A (Présentation → Assistant IA): show or hide the assistant sidebar. */
  'ai:toggle': null
}

export type InvokeChannel = keyof InvokeChannels
export type SendChannel = keyof SendChannels
export type EventChannel = keyof EventChannels

export const INVOKE_CHANNELS = [
  'tabs:create',
  'tabs:activate',
  'tabGroups:update',
  'tabGroups:showMenu',
  'tabs:close',
  'tabs:navigate',
  'tabs:back',
  'tabs:forward',
  'tabs:reload',
  'tabs:stop',
  'tabs:closeAll',
  'tabs:setPinned',
  'tabs:toggleMute',
  'tabs:move',
  'tabs:detach',
  'tabs:split',
  'tabs:setSplitRatio',
  'tabs:scrollTo',
  'tabs:showContextMenu',
  'tabs:getState',
  'widevine:getStatus',
  'sidebar:getState',
  'sidebar:setLayout',
  'favorites:add',
  'favorites:addFromTab',
  'favorites:update',
  'favorites:fetchIcon',
  'favorites:remove',
  'favorites:move',
  'favorites:open',
  'favorites:showContextMenu',
  'folders:add',
  'folders:update',
  'folders:setCollapsed',
  'folders:move',
  'folders:showContextMenu',
  'overlay:open',
  'overlay:close',
  'overlay:hide',
  'overlay:resize',
  'tools:translate',
  'tools:screenshot',
  'tools:run',
  'tools:screenshotReveal',
  'tools:screenshotCopy',
  'colors:copy',
  'colors:setFavorite',
  'colors:open',
  'colors:privacy',
  'colorpicker:setup',
  'colorpicker:pick',
  'omnibox:suggest',
  'find:query',
  'find:close',
  'permission:answer',
  'httpAuth:answer',
  'screenShare:sources',
  'screenShare:answer',
  'passwords:answer',
  'downloads:getState',
  'downloads:action',
  'downloads:openPage',
  'launcher:go',
  'profiles:list',
  'profiles:open',
  'profiles:manage',
  'tabs:resetZoom',
  'media:getState',
  'media:action',
  'media:setVolume',
  'record:sources',
  'record:access',
  'record:openPrivacy',
  'record:settings',
  'record:account',
  'record:openAccount',
  'record:start',
  'record:setup',
  'record:begin',
  'record:finish',
  'record:discard',
  'recordings:share',
  'recordings:copyLink',
  'recordings:open',
  'miniplayer:state',
  'miniplayer:action',
  'miniplayer:seek',
  'miniplayer:position',
  'ai:getState',
  'ai:setSettings',
  'ai:setApiKey',
  'ai:clearApiKey',
  'ai:listModels',
  'ai:login',
  'ai:logout',
  'ai:refreshAuth',
  'ai:newConversation',
  'ai:selectConversation',
  'ai:deleteConversation',
  'ai:clearHistory',
  'ai:sendMessage',
  'ai:cancel',
  'ai:setControlTab',
  'ai:confirmAction'
] as const satisfies readonly InvokeChannel[]

export const SEND_CHANNELS = ['layout:update', 'downloads:drag', 'tools:screenshotDrag', 'miniplayer:move', 'record:chunk'] as const satisfies readonly SendChannel[]
export const EVENT_CHANNELS = [
  'tabs:state',
  'tabs:scroll',
  'omnibox:focus',
  'sidebar:state',
  'sidebar:toggle',
  'sidebar:edit',
  'tabGroups:rename',
  'overlay:show',
  'find:result',
  'downloads:state',
  'media:state',
  'record:command',
  'recordings:upload',
  'ai:state',
  'ai:stream',
  'ai:toggle'
] as const satisfies readonly EventChannel[]

/** What an eyedropper window shows: its screen's picture, and the pointer (window coordinates). */
export interface ColorPickerSetup {
  /** PNG of the screen, in device pixels. */
  image: Uint8Array
  cursor: { x: number; y: number } | null
}

/** zak://colors. */
export interface ColorsPageState {
  colors: SavedColor[]
  kits: BrandKitSummary[]
  folders: BrandFolder[]
  format: ColorFormat
}

/** Shape of `window.zak` exposed by src/preload/chrome.ts. */
export interface ZakApi {
  /** Interface language (src/shared/i18n.ts). */
  lang: Lang
  /** « 🏠 Perso » when there are several profiles (src/main/profiles/), else null. */
  profile: string | null
  invoke<C extends InvokeChannel>(
    channel: C,
    ...args: InvokeChannels[C]['args']
  ): Promise<InvokeChannels[C]['result']>
  send<C extends SendChannel>(channel: C, payload: SendChannels[C]): void
  on<C extends EventChannel>(channel: C, listener: (payload: EventChannels[C]) => void): () => void
}

/**
 * main ↔ extension service workers (src/preload/extension-sw.ts).
 * Fills gaps of electron-chrome-extensions / Electron that break real extensions:
 * Electron's native `sender.tab` is always `active: false, windowId: 0`, and
 * `chrome.tabs.onHighlighted` never fires. Dashlane only autofills "active" tabs.
 */
export interface ExtensionTabState {
  windowId: number
  index: number
  active: boolean
}
export interface ExtensionWorkerChannels {
  /** worker → main (invoke): current state of every tab, keyed by tab id. */
  'zak-ext:get-tabs': { args: []; result: Record<number, ExtensionTabState> }
  /** main → worker: tab state changed. */
  'zak-ext:tabs': Record<number, ExtensionTabState>
  /** main → worker: a tab became the highlighted (active) tab of its window. */
  'zak-ext:highlighted': { windowId: number; tabIds: number[] }
}
export const EXT_GET_TABS = 'zak-ext:get-tabs' satisfies keyof ExtensionWorkerChannels
export const EXT_TABS = 'zak-ext:tabs' satisfies keyof ExtensionWorkerChannels
export const EXT_HIGHLIGHTED = 'zak-ext:highlighted' satisfies keyof ExtensionWorkerChannels

/**
 * Internal pages (zak://extensions…) → main. Tab pages get no preload (CLAUDE.md §3), so these
 * pages call main with `fetch(POST /api/<route>)` on their own origin, served by the zak:
 * protocol handler (src/main/internal/InternalProtocol.ts). The scheme is not CORS-enabled and every
 * call must carry INTERNAL_API_HEADER, so a web page can neither read nor trigger these routes.
 */
export const INTERNAL_SCHEME = 'zak'
export const INTERNAL_API_HEADER = 'x-zak-internal'

/** Route `<page>/<name>` is served at `zak://<page>/api/<name>`. */
export interface InternalApiRoutes {
  'extensions/list': { body: null; result: ExtensionInfo[] }
  'extensions/setEnabled': { body: { id: string; enabled: boolean }; result: null }
  'extensions/uninstall': { body: { id: string }; result: null }
  'extensions/openOptions': { body: { id: string }; result: null }
  /** Opens the Chrome Web Store in a new tab. */
  'extensions/openStore': { body: null; result: null }
  /** « Charger une extension non empaquetée… » (folder picker); null when cancelled. */
  'extensions/loadUnpacked': { body: null; result: string | null }
  'extensions/reload': { body: { id: string }; result: null }
  /** Home-made extensions (made by an agent through the MCP) waiting to be allowed, and the answer. */
  /** `revision` changes whenever an extension is loaded or unloaded: the page lists them again. */
  'extensions/requests': { body: null; result: { requests: OwnExtensionRequest[]; revision: number } }
  'extensions/answerRequest': { body: { folder: string; allow: boolean }; result: null }
  /** Zak's own tools (CLAUDE.md §6.8), on zak://extensions. */
  'extensions/tools': { body: null; result: ToolsSettings }
  'extensions/setTranslate': { body: Partial<Pick<TranslateSettings, 'enabled' | 'target'>>; result: ToolsSettings }
  'extensions/setScreenshot': { body: Partial<ScreenshotSettings>; result: ToolsSettings }
  'extensions/setCookies': { body: Partial<CookiesSettings>; result: ToolsSettings }
  'extensions/setRecord': { body: Partial<Pick<RecordSettings, 'enabled'>>; result: ToolsSettings }
  /** The sidebar's icons (shared with zak://settings): an extension or tool on can go without one. */
  'extensions/bar': { body: null; result: ExtensionBarSettings }
  'extensions/setBar': { body: ExtensionBarSettings; result: ExtensionBarSettings }
  'settings/get': { body: null; result: BrowserSettings }
  /** Saves the PiP section; returns it normalized (cleaned-up domains). */
  'settings/setPip': { body: PipSettings; result: PipSettings }
  /** zak://history: newest first, `before` (visit time) pages through older entries. */
  'settings/setGeneral': { body: Partial<GeneralSettings>; result: GeneralSettings }
  /** Opens a folder picker; returns the (possibly unchanged) section. */
  'settings/chooseDownloadDir': { body: null; result: GeneralSettings }
  'settings/removePermission': { body: { origin: string; permission: PermissionKind }; result: SitePermission[] }
  'settings/clearData': { body: ClearDataRequest; result: null }
  /** Folded or not, left or right, tabs at the top or in the sidebar. */
  'settings/setSidebar': { body: Partial<Pick<SidebarLayout, 'collapsed' | 'side' | 'tabs'>>; result: SidebarLayout }
  /** Installed extensions (a page only reaches its own routes, so not extensions/list). */
  /** What can have an icon in the sidebar: the Zak tools on, then the installed extensions. */
  'settings/listExtensions': { body: null; result: { tools: ZakToolId[]; extensions: ExtensionInfo[] } }
  /** Which extension icons the sidebar shows, and in what order. */
  'settings/setExtensionBar': { body: ExtensionBarSettings; result: ExtensionBarSettings }
  /** Picks a bookmarks HTML file and imports it; null when cancelled. */
  'settings/importBookmarks': { body: null; result: { favorites: number; folders: number } | null }
  /** « Personnaliser avec Claude Code ou Codex »: where the settings file is, open or show it. */
  'settings/customizeInfo': { body: null; result: { settingsPath: string } }
  'settings/openSettingsFile': { body: { reveal: boolean }; result: null }
  /** Zak's MCP server: state, on/off, a new token. `error` when it couldn't start. */
  'settings/mcp': { body: null; result: McpState }
  'settings/setMcp': { body: { enabled: boolean }; result: McpState }
  'settings/newMcpToken': { body: null; result: McpState }
  'settings/mcpTools': { body: null; result: McpToolInfo[] }
  /** One-click connection of Claude Code, Codex, Claude Desktop (turns the server on if needed). */
  'settings/agents': { body: null; result: AgentStatus[] }
  'settings/connectAgent': { body: { agent: AgentId }; result: { agents: AgentStatus[]; mcp: McpState } }
  /** Mods (src/main/mods/): what the mods folder holds, and which theme / new tab is in use. */
  'settings/mods': { body: null; result: { dir: string; mods: ModInfo[] } }
  'settings/selectMod': { body: { kind: 'theme' | 'newtab'; id: string | null }; result: { dir: string; mods: ModInfo[] } }
  'settings/openModsFolder': { body: null; result: null }
  /** Profiles (src/main/profiles/): the list, and the one of this window. */
  'settings/profiles': { body: null; result: { current: string; list: ProfileInfo[] } }
  'settings/createProfile': { body: { name: string; emoji: string; open: boolean }; result: { current: string; list: ProfileInfo[] } }
  'settings/updateProfile': { body: { id: string; name?: string; emoji?: string }; result: { current: string; list: ProfileInfo[] } }
  'settings/removeProfile': { body: { id: string }; result: { current: string; list: ProfileInfo[] } }
  'settings/openProfile': { body: { id: string }; result: null }
  /** Other Chromium browsers installed (Chrome, Edge, Brave, Arc…) and their profiles. */
  'settings/importSources': { body: null; result: ImportSource[] }
  /** Reads a browser's profiles (on the user's click: macOS protects other apps' data). */
  'settings/importProfiles': { body: { browser: string }; result: ImportProfiles }
  /** Opens the macOS privacy pane where Zak can be let read other apps' data. */
  'settings/openFilesPrivacy': { body: null; result: null }
  /** Imports a profile's favorites and/or history (`profile` = a path from importProfiles). */
  'settings/importFrom': {
    body: { profile: string; bookmarks: boolean; history: boolean }
    result: { favorites: number; folders: number; pages: number }
  }
  'settings/defaultBrowser': { body: null; result: DefaultBrowserStatus }
  /** macOS shows a confirmation dialog; Windows opens its default apps settings. */
  'settings/makeDefaultBrowser': { body: null; result: DefaultBrowserStatus }
  'history/search': { body: { query: string; before: number | null }; result: HistoryEntry[] }
  'history/remove': { body: { ids: number[] }; result: null }
  'history/clear': { body: { period: ClearPeriod }; result: null }
  /** zak://downloads: newest first, `before` (start time) pages through older ones. */
  'downloads/list': { body: { query: string; before: number | null }; result: DownloadInfo[] }
  'downloads/action': { body: { id: string; action: DownloadAction }; result: null }
  /** « Tout effacer »: forgets the finished downloads (the files stay). */
  'downloads/clear': { body: null; result: null }
  'downloads/openFolder': { body: null; result: null }
  /** New tab page: « Reprendre la navigation » available, and « Récemment ». */
  'newtab/state': { body: null; result: { canReopenSession: boolean; recent: HistoryEntry[] } }
  'newtab/reopenSession': { body: null; result: null }
  /** What to show under the logo (null: Zak's own words). */
  'newtab/headline': { body: null; result: NewtabHeadline | null }
  /** The page's « Où voulez-vous aller ? » field: same suggestions as the omnibox. */
  'newtab/suggest': { body: { text: string }; result: OmniboxSuggestion[] }
  /** zak://passwords. `reveal` asks the system (Touch ID…) first, null when refused. */
  'extensions/setColors': { body: Partial<ColorsSettings>; result: ToolsSettings }
  /** zak://colors (CLAUDE.md §6.8): the eyedropper's colors, the brand kits and their folders. */
  'colors/state': { body: null; result: ColorsPageState }
  /** « Prendre une couleur » on the page: the eyedropper over every screen. */
  'colors/pick': { body: null; result: null }
  'colors/setFormat': { body: { format: ColorFormat }; result: null }
  'colors/setFavorite': { body: { id: string; favorite: boolean }; result: SavedColor[] }
  /** A color of a brand kit kept as a favorite. */
  'colors/addFavorite': { body: { hex: string; sourceUrl: string | null; sourceTitle: string | null }; result: SavedColor[] }
  'colors/rename': { body: { id: string; name: string }; result: SavedColor[] }
  'colors/remove': { body: { id: string }; result: SavedColor[] }
  /** The history goes, the favorites stay. */
  'colors/clearHistory': { body: null; result: SavedColor[] }
  'colors/kit': { body: { id: string }; result: BrandKit | null }
  'colors/updateKit': { body: { id: string; title?: string; comment?: string; folderId?: string | null }; result: BrandKit | null }
  'colors/removeKit': { body: { id: string }; result: null }
  'colors/createFolder': { body: { name: string; emoji: string | null }; result: BrandFolder[] }
  'colors/updateFolder': { body: { id: string; name: string; emoji: string | null }; result: BrandFolder[] }
  /** The folder goes, its kits stay (out of any folder). */
  'colors/removeFolder': { body: { id: string }; result: BrandFolder[] }
  /** zak://recordings (CLAUDE.md §6.8): the screen recordings. */
  'recordings/state': { body: null; result: RecordingsPageState }
  /** Shares by a link (or copies the link of one already shared); the page follows the upload in `state`. */
  'recordings/share': { body: { id: string }; result: null }
  'recordings/copyLink': { body: { id: string }; result: null }
  /** The link, in a new tab. */
  'recordings/openLink': { body: { id: string }; result: null }
  /** No longer shared: the video is deleted from hellozak.com (its place is freed). */
  'recordings/unshare': { body: { id: string }; result: null }
  'recordings/reveal': { body: { id: string }; result: null }
  'recordings/play': { body: { id: string }; result: null }
  /** Off the list (the file stays). */
  'recordings/remove': { body: { id: string }; result: null }
  'recordings/record': { body: null; result: null }
  /** Zak account (optional, for sharing): a code sent to the address, then signed in with it. */
  'recordings/sendCode': { body: { email: string }; result: null }
  'recordings/signIn': { body: { email: string; code: string }; result: null }
  /** Signed out: the account keeps its videos. */
  'recordings/signOut': { body: null; result: null }
  /** zak://account (CLAUDE.md §6.8): signing in to a Zak account, in a tab of its own. */
  'account/state': { body: null; result: ShareAccount | null }
  'account/sendCode': { body: { email: string }; result: null }
  'account/signIn': { body: { email: string; code: string }; result: null }
  /** « Enregistrer mon écran », once signed in: the setup panel, in this window. */
  'account/record': { body: null; result: null }
  /** zak://updates (CLAUDE.md §6.7): the update waiting and what it brings. */
  'updates/state': { body: null; result: UpdatesState }
  /** « Redémarrer pour installer », once the update is downloaded. */
  'updates/install': { body: null; result: null }
  'passwords/list': { body: null; result: SavedLogin[] }
  'passwords/reveal': { body: { id: string }; result: string | null }
  'passwords/add': { body: { url: string; username: string; password: string }; result: SavedLogin[] }
  'passwords/update': { body: { id: string; username?: string; password?: string }; result: SavedLogin[] }
  'passwords/remove': { body: { id: string }; result: SavedLogin[] }
  'passwords/import': { body: null; result: { count: number } | null }
  'passwords/export': { body: null; result: { count: number } | null }
  /** zak://welcome, shown at the first launch: same actions as the settings. */
  'welcome/state': { body: null; result: { sources: ImportSource[]; defaultBrowser: DefaultBrowserStatus; language: GeneralSettings['language'] } }
  'welcome/importProfiles': { body: { browser: string }; result: ImportProfiles }
  'welcome/openFilesPrivacy': { body: null; result: null }
  'welcome/importFrom': { body: { profile: string }; result: { favorites: number; folders: number; pages: number } }
  'welcome/makeDefaultBrowser': { body: null; result: DefaultBrowserStatus }
  'welcome/setLanguage': { body: { language: GeneralSettings['language'] }; result: null }
  /** zak://appearance: Zak's colors and fonts, the theme, the layout; everything applies at once. */
  'appearance/get': { body: null; result: AppearanceState }
  'appearance/set': { body: AppearancePatch; result: Appearance }
  'appearance/reset': { body: null; result: Appearance }
  'appearance/setTheme': { body: { theme: GeneralSettings['theme'] }; result: null }
  'appearance/setLayout': { body: Partial<Pick<SidebarLayout, 'side' | 'tabs'>>; result: SidebarLayout }
  /** Warning page of a dangerous site: « Continuer quand même » for this session. */
  'error/proceed': { body: { url: string }; result: null }
  /** « Retour en lieu sûr »: back to the last page before the dangerous one (`page` = the warning's URL). */
  'error/leave': { body: { page: string }; result: null }
}
export type InternalApiRoute = keyof InternalApiRoutes

export const INTERNAL_API_ROUTES = [
  'extensions/list',
  'extensions/setEnabled',
  'extensions/uninstall',
  'extensions/openOptions',
  'extensions/openStore',
  'extensions/loadUnpacked',
  'extensions/reload',
  'extensions/requests',
  'extensions/answerRequest',
  'extensions/tools',
  'extensions/setTranslate',
  'extensions/setScreenshot',
  'extensions/setCookies',
  'extensions/setRecord',
  'extensions/bar',
  'extensions/setBar',
  'settings/get',
  'settings/setPip',
  'settings/setGeneral',
  'settings/chooseDownloadDir',
  'settings/removePermission',
  'settings/clearData',
  'settings/setSidebar',
  'settings/listExtensions',
  'settings/setExtensionBar',
  'settings/importBookmarks',
  'settings/mcp',
  'settings/setMcp',
  'settings/newMcpToken',
  'settings/mcpTools',
  'settings/agents',
  'settings/connectAgent',
  'settings/mods',
  'settings/selectMod',
  'settings/openModsFolder',
  'settings/customizeInfo',
  'settings/openSettingsFile',
  'settings/profiles',
  'settings/createProfile',
  'settings/updateProfile',
  'settings/removeProfile',
  'settings/openProfile',
  'settings/importSources',
  'settings/importProfiles',
  'settings/openFilesPrivacy',
  'settings/importFrom',
  'settings/defaultBrowser',
  'settings/makeDefaultBrowser',
  'history/search',
  'history/remove',
  'history/clear',
  'downloads/list',
  'downloads/action',
  'downloads/clear',
  'downloads/openFolder',
  'newtab/state',
  'newtab/reopenSession',
  'newtab/headline',
  'newtab/suggest',
  'extensions/setColors',
  'colors/state',
  'colors/pick',
  'colors/setFormat',
  'colors/setFavorite',
  'colors/addFavorite',
  'colors/rename',
  'colors/remove',
  'colors/clearHistory',
  'colors/kit',
  'colors/updateKit',
  'colors/removeKit',
  'colors/createFolder',
  'colors/updateFolder',
  'colors/removeFolder',
  'recordings/state',
  'recordings/share',
  'recordings/copyLink',
  'recordings/openLink',
  'recordings/unshare',
  'recordings/reveal',
  'recordings/play',
  'recordings/remove',
  'recordings/record',
  'recordings/sendCode',
  'recordings/signIn',
  'recordings/signOut',
  'account/state',
  'account/sendCode',
  'account/signIn',
  'account/record',
  'updates/state',
  'updates/install',
  'passwords/list',
  'passwords/reveal',
  'passwords/add',
  'passwords/update',
  'passwords/remove',
  'passwords/import',
  'passwords/export',
  'welcome/state',
  'welcome/importProfiles',
  'welcome/openFilesPrivacy',
  'welcome/importFrom',
  'welcome/makeDefaultBrowser',
  'welcome/setLanguage',
  'appearance/get',
  'appearance/set',
  'appearance/reset',
  'appearance/setTheme',
  'appearance/setLayout',
  'error/proceed',
  'error/leave'
] as const satisfies readonly InternalApiRoute[]

/** A route declared above but missing from the list would be refused at run time: caught here instead. */
type UnlistedRoute = Exclude<InternalApiRoute, (typeof INTERNAL_API_ROUTES)[number]>
true satisfies [UnlistedRoute] extends [never] ? true : UnlistedRoute

/** Internal pages: host → HTML entry of the renderer build (electron.vite.config.ts). */
export const INTERNAL_PAGES = {
  newtab: 'newtab.html',
  extensions: 'extensions.html',
  settings: 'settings.html',
  history: 'history.html',
  downloads: 'downloads.html',
  passwords: 'passwords.html',
  colors: 'colors.html',
  recordings: 'recordings.html',
  account: 'account.html',
  updates: 'updates.html',
  welcome: 'welcome.html',
  appearance: 'appearance.html',
  error: 'error.html'
} as const
export type InternalPage = keyof typeof INTERNAL_PAGES
export const NEWTAB_PAGE_URL = `${INTERNAL_SCHEME}://newtab/`
export const EXTENSIONS_PAGE_URL = `${INTERNAL_SCHEME}://extensions/`
export const SETTINGS_PAGE_URL = `${INTERNAL_SCHEME}://settings/`
/** Where extensions are managed: a section of the settings (zak://extensions shows the same panel alone). */
export const EXTENSIONS_SETTINGS_URL = `${SETTINGS_PAGE_URL}#extensions`
export const HISTORY_PAGE_URL = `${INTERNAL_SCHEME}://history/`
export const DOWNLOADS_PAGE_URL = `${INTERNAL_SCHEME}://downloads/`
export const PASSWORDS_PAGE_URL = `${INTERNAL_SCHEME}://passwords/`
export const COLORS_PAGE_URL = `${INTERNAL_SCHEME}://colors/`
export const RECORDINGS_PAGE_URL = `${INTERNAL_SCHEME}://recordings/`
export const ACCOUNT_PAGE_URL = `${INTERNAL_SCHEME}://account/`
export const UPDATES_PAGE_URL = `${INTERNAL_SCHEME}://updates/`
export const WELCOME_PAGE_URL = `${INTERNAL_SCHEME}://welcome/`
export const ERROR_PAGE_URL = `${INTERNAL_SCHEME}://error/`
export const APPEARANCE_PAGE_URL = `${INTERNAL_SCHEME}://appearance/`
