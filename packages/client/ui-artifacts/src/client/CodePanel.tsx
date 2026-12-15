/** Code of one version: read one file at a time, edit it into a user version, or compare it with another version. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArtifactFileContent, ArtifactVersionSummary } from '@deepseek-ai/dsh-artifacts/types'
import { entryOf, historyEntries } from './history.ts'
import { Button, DiffBlock, MarkdownText, type DiffHunk } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import { changeLabel, notesSummary, timeAgo } from './Toolbar.tsx'
import css from './ArtifactView.module.css'

/** Inputs of the code panel. */
export interface CodePanelProps extends PropsLocale<typeof NS> {
  /** Number of the version shown. */
  readonly version: number
  /** The version's files; the panel opens the first. */
  readonly files: readonly [ArtifactFileContent, ...ArtifactFileContent[]]
  /** The artifact's versions; the panel compares with the newest version of each other change (see {@link historyEntries}). */
  readonly history: readonly ArtifactVersionSummary[]
  /** Read another version's files. */
  readonly load: (version: number) => Promise<ReadonlyMap<string, string>>
  /** Save one file as a new version; present only while the newest version is shown. Rejects with the reason. */
  readonly save?: ((path: string, text: string) => Promise<void>) | undefined
  /** Whether a file edit is open; called when one opens and when it closes or the panel unmounts. */
  readonly onEditing?: ((editing: boolean) => void) | undefined
}

type Compare =
  | { readonly state: 'off' }
  | { readonly state: 'loading'; readonly version: number }
  | { readonly state: 'ready'; readonly version: number; readonly diffs: readonly DiffHunk[] }
  | { readonly state: 'failed'; readonly version: number }

const LANGUAGES: Readonly<Record<string, string>> = {
  html: 'html', htm: 'html', css: 'css', js: 'javascript', mjs: 'javascript', jsx: 'jsx', tsx: 'tsx', json: 'json', svg: 'xml', md: 'markdown',
  txt: 'text',
}

/**
 * Changes from one version's files to another's, one entry per added, changed, or removed file, in path order.
 * @param before - the older side.
 * @param after - the newer side.
 * @returns the changed files.
 */
export function versionDiff(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): DiffHunk[] {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort()
  return paths.flatMap((path) => {
    const oldText = before.get(path) ?? null
    const newText = after.get(path) ?? ''
    return oldText === newText ? [] : [{ path, oldText, newText }]
  })
}

/**
 * Show one file highlighted as a code block; edit it in place when the newest version is shown; or list every file
 * that differs from another change the user picks, named by its notes and time rather than a version number.
 * @param props - the version, its files, history, loaders, the save action, and copy.
 * @returns the panel.
 */
