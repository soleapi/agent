/** JSX and TSX modules compile for React's automatic runtime, and syntax errors name their line and column. */
import { afterEach, expect, it, vi } from 'vitest'
import { compileJsx } from '../src/client/frame/jsx.ts'

afterEach(() => {
  vi.doUnmock('sucrase')
  vi.resetModules()
})

it('compiles JSX and TSX for the automatic runtime and keeps line numbers', () => {
  const jsx = compileJsx('App.jsx', 'import { useState } from \'react\'\n\nexport const App = () => <p className="x">{useState(1)[0]}</p>\n')
  expect(jsx).toEqual({ ok: true, code: expect.stringContaining('from "react/jsx-runtime"') as string })
  expect(jsx.ok && jsx.code.split('\n')[2]).toContain('_jsx(\'p\'')
  const tsx = compileJsx('ui/Card.TSX', 'type Props = { title: string }\nexport const Card = ({ title }: Props) => <h2>{title}</h2>\n')
  expect(tsx.ok && tsx.code).not.toContain('Props')
})

it('reports the first syntax error with its 1-based line and column', () => {
  expect(compileJsx('App.jsx', 'const a = 1\nfunction App() {\n  return <div><span></div>\n}\n')).toEqual({
    ok: false, line: 3, column: 28, message: 'Unterminated JSX contents',
  })
  // Type annotations are syntax errors outside TSX.
  expect(compileJsx('App.jsx', 'const a: number = <b />')).toMatchObject({ ok: false, line: 1 })
})

it('rethrows compiler faults that are not syntax errors', async () => {
  vi.doMock('sucrase', () => ({
    transform: (text: string) => {
      if (text === 'fault') throw new TypeError('fault')
      throw new SyntaxError('no location')
    },
  }))
  const { compileJsx: mocked } = await import('../src/client/frame/jsx.ts')
  expect(() => mocked('a.jsx', 'fault')).toThrow(TypeError)
  expect(() => mocked('a.jsx', 'other')).toThrow('no location')
})
