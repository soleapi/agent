// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { RunningSpinner } from '../src/client/chat/RunningSpinner.tsx'

afterEach(cleanup)

describe('RunningSpinner', () => {
  it('renders a decorative currentColor ring whose motion lives in CSS', () => {
    const view = render(<RunningSpinner />)
    const icon = view.container.firstElementChild!
    expect(icon.tagName).toBe('SPAN')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    const svg = icon.querySelector('svg')!
    expect(icon.children).toHaveLength(1)
    expect(svg.getAttribute('viewBox')).toBe('0 0 16 16')
    expect([...svg.querySelectorAll('circle, path')].map(shape => shape.getAttribute('stroke'))).toEqual(['currentColor', 'currentColor'])
    expect(view.container.querySelector('animate, img')).toBeNull()
    expect(view.container.querySelector('[style]')).toBeNull()
  })
})
