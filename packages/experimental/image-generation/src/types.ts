/** JSON-safe gallery records, image models, and Remote failure details of the image generation plugin. */
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** No gallery image has the requested id. */
    'image-generation/not-found': { readonly id: string }
    /** The image model list could not be read from SoleAPI. */
    'image-generation/catalog-unavailable': { readonly reason: string }
  }
}

/** Official image API a model is called through: OpenAI Images or Gemini `generateContent`. */
export type ImageFamily = 'openai' | 'gemini'

/** Encodings the gallery stores and serves. */
export type GalleryMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

/** One image-generation model SoleAPI offers. */
export interface ImageModel {
  /** Model id sent to the gateway. */
  readonly id: string
  /** Display name from the SoleAPI catalog. */
  readonly name: string
  /** Official API the model is called through. */
  readonly family: ImageFamily
  /** Whether the model accepts reference images. */
  readonly edits: boolean
}

/** Metadata of one generated image kept in the local gallery. */
export interface GalleryImage {
  /** Gallery id, also the stem of the stored file. */
  readonly id: string
  /** Unix epoch milliseconds when the image was saved. */
  readonly createdAt: number
  /** Prompt the image was generated from. */
  readonly prompt: string
  /** Model id that generated the image. */
  readonly model: string
  /** Official API the model was called through. */
  readonly family: ImageFamily
  /** Stored encoding. */
  readonly mediaType: GalleryMediaType
  /** Stored byte length. */
  readonly bytes: number
  /** Pixel width, when the encoding header could be read. */
  readonly width?: number
  /** Pixel height, when the encoding header could be read. */
  readonly height?: number
  /** Requested aspect ratio, when one was requested. */
  readonly aspectRatio?: string
  /** Requested resolution, when one was requested. */
  readonly resolution?: string
  /** Session whose tool call generated the image. */
  readonly sessionId?: string
  /** Number of reference images the request carried. */
  readonly references?: number
}
