/** Typed artifact failures. */
import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every failure the artifact tools classify:
 *
 * - `ARTIFACT_NOT_FOUND`: no live artifact, or no such version, has the given id.
 * - `ARTIFACT_INVALID_REQUEST`: an argument is malformed or out of range.
 * - `ARTIFACT_VERSION_CONFLICT`: `base_version` is not the newest version; read the newest version and redo the change.
 * - `ARTIFACT_EDIT_NOT_FOUND`: an edit's `old_text` does not occur in its file.
 * - `ARTIFACT_EDIT_AMBIGUOUS`: an edit's `old_text` occurs more than once in its file.
 * - `ARTIFACT_TOO_LARGE`: the version, page storage, comments, or a page request would exceed a count or size limit.
 * - `ARTIFACT_ASK_DISABLED`: page model requests are not configured.
 * - `ARTIFACT_RATE_LIMITED`: the page made too many model requests in the last minute.
 * - `ARTIFACT_ASK_FAILED`: the model request a page made failed.
 */
export const ARTIFACT_ERROR_CODES = [
  'ARTIFACT_NOT_FOUND',
  'ARTIFACT_INVALID_REQUEST',
  'ARTIFACT_VERSION_CONFLICT',
  'ARTIFACT_EDIT_NOT_FOUND',
  'ARTIFACT_EDIT_AMBIGUOUS',
  'ARTIFACT_TOO_LARGE',
  'ARTIFACT_ASK_DISABLED',
  'ARTIFACT_RATE_LIMITED',
  'ARTIFACT_ASK_FAILED',
] as const

/** One artifact tool failure code. */
export type ArtifactErrorCode = typeof ARTIFACT_ERROR_CODES[number]

/** Typed artifact failure; `code` is one of {@link ARTIFACT_ERROR_CODES}. */
export class ArtifactError extends HarnessError {
  override readonly code: ArtifactErrorCode

  /**
   * @param message - model-facing refusal with the safe next step.
   * @param code - stable failure code.
   * @param options - standard `cause` chaining.
   */
  constructor(message: string, code: ArtifactErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'ArtifactError'
    this.code = code
  }
}

/** `ARTIFACT_VERSION_CONFLICT` failure that names the newest version, so a caller can offer to reload it. */
export class ArtifactVersionConflictError extends ArtifactError {
  /**
   * @param message - model-facing refusal with the safe next step.
   * @param head - the newest version at the time of the refusal.
   */
  constructor(message: string, readonly head: number) {
    super(message, 'ARTIFACT_VERSION_CONFLICT')
    this.name = 'ArtifactVersionConflictError'
  }
}
