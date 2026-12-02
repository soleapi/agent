/** SoleAPI Agent branding: the sidebar glyph and wordmark with its edition badge, and the conversation hero app icon. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SoleapiGlyph, SoleapiMark, SoleapiName } from './Brand.tsx'

/** Required services: the UI slot registry, and `theme`, whose owner publishes the `useTheme` prop the whale reads. */
export const inject = ['slots', 'theme']

/** Register the app icon and product name wherever the shell asks for the brand. @param ctx - Client root context. */
export function apply(ctx: ClientContext): void {
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.inject('sidebar.brand.name', function* () {
      yield ctx.slots.register({ name: 'sidebar.brand.mark' }, SoleapiGlyph)
      yield ctx.slots.register({ name: 'sidebar.brand.name' }, SoleapiName)
    }))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' }, SoleapiMark))
}