export function CodePanel({ version, files, history, load, save, onEditing, t }: CodePanelProps) {
  const [path, setPath] = useState(files[0].path)
  const [editing, setEditing] = useState<{ readonly text: string; readonly error?: string; readonly saving?: boolean } | null>(null)
  const [compare, setCompare] = useState<Compare>({ state: 'off' })
  const file = files.find(entry => entry.path === path) ?? files[0]
  const target = compare.state === 'off' ? undefined : compare.version
  const isEditing = editing !== null
  // The owner reads the newest callback only when the edit opens; closing reports through the one it had then.
  const editingCallback = useRef(onEditing)
  editingCallback.current = onEditing
  useEffect(() => {
    if (!isEditing) return
    const report = editingCallback.current
    report?.(true)
    return () => { report?.(false) }
  }, [isEditing])

  useEffect(() => {
    if (target === undefined) return
    const stale = new AbortController()
    void (async () => {
      try {
        const other = await load(target)
        const current = new Map(files.map(entry => [entry.path, entry.text]))
        const diffs = target < version ? versionDiff(other, current) : versionDiff(current, other)
        if (!stale.signal.aborted) setCompare({ state: 'ready', version: target, diffs })
      } catch (_error) {
        // The version may have been removed with its artifact; the panel says the comparison failed.
        if (!stale.signal.aborted) setCompare({ state: 'failed', version: target })
      }
    })()
    return () => { stale.abort() }
  }, [files, load, target, version])

  const now = Date.now()
  const entries = historyEntries(history)
  const shownEntry = entryOf(entries, version)
  const others = entries.filter(entry => entry !== shownEntry)
  const language = LANGUAGES[file.path.replace(/^.*\./su, '')] ?? 'text'
  const fence = '`'.repeat(Math.max(3, ...[...file.text.matchAll(/`+/gu)].map(match => match[0].length + 1)))
  const labels = {
    copy: t('copy'), copied: t('copied'), codeLabel: t('codeBlock'), wrapLabel: t('wrap'), unwrapLabel: t('unwrap'),
    collapse: t('collapse'), collapseAria: t('collapse'), expand: (hidden: number) => t('expand', { count: hidden }),
    expandAria: (hidden: number) => t('expand', { count: hidden }),
  }

  const filePath = file.path
  const fileText = file.text
  const draft = editing?.text
  const startEdit = useCallback((): void => { setEditing({ text: fileText }) }, [fileText])
  const cancelEdit = useCallback((): void => { setEditing(null) }, [])
  const saveEdit = useCallback((): void => {
    if (save === undefined || draft === undefined) return
    void (async (): Promise<void> => {
      setEditing({ text: draft, saving: true })
      try {
        await save(filePath, draft)
        setEditing(null)
      } catch (error) {
        setEditing({ text: draft, error: error instanceof Error ? error.message : String(error) })
      }
    })()
  }, [save, draft, filePath])

  return (
    <div className={css.code}>
      <div className={css.codeBar}>
        <select className={css.versions} aria-label={t('fileLabel')} value={file.path} disabled={editing !== null || compare.state !== 'off'}
          onChange={(event) => { setPath(event.target.value) }}>
          {files.map(entry => <option key={entry.path} value={entry.path}>{entry.path}</option>)}
        </select>
        <select className={css.versions} aria-label={t('compareLabel')} value={target ?? ''} disabled={editing !== null}
          onChange={(event) => {
            const value = event.target.value
            setCompare(value === '' ? { state: 'off' } : { state: 'loading', version: Number(value) })
          }}>
          <option value="">{t('compareOff')}</option>
          {others.map(entry => (
            <option key={entry.version} value={entry.version}>
              {t('compareWith', { change: notesSummary(entry.notes, t) ?? changeLabel(entry.author, t), time: timeAgo(entry.createdAt, now, t) })}
            </option>
          ))}
        </select>
        {save !== undefined && editing === null && compare.state === 'off' && (
          <Button size="sm" variant="toolbar" onClick={startEdit}>{t('edit')}</Button>
        )}
        {editing !== null && (
          <>
            {/* A newer version published during the edit withdraws saving; the text stays for the user to copy. */}
            {save !== undefined && (
              <Button size="sm" variant="primary" disabled={editing.saving === true || editing.text === file.text}
                onClick={saveEdit}>{t('save')}</Button>
            )}
            <Button size="sm" variant="ghost" disabled={editing.saving === true} onClick={cancelEdit}>{t('cancel')}</Button>
          </>
        )}
      </div>
      {editing?.error !== undefined && <p className={css.error} role="alert">{t('saveFailed', { reason: editing.error })}</p>}
      {editing !== null
        ? (
          <textarea className={css.editor} aria-label={t('editorLabel', { path: file.path })} spellCheck={false} value={editing.text}
            readOnly={editing.saving === true} onChange={(event) => { setEditing({ text: event.target.value }) }} />
        )
        : compare.state === 'off'
          ? <div className={css.markdown}><MarkdownText text={`${fence}${language}\n${file.text}\n${fence}`} labels={{ code: { copyLabel: t('copy'), copiedLabel: t('copied'), toolbarLabels: labels }, footnotes: t('footnotes') }} /></div>
          : compare.state === 'ready'
            ? compare.diffs.length === 0
              ? <p className={css.empty}>{t('compareSame')}</p>
              : <div className={css.diffs}><DiffBlock diffs={[...compare.diffs]} labels={labels} maxLines={400} /></div>
            : <p className={css.empty} role="status">{compare.state === 'loading' ? t('loading') : t('compareFailed')}</p>}
    </div>
  )
}
