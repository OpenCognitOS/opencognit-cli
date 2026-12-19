import { Box, Text } from 'ink'
import type { ApprovalRequest } from '../agent.js'
import { Markdown } from './markdown.js'
import { Diff, Key, TitledBox } from './parts.js'
import { C } from './theme.js'

const VERDICT = {
  blocked: { label: 'blocked', color: C.danger },
  approval: { label: 'needs approval', color: C.warningText },
  allowed: { label: 'allowed', color: C.success },
} as const

const hostOf = (url: string): string => {
  try {
    return new URL(url).host
  } catch {
    return 'this site'
  }
}

export function Approval({ req, width }: { req: ApprovalRequest; width: number }) {
  if (req.kind === 'plan')
    return (
      <TitledBox title="Plan ready" color={C.gold} width={width}>
        <Markdown text={req.plan ?? ''} />
        <Box marginTop={1}>
          <Key k="y" label="start, ask before edits" />
          <Key k="a" label="start, edits allowed" />
          <Key k="n" label="keep planning" />
        </Box>
      </TitledBox>
    )
  const pad = Math.min(40, Math.max(...(req.unpacked ?? []).map((u) => u.command.length), 0) + 3)
  return (
    <TitledBox title="Approval needed" color={C.warning} width={width}>
      {req.kind === 'mcp' ? (
        <Box flexDirection="column">
          <Text>
            <Text color={C.muted}>Use </Text>
            <Text color={C.strong} bold>
              {req.target}
            </Text>
            <Text color={C.muted}>{` from MCP server ${req.verb}?`}</Text>
          </Text>
          <Text color={C.faint} wrap="truncate-end">
            {JSON.stringify(req.input).slice(0, 400)}
          </Text>
        </Box>
      ) : req.kind === 'web' ? (
        <Text wrap="wrap">
          <Text color={C.muted}>Read </Text>
          <Text color={C.strong} bold>
            {req.target}
          </Text>
          <Text color={C.muted}>?</Text>
        </Text>
      ) : req.kind === 'edit' ? (
        <Text>
          <Text color={C.muted}>{`${req.verb} `}</Text>
          <Text color={C.strong} bold>
            {req.target}
          </Text>
          <Text color={C.muted}>?</Text>
        </Text>
      ) : (
        <Text color={C.strong} bold wrap="wrap">
          {req.command}
        </Text>
      )}
      {req.preview ? <Diff lines={req.preview} max={16} /> : null}
      {req.unpacked && req.unpacked.length > 1 ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={C.faint}>{`Unpacked into ${req.unpacked.length} commands`}</Text>
          {req.unpacked.map((u, i) => (
            <Text key={i} wrap="truncate-end">
              <Text color={C.text}>{'  ' + (u.command.length > 37 ? u.command.slice(0, 36) + '…' : u.command).padEnd(pad)}</Text>
              <Text color={VERDICT[u.verdict].color}>{VERDICT[u.verdict].label}</Text>
              {u.rule ? <Text color={C.faint}>{`   rule “${u.rule}”`}</Text> : null}
            </Text>
          ))}
        </Box>
      ) : req.rule ? (
        <Box marginTop={1}>
          <Text wrap="wrap">
            <Text color={C.warningText}>{`rule “${req.rule.name}”  `}</Text>
            <Text color={C.muted}>{req.rule.message}</Text>
          </Text>
        </Box>
      ) : null}
      <Box marginTop={1}>
        <Key k="y" label={req.kind === 'edit' ? 'yes' : 'once'} />
        <Key
          k="a"
          label={
            req.kind === 'guard'
              ? 'always in this project'
              : req.kind === 'mcp'
                ? `always allow ${req.target} here`
                : req.kind === 'web'
                ? `allow ${hostOf(req.target)} this session`
                : req.kind === 'edit'
                ? 'allow edits this session'
                : `always allow ${(req.allowPatterns ?? []).map((p) => `“${p}”`).join(', ') || 'this'} here`
          }
        />
        <Key k="n" label="no" />
      </Box>
    </TitledBox>
  )
}
