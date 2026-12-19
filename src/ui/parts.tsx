import { Box, Text } from 'ink'
import type { ReactNode } from 'react'
import type { DiffLine, Todo } from '../tools.js'
import { C } from './theme.js'

// Square box with an optional title set into the top border: ┌─ Title ───┐
export function TitledBox({ title, titleWidth, color, width, children }: { title?: ReactNode; titleWidth?: number; color: string; width: number; children: ReactNode }) {
  const titleLen = typeof title === 'string' ? title.length : (titleWidth ?? 0)
  return (
    <Box flexDirection="column" width={width}>
      {title ? (
        <Text color={color}>
          {'┌─ '}
          {title}
          {' ' + '─'.repeat(Math.max(0, width - titleLen - 5)) + '┐'}
        </Text>
      ) : null}
      <Box width={width} borderStyle="single" borderColor={color} borderTop={!title} flexDirection="column" paddingX={1}>
        {children}
      </Box>
    </Box>
  )
}

export function Diff({ lines, max = 12 }: { lines: DiffLine[]; max?: number }) {
  const shown = lines.slice(0, max)
  const width = String(Math.max(...shown.map((l) => l.n), 1)).length
  return (
    <Box flexDirection="column" paddingLeft={4}>
      {shown.map((l, i) => (
        <Text key={i} wrap="truncate-end">
          <Text color={C.faint}>{String(l.n).padStart(width)} </Text>
          {l.sign === ' ' ? (
            <Text color={C.muted}>{'  ' + l.text}</Text>
          ) : (
            <Text color={l.sign === '+' ? C.success : C.danger}>{`${l.sign} ${l.text}`}</Text>
          )}
        </Text>
      ))}
      {lines.length > max ? <Text color={C.faint}>{`… ${lines.length - max} more lines`}</Text> : null}
    </Box>
  )
}

export function noteColor(note: string): string {
  if (note.startsWith('✓') || note.startsWith('new')) return C.success
  if (note.startsWith('✕') || note === 'failed' || note === 'stopped') return C.danger
  if (note.startsWith('memory')) return C.gold
  return C.faint
}

// "+18 −2" with the numbers colored
export function Note({ note }: { note: string }) {
  const m = /^\+(\d+)(?: −(\d+))?$/.exec(note)
  if (m) {
    return (
      <Text>
        <Text color={C.success}>+{m[1]}</Text>{m[2] ? <Text color={C.danger}>{` −${m[2]}`}</Text> : null}
      </Text>
    )
  }
  return <Text color={noteColor(note)}>{note}</Text>
}

export function Key({ k, label }: { k: string; label: string }) {
  return (
    <Text>
      <Text backgroundColor="#3a3020" color={C.goldBright} bold>{` ${k} `}</Text>
      <Text color={C.text}>{` ${label}   `}</Text>
    </Text>
  )
}

// The model's todo list: done items faint, the current one in gold
export function TodoList({ todos, width }: { todos: Todo[]; width: number }) {
  const done = todos.filter((t) => t.status === 'completed').length
  return (
    <Box flexDirection="column" width={width} paddingX={1}>
      <Text color={C.faint}>{`Todos · ${done}/${todos.length} done`}</Text>
      {todos.map((t, i) => (
        <Text key={i} wrap="truncate-end">
          {t.status === 'completed' ? (
            <Text color={C.faint}>
              {'  ✓ '}
              <Text strikethrough>{t.content}</Text>
            </Text>
          ) : t.status === 'in_progress' ? (
            <Text color={C.gold} bold>{`  ▸ ${t.content}`}</Text>
          ) : (
            <Text color={C.muted}>{`  ○ ${t.content}`}</Text>
          )}
        </Text>
      ))}
    </Box>
  )
}
