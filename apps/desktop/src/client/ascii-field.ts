/** Frame generator for the welcome window's animated ASCII background. */

/** Background figure: `ribbon` on the entry page, `vortex` while sign-in runs, `planet` after it fails or expires. */
export type AsciiPattern = 'ribbon' | 'vortex' | 'planet'

/** Character grid covering the window, in CSS pixels. */
export interface AsciiGrid {
  /** Columns drawn, enough to cover `width`. */
  readonly cols: number
  /** Rows drawn, enough to cover `height`. */
  readonly rows: number
  /** Advance width of one monospace character. */
  readonly cellWidth: number
  /** Line height of one row. */
  readonly cellHeight: number
  /** Window width the figure is centered in. */
  readonly width: number
  /** Window height the figure is centered in. */
  readonly height: number
}

/**
 * One frame split into brightness layers drawn in different colors. Each layer holds `rows` strings of `cols`
 * characters, and a cell is non-blank in at most one layer.
 */
export interface AsciiFrame {
  readonly deep: readonly string[]
  readonly mid: readonly string[]
  readonly bright: readonly string[]
}

type Field = (u: number, w: number, noise: number, seconds: number) => number

/** Glyphs from faint to dense; index by brightness. */
const RAMP = " .'`,:;~-+=*xX#%@"
/** CSS pixels per field unit, so figures keep their size whatever the grid. */
const UNIT = 300

const clamp = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (x: number, from: number, to: number): number => {
  const k = clamp((x - from) / (to - from))
  return k * k * (3 - 2 * k)
}
const twinkle = (noise: number, seconds: number): number => 0.25 + 0.6 * (0.5 + 0.5 * Math.sin(seconds * 2.6 + noise * 900))

const RIBBONS = [
  { offset: -0.72, amplitude: 0.16, frequency: 2.2, speed: 0.55 },
  { offset: 0.05, amplitude: 0.22, frequency: 1.6, speed: -0.4 },
  { offset: 0.8, amplitude: 0.14, frequency: 2.8, speed: 0.7 },
] as const

/** Three twisting silk ribbons crossing the window diagonally, brightest where a ribbon faces the viewer. */
const ribbon: Field = (u, w, noise, seconds) => {
  let value = 0
  RIBBONS.forEach((band, k) => {
    const center = band.offset + 0.32 * u + band.amplitude * Math.sin(u * band.frequency + seconds * band.speed + k * 1.7)
    const halfWidth = 0.11 + 0.05 * Math.sin(u * 1.9 - seconds * 0.6 + k * 2.3)
    const across = (w - center) / halfWidth
    if (Math.abs(across) >= 1) return
    const sheen = Math.abs(Math.cos(u * 3.4 - seconds * 0.8 + k * 1.3)) ** 1.5
    const edge = Math.abs(across) > 0.8 ? 0.35 * sheen : 0
    value = Math.max(value, (1 - across * across) ** 0.7 * (0.22 + 0.78 * sheen) + edge)
  })
  return value === 0 && noise < 0.015 ? twinkle(noise, seconds) * 0.6 : value
}

/** A three-armed spiral turning around the logo, with scattered stars. */
const vortex: Field = (u, w, noise, seconds) => {
  const y = w + 0.15
  const radius = Math.sqrt(u * u + y * y) + 0.0001
  const arms = (0.5 + 0.5 * Math.cos(3 * Math.atan2(y, u) - Math.log(radius) * 4.2 - seconds * 0.9)) ** 3
  const value = arms * smooth(radius, 0.2, 0.5) * (1 - smooth(radius, 1.1, 1.6)) * (1.2 - 0.45 * radius)
  return noise < 0.012 ? Math.max(value, twinkle(noise, seconds)) : value
}

/** A banded planet rising from the bottom edge, lit from the upper left, with an atmosphere, a ring, and stars. */
const planet: Field = (u, w, noise, seconds) => {
  const dy = w - 1.78
  const distance = Math.sqrt(u * u + dy * dy)
  if (distance < 1) {
    const depth = Math.sqrt(Math.max(0, 1 - u * u - dy * dy))
    const lit = Math.max(0, -0.35 * u - 0.75 * dy + 0.56 * depth)
    const longitude = Math.atan2(u, depth) + seconds * 0.15
    const bands = 0.55 + 0.45 * Math.sin(Math.asin(dy) * 16 + Math.sin(longitude * 3) * 0.7)
    return lit * (0.3 + 0.7 * bands) + (1 - depth) ** 4 * 0.45 * lit
  }
  let value = Math.exp(-(distance - 1) * 14) * 0.85
  const tilted = (dy + 0.35 * u) / 0.26
  const ring = Math.sqrt(u * u + tilted * tilted)
  if (ring > 1.4 && ring < 1.8) value = Math.max(value, 0.55 * (0.6 + 0.4 * Math.sin(ring * 40)))
  return value < 0.1 && noise < 0.014 ? twinkle(noise, seconds) : value
}

const FIELDS: Readonly<Record<AsciiPattern, Field>> = { ribbon, vortex, planet }

/**
 * Compute one frame of the background figure.
 * @param pattern - figure to draw.
 * @param grid - character grid covering the window.
 * @param seconds - animation time; the same inputs always produce the same frame.
 * @param word - letters that occasionally replace the densest glyphs; empty disables them.
 * @returns the frame's brightness layers.
 */
export function asciiFrame(pattern: AsciiPattern, grid: AsciiGrid, seconds: number, word: string): AsciiFrame {
  const field = FIELDS[pattern]
  const letters = word.toUpperCase()
  const deep: string[] = []
  const mid: string[] = []
  const bright: string[] = []
  for (let y = 0; y < grid.rows; y++) {
    let faint = ''
    let middle = ''
    let strong = ''
    for (let x = 0; x < grid.cols; x++) {
      const noise = ((((x * 73856093) ^ (y * 19349663)) >>> 0) % 1000) / 1000
      const u = ((x + 0.5) * grid.cellWidth - grid.width / 2) / UNIT
      const w = ((y + 0.5) * grid.cellHeight - grid.height / 2) / UNIT
      const value = clamp(field(u, w, noise, seconds) * (0.85 + 0.15 * noise))
      let glyph = ' '
      if (value >= 0.05) {
        glyph = value > 0.86 && noise < 0.1 && letters.length > 0
          ? letters.charAt((x + y + Math.floor(seconds * 2)) % letters.length)
          : RAMP.charAt(Math.min(RAMP.length - 1, Math.floor(value * RAMP.length)))
      }
      faint += value < 0.45 ? glyph : ' '
      middle += value >= 0.45 && value < 0.75 ? glyph : ' '
      strong += value >= 0.75 ? glyph : ' '
    }
    deep.push(faint)
    mid.push(middle)
    bright.push(strong)
  }
  return { deep, mid, bright }
}
