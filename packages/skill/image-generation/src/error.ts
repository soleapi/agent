/** Typed image generation tool failures. */
import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every failure the image tools classify:
 *
 * - `IMAGE_SIGN_IN_REQUIRED`: no SoleAPI sign-in, or SoleAPI rejected it; ask the user to sign in.
 * - `IMAGE_CATALOG_UNAVAILABLE`: the SoleAPI model list could not be read.
 * - `IMAGE_MODEL_UNKNOWN`: the requested model is not an image model SoleAPI offers.
 * - `IMAGE_INVALID_REQUEST`: an argument is out of range or the model does not support it.
 * - `IMAGE_REFERENCE_UNREADABLE`: a reference image could not be read or is not a supported image.
 * - `IMAGE_REQUEST_FAILED`: SoleAPI or the model provider refused or failed the request.
 * - `IMAGE_TIMEOUT`: the request exceeded its deadline.
 * - `IMAGE_NO_IMAGE`: the response carried no image, for example after a content refusal.
 */
export const IMAGE_ERROR_CODES = [
  'IMAGE_SIGN_IN_REQUIRED',
  'IMAGE_CATALOG_UNAVAILABLE',
  'IMAGE_MODEL_UNKNOWN',
  'IMAGE_INVALID_REQUEST',
  'IMAGE_REFERENCE_UNREADABLE',
  'IMAGE_REQUEST_FAILED',
  'IMAGE_TIMEOUT',
  'IMAGE_NO_IMAGE',
] as const

/** One image tool failure code. */
export type ImageErrorCode = typeof IMAGE_ERROR_CODES[number]

/** Typed image tool failure; `code` is one of {@link IMAGE_ERROR_CODES}. */
export class ImageGenerationError extends HarnessError {
  override readonly code: ImageErrorCode

  /**
   * @param message - model-facing refusal with the safe next step.
   * @param code - stable failure code.
   * @param options - standard `cause` chaining.
   */
  constructor(message: string, code: ImageErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'ImageGenerationError'
    this.code = code
  }
}
