# AGENTS.md

Instructions for AI coding agents (Codex and others) working in this repository. Claude Code reads
[`CLAUDE.md`](CLAUDE.md), the full specification (in French): read it before any change, this file
only summarizes it.

**Only want to customize your own Zak** (settings, a home-made extension)? You don't need this
repository: see [docs/customize/README.md](docs/customize/README.md).

## What Zak is

A desktop browser built on castLabs Electron (Chromium + Widevine), TypeScript everywhere,
React + Vite (electron-vite) for the browser's own interface, Zustand, Tailwind, SQLite
(better-sqlite3), electron-store. One `WebContentsView` per tab, managed by the main process.

```
src/main/        main process: windows, tabs, sessions, extensions, passwords, safety, profiles…
src/preload/     the chrome UI's preload (window.zak)
src/renderer/    React: chrome UI (tab strip, toolbar, sidebar), overlay, internal pages zak://…
src/shared/      ipc.ts (every IPC channel and internal route), types.ts, i18n
tests/unit/      Vitest
tests/e2e/       Playwright, driving the built app
```

## Commands

```bash
npm install
npm run dev          # app with hot reload
npm run typecheck
npm test             # unit tests
npm run test:e2e     # builds, then end-to-end tests (needs a desktop session)
```

All three checks must pass before you finish.

## Rules (from CLAUDE.md §3 and §11)

- Never use `<webview>`, `BrowserView`, `nodeIntegration: true` or `remote`. Web pages get no
  custom preload: anything injected into a page goes through `webContents.executeJavaScript…`
  (an isolated world for our own scripts).
- The chrome UI never reaches Node (`contextIsolation`, `sandbox`); it talks to main through
  `window.zak` only.
- Declare every new IPC channel or internal page route in `src/shared/ipc.ts`, with its types,
  before using it.
- Every visible text goes through `t('…')` (`src/shared/i18n.ts`): French is the key; English,
  Spanish, German, Italian and Portuguese go in `src/shared/i18n/` (languages listed in
  `src/shared/languages.ts`). `tests/unit/i18n.test.ts` fails if one is missing in any language.
- Code, comments and commits in English; docs in `docs/` in French; public files (README,
  CONTRIBUTING, SECURITY, PRIVACY, this file, `docs/customize/`) in English.
- Small commits with imperative messages. Add a unit test for logic and a Playwright test for a
  user flow.
- Don't widen a feature beyond what CLAUDE.md describes for it; update CLAUDE.md when a decision
  changes.
- Home-made extensions through the MCP server (`src/main/mcp/`, `ExtensionsHost`,
  `src/main/extensions/access.ts`): an agent reads `get_extension_guide` (`mcp/extensionGuide.ts`,
  kept in line with `docs/EXTENSIONS.md`), creates a folder in the profile's `my-extensions`
  (`create_extension`) and calls `load_extension`. Nothing of it runs before the user clicks
  « Autoriser » on `zak://extensions` (sites and permissions shown; what was allowed is kept in
  `approvedExtensions`); a manifest that later asks for more unloads the extension until the user
  answers again. `get_extension_logs` returns load errors and the extension's console. The other MCP
  tools never give the content of pages, the history, passwords or cookies: keep it that way.
- Zak's own tools (CLAUDE.md §6.8, `src/main/tools/`, `src/shared/tools.ts`) are built in, not
  Chrome extensions: each one has its switch under « Outils Zak » in Réglages → Extensions (`zak://settings#extensions`, the panel `ExtensionsPanel.tsx`, also shown alone on `zak://extensions`; their icons are the « Signature Zak » drawings of `tools/signature.tsx`, filled from the theme's color tokens) and its
  settings under `tools` in `config.json`. Switched off, a tool leaves nothing behind (no menu item,
  no button, no page script). Translation (right-click on a selection) sends text only on that click, keeps names as
  they are (`<span translate="no">`) and offers English for a text already in Zak's language;
  screenshots (⌘⇧2, page right-click) and screen recordings (⌘⇧E, Loom-like: camera bubble,
  mic, optional computer sound, `src/main/tools/RecordTool.ts`) stay local: clipboard / downloads
  folder; `zak://recordings` lists the recordings (`src/main/tools/Recordings.ts`). « Share a
  link » uploads one, only on that click, straight to Zak's Cloudflare R2 bucket through addresses
  signed by hellozak.com's sharing service (`src/main/share/ZakShare.ts`; the service lives in the private repo `AgenceBaltazare/zak-site`): link
  `hellozak.com/v/<id>`, views counted there, free plan 5 videos of 5 min at most shared at once
  (stop sharing one to share another), a random key per installation. Recording and sharing need a
  Zak account (e-mail + 6-digit code, asked first by the setup panel and the card on
  `zak://recordings`, last one known kept in `share-account.json`), which the videos move to; a
  premium account (set by hand on the server for now) has no limit. « Couleurs »
  (`src/main/tools/ColorTool.ts`, `src/shared/colors.ts`, page `zak://colors`): an eyedropper
  anywhere on the screen (⌘⇧K; Electron has no EyeDropper API, so a picture of each screen is shown
  full screen with a magnifier) and the open site's brand kit (colors, fonts, text styles, buttons,
  logo, read from computed styles), kept in SQLite with history, favorites, folders and comments.
  « Cookies » (`src/main/tools/CookieTool.ts`, `src/main/tools/cookies/content.ts`) answers cookie
  banners by itself in every tab (reject by default, or accept; `tools.cookies.exclude` lists the
  sites left alone) with DuckDuckGo's autoconsent, bundled as one page script
  (`virtual:cookies-content`) and installed through CDP in an isolated world of every frame; it has
  no icon and no menu item. A route called by an internal page must also be listed in
  `INTERNAL_API_ROUTES` (`src/shared/ipc.ts`), or the call is refused.
  Being on and having an icon are separate: any extension or tool that is on can have its icon in
  the sidebar or not (`extensionBar.hidden`, tools as `zak:<tool>`; « Couleurs » has two,
  `zak:colors` and `zak:brand`), and works either way. A shown icon can be replaced, as for a
  favorite, by an emoji or an image of one's own (`extensionBar.icons`: id → emoji or data: URL).
  Their order is set by dragging them in the preview of the bar at the head of Réglages → Extensions
  (`BarPreview.tsx`); they also show while the sidebar is collapsed.
