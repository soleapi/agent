// @vitest-environment jsdom
/** Masonry spans follow each child's height, the grid's row length and column gap, and later resizes. */
import { cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useMasonry } from '../src/client/masonry.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const heights = new Map<Element, number>()

function Grid({ items, style }: { items: readonly number[]; style?: Record<string, string> }) {
  const ref = useRef<HTMLUListElement>(null)
  useMasonry(ref, items)
  return (
    <ul ref={ref} style={style}>
      {items.map(height => <li key={height} ref={(node) => { if (node !== null) heights.set(node, height) }} />)}
    </ul>
  )
}

function measured(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { height: heights.get(this) ?? 0 } as DOMRect
  })
}

const spans = (): string[] => [...document.querySelectorAll('li')].map(item => item.style.gridRowEnd)

it('spans each child over the rows its height and the column gap need', () => {
  measured()
  render(<Grid items={[100, 251]} style={{ gridAutoRows: '2px', columnGap: '16px' }} />)
  expect(spans()).toEqual(['span 58', 'span 134'])
})

it('falls back to one-pixel rows without a gap, and to one row for an empty child', () => {
  measured()
  render(<Grid items={[0, 37]} />)
  expect(spans()).toEqual(['span 1', 'span 37'])
})

it('re-places a resized child and re-observes replaced children', () => {
  measured()
  const observed: Element[] = []
  const disconnect = vi.fn()
  let notify: ResizeObserverCallback = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { notify = callback }
    observe(target: Element) { observed.push(target) }
    disconnect() { disconnect() }
  })
  const { rerender, unmount } = render(<Grid items={[10]} style={{ gridAutoRows: '2px', columnGap: '0px' }} />)
  const item = document.querySelector('li')!
  heights.set(item, 40)
  const entry: ResizeObserverEntry = {
    target: item, contentRect: item.getBoundingClientRect(), borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [],
  }
  notify([entry], {} as ResizeObserver)
  expect(spans()).toEqual(['span 20'])
  rerender(<Grid items={[10, 20]} style={{ gridAutoRows: '2px', columnGap: '0px' }} />)
  expect(disconnect).toHaveBeenCalledOnce()
  expect(observed).toHaveLength(3)
  unmount()
  expect(disconnect).toHaveBeenCalledTimes(2)
})

it('places children once where ResizeObserver is unavailable', () => {
  measured()
  vi.stubGlobal('ResizeObserver', undefined)
  render(<Grid items={[8]} />)
  expect(spans()).toEqual(['span 8'])
})

it('leaves a child that is not an HTML element in place', () => {
  measured()
  function Mixed() {
    const ref = useRef<HTMLDivElement>(null)
    useMasonry(ref, 1)
    return <div ref={ref}><svg /><p /></div>
  }
  render(<Mixed />)
  expect(document.querySelector('svg')!.getAttribute('style')).toBeNull()
  expect(document.querySelector('p')!.style.gridRowEnd).toBe('span 1')
})
