/** Encoding and pixel size read from image file headers. */
import type { GalleryMediaType } from './types.ts'

/** File extension the gallery stores each encoding under. */
export const EXTENSIONS: Readonly<Record<GalleryMediaType, string>> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
}

function ascii(bytes: Uint8Array, start: number, text: string): boolean {
  for (let index = 0; index < text.length; index++) if (bytes[start + index] !== text.charCodeAt(index)) return false
  return true
}

/**
 * Identify a PNG, JPEG, WebP, or GIF file by its signature.
 * @param bytes - file content.
 * @returns the encoding, or undefined for any other content.
 */
export function mediaTypeOf(bytes: Uint8Array): GalleryMediaType | undefined {
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 'PNG')) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg'
  if (bytes.length >= 12 && ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp'
  if (bytes.length >= 6 && ascii(bytes, 0, 'GIF8')) return 'image/gif'
  return undefined
}

/**
 * Read the pixel size from an image header.
 * @param bytes - file content.
 * @param mediaType - encoding identified by {@link mediaTypeOf}.
 * @returns width and height, or undefined when the header is truncated or unrecognized.
 */
export function dimensionsOf(bytes: Uint8Array, mediaType: GalleryMediaType): { width: number; height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const size = (width: number, height: number) => width > 0 && height > 0 ? { width, height } : undefined
  switch (mediaType) {
    case 'image/png':
      return bytes.length >= 24 ? size(view.getUint32(16), view.getUint32(20)) : undefined
    case 'image/gif':
      return bytes.length >= 10 ? size(view.getUint16(6, true), view.getUint16(8, true)) : undefined
    case 'image/webp':
      return webpDimensions(bytes, view)
    case 'image/jpeg':
      return jpegDimensions(bytes, view)
  }
}

function webpDimensions(bytes: Uint8Array, view: DataView): { width: number; height: number } | undefined {
  if (bytes.length < 30) return undefined
  if (ascii(bytes, 12, 'VP8X')) {
    const width = 1 + (view.getUint16(24, true) | (bytes[26] as number) << 16)
    const height = 1 + (view.getUint16(27, true) | (bytes[29] as number) << 16)
    return { width, height }
  }
  if (ascii(bytes, 12, 'VP8L')) {
    const bits = view.getUint32(21, true)
    return { width: (bits & 0x3FFF) + 1, height: ((bits >> 14) & 0x3FFF) + 1 }
  }
  if (ascii(bytes, 12, 'VP8 ')) return { width: view.getUint16(26, true) & 0x3FFF, height: view.getUint16(28, true) & 0x3FFF }
  return undefined
}

function jpegDimensions(bytes: Uint8Array, view: DataView): { width: number; height: number } | undefined {
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xFF) return undefined
    const marker = bytes[offset + 1] as number
    // Start-of-frame markers, excluding DHT (C4), JPG (C8), and DAC (CC).
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) }
    }
    offset += 2 + view.getUint16(offset + 2)
  }
  return undefined
}
