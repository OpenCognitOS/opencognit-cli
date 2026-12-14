import { Box, Text, useInput } from 'ink'
import { useState } from 'react'
import { TitledBox } from './parts.js'
import { C } from './theme.js'

export interface PickItem {
  id: string
  label: string
  detail?: string
}

const WINDOW = 10

// A small chooser in a box: ↑↓, Enter, Esc
export function Pick({ title, items, width, empty, onPick, onCancel }: { title: string; items: PickItem[]; width: number; empty: string; onPick: (id: string) => void; onCancel: () => void }) {
  const [i, setI] = useState(0)
  useInput((_ch, key) => {
    if (key.escape) return onCancel()
    if (key.upArrow) setI((n) => Math.max(0, n - 1))
    else if (key.downArrow) setI((n) => Math.min(items.length - 1, n + 1))
    else if (key.return && items[i]) onPick(items[i].id)
  })
  const start = Math.max(0, Math.min(i - Math.floor(WINDOW / 2), items.length - WINDOW))
  return (
    <TitledBox title={title} color={C.gold} width={width}>
      {!items.length ? <Text color={C.faint}>{empty}</Text> : null}
      {items.slice(start, start + WINDOW).map((it, k) => {
        const on = start + k === i
        return (
          <Text key={it.id} wrap="truncate-end">
            <Text color={on ? C.goldBright : C.faint}>{on ? '› ' : '  '}</Text>
            <Text color={on ? C.strong : C.text} bold={on}>
              {it.label}
            </Text>
            {it.detail ? <Text color={C.faint}>{`  ${it.detail}`}</Text> : null}
          </Text>
        )
      })}
      <Box marginTop={1}>
        <Text color={C.faint}>↑↓ choose · Enter open · Esc close</Text>
      </Box>
    </TitledBox>
  )
}
