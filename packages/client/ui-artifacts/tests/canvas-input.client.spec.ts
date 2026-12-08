// @vitest-environment jsdom
/** Wheel and gesture math, zoom steps, and the Figma-compatible key bindings of the board canvas. */
import { afterEach, describe, expect, it } from 'vitest'
import {
  activatedBySpace, boardShortcut, canvasShortcut, clampZoom, gestureInput, gestureZoomFactor, inMenuOrDialog, isApple, isEditable,
  isMouseWheel, MAX_ZOOM, MIN_ZOOM, stepZoom, wheelAction, wheelPixels, wheelZoomFactor, zoomDirection, type KeyInput, type WheelInput,
} from '../src/client/canvas-input.ts'

const wheel = (fields: Partial<WheelInput>): WheelInput => ({
  clientX: 0, clientY: 0, deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...fields,
})

/** Relative zoom change of one zoom wheel event. */
const change = (fields: Partial<WheelInput>): number => {
  const action = wheelAction(wheel({ ctrlKey: true, ...fields }), 800)
  if (action.kind !== 'zoom') throw new Error('expected a zoom')
  return Math.abs(action.factor - 1)
}

describe('wheel zoom', () => {
  it('changes the zoom by 10% to 25% for one mouse notch, in and out', () => {
    for (const deltaY of [100, -100]) {
      expect(change({ deltaY })).toBeGreaterThanOrEqual(0.1)
      expect(change({ deltaY })).toBeLessThanOrEqual(0.25)
    }
    // Ctrl and ⌘ zoom alike.
    expect(wheelAction(wheel({ metaKey: true, deltaY: -100 }), 800)).toEqual(wheelAction(wheel({ ctrlKey: true, deltaY: -100 }), 800))
  })

  it('normalizes line and page wheels to pixels, so a notch zooms the same in every mode', () => {
    expect(wheelPixels({ deltaX: 1, deltaY: 3, deltaMode: 1 }, 800)).toEqual({ x: 16, y: 48 })
    expect(wheelPixels({ deltaX: 0, deltaY: 1, deltaMode: 2 }, 800)).toEqual({ x: 0, y: 800 })
    expect(wheelPixels({ deltaX: 2, deltaY: 4, deltaMode: 0 }, 800)).toEqual({ x: 2, y: 4 })
    const pixels = change({ deltaY: 100, deltaMode: 0 })
    expect(change({ deltaY: 3, deltaMode: 1 })).toBeCloseTo(pixels, 10)
    expect(change({ deltaY: 1, deltaMode: 2 })).toBeCloseTo(pixels, 10)
    for (const notch of [{ deltaY: -3, deltaMode: 1 }, { deltaY: -1, deltaMode: 2 }]) {
      expect(change(notch)).toBeGreaterThanOrEqual(0.1)
      expect(change(notch)).toBeLessThanOrEqual(0.25)
    }
  })

  it('changes the zoom by at most 4% for a typical pinch event', () => {
    for (const deltaY of [1, 2, 3, 4, 5, -1, -3, -5, 0.5]) expect(change({ deltaY })).toBeLessThanOrEqual(0.04)
    expect(change({ deltaY: -5 })).toBeGreaterThan(0.02)
    expect(change({ deltaY: 0 })).toBe(0)
  })

  it('never jumps more than 25% for a fast pinch or an extreme value', () => {
    for (const deltaY of [30, -30, 500, -500, 1e6, -1e6, Number.MAX_VALUE, -Number.MAX_VALUE]) {
      expect(change({ deltaY })).toBeLessThanOrEqual(0.25)
    }
    for (const deltaY of [1e6, 1e9]) expect(change({ deltaY, deltaMode: 2 })).toBeLessThanOrEqual(0.25)
    expect(wheelZoomFactor(Infinity)).toBe(wheelZoomFactor(1e9))
    expect(wheelZoomFactor(-Infinity)).toBe(wheelZoomFactor(-1e9))
  })

  it('zooms in when the wheel or the pinch moves up or out', () => {
    expect(wheelZoomFactor(-100)).toBeGreaterThan(1)
    expect(wheelZoomFactor(100)).toBeLessThan(1)
    // A notch in and a notch out return to the same zoom.
    expect(wheelZoomFactor(-100) * wheelZoomFactor(100)).toBeCloseTo(1, 12)
  })
})

