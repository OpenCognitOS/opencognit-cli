import { Box, Text, useInput } from 'ink'
import { useRef, useState } from 'react'
import { matchCommands, type CommandInfo } from '../commands.js'
import { matchFiles } from '../mentions.js'
import { TitledBox } from './parts.js'
import { C } from './theme.js'

const MENU = 8

// The input line: cursor movement, history, the slash menu that opens on "/" and the file menu on "@"
export function Prompt({
  width,
  active,
  dim,
  history,
  placeholder,
  onSubmit,
  files,
  commands,
}: {
  width: number
  active: boolean
  dim: boolean
  history: string[]
  placeholder: string
  onSubmit: (line: string) => void
  // project files for the @ menu, read once when it first opens
  files?: () => string[]
  // the user's own slash commands, shown after the built-in ones
  commands?: CommandInfo[]
}) {
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState(0)
  const [pick, setPick] = useState(0)
  const [back, setBack] = useState(-1) // position in history while browsing with ↑
  const [closed, setClosed] = useState(false)

  const fileCache = useRef<string[] | null>(null)
  const fileQuery = !closed && files ? /(?:^|\s)@([^\s"]*)$/.exec(value.slice(0, cursor))?.[1] : undefined
  const fileMatches = fileQuery === undefined ? [] : matchFiles((fileCache.current ??= files!()), fileQuery, 40)
  const fileMenu = fileMatches.length > 0 && !(fileMatches.length === 1 && fileMatches[0] === fileQuery)
  const matches = closed || fileMenu ? [] : matchCommands(value, commands)
  const menu = matches.length > 0 && !(matches.length === 1 && matches[0].name === value)
  // put the chosen file in place of the typed "@que…"
  const completeFile = (file: string): void => {
    const head = value.slice(0, cursor - (fileQuery ?? '').length - 1)
    const token = `@${/\s/.test(file) ? `"${file}"` : file} `
    const tail = value.slice(cursor).replace(/^\S*/, '')
    setValue(head + token + tail)
    setCursor(head.length + token.length)
    setPick(0)
  }
  const set = (v: string, c = v.length): void => {
    setValue(v)
    setCursor(Math.max(0, Math.min(v.length, c)))
    setPick(0)
    setClosed(false)
  }

  useInput(
    (ch, key) => {
      if (fileMenu && (key.upArrow || key.downArrow)) {
        setPick((p) => (p + (key.upArrow ? fileMatches.length - 1 : 1)) % fileMatches.length)
        return
      }
      if (fileMenu && ((key.tab && !key.shift) || key.return)) return completeFile(fileMatches[Math.min(pick, fileMatches.length - 1)])
      if (fileMenu && key.escape) return setClosed(true)
      if (menu && (key.upArrow || key.downArrow)) {
        setPick((p) => (p + (key.upArrow ? matches.length - 1 : 1)) % matches.length)
        return
      }
      if (menu && key.tab && !key.shift) return set(matches[pick].name + (matches[pick].args ? ' ' : ''))
      if (menu && key.escape) return setClosed(true)
      if (key.return) {
        if (menu) {
          const c = matches[pick]
          if (c.args) return set(c.name + ' ')
          set('')
          setBack(-1)
          return onSubmit(c.name)
        }
        // a backslash at the end continues the prompt on a new line
        if (value.endsWith('\\')) return set(value.slice(0, -1) + '\n')
        if (!value.trim()) return
        const line = value.trim()
        set('')
        setBack(-1)
        return onSubmit(line)
      }
      if (key.upArrow || key.downArrow) {
        if (!history.length) return
        const next = key.upArrow ? (back < 0 ? history.length - 1 : Math.max(0, back - 1)) : back < 0 ? -1 : back + 1
        if (next < 0 || next >= history.length) {
          setBack(-1)
          return set('')
        }
        setBack(next)
        return set(history[next])
      }
      if (key.leftArrow) return setCursor((c) => Math.max(0, key.ctrl || key.meta ? value.lastIndexOf(' ', c - 2) + 1 : c - 1))
      if (key.rightArrow) {
        return setCursor((c) => {
          if (!key.ctrl && !key.meta) return Math.min(value.length, c + 1)
          const n = value.indexOf(' ', c + 1)
          return n < 0 ? value.length : n
        })
      }
      if (key.home || (key.ctrl && ch === 'a')) return setCursor(0)
      if (key.end || (key.ctrl && ch === 'e')) return setCursor(value.length)
      if (key.ctrl && ch === 'u') return set(value.slice(cursor), 0)
      if (key.ctrl && ch === 'k') return set(value.slice(0, cursor), cursor)
      if (key.ctrl && ch === 'w') {
        const start = value.slice(0, cursor).replace(/\S+\s*$/, '').length
        return set(value.slice(0, start) + value.slice(cursor), start)
      }
      if (key.backspace || key.delete) {
        if (!cursor) return
        return set(value.slice(0, cursor - 1) + value.slice(cursor), cursor - 1)
      }
      if (key.tab || key.escape || key.ctrl || key.meta) return
      if (ch) {
        const text = ch.replace(/\r\n?/g, '\n')
        set(value.slice(0, cursor) + text + value.slice(cursor), cursor + text.length)
      }
    },
    { isActive: active },
  )

  const before = value.slice(0, cursor)
  const at = value[cursor] ?? ' '
  const after = value.slice(cursor + 1)
  const start = Math.max(0, Math.min(pick - MENU + 1, matches.length - MENU))
  const nameWidth = Math.max(...matches.map((m) => m.name.length + (m.args ? m.args.length + 1 : 0)), 0) + 3

  return (
    <Box flexDirection="column">
      <TitledBox color={dim ? C.faint : C.gold} width={width}>
        <Text wrap="wrap">
          <Text color={C.goldBright}>{'› '}</Text>
          {value || !active ? (
            <>
              <Text color={C.strong}>{before}</Text>
              {active ? (
                <Text backgroundColor={C.gold} color="#080706">
                  {at === '\n' ? ' ' : at}
                </Text>
              ) : null}
              {at === '\n' ? '\n' : null}
              <Text color={C.strong}>{after}</Text>
            </>
          ) : (
            <>
              <Text backgroundColor={C.gold} color="#080706">
                {' '}
              </Text>
              <Text color={C.faint}>{` ${placeholder}`}</Text>
            </>
          )}
        </Text>
      </TitledBox>
      {fileMenu && active ? (
        <Box flexDirection="column" paddingX={2}>
          {fileMatches.slice(Math.max(0, Math.min(pick - MENU + 1, fileMatches.length - MENU)), Math.max(0, Math.min(pick - MENU + 1, fileMatches.length - MENU)) + MENU).map((f) => {
            const on = f === fileMatches[pick]
            const cut = f.lastIndexOf('/') + 1
            return (
              <Text key={f} wrap="truncate-start">
                <Text color={on ? C.goldBright : C.faint}>{on ? '› ' : '  '}</Text>
                <Text color={on ? C.muted : C.faint}>{f.slice(0, cut)}</Text>
                <Text color={on ? C.goldBright : C.text} bold={on}>
                  {f.slice(cut)}
                </Text>
              </Text>
            )
          })}
          <Text color={C.faint}>{`  Tab or Enter attaches · ${fileMatches.length >= 40 ? '40+' : fileMatches.length} files`}</Text>
        </Box>
      ) : null}
      {menu && active ? (
        <Box flexDirection="column" paddingX={2}>
          {matches.slice(start, start + MENU).map((m, k) => {
            const on = start + k === pick
            return (
              <Text key={m.name} wrap="truncate-end">
                <Text color={on ? C.goldBright : C.faint}>{on ? '› ' : '  '}</Text>
                <Text color={on ? C.goldBright : C.gold} bold={on}>
                  {m.name}
                </Text>
                <Text color={C.faint}>{(m.args ? ' ' + m.args : '').padEnd(nameWidth - m.name.length)}</Text>
                <Text color={on ? C.text : C.muted}>{m.description}</Text>
              </Text>
            )
          })}
          {matches.length > MENU ? <Text color={C.faint}>{`  … ${matches.length - MENU} more, keep typing`}</Text> : null}
        </Box>
      ) : null}
    </Box>
  )
}
