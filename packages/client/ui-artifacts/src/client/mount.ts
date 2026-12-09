/** Registration of the artifact panel, the artifact tool cards, and the Artifacts library page with its sidebar entry. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-artifacts/remote'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { UiSessionStatus } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SidebarRightOpenTab } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ArtifactsUiConfig } from '../types.ts'
import { ARTIFACT_PATTERN, artifactAddress, callAddress, parseArtifactAddress, parseCallAddress } from './address.ts'
import { followArrivals } from './arrivals.ts'
import { ArtifactTab, ArtifactTabTitle, type ArtifactTabInjected } from './ArtifactTab.tsx'
import { ArtifactToolCard, type ArtifactToolCardInjected } from './ArtifactToolCard.tsx'
import { BOARD_VIEWS_KEY, createBoardViews } from './board-views.ts'
import { BUILD_ANIMATION_KEY, createBuildAnimation, LiveBuilds, type LiveCall } from './build/live.ts'
import { browserClock } from './build/session.ts'
import { BUILD_PALETTE, buildSettings } from './build/settings.ts'
import type { ArtifactData } from './data.ts'
import { FrameHub, safeLink } from './frame/bridge.ts'
import { LibraryIcon } from './LibraryIcon.tsx'
import { LibraryPage, type LibraryInjected } from './LibraryPage.tsx'
import { observeLibrary } from './library-source.ts'
import { TurnCards } from './turn-cards.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'

/** Required Client services; `theme` publishes the `useTheme` prop the panel, cards, and library read. */
export const inject = ['remote', 'remote.artifacts', 'slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'theme']

/** Main panel and sidebar entry id of the library. */
export const LIBRARY_PANEL = 'artifacts' as MainPanelId

/** Sidebar position: after the image gallery (30). */
const PANEL_ORDER = 35

/** Sidebar tab type id, also the key of its body and title. */
const TAB_ID = '@deepseek-ai/dsh-client-ui-artifacts'

/** Kind of the artifact tabs. */
const TAB_KIND = 'artifact'

/** Remote call outcome as the generated client returns it. */
type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly message: string } }

