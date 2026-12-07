/** Pure validation of artifact file paths and application of text edits to a version's files. */
import { ArtifactError } from './error.ts'

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u
const MAX_PATH_LENGTH = 200

/** One text replacement inside one file. */
export interface TextEdit {
  /** File the edit applies to; the entry of the version's only board when omitted. */
  readonly path?: string
  /** Text that must occur exactly once in the file as it stands when this edit is applied. */
  readonly oldText: string
  readonly newText: string
}

/**
 * Check one artifact file path: relative POSIX segments of letters, digits, `_`, `.`, and `-`, none starting with a dot.
 * @param path - candidate path.
 * @returns the same path.
 */
export function checkPath(path: string): string {
  if (path.length === 0 || path.length > MAX_PATH_LENGTH || !path.split('/').every(segment => SEGMENT.test(segment))) {
    throw new ArtifactError(`"${path}" is not a valid artifact file path: use relative paths like "index.html" or "js/app.js", without "..", a leading "/", or a leading dot.`, 'ARTIFACT_INVALID_REQUEST')
  }
  return path
}

/**
 * Apply edits in order to a copy of `files`. Each edit sees the result of the edits before it.
 * @param files - path to text of the base version.
 * @param edits - replacements to apply.
 * @param defaultPath - file an edit without a path applies to: the entry of a version's only board, else undefined.
 * @returns the edited files; `files` is unchanged.
 */
export function applyEdits(
  files: ReadonlyMap<string, string>, edits: readonly TextEdit[], defaultPath: string | undefined,
): Map<string, string> {
  const next = new Map(files)
  edits.forEach((edit, index) => {
    const path = edit.path ?? defaultPath
    if (path === undefined) {
      throw new ArtifactError(`Edit ${String(index + 1)}: this artifact has several boards, so the edit must name its file in path.`, 'ARTIFACT_INVALID_REQUEST')
    }
    const text = next.get(path)
    const label = `Edit ${String(index + 1)} (${path})`
    if (text === undefined) throw new ArtifactError(`${label}: the version has no file "${path}".`, 'ARTIFACT_EDIT_NOT_FOUND')
    if (edit.oldText === '') throw new ArtifactError(`${label}: old_text must not be empty.`, 'ARTIFACT_INVALID_REQUEST')
    const at = text.indexOf(edit.oldText)
    if (at === -1) {
      throw new ArtifactError(`${label}: old_text does not occur in the file. Read the file with artifact_read and copy the exact text, including whitespace.`, 'ARTIFACT_EDIT_NOT_FOUND')
    }
    if (text.indexOf(edit.oldText, at + 1) !== -1) {
      throw new ArtifactError(`${label}: old_text occurs more than once in the file. Include more surrounding text so it occurs exactly once.`, 'ARTIFACT_EDIT_AMBIGUOUS')
    }
    next.set(path, text.slice(0, at) + edit.newText + text.slice(at + edit.oldText.length))
  })
  return next
}