it('tells a mouse wheel notch from a trackpad by its mode or a vertical distance of 40 pixels or more', () => {
  expect(isMouseWheel({ deltaY: -100, deltaMode: 0 })).toBe(true)
  expect(isMouseWheel({ deltaY: 40, deltaMode: 0 })).toBe(true)
  expect(isMouseWheel({ deltaY: 3, deltaMode: 1 })).toBe(true)
  expect(isMouseWheel({ deltaY: 1, deltaMode: 2 })).toBe(true)
  expect(isMouseWheel({ deltaY: -39.5, deltaMode: 0 })).toBe(false)
  expect(isMouseWheel({ deltaY: 2, deltaMode: 0 })).toBe(false)
})

it('gives the zoom keys a direction and every other shortcut none', () => {
  expect(zoomDirection({ kind: 'command', command: 'in' })).toBe(1)
  expect(zoomDirection({ kind: 'command', command: 'out' })).toBe(-1)
  expect(zoomDirection({ kind: 'command', command: 'fit' })).toBeUndefined()
  expect(zoomDirection({ kind: 'space' })).toBeUndefined()
})

describe('wheel pan', () => {
  it('pans both axes for a trackpad scroll and vertically for a mouse wheel', () => {
    expect(wheelAction(wheel({ deltaX: 12, deltaY: -7 }), 800)).toEqual({ kind: 'pan', dx: -12, dy: 7 })
    expect(wheelAction(wheel({ deltaY: 100 }), 800)).toEqual({ kind: 'pan', dx: -0, dy: -100 })
    expect(wheelAction(wheel({ deltaY: 3, deltaMode: 1 }), 800)).toEqual({ kind: 'pan', dx: -0, dy: -48 })
  })

  it('pans horizontally with Shift, whether or not the browser already turned the wheel sideways', () => {
    expect(wheelAction(wheel({ deltaY: 100, shiftKey: true }), 800)).toEqual({ kind: 'pan', dx: -100, dy: 0 })
    expect(wheelAction(wheel({ deltaX: 100, shiftKey: true }), 800)).toEqual({ kind: 'pan', dx: -100, dy: -0 })
  })
})

it('reads Safari pinch gestures and limits each step as a wheel zoom event', () => {
  const event = (fields: Record<string, unknown>): Event => Object.assign(new Event('gesturechange'), fields)
  expect(gestureInput(event({ scale: 1.2, clientX: 3, clientY: 4 }))).toEqual({ scale: 1.2, clientX: 3, clientY: 4 })
  for (const fields of [
    {}, { scale: '1', clientX: 0, clientY: 0 }, { scale: Infinity, clientX: 0, clientY: 0 }, { scale: 0, clientX: 0, clientY: 0 },
    { scale: 1 }, { scale: 1, clientX: 0 }, { scale: 1, clientX: '0', clientY: 0 }, { scale: 1, clientX: 0, clientY: null },
  ]) expect(gestureInput(event(fields)), JSON.stringify(fields)).toBeUndefined()
  expect(gestureZoomFactor(1, 1.03)).toBeCloseTo(1.03, 9)
  expect(gestureZoomFactor(1.03, 1)).toBeCloseTo(1 / 1.03, 9)
  expect(gestureZoomFactor(1, 10)).toBeCloseTo(2 ** 0.24, 9)
  expect(gestureZoomFactor(1, 0.01)).toBeCloseTo(2 ** -0.24, 9)
})

it('keeps the zoom between 2% and 800% and steps through round levels', () => {
  expect([MIN_ZOOM, MAX_ZOOM]).toEqual([0.02, 8])
  expect(clampZoom(0.001)).toBe(0.02)
  expect(clampZoom(100)).toBe(8)
  expect(clampZoom(1.3)).toBe(1.3)
  expect(stepZoom(1, 1)).toBe(1.5)
  expect(stepZoom(1, -1)).toBe(0.67)
  expect(stepZoom(0.53, 1)).toBe(0.67)
  expect(stepZoom(0.53, -1)).toBe(0.5)
  // A level within 1% of the zoom counts as the zoom itself.
  expect(stepZoom(0.499, -1)).toBe(0.33)
  expect(stepZoom(8, 1)).toBe(8)
  expect(stepZoom(0.02, -1)).toBe(0.02)
  expect(stepZoom(7, 1)).toBe(8)
})

