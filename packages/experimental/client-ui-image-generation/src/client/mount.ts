/** Source-safe lifecycle of the image generation Remote, the gallery page, its sidebar entry, and the tool card. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-image-generation/remote'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { GalleryIcon } from './GalleryIcon.tsx'
import { GalleryPage, type GalleryInjected } from './GalleryPage.tsx'
import { galleryFileUrl, observeGallery } from './gallery-source.ts'
import { ImageToolCard, type ImageToolCardInjected } from './ImageToolCard.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'

/** Required Client services. */
export const inject = ['remote', 'slots', 'locale']

/** Main panel and sidebar entry id of the gallery. */
export const GALLERY_PANEL = 'image-gallery' as MainPanelId

/** Sidebar position: after Automations (10) and the forge review page (20). */
const PANEL_ORDER = 30

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'image-generation: dictionaries')
  const t = ctx.locale.bind(NS)
  const gallery = observeGallery(ctx)
  ctx.effect(() => gallery.dispose, 'image-generation: gallery stream')
  const fileUrl = (id: string): string => galleryFileUrl(id, document.baseURI)
  const injected: GalleryInjected = {
    hooks: { gallery: gallery.state },
    fileUrl,
    remove: async (id) => {
      try { return (await ctx.remote.imageGeneration.remove(id)).ok }
      catch (_error) {
        // A failed call leaves the outcome unknown; the page reports it as a failed deletion and the listing stays authoritative.
        return false
      }
    },
    copy: text => writeClipboard(text),
    openSession: (sessionId) => { ctx.get('uiWorkspace')?.openSession(sessionId as SessionId) },
    startDrawing: () => { ctx.get('uiWorkspace')?.startSession(undefined, { prompt: t('newPrompt'), whenDraftExists: 'append' }) },
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: GALLERY_PANEL, locale: NS,
    // The conversation link appears only while the workspace navigation is present.
    inject: () => ctx.get('uiWorkspace') === undefined ? { ...injected, openSession: undefined } : injected,
  }, GalleryPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: GALLERY_PANEL, order: PANEL_ORDER, locale: NS, label: () => t('panel'),
  }, GalleryIcon))
  const card: ImageToolCardInjected = { fileUrl }
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview', key: 'generate_image', locale: NS, inject: () => card,
  }, ImageToolCard))
}

/**
 * Mount the experimental `imageGeneration` Remote namespace without adding it to the stable API Remotes, then the UI.
 * @param ctx - Client runtime owning the Remote, dictionaries, and slots.
 * @param contribution - generated image generation Remote definitions.
 * @returns disposer joining UI and Remote withdrawal.
 */
export async function mountImageGeneration(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const disposeRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.imageGeneration', 'slots', 'locale'], registerUi)
  try { await ui } catch (error) { await ui.dispose(); await disposeRemote(); throw error }
  return async () => { await ui.dispose(); await disposeRemote() }
}
