/** Each artifact's board view is kept per artifact, defaults to the canvas, and survives unreadable storage. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { expect, it, vi } from 'vitest'
import { createBoardViews } from '../src/client/board-views.ts'

it('defaults to the canvas, keeps only the artifacts switched to fill, and notifies subscribers', () => {
  const store = createSnapshotStore<unknown>({})
  const views = createBoardViews(store)
  const listener = vi.fn()
  const unsubscribe = views.subscribe(listener)
  expect(views.read('a')).toBe('canvas')
  views.write('a', 'fill')
  views.write('b', 'fill')
  expect([views.read('a'), views.read('b'), views.read('c')]).toEqual(['fill', 'fill', 'canvas'])
  views.write('a', 'canvas')
  expect(store.getSnapshot()).toEqual({ b: 'fill' })
  expect(listener).toHaveBeenCalledTimes(3)
  unsubscribe()
  views.write('b', 'canvas')
  expect(listener).toHaveBeenCalledTimes(3)
  expect(store.getSnapshot()).toEqual({})
})

it('reads what an earlier build or the user left in storage as the canvas', () => {
  for (const stored of [null, 'fill', ['a'], { a: 'grid' }, { a: 1 }]) {
    const views = createBoardViews(createSnapshotStore<unknown>(stored))
    expect(views.read('a')).toBe('canvas')
    views.write('b', 'fill')
    expect(views.read('b')).toBe('fill')
  }
})
