import { Box, Text } from 'ink'
import { LOGO, LOGO_SMALL } from './logo.js'
import { TitledBox } from './parts.js'
import { C } from './theme.js'

export interface StartInfo {
  version: string
  model: string | null
  provider: string | null
  error: string | null
  folder: string
  branch: string | null
  notes: number
  lastNote: string | null
  rules: number
  mode: string
  // three-line header instead of the big box (inside OpenCognit, or after the first start)
  compact: boolean
}

// Compact header: small logo and three lines, nothing boxed
export function CompactHeader({ info, width }: { info: StartInfo; width: number }) {
  const lines = [
    <Text key="a">
      <Text color={C.goldBright} bold>
        OpenCognit
      </Text>
      <Text color={C.faint}>{` ${info.version}`}</Text>
    </Text>,
    info.model ? (
      <Text key="b" wrap="truncate-end">
        <Text color={C.text}>{info.model}</Text>
        <Text color={C.faint}>{` · ${info.provider} · ${info.mode}`}</Text>
      </Text>
    ) : (
      <Text key="b" color={C.warningText}>
        no model yet · pick a provider below
      </Text>
    ),
    <Text key="c" wrap="truncate-middle">
      <Text color={C.faint}>{info.folder}</Text>
      {info.branch ? <Text color={C.gold}>{`  ${info.branch}`}</Text> : null}
      <Text color={C.faint}>{` · ${info.notes === 1 ? '1 note' : `${info.notes} notes`} · ${info.rules} rules`}</Text>
    </Text>,
  ]
  // three text lines next to the middle of the five logo rows
  return (
    <Box flexDirection="column">
      {LOGO_SMALL.map((row, i) => (
        <Box key={i}>
          <Box width={14} flexShrink={0}>
            <Text color={C.gold}>{' ' + row}</Text>
          </Box>
          <Box width={Math.max(10, width - 14)}>{lines[i - 1] ?? null}</Box>
        </Box>
      ))}
    </Box>
  )
}

const LEFT = 34

export function StartBox({ info, width }: { info: StartInfo; width: number }) {
  const narrow = width < 72
  const right = width - LEFT - 5
  const title = (
    <Text>
      <Text color={C.goldBright} bold>
        OpenCognit
      </Text>
      <Text color={C.faint}>{` ${info.version}`}</Text>
    </Text>
  )
  const rule = <Text color={C.faint}>{'─'.repeat(Math.max(10, (narrow ? width - 4 : right) - 1))}</Text>
  const details = (
    <Box flexDirection="column" paddingLeft={narrow ? 0 : 1} paddingTop={narrow ? 0 : 1}>
      {info.error ? (
        <>
          <Text color={C.warningText} bold>
            Set up a model
          </Text>
          <Text color={C.text}>Pick a provider below. Several have a free tier.</Text>
        </>
      ) : (
        <>
          <Text color={C.goldBright} bold>
            Getting started
          </Text>
          {info.notes ? (
            <Text color={C.muted}>
              Type a task, or <Text color={C.gold}>/help</Text> for commands
            </Text>
          ) : (
            <Text color={C.muted}>
              Run <Text color={C.gold}>/init</Text> so the agent learns this project
            </Text>
          )}
        </>
      )}
      {rule}
      <Text color={C.goldBright} bold>
        Memory
      </Text>
      <Text wrap="truncate-end">
        <Text color={C.strong}>{info.notes === 1 ? '1 note' : `${info.notes} notes`}</Text>
        <Text color={C.faint}>{info.lastNote ? `  last: “${info.lastNote}”` : '  nothing saved yet'}</Text>
      </Text>
      {rule}
      <Text color={C.goldBright} bold>
        Guardrails
      </Text>
      <Text>
        <Text color={C.strong}>{`${info.rules} rules`}</Text>
        <Text color={C.faint}>{`  · ${info.mode}`}</Text>
      </Text>
    </Box>
  )
  const where = (
    <Text wrap="truncate-middle">
      <Text color={C.faint}>{info.folder}</Text>
      {info.branch ? <Text color={C.gold}>{`  ${info.branch}`}</Text> : null}
    </Text>
  )
  const model = info.model ? (
    <Text wrap="truncate-end">
      <Text color={C.text}>{info.model}</Text>
      <Text color={C.faint}>{` · ${info.provider}`}</Text>
    </Text>
  ) : (
    <Text color={C.warningText}>no model yet</Text>
  )
  if (narrow) {
    return (
      <TitledBox title={title} titleWidth={11 + info.version.length} color={C.gold} width={width}>
        {model}
        {where}
        {rule}
        {details}
      </TitledBox>
    )
  }
  return (
    <Box flexDirection="column" width={width}>
      <Text color={C.gold}>
        {'┌─ '}
        {title}
        {' ' + '─'.repeat(Math.max(0, LEFT - 14 - info.version.length)) + '┬' + '─'.repeat(Math.max(0, width - LEFT - 3)) + '┐'}
      </Text>
      <Box borderStyle="single" borderTop={false} borderColor={C.gold} width={width}>
        <Box width={LEFT} flexDirection="column" alignItems="center" paddingY={1}>
          <Text color={C.strong} bold>
            {info.notes ? 'Welcome back' : 'Welcome'}
          </Text>
          <Text> </Text>
          {LOGO.map((row, i) => (
            <Text key={i} color={C.gold}>
              {row}
            </Text>
          ))}
          <Text> </Text>
          {model}
          {where}
        </Box>
        <Box borderStyle="single" borderColor={C.gold} borderTop={false} borderBottom={false} borderRight={false} flexGrow={1}>
          {details}
        </Box>
      </Box>
    </Box>
  )
}
