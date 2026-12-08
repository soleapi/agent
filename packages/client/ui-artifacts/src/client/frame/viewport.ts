/**
 * Rewrites viewport-relative CSS lengths so they resolve to a board's set size instead of its frame's size. A
 * whole-page board grows its frame to the page's height, and the browser resolves `vh` against the frame, so a section
 * of `height: 100vh` would grow with it. The frame runtime passes page CSS through {@link rewriteViewportUnits}, which
 * turns each viewport-relative length into a multiple of a custom property the runtime sets to the size of one unit.
 * {@link rewriteViewportUnits} is serialized into the frame with `Function.prototype.toString`, so it closes over
 * nothing outside its own body.
 */

/** Width and height of the viewport a board's page is laid out for, in CSS pixels. */
export interface FrameViewport {
  readonly width: number
  readonly height: number
}

/**
 * Custom properties the frame runtime defines on the root element, each holding one unit of a viewport axis: `vw` the
 * inline axis, `vh` the block axis, `vmin` and `vmax` the smaller and larger of the two.
 */
export type ViewportAxis = 'vw' | 'vh' | 'vmin' | 'vmax'

/**
 * Rewrite every viewport-relative length in CSS text, whether a stylesheet or a style attribute.
 *
 * A length in `vw`, `vh`, `vi`, `vb`, `vmin`, or `vmax`, also with the `s`, `l`, or `d` prefix and in any letter case,
 * becomes `calc(<number> * var(--dsh-<axis>, <pixels>px))`, where `<axis>` is the {@link ViewportAxis} the unit
 * measures (`vi` the inline and `vb` the block axis of horizontal writing) and `<pixels>` is one unit of `size`, which
 * applies while the custom property is undefined. Lengths inside comments, strings, unquoted `url()` arguments,
 * identifiers, and hash tokens stay as written, as do at-rule preludes, such as a media query, where a custom property
 * is invalid, and `@property` blocks, whose initial value must not depend on one. The result contains no
 * viewport-relative length, so rewriting it again returns it unchanged.
 * @param css - stylesheet text or the value of a style attribute.
 * @param size - the viewport size the fallback pixel values are computed from.
 * @returns the rewritten text, or `css` itself when it has no viewport-relative length.
 */
export function rewriteViewportUnits(css: string, size: FrameViewport): string {
  // Every viewport-relative length has a digit right before its unit's `v`, or before the `s`, `l`, or `d` prefix.
  if (!/\d[sld]?v/iu.test(css)) return css
  const pixels: Record<ViewportAxis, number> = {
    vw: size.width / 100,
    vh: size.height / 100,
    vmin: Math.min(size.width, size.height) / 100,
    vmax: Math.max(size.width, size.height) / 100,
  }
  // The axis each unit measures, by the unit without its prefix; `vi` and `vb` as in horizontal writing.
  const axes = new Map<string, ViewportAxis>([['vw', 'vw'], ['vi', 'vw'], ['vh', 'vh'], ['vb', 'vh'], ['vmin', 'vmin'], ['vmax', 'vmax']])
  const NAME_START = /[A-Za-z_\u0080-\uFFFF]/u
  const NAME = /[\w\-\u0080-\uFFFF]/u
  const HEX = /[0-9a-f]/iu
  const NUMBER = /[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?/iuy
  const length = css.length
  const at = (index: number): string => css.charAt(index)
  const startsName = (index: number): boolean => NAME_START.test(at(index)) || at(index) === '\\'
    || (at(index) === '-' && (NAME_START.test(at(index + 1)) || at(index + 1) === '-' || at(index + 1) === '\\'))
  // An escape is a backslash and one character, or up to six hex digits and one optional white space.
  const escapeEnd = (index: number): number => {
    let end = index + 1
    if (!HEX.test(at(end))) return end + 1
    while (end < index + 7 && HEX.test(at(end))) end += 1
    return /[ \t\n\r\f]/u.test(at(end)) ? end + 1 : end
  }
  const nameEnd = (index: number): number => {
    let end = index
    while (end < length) {
      if (at(end) === '\\') end = escapeEnd(end)
      else if (NAME.test(at(end))) end += 1
      else break
    }
    return Math.min(end, length)
  }
  // A string ends at its closing quote, or before an unescaped line break, which ends a malformed one.
  const stringEnd = (index: number): number => {
    let end = index + 1
    while (end < length && at(end) !== at(index) && at(end) !== '\n') end += at(end) === '\\' ? 2 : 1
    return at(end) === at(index) ? end + 1 : Math.min(end, length)
  }
  const commentEnd = (index: number): number => {
    const close = css.indexOf('*/', index + 2)
    return close < 0 ? length : close + 2
  }
  // Without `block`, the end of an at-rule prelude: the index of the `{`, `;`, or `}` after it. With `block`, the index
  // after the `}` that closes the block opening at `index`.
  const skip = (index: number, block: boolean): number => {
    let depth = 0
    let end = index
    while (end < length) {
      const char = at(end)
      if (char === '"' || char === '\'') { end = stringEnd(end); continue }
      if (char === '/' && at(end + 1) === '*') { end = commentEnd(end); continue }
      if (char === '\\') { end = escapeEnd(end); continue }
      if (!block && (char === '{' || char === ';' || char === '}')) return end
      if (char === '{') depth += 1
      if (char === '}') {
        depth -= 1
        if (depth === 0) return end + 1
      }
      end += 1
    }
    return length
  }
  let out = ''
  let index = 0
  while (index < length) {
    const char = at(index)
    let end: number
    if (char === '"' || char === '\'') end = stringEnd(index)
    else if (char === '/' && at(index + 1) === '*') end = commentEnd(index)
    else if (char === '@') {
      const name = css.slice(index + 1, nameEnd(index + 1)).toLowerCase()
      end = skip(index, false)
      if (name === 'property' && at(end) === '{') end = skip(end, true)
    } else if (char === '#') end = nameEnd(index + 1)
    else if (startsName(index)) {
      end = nameEnd(index)
      // An unquoted url() argument is one token up to its `)`; a quoted one is a string read on the next pass.
      if (/^url$/iu.test(css.slice(index, end)) && at(end) === '(') {
        const open = end + 1
        let first = open
        while (/[ \t\n\r\f]/u.test(at(first))) first += 1
        if (at(first) !== '"' && at(first) !== '\'') {
          const close = css.indexOf(')', open)
          end = close < 0 ? length : close + 1
        }
      }
    } else {
      NUMBER.lastIndex = index
      const number = NUMBER.exec(css)?.[0]
      if (number === undefined) end = index + 1
      else {
        const unitStart = index + number.length
        end = startsName(unitStart) ? nameEnd(unitStart) : unitStart
        const axis = axes.get(css.slice(unitStart, end).toLowerCase().replace(/^[sld](?=v)/u, ''))
        if (axis !== undefined) {
          out += `calc(${number} * var(--dsh-${axis}, ${String(pixels[axis])}px))`
          index = end
          continue
        }
      }
    }
    out += css.slice(index, end)
    index = end
  }
  return out
}