async function unwrap<T>(call: Promise<Outcome<T>>): Promise<T> {
  const result = await call
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

/**
 * Register the panel tab, the tool cards, the library page and its sidebar entry, and their dictionaries, and follow
 * the Host library.
 * @param ctx - Client Context with the declared `inject` services available.
 * @param config - Host-synced library and board limits, read while the library page and artifact views render.
 */
export function registerArtifactsUi(ctx: Context, config: SyncedConfig<ArtifactsUiConfig>): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'artifacts: dictionaries')
  const t = ctx.locale.bind(NS)
  const library = observeLibrary(ctx)
  ctx.effect(() => library.dispose, 'artifacts: library stream')
  const remote = ctx.remote.artifacts
  const data: ArtifactData = {
    snapshot: (id, version) => unwrap(remote.snapshot(id, version)),
    versions: id => unwrap(remote.versions(id)),
    storage: id => unwrap(remote.storage(id)),
    comments: id => unwrap(remote.comments(id)),
    addComment: (id, input) => unwrap(remote.addComment(id, input)),
    resolveComments: (id, commentIds, resolved) => unwrap(remote.resolveComments(id, [...commentIds], resolved)),
    reportProblems: (id, version, board, problems) => {
      remote.reportProblems(id, version, board, [...problems]).catch((_error: unknown) => {
        // Reports are advisory: a lost report leaves the agent reading the previous one or none.
      })
    },
    layout: id => unwrap(remote.layout(id)),
    arrangeBoards: (id, entries) => unwrap(remote.arrangeBoards(id, [...entries])),
    publish: (id, baseVersion, change) => unwrap(remote.publish(id, baseVersion, change)),
    restore: (id, version, baseVersion) => unwrap(remote.restore(id, version, baseVersion)),
    ask: (id, prompt) => unwrap(remote.ask(id, prompt)),
    download: (name, content) => {
      const url = URL.createObjectURL(content)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = name
      anchor.click()
      // The browser reads the URL after the click returns.
      setTimeout(() => { URL.revokeObjectURL(url) }, 60_000)
    },
    hub: new FrameHub({ writeStorage: async (id, writes) => { await unwrap(remote.writeStorage(id, [...writes])) } }),
    boardViews: createBoardViews(createSnapshotStore<unknown>({}, { persist: { name: BOARD_VIEWS_KEY } })),
    openLink: (url) => {
      const safe = safeLink(url)
      if (safe !== undefined) window.open(safe, '_blank', 'noopener,noreferrer')
    },
  }
  const hooks = { library: library.state }
  // One tab shows each artifact: every call of it, in this turn or a later one, shows in the tab already showing it,
  // also in a canvas restored after a reload.
  const tabsOfSession = (): readonly SidebarRightOpenTab[] => {
    const session = ctx.sidebarRight.mounted.getSnapshot()
    return ctx.sidebarRight.openTabs.getSnapshot().filter(tab => tab.sessionId === session && tab.kind === TAB_KIND)
  }
  const liveOf = (address: string): LiveCall | undefined => {
    const callId = parseCallAddress(address)
    return callId === undefined ? undefined : builds.call(callId)
  }
  const tabOf = (id: string): string | undefined =>
    tabsOfSession().find(tab => (parseArtifactAddress(tab.contentId) ?? liveOf(tab.contentId)?.artifact) === id)?.contentId
  // The canvas address of the call that created each artifact, as the artifact's first version names it, read once.
  const creators = new Map<string, Promise<string | undefined>>()
  const creatorOf = (id: string): Promise<string | undefined> => {
    const known = creators.get(id)
    if (known !== undefined) return known
    const read = data.versions(id).then(
      (versions) => {
        const author = versions.find(entry => entry.version === 1)?.author
        return author?.kind === 'agent' ? callAddress(author.callId) : undefined
      },
      (_error: unknown) => {
        // An unreadable history leaves the tab unfound this time; the next search reads it again.
        creators.delete(id)
        return undefined
      },
    )
    creators.set(id, read)
    return read
  }
  /**
   * Find the tab of the session showing an artifact, then act on it. A canvas of a call this Client no longer knows, as
   * one restored after a reload, shows the artifact its call created, which the artifact's history names; the search
   * reads it only while the session has such a canvas and no other tab shows the artifact.
   */
  const withTab = (id: string, found: (address: string | undefined) => void): void => {
    const shown = tabOf(id)
    const unknown = tabsOfSession().some(tab => parseCallAddress(tab.contentId) !== undefined && liveOf(tab.contentId) === undefined)
    if (shown !== undefined || !unknown) { found(shown); return }
    void creatorOf(id).then((creator) => { found(tabsOfSession().find(tab => tab.contentId === creator)?.contentId) })
  }
  const builds: LiveBuilds = new LiveBuilds({
    openCall: (call) => {
      if (call.text.toolName === 'artifact_create') {
        // A creation retried after a failed one, or after one whose model request broke and was retried, takes the
        // earlier one's canvas.
        const replaced = tabsOfSession().find((tab) => {
          if (call.supersedes.some(callId => tab.contentId === callAddress(callId))) return true
          const earlier = liveOf(tab.contentId)
          return earlier?.phase === 'failed' && earlier.text.toolName === 'artifact_create'
        })
        ctx.sidebarRight.openResource(callAddress(call.callId), replaced === undefined ? {} : { replaceTab: replaced.tabId })
        return
      }
      withTab(call.artifact as string, (shown) => { if (shown !== undefined) ctx.sidebarRight.openResource(shown) })
    },
    settings: () => buildSettings(config),
    animation: createBuildAnimation(createSnapshotStore<unknown>(true, { persist: { name: BUILD_ANIMATION_KEY } })),
    defaults: () => unwrap(remote.boardDefaults()),
    clock: browserClock(),
    reducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    palette: BUILD_PALETTE,
  })
  // A page waiting for a file a later call of its turn would write is drawn without it once the turn ends.
  ctx.effect(() => ctx.remote.$on('api-session/status', (sessionId, running) => {
    if (!running) builds.endTurn(sessionId)
  }), 'artifacts: turn ends')

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID, kind: TAB_KIND, patterns: [ARTIFACT_PATTERN], priority: 'builtin', keepMounted: true,
    canOpen: address => parseArtifactAddress(address) !== undefined || parseCallAddress(address) !== undefined,
    title: () => t('tabTitle'),
  }), 'artifacts: sidebar type')
  const discuss = (sessionId: SessionId, prompt: string): void => {
    const binding = ctx.get('sessions')?.binding(sessionId)
    const conversation = ctx.get('conversation')
    if (binding === undefined || conversation === undefined) return
    if (conversation.input.requestDraftInitialization(binding, { prompt, whenDraftExists: 'append' }) === 'applied') {
      conversation.input.for(binding.ctx).focus()
    }
  }
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS,
    // The composer hand-off appears only while the conversation input is present.
    inject: (): ArtifactTabInjected => ({ hooks: { ...hooks, pageHeightLimit: config.pageHeightLimit }, data, builds, discuss: ctx.get('conversation') === undefined ? undefined : discuss }),
  }, ArtifactTab))
  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: TAB_ID, inject: () => ({ hooks, data, builds }),
  }, ArtifactTabTitle))

  // An artifact shows in the tab already showing it, else in the canvas its live creation opened.
  const openArtifact = (id: string): void => {
    withTab(id, (shown) => {
      const creator = builds.creator(id)
      ctx.sidebarRight.openResource(shown ?? (creator === undefined ? artifactAddress(id) : callAddress(creator.callId)))
    })
  }
  // Arriving at a Session opens the tabs of the artifacts its unseen turns created, as if the user had watched them.
  ctx.effect(() => followArrivals({
    mounted: ctx.sidebarRight.mounted,
    // Optional: without the Session status table, no turn is known to be unseen.
    status: () => ctx.get('uiSession.sessionStatus') as UiSessionStatus | undefined,
    library: library.state,
    versions: data.versions,
    watched: callId => builds.call(callId) !== undefined,
    show: (session, id, open) => new Promise((done) => {
      withTab(id, (shown) => {
        if (ctx.sidebarRight.mounted.getSnapshot() === session && (shown !== undefined || open)) {
          ctx.sidebarRight.openResource(shown ?? artifactAddress(id))
        }
        done()
      })
    }),
  }), 'artifacts: arrivals')
  // Both tools' cards of one Session share its turn groups, for the registration's lifetime.
  const turnCards = new Map<SessionId, TurnCards>()
  const cardFor = (sessionId: SessionId): ArtifactToolCardInjected => {
    const cards = turnCards.get(sessionId) ?? new TurnCards()
    turnCards.set(sessionId, cards)
    return { open: openArtifact, turnCards: cards, builds }
  }
  for (const tool of ['artifact_create', 'artifact_edit']) {
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
      name: 'tool.call.toolview', key: tool, locale: NS, inject: cardFor,
    }, ArtifactToolCard))
  }

  const page: LibraryInjected = {
    hooks: {
      ...hooks, thumbnailLoads: config.thumbnailLoads, liveThumbnails: config.liveThumbnails, pageHeightLimit: config.pageHeightLimit,
    },
    data,
    pin: async (id, pinned) => {
      try { return (await remote.pin(id, pinned)).ok }
      catch (_error) {
        // A failed call leaves the outcome unknown; the listing stays authoritative.
        return false
      }
    },
    remove: async (id) => {
      try { return (await remote.delete(id)).ok }
      catch (_error) {
        // A failed call leaves the outcome unknown; the page reports a failed deletion and the listing stays authoritative.
        return false
      }
    },
    openSession: (sessionId) => { ctx.get('uiWorkspace')?.openSession(sessionId as SessionId) },
    startChat: (prompt) => { ctx.get('uiWorkspace')?.startSession(undefined, { prompt, whenDraftExists: 'append' }) },
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: LIBRARY_PANEL, locale: NS,
    // Conversation links appear only while the workspace navigation is present.
    inject: () => ctx.get('uiWorkspace') === undefined ? { ...page, openSession: undefined, startChat: undefined } : page,
  }, LibraryPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: LIBRARY_PANEL, order: PANEL_ORDER, locale: NS, label: () => t('panel'),
  }, LibraryIcon))
}
