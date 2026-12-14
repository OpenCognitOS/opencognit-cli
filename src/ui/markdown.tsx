import { Box, Text } from 'ink'
import type { ReactNode } from 'react'
import { C } from './theme.js'

// Inline Markdown: **bold**, `code`, *italic* → Ink text
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`|(?<![\w*])\*[^*\s][^*]*\*(?![\w*]))/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const t = m[0]
    if (t.startsWith('**'))
      out.push(
        <Text key={`${key}-${i++}`} bold color={C.strong}>
          {t.slice(2, -2)}
        </Text>,
      )
    else if (t.startsWith('`'))
      out.push(
        <Text key={`${key}-${i++}`} color={C.goldBright}>
          {t.slice(1, -1)}
        </Text>,
      )
    else
      out.push(
        <Text key={`${key}-${i++}`} italic>
          {t.slice(1, -1)}
        </Text>,
      )
    last = m.index + t.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

// Block Markdown the agent writes: headings, lists, quotes, fenced code
export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, '').split('\n')
  const blocks: ReactNode[] = []
  let code: string[] | null = null
  let lang = ''
  lines.forEach((line, n) => {
    const fence = /^\s*```(\S*)/.exec(line)
    if (fence) {
      if (code) {
        const body = code
        blocks.push(
          <Box key={n} flexDirection="column" marginY={0} paddingLeft={1}>
            {lang ? <Text color={C.faint}>{lang}</Text> : null}
            {body.map((c, k) => (
              <Text key={k}>
                <Text color={C.gold}>{'│ '}</Text>
                <Text color={C.muted}>{c}</Text>
              </Text>
            ))}
          </Box>,
        )
        code = null
      } else {
        code = []
        lang = fence[1]
      }
      return
    }
    if (code) return void code.push(line)
    const h = /^(#{1,4})\s+(.*)$/.exec(line)
    if (h) {
      blocks.push(
        <Text key={n} bold color={C.goldBright}>
          {inline(h[2], String(n))}
        </Text>,
      )
      return
    }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (li) {
      const bullet = /\d/.test(li[2]) ? li[2] : '•'
      blocks.push(
        <Text key={n} wrap="wrap">
          {li[1]}
          <Text color={C.gold}>{bullet} </Text>
          {inline(li[3], String(n))}
        </Text>,
      )
      return
    }
    const q = /^>\s?(.*)$/.exec(line)
    if (q) {
      blocks.push(
        <Text key={n} color={C.muted}>
          <Text color={C.faint}>{'▏ '}</Text>
          {inline(q[1], String(n))}
        </Text>,
      )
      return
    }
    blocks.push(
      <Text key={n} color={C.text} wrap="wrap">
        {line ? inline(line, String(n)) : ' '}
      </Text>,
    )
  })
  if (code) blocks.push(...(code as string[]).map((c, k) => <Text key={`open-${k}`} color={C.muted}>{`│ ${c}`}</Text>))
  return <Box flexDirection="column">{blocks}</Box>
}
