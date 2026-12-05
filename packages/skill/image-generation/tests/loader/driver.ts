#!/usr/bin/env node
/** Test driver: one drawing turn through the headless profile with the image generation bundle and a mock SoleAPI. */

import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import { runFixtureTurn } from '@deepseek-ai/dsh-loader-smoke'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'
import { png } from '../fixtures.ts'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('image-generation driver requires a config path')

const CATALOG = { code: 0, message: 'ok', data: { list: [{
  canonicalName: 'gpt-image-2.6-sunburst', displayName: 'GPT Image', providerFamily: 'openai', available: true,
  protocols: [{ source: 'openai', taskType: 'image', path: '/v1/images/generations' }],
}] } }

const received: { method: string; path: string; authorization: string | undefined; body: string }[] = []
const server = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
  request.on('end', () => {
    const path = request.url ?? ''
    received.push({ method: request.method ?? '', path, authorization: request.headers.authorization, body: Buffer.concat(chunks).toString() })
    response.setHeader('content-type', 'application/json')
    if (path.startsWith('/api/public/models')) response.end(JSON.stringify(CATALOG))
    else if (path === '/v1/images/generations') response.end(JSON.stringify({ data: [{ b64_json: Buffer.from(png(30, 20)).toString('base64') }] }))
    else { response.statusCode = 404; response.end('{}') }
  })
})
await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
const address = server.address()
if (address === null || typeof address === 'string') throw new Error('mock SoleAPI has no port')
process.env.DSH_SOLEAPI_ORIGIN = `http://127.0.0.1:${String(address.port)}`

try {
  const ctx = await bootProductionProfile({
    binName: 'image-generation-e2e',
    profile: 'headless',
    overlayPaths: [
      resolveConfigPath(new URL('../../cordis.patch.yml', import.meta.url).pathname, undefined),
      resolveConfigPath(configPath, undefined),
    ],
  })
  try {
    await runFixtureTurn(ctx, { task: 'Draw a lighthouse' })
  } finally {
    await ctx.fiber.dispose()
  }
} finally {
  server.close()
  await writeFile('soleapi-requests.json', JSON.stringify(received))
}
