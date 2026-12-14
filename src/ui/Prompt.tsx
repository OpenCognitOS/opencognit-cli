import { Box, Text, useInput } from 'ink'
import { useState } from 'react'
import { matchCommands } from '../commands.js'
import { TitledBox } from './parts.js'
import { C } from './theme.js'

const MENU = 8

// The input line: cursor movement, history, and the slash menu that opens on "/"
export function Prompt({
  width,
  active,
  dim,
  history,
  placeholder,
  onSubmit,
}: {
  width: number
  active: boolean
  dim: boolean
  history: string[]
  placeholder: string
  onSubmit: (line: string) => void
}) {
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState(0)
  const [pick, setPick] = useState(0)
  const [back, setBack] = useState(-1) // position in history while browsing with ↑
  const [closed, setClosed] = useState(false)

  const matches = closed ? [] : matchCommands(value)
  const menu = matches.length > 0 && !(matches.length === 1 && matches[0].name === value)
  const set = (v: string, c = v.length): void => {
    setValue(v)
    setCursor(Math.max(0, Math.min(v.length, c)))
    setPick(0)
    setClosed(false)
  }

  useInput(
    (ch, key) => {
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
