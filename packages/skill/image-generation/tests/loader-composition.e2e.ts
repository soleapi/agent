/** The shipped bundle patch composes the image tools into a headless profile and draws through SoleAPI. */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const driver = fileURLToPath(new URL('./loader/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./loader/image-generation.patch.yml', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

async function sessionEvents(dir: string): Promise<SessionEvent[]> {
  const files = (await readdir(dir, { recursive: true })).filter(file => file.endsWith('.jsonl'))
  expect(files).toHaveLength(1)
  return (await readFile(join(dir, files[0]!), 'utf8')).trimEnd().split('\n').slice(1).map(line => JSON.parse(line) as SessionEvent)
}

describe('image generation through the production headless profile', () => {
  it('loads the skill, draws with the default model, and keeps the image in the gallery', async () => {
    let events: SessionEvent[] = []
    let gallery: string[] = []
    let requests: { method: string; path: string; authorization?: string; body: string }[] = []
    const { stderr } = await runLoaderSmoke({
      label: 'image-generation headless smoke',
      tempDirPrefix: 'image-generation-e2e-',
      binScript: driver,
      libBinScript: driver,
      configPath,
      tsconfigPath: repoTsconfig,
      inspect: async (cwd) => {
        events = await sessionEvents(join(cwd, '.sessions'))
        gallery = (await readdir(join(cwd, '.gallery'))).sort()
        requests = JSON.parse(await readFile(join(cwd, 'soleapi-requests.json'), 'utf8')) as typeof requests
      },
    })
    expect(stderr).not.toContain('UNHANDLED')

    const results = events.filter((event): event is SessionEvent<'tool/result'> => event.type === 'tool/result')
    expect(results.map(event => event.data.message.isError ?? false)).toEqual([false, false])
    const drawn = results[1]!.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    expect(drawn).toMatch(/- img_[a-z0-9]+_[a-f0-9]{8}: .+ \(30x20\)/)

    expect(gallery.map(file => file.slice(file.lastIndexOf('.')))).toEqual(['.json', '.png'])

    const generation = requests.find(request => request.path === '/v1/images/generations')
    expect(generation).toMatchObject({ method: 'POST', authorization: 'Bearer sole_oat_fixture' })
    expect(JSON.parse(generation!.body)).toEqual({ model: 'gpt-image-2.6-sunburst', prompt: 'a lighthouse at dusk', n: 1, size: '1536x1024' })
    // The public catalog is read without the account credential.
    expect(requests.filter(request => request.path.startsWith('/api/public/models')).map(request => request.authorization))
      .not.toContain('Bearer sole_oat_fixture')
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
