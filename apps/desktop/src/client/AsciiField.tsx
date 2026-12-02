/** Animated ASCII background of the desktop welcome window; decorative and hidden from assistive technology. */
import { useEffect, useRef } from 'react'
import { asciiFrame, type AsciiFrame, type AsciiGrid, type AsciiPattern } from './ascii-field.ts'

/** Color set of the background: `ember` marks a failed or expired sign-in. */
export type AsciiPalette = 'sapphire' | 'ember'

interface LayerColors { readonly deep: string; readonly mid: string; readonly bright: string; readonly glow: string }

const COLORS: Readonly<Record<AsciiPalette, LayerColors>> = {
  sapphire: { deep: '#315FEA', mid: '#6F95FF', bright: '#DCE6FF', glow: 'rgba(111, 149, 255, 0.85)' },
  ember: { deep: '#A8521C', mid: '#F08A3C', bright: '#FFE4BE', glow: 'rgba(240, 138, 60, 0.85)' },
}
const FONT = '12px "Geist Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace'
const CELL_HEIGHT = 16
/** About 11 frames per second: enough for slow drifting figures at a fraction of the display rate. */
const FRAME_MS = 90
/** Animation time drawn once when the person asks for reduced motion. */
const STILL_SECONDS = 2

/**
 * Fill the window with an animated ASCII figure and a row of the brand's character codes.
 * Draws one still frame under reduced motion, and leaves only the CSS gradient when the canvas has no 2D context.
 * @param props.pattern - figure to draw.
 * @param props.palette - color set.
 * @param props.word - brand letters shown as codes along the bottom and scattered through the figure.
 * @returns a decorative layer that ignores pointer input.
 */
export function AsciiField({ pattern, palette, word }: { pattern: AsciiPattern; palette: AsciiPalette; word: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    const colors = COLORS[palette]
    const width = canvas.clientWidth || window.innerWidth
    const height = canvas.clientHeight || window.innerHeight
    const ratio = window.devicePixelRatio || 1
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.font = FONT
    context.textBaseline = 'top'
    const cellWidth = context.measureText('M').width || 7.2
    const grid: AsciiGrid = {
      cols: Math.ceil(width / cellWidth) + 1, rows: Math.ceil(height / CELL_HEIGHT) + 1,
      cellWidth, cellHeight: CELL_HEIGHT, width, height,
    }
    const paint = (rows: AsciiFrame['deep'], color: string, alpha: number, blur: number): void => {
      context.globalAlpha = alpha
      context.fillStyle = color
      context.shadowColor = colors.glow
      context.shadowBlur = blur
      rows.forEach((row, y) => { context.fillText(row, 0, y * CELL_HEIGHT) })
    }
    const draw = (seconds: number): void => {
      const frame = asciiFrame(pattern, grid, seconds, word)
      context.clearRect(0, 0, width, height)
      paint(frame.deep, colors.deep, 0.6, 0)
      paint(frame.mid, colors.mid, 0.92, 0)
      paint(frame.bright, colors.bright, 1, 8)
    }

    const reduced = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : undefined
    const started = performance.now()
    let request = 0
    let drawnAt = -Infinity
    const tick = (now: number): void => {
      if (now - drawnAt >= FRAME_MS) {
        drawnAt = now
        draw((now - started) / 1000)
      }
      request = requestAnimationFrame(tick)
    }
    const restart = (): void => {
      cancelAnimationFrame(request)
      drawnAt = -Infinity
      if (reduced?.matches) draw(STILL_SECONDS)
      else request = requestAnimationFrame(tick)
    }
    restart()
    reduced?.addEventListener('change', restart)
    return () => {
      cancelAnimationFrame(request)
      reduced?.removeEventListener('change', restart)
    }
  }, [pattern, palette, word])

  return (
    <div className="ascii-field" data-pattern={pattern} data-palette={palette} aria-hidden="true">
      <canvas ref={canvasRef} className="ascii-canvas" />
      <div className="ascii-codes">
        {word.split('').map((letter, index) => (
          <span key={index}>
            <span className="ascii-code">0x{letter.charCodeAt(0).toString(16).toUpperCase()}</span>
            <span className="ascii-letter">{letter}</span>
          </span>
        ))}
      </div>
    </div>
  )
}
