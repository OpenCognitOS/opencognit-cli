import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { expandMentions, findMentions, matchFiles } from './mentions'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-mention-'))
  fs.mkdirSync(path.join(dir, 'src'))
  fs.writeFileSync(path.join(dir, 'src', 'form.tsx'), 'export const Form = 1\n')
  fs.writeFileSync(path.join(dir, 'shot one.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([1, 0, 2]))
})

describe('mentions', () => {
  it('finds @paths, quoted paths and dropped image paths', () => {
    expect(findMentions('fix @src/form.tsx, and @"shot one.png" please')).toEqual(['src/form.tsx', 'shot one.png'])
    expect(findMentions("look at '/tmp/a b.png' and /tmp/c.jpg")).toEqual(['/tmp/a b.png', '/tmp/c.jpg'])
    expect(findMentions('mail me@example.com')).toEqual([])
  })

  it('attaches files, folders and images, leaves other @words alone', () => {
    const r = expandMentions('see @src/form.tsx and @src/ and @"shot one.png", thanks @team', dir)
    expect(r.attached).toEqual(['src/form.tsx', 'src/', 'shot one.png'])
    expect(r.text).toContain('<file path="src/form.tsx">\nexport const Form = 1')
    expect(r.text).toContain('<folder path="src">\nform.tsx')
    expect(r.images).toEqual([{ mediaType: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') }])
    expect(r.text.startsWith('see @src/form.tsx')).toBe(true)
  })

  it('skips binary files and keeps a plain prompt as it is', () => {
    const r = expandMentions('what is @blob.bin', dir)
    expect(r.skipped).toEqual(['blob.bin (binary)'])
    expect(expandMentions('just text', dir)).toEqual({ text: 'just text', images: [], attached: [], skipped: [] })
  })

  it('ranks file names that start with the query first', () => {
    const all = ['docs/reform.md', 'src/form.tsx', 'src/forms/index.ts', 'formula.txt']
    expect(matchFiles(all, 'form')).toEqual(['formula.txt', 'src/form.tsx', 'docs/reform.md', 'src/forms/index.ts'])
    expect(matchFiles(all, '')).toHaveLength(4)
  })
})
