import { describe, expect, it } from 'vitest'
import { clip, editDiff, globToRegExp } from './tools'

describe('tools', () => {
  it('turns globs into patterns', () => {
    expect(globToRegExp('src/**/*.ts').test('src/a/b/c.ts')).toBe(true)
    expect(globToRegExp('src/**/*.ts').test('src/c.ts')).toBe(true)
    expect(globToRegExp('*.md').test('docs/a.md')).toBe(false)
  })
  it('numbers diff lines from the file', () => {
    const d = editDiff('a\nb\nc\n', 2, 'b', 'B\nB2')
    expect(d).toEqual([
      { n: 1, sign: ' ', text: 'a' },
      { n: 2, sign: '-', text: 'b' },
      { n: 2, sign: '+', text: 'B' },
      { n: 3, sign: '+', text: 'B2' },
    ])
  })
  it('shows shared lines as context', () => {
    const d = editDiff('x\nkeep\nend\n', 2, 'keep', 'keep\nadded')
    expect(d).toEqual([
      { n: 2, sign: ' ', text: 'keep' },
      { n: 3, sign: '+', text: 'added' },
    ])
  })
  it('keeps both ends of long output', () => {
    const out = clip('a'.repeat(50) + 'b'.repeat(50), 20)
    expect(out.startsWith('aaaaaaaaaa')).toBe(true)
    expect(out.endsWith('bbbbbbbbbb')).toBe(true)
  })
})
