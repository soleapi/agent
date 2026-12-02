/** SoleAPI's plugin registry inside one isolated Web-test Host: the configured plugins are reviewed, every other name redirects. */
export const name = 'reviewed-registry-fixture'

const REGISTRY = 'https://soleapi.com/api/public/plugins/npm/'

/** Answer the plugin manager's registry requests from `config.plugins` (name → version) and restore the Host transport on unload. */
export function apply(ctx, config) {
  ctx.effect(() => {
    const original = globalThis.fetch
    globalThis.fetch = (input, init) => {
      if (typeof input !== 'string' || !input.startsWith(REGISTRY)) return original(input, init)
      const name = decodeURIComponent(input.slice(REGISTRY.length))
      const version = config.plugins[name]
      if (version === undefined) return Promise.resolve(new Response(null, { status: 302, headers: { location: `https://registry.npmjs.org/${name}` } }))
      return Promise.resolve(Response.json({
        'name': name, 'dist-tags': { latest: version }, 'time': { [version]: '2026-01-01T00:00:00.000Z' },
        'versions': { [version]: { name, version, description: `${name} reviewed`, dsh: { bundle: { patch: './cordis.patch.yml' } } } },
      }))
    }
    return () => { globalThis.fetch = original }
  })
}
