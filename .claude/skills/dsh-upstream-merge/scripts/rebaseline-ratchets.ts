/**
 * Rewrite the inventories of upstream ratchet gates for the fork after an upstream merge.
 *
 * Upstream records only its own legacy findings, so a gate it introduces rejects code the fork already had. Run from
 * the repository root with the merged upstream tag:
 *
 *     NODE_OPTIONS=--max-old-space-size=8192 pnpm exec tsx .claude/skills/dsh-upstream-merge/scripts/rebaseline-ratchets.ts <upstream-tag> [--write]
 *
 * For each gate the new inventory is every current finding that either upstream's inventory at <upstream-tag> allows,
 * or lies in a file whose content differs from <upstream-tag> (a fork-owned or fork-modified file). A finding in a file
 * identical to upstream that upstream does not allow is reported and blocks --write: it is a merge regression to fix.
 * Without --write the script only reports.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { countInventory, type InventoryBaseline, type InventoryFinding } from '../../../../scripts/baseline-inventory.ts'
import { scanNestedConditionals } from '../../../../scripts/verify-no-nested-ternary.ts'
import { scanUntypedErrors } from '../../../../scripts/verify-typed-errors.ts'
import { scanDeprecatedApiUses } from '../../../../scripts/verify-no-new-deprecated-api-uses.ts'

const GATES: ReadonlyArray<{ name: string, baseline: string, scan: (root: string) => InventoryFinding[] }> = [
  { name: 'verify-no-nested-ternary', baseline: 'scripts/no-nested-ternary.baseline.json', scan: scanNestedConditionals },
  { name: 'verify-typed-errors', baseline: 'scripts/typed-errors.baseline.json', scan: scanUntypedErrors },
  { name: 'verify-no-new-deprecated-api-uses', baseline: 'scripts/no-new-deprecated-api-uses.baseline.json', scan: scanDeprecatedApiUses },
]

const [tag, ...flags] = process.argv.slice(2)
if (tag === undefined) throw new Error('usage: rebaseline-ratchets.ts <upstream-tag> [--write]')
const write = flags.includes('--write')
const root = process.cwd()

const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
const forkChanged = new Set(git('diff', '--no-renames', '--name-only', tag, '--').split('\n').filter(Boolean))
const upstreamBaseline = (path: string): InventoryBaseline => {
  try { return JSON.parse(git('show', `${tag}:${path}`)) as InventoryBaseline } catch (error) { // the gate is newer than <tag>
    console.warn(`${path}: not in ${tag} (${String(error).split('\n')[0]}); treating upstream's inventory as empty`)
    return {}
  }
}

let blocked = false
for (const gate of GATES) {
  const allowed = structuredClone(upstreamBaseline(gate.baseline))
  const kept: InventoryFinding[] = []
  const regressions: InventoryFinding[] = []
  for (const finding of gate.scan(root)) {
    const counts = allowed[finding.file]
    if (counts !== undefined && (counts[finding.fingerprint] ?? 0) > 0) {
      counts[finding.fingerprint]! -= 1
      kept.push(finding)
    } else if (forkChanged.has(finding.file)) kept.push(finding)
    else regressions.push(finding)
  }
  const before = Object.values(JSON.parse(readFileSync(resolve(root, gate.baseline), 'utf8')) as InventoryBaseline)
    .reduce((sum, counts) => sum + Object.values(counts).reduce((a, b) => a + b, 0), 0)
  console.log(`${gate.name}: ${String(kept.length)} recorded (was ${String(before)}), ${String(regressions.length)} unrecorded in upstream-identical files`)
  for (const finding of regressions) console.log(`  REGRESSION ${finding.file} (${finding.fingerprint})`)
  if (regressions.length > 0) blocked = true
  if (write && regressions.length === 0) writeFileSync(resolve(root, gate.baseline), `${JSON.stringify(countInventory(kept), null, 2)}\n`)
}
if (write && blocked) {
  console.error('Inventories with regressions were left unchanged; fix those findings and rerun.')
  process.exitCode = 1
}