describe('canvas shortcuts', () => {
  const key = (key: string, code: string, modifiers: Partial<KeyInput> = {}) =>
    canvasShortcut({ key, code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...modifiers })

  it('maps the Figma zoom keys, reading digits by physical key', () => {
    expect(key(')', 'Digit0', { shiftKey: true })).toEqual({ kind: 'command', command: 'zoom100' })
    expect(key('!', 'Digit1', { shiftKey: true })).toEqual({ kind: 'command', command: 'fit' })
    expect(key('@', 'Digit2', { shiftKey: true })).toEqual({ kind: 'command', command: 'selection' })
    expect(key('"', 'Digit2', { shiftKey: true })).toEqual({ kind: 'command', command: 'selection' })
    expect(key('3', 'Digit3', { shiftKey: true })).toBeUndefined()
    for (const [pressed, code, modifiers] of [['=', 'Equal', {}], ['+', 'Equal', { shiftKey: true }], ['+', 'NumpadAdd', {}], ['=', 'Equal', { ctrlKey: true }],
      ['=', 'Equal', { metaKey: true }], ['+', 'Equal', { metaKey: true, shiftKey: true }], ['Add', 'NumpadAdd', { ctrlKey: true }]] as const) {
      expect(key(pressed, code, modifiers)).toEqual({ kind: 'command', command: 'in' })
    }
    for (const [pressed, code, modifiers] of [['-', 'Minus', {}], ['_', 'Minus', { shiftKey: true }], ['-', 'NumpadSubtract', {}], ['-', 'Minus', { ctrlKey: true }],
      ['-', 'Minus', { metaKey: true }]] as const) {
      expect(key(pressed, code, modifiers)).toEqual({ kind: 'command', command: 'out' })
    }
  })

  it('maps tools, Escape, Space, and the shortcut sheet', () => {
    expect(key('v', 'KeyV')).toEqual({ kind: 'tool', tool: 'move' })
    expect(key('V', 'KeyV')).toEqual({ kind: 'tool', tool: 'move' })
    expect(key('h', 'KeyH')).toEqual({ kind: 'tool', tool: 'hand' })
    expect(key('c', 'KeyC')).toEqual({ kind: 'tool', tool: 'comment' })
    // A Russian layout types a Cyrillic letter on the C key; a Dvorak layout types "c" on the I key.
    expect(key('с', 'KeyC')).toEqual({ kind: 'tool', tool: 'comment' })
    expect(key('c', 'KeyI')).toEqual({ kind: 'tool', tool: 'comment' })
    expect(key('j', 'KeyC')).toBeUndefined()
    expect(key('Escape', 'Escape')).toEqual({ kind: 'escape' })
    expect(key(' ', 'Space')).toEqual({ kind: 'space' })
    expect(key('?', 'Slash', { shiftKey: true })).toEqual({ kind: 'shortcuts' })
  })

  it('leaves other presses, and presses with Alt or with Ctrl or ⌘ beyond zooming, to the page and the browser', () => {
    expect(key('a', 'KeyA')).toBeUndefined()
    expect(key('1', 'Digit1')).toBeUndefined()
    expect(key('Enter', 'Enter')).toBeUndefined()
    expect(key('v', 'KeyV', { metaKey: true })).toBeUndefined()
    expect(key('c', 'KeyC', { ctrlKey: true })).toBeUndefined()
    expect(key('V', 'KeyV', { shiftKey: true })).toBeUndefined()
    expect(key('!', 'Digit1', { shiftKey: true, ctrlKey: true })).toBeUndefined()
    expect(key('=', 'Equal', { altKey: true })).toBeUndefined()
    expect(key('v', 'KeyV', { altKey: true })).toBeUndefined()
    expect(key('Escape', 'Escape', { shiftKey: true })).toBeUndefined()
  })
})

