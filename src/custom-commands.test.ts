import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { matchCommands } from './commands'
import { expandCommand, findCommands } from './custom-commands'

let root: string
const write = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), text)
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-cmd-'))
  process.env.OPENCOGNIT_HOME = path.join(root, '.home')
  write('.opencognit/commands/fix-issue.md', '---\ndescription: Fix a GitHub issue\nargument-hint: <number>\n---\nFix issue #$1 and explain: $ARGUMENTS')
  write('.opencognit/commands/review/pr.md', '# Review the open PR\nLook at the diff.')
  write('.claude/commands/fix-issue.md', 'shadowed by the .opencognit one')
  write('.claude/commands/help.md', 'never replaces a built-in')
})

describe('custom commands', () => {
  it('finds commands in the project folders, namespaced by subfolder', () => {
    const list = findCommands(root)
    expect(list.map((c) => c.name)).toEqual(['/fix-issue', '/review:pr'])
    expect(list[0]).toMatchObject({ args: '<number>', description: 'Fix a GitHub issue' })
    expect(list[1].description).toBe('Review the open PR')
  })

  it('fills in the arguments', () => {
    const [fix, pr] = findCommands(root)
    expect(expandCommand(fix, '42 quickly')).toBe('Fix issue #42 and explain: 42 quickly')
    expect(expandCommand(pr, 'focus on tests')).toBe('# Review the open PR\nLook at the diff.\n\nArguments: focus on tests')
    expect(expandCommand(pr, '')).toBe('# Review the open PR\nLook at the diff.')
  })

  it('shows up in the slash menu after the built-in ones', () => {
    const names = matchCommands('/re', findCommands(root)).map((c) => c.name)
    expect(names.indexOf('/review')).toBeLessThan(names.indexOf('/review:pr'))
  })
})