- The tools' screens (their panels over the page, thumbnails, the recorder pill, the eyedropper,
  `zak://extensions`, `zak://recordings`, `zak://colors`) share `src/renderer/src/tools/`
  (`ui.tsx`: panel, buttons, segmented control, switch, tabs, page head; `icons.tsx`: Lucide icons,
  ISC): flat surfaces without shadows, violet for the main action and selections, and the class
  `tool-surface` on their root, which makes them follow Zak's light / dark theme even in the
  overlay view (other popovers stay light there). Their French texts say « tu ».
- Native right-hand AI sidebar (`src/main/ai/`, `src/shared/ai.ts`, `src/renderer/src/components/ai/`,
  `Cmd/Ctrl+Shift+A` or toolbar button). Active providers use the user's own subscription, no API
  key: ChatGPT / Codex (default; a warm `codex app-server` over stdio JSON-RPC, ephemeral read-only
  threads, ChatGPT sign-in opened in a Zak tab, killed on quit) and Google Gemini (Gemini CLI,
  `stream-json`, prompt on stdin, Google sign-in in Terminal on macOS via a `.command` script). Both
  are text-only: no tool, hook or MCP server (`CODEX_LOCKDOWN_ARGS`, the user's MCP servers disabled
  per thread, `approvalPolicy: 'on-request'` with every request refused; Gemini's lock-down
  `.gemini/settings.json`), run in the empty `0700` `<userData>/ai-sandbox`, and a turn that starts
  a tool anyway is stopped (Codex `item/started`, Gemini `tool_use`). CLI tokens never leave the
  CLIs' own files; CLIs are found outside a Dock-launched app's PATH (`providers/cliBin.ts`); e2e
  tests only use fakes (`ZAK_CODEX_BIN` / `ZAK_GEMINI_BIN`). Every other provider (Claude, OpenAI API,
  DeepSeek, Mistral, OpenRouter, Ollama, Custom) is greyed out « Bientôt » (`comingSoon`), its HTTP
  adapter and `safeStorage`-encrypted BYOK keys (`ai_provider_keys`, never exposed to renderer or
  `config.json`) kept for later; a `config.json` naming one falls back to Codex. Streaming Markdown (pure React, no raw HTML), cancellation, SQLite history (ephemeral in-memory
  only in private windows), explicit active-tab sharing toggle, `@` mention multi-tab autocomplete,
  isolated-world page extraction (`AI_EXTRACT_WORLD_ID = 2005`, hidden elements skipped, internal
  pages blocked), and per-request nonce prompt-injection fencing.
  **Control tab** (« Contrôler l’onglet », composer toggle, off by default, per window, never saved;
  ChatGPT / Codex only): a second warm `codex app-server` (`CODEX_CONTROL_LOCKDOWN_ARGS`: shell,
  exec, MCP, hooks, apps, plugins, browser_use, computer_use and web search stay disabled; only
  Codex's code mode, its sandboxed JS `exec`, stays on to call tools, plus `experimentalApi`; stopped
  on logout / new login) registers Zak's six browser `dynamicTools`
  (`page_snapshot/click/type/scroll/navigate/back`, `src/main/ai/tabControl.ts`) and answers only
  `item/tool/call` requests of the running control turn (thread + turn id) for those names
  (`-32601` otherwise), one at a time (FIFO queue). Inspected elements are pinned under a one-shot
  token and that exact element is clicked / typed into. The tab shown at turn start is locked; each
  step re-checks the window toggle is still on, the tab is shown, http(s), not the Chrome Web Store,
  and still on the approved origin (leaving it asks « Continuer sur ce site ? » before anything is
  read); ≤ 20 steps per answer; refs live in isolated world 2005; real clicks via `sendInputEvent`
  (never into an iframe/object/embed); risky steps (send/delete/pay/publish/share/grant/install/
  sign-out labels in all six UI languages, judged on visible text + aria-label + title + value;
  risky URL paths like `/logout`; form submits; other origins) wait for the sidebar's Allow/Deny card
  (`ai:confirmAction`); password, card and one-time-code fields are never typed into or read. The
  initial snapshot goes in the prompt; steps show as chips (`actions`, `ai_messages.actions`; a step
  left `running` is stored as failed).
- Automatic release notes (`src/main/updates/Updater.ts`, `src/shared/updates.ts`, `zak://updates`):
  bundles `release-notes/*.md` via `virtual:release-notes` for offline fallback and previous-version
  history, merges with GitHub Releases, opens `zak://updates/?updated=1` automatically once per
  newly installed version (`lastSeenVersion`, excluded from session restore), and renders structured
  non-HTML Markdown sections.
- Performance benchmark: `node scripts/bench.mjs` measures hot SQLite paths (`HistoryStore` and
  `FavoritesStore`). Navigation/popup/chrome security guards live in
  `src/main/tabs/navigationGuards.ts`, `src/main/windows/chromeGuards.ts`, and
  `src/main/sidebar/iconUrl.ts`.
- DRM streaming can't be tested in development or in your own builds (it needs the signed release).