describe('board shortcuts', () => {
  const key = (key: string, code: string, modifiers: Partial<KeyInput> = {}) =>
    boardShortcut({ key, code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...modifiers })

  it('selects every board with Ctrl or ⌘ + A, nudges by 1 or 10 pixels with the arrows, and enters a board with Enter', () => {
    expect(key('a', 'KeyA', { ctrlKey: true })).toEqual({ kind: 'select-all' })
    expect(key('a', 'KeyA', { metaKey: true })).toEqual({ kind: 'select-all' })
    // A layout that types another letter on the A key.
    expect(key('ф', 'KeyA', { metaKey: true })).toEqual({ kind: 'select-all' })
    expect(key('ArrowLeft', 'ArrowLeft')).toEqual({ kind: 'nudge', dx: -1, dy: 0 })
    expect(key('ArrowRight', 'ArrowRight')).toEqual({ kind: 'nudge', dx: 1, dy: 0 })
    expect(key('ArrowUp', 'ArrowUp', { shiftKey: true })).toEqual({ kind: 'nudge', dx: 0, dy: -10 })
    expect(key('ArrowDown', 'ArrowDown', { shiftKey: true })).toEqual({ kind: 'nudge', dx: 0, dy: 10 })
    expect(key('Enter', 'Enter')).toEqual({ kind: 'enter' })
  })

  it('leaves other presses, and Alt, Ctrl, or ⌘ with arrows or Enter, to the browser', () => {
    expect(key('a', 'KeyA')).toBeUndefined()
    expect(key('a', 'KeyA', { ctrlKey: true, shiftKey: true })).toBeUndefined()
    expect(key('a', 'KeyA', { ctrlKey: true, altKey: true })).toBeUndefined()
    expect(key('ArrowLeft', 'ArrowLeft', { metaKey: true })).toBeUndefined()
    expect(key('ArrowLeft', 'ArrowLeft', { altKey: true })).toBeUndefined()
    expect(key('Enter', 'Enter', { shiftKey: true })).toBeUndefined()
    expect(key('Escape', 'Escape')).toBeUndefined()
  })
})

describe('key targets', () => {
  afterEach(() => { document.body.replaceChildren() })

  it('treats text fields, selects, and editable content as typing, and other controls not', () => {
    document.body.innerHTML = `
      <input id="text"><input id="search" type="search"><input id="box" type="checkbox"><input id="go" type="submit">
      <textarea id="area"></textarea><select id="pick"></select><div id="rich" contenteditable="true"><b id="inner">x</b></div>
      <div id="plain"></div><button id="button"></button>`
    const byId = (id: string) => document.getElementById(id)
    // jsdom does not compute isContentEditable.
    for (const id of ['rich', 'inner', 'plain', 'button']) Object.defineProperty(byId(id), 'isContentEditable', { value: id === 'rich' || id === 'inner' })
    for (const id of ['text', 'search', 'area', 'pick', 'rich', 'inner']) expect(isEditable(byId(id)), id).toBe(true)
    for (const id of ['box', 'go', 'plain', 'button']) expect(isEditable(byId(id)), id).toBe(false)
    expect(isEditable(null)).toBe(false)
    expect(isEditable(window)).toBe(false)
  })

  it('finds menus and dialogs, and the controls Space activates', () => {
    document.body.innerHTML = `
      <div role="menu"><span id="row"></span></div><div role="dialog"><p id="text"></p></div>
      <button id="button"><span id="icon"></span></button><a id="link" href="#x"></a><div id="tab" role="tab"></div><div id="plain"></div>`
    const byId = (id: string) => document.getElementById(id)
    expect(inMenuOrDialog(byId('row'))).toBe(true)
    expect(inMenuOrDialog(byId('text'))).toBe(true)
    expect(inMenuOrDialog(byId('plain'))).toBe(false)
    expect(inMenuOrDialog(null)).toBe(false)
    for (const id of ['button', 'icon', 'link', 'tab']) expect(activatedBySpace(byId(id)), id).toBe(true)
    expect(activatedBySpace(byId('plain'))).toBe(false)
    expect(activatedBySpace(null)).toBe(false)
  })
})

it('recognizes Apple devices from the desktop platform mark or the browser platform', () => {
  const platform = Object.getOwnPropertyDescriptor(Navigator.prototype, 'platform')!
  try {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    expect(isApple()).toBe(true)
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
    expect(isApple()).toBe(false)
    document.documentElement.dataset.platform = 'darwin'
    expect(isApple()).toBe(true)
  } finally {
    delete document.documentElement.dataset.platform
    Reflect.deleteProperty(navigator, 'platform')
    Object.defineProperty(Navigator.prototype, 'platform', platform)
  }
})
