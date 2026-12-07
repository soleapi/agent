// @vitest-environment jsdom
/** The sidebar glyph follows the size the sidebar asks for and stays decorative. */
import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { LibraryIcon } from '../src/client/LibraryIcon.tsx'

it('renders a decorative glyph at the requested size', () => {
  const { container } = render(<LibraryIcon size={18} />)
  const svg = container.querySelector('svg')!
  expect(svg.getAttribute('width')).toBe('18')
  expect(svg.getAttribute('aria-hidden')).toBe('true')
})
