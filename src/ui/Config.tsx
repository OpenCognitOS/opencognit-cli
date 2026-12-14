import { Box, Text, useInput } from 'ink'
import { useState } from 'react'
import { MODE_LABEL, MODES, type Mode } from '../agent.js'
import { DEFAULT_GUARDRAILS, localizeGuardrail } from '../guard/guardrails.js'
import { PROTECTED_RULE_LIST } from '../guard/protected-rules.js'
import type { Scope, Settings, SettingsStore } from '../settings.js'
import { TitledBox } from './parts.js'
import { C } from './theme.js'

const RULES = [...DEFAULT_GUARDRAILS.map((r) => localizeGuardrail(r, 'en')), ...PROTECTED_RULE_LIST]
const TIER_COLOR = { block: C.danger, approval: C.warningText, warn: C.muted } as const

type View = 'main' | 'rules' | 'allow' | 'deny'

interface Row {
  key: string
  label: string
  value: string
  origin?: string
  on?: boolean
  act: (dir: 1 | -1) => void
  sub?: boolean
}

// /config: every setting in one place, saved for the project (shared) or just for you
export function Config({
  store,
  width,
  model,
  onModel,
  onMode,
  onContextWindow,
  onClose,
}: {
  store: SettingsStore
  width: number
  model: string
  onModel: () => void
  onMode: (m: Mode) => void
  onContextWindow: (n: number | null) => void
  onClose: () => void
}) {
  const [view, setView] = useState<View>('main')
  const [i, setI] = useState(0)
  const [scope, setScope] = useState<Scope>('project')
  const [text, setText] = useState('')
  const [, bump] = useState(0)
  const s: Settings = store.get()
  const refresh = (): void => bump((n) => n + 1)
  const origin = (k: keyof Settings): string => {
    const o = store.origin(k)
    return o === 'default' ? 'default' : o
  }
  const toggle = (k: 'guardrails' | 'secretScan' | 'memory' | 'projectInstructions' | 'skills') => (): void => {
    store.set(scope, k, !s[k])
    refresh()
  }
  const onOff = (v: boolean): string => (v ? 'on' : 'off')

  const rows: Row[] = [
    { key: 'model', label: 'Model', value: model || 'not set up', act: onModel, sub: true },
    {
      key: 'mode',
      label: 'Default approval mode',
      value: MODE_LABEL[s.defaultMode],
      origin: origin('defaultMode'),
      act: (dir) => {
        const next = MODES[(MODES.indexOf(s.defaultMode) + dir + MODES.length) % MODES.length]
        store.set(scope, 'defaultMode', next)
        onMode(next)
        refresh()
      },
    },
    {
      key: 'contextWindow',
      label: 'Context window',
      value: s.contextWindow ? `${s.contextWindow >= 1_000_000 ? `${s.contextWindow / 1_000_000}M` : `${Math.round(s.contextWindow / 1000)}k`} tokens` : 'from the model',
      origin: origin('contextWindow'),
      act: (dir) => {
        const steps = [undefined, 32_000, 64_000, 128_000, 200_000, 400_000, 1_000_000]
        const next = steps[(steps.indexOf(s.contextWindow) + dir + steps.length) % steps.length]
        store.set(scope, 'contextWindow', next)
        onContextWindow(next ?? null)
        refresh()
      },
    },
    { key: 'guardrails', label: 'Guardrails', value: onOff(s.guardrails), on: s.guardrails, origin: origin('guardrails'), act: toggle('guardrails') },
    { key: 'rules', label: 'Guardrail rules', value: `${RULES.length - s.disabledRules.length} of ${RULES.length} on`, act: () => (setView('rules'), setI(0)), sub: true },
    { key: 'secretScan', label: 'Secret scan before commits', value: onOff(s.secretScan), on: s.secretScan, origin: origin('secretScan'), act: toggle('secretScan') },
    { key: 'memory', label: 'Project memory', value: onOff(s.memory), on: s.memory, origin: origin('memory'), act: toggle('memory') },
    { key: 'skills', label: 'Skills (SKILL.md folders)', value: onOff(s.skills), on: s.skills, origin: origin('skills'), act: toggle('skills') },
    { key: 'instructions', label: 'Read AGENTS.md / CLAUDE.md', value: onOff(s.projectInstructions), on: s.projectInstructions, origin: origin('projectInstructions'), act: toggle('projectInstructions') },
    { key: 'allow', label: 'Commands that never ask', value: String(s.allow.length), act: () => (setView('allow'), setI(0), setText('')), sub: true },
    { key: 'deny', label: 'Commands that are always refused', value: String(s.deny.length), act: () => (setView('deny'), setI(0), setText('')), sub: true },
  ]

  const list = view === 'allow' ? s.allow : view === 'deny' ? s.deny : []
  const count = view === 'main' ? rows.length : view === 'rules' ? RULES.length : list.length

  useInput((ch, key) => {
    if (key.escape) {
      if (view === 'main') return onClose()
      setView('main')
      return setI(0)
    }
    if (key.tab) return setScope((x) => (x === 'project' ? 'user' : 'project'))
    if (key.upArrow) return setI((n) => Math.max(0, n - 1))
    if (key.downArrow) return setI((n) => Math.min(Math.max(0, count - 1), n + 1))
    if (view === 'main') {
      const row = rows[i]
      if (key.return || ch === ' ' || key.rightArrow) row.act(1)
      else if (key.leftArrow) row.act(-1)
      return
    }
    if (view === 'rules') {
      if (key.return || ch === ' ') {
        const id = RULES[i].id
        if (s.disabledRules.includes(id)) store.removeFrom('disabledRules', id)
        else store.addTo(scope, 'disabledRules', id)
        refresh()
      }
      return
    }
    // allow / deny lists: type to add, Delete removes the selected one
    const k = view
    if (key.return && text.trim()) {
      store.addTo(scope, k, text.trim())
      setText('')
      return refresh()
    }
    if ((key.delete || key.backspace) && !text && list[i]) {
      store.removeFrom(k, list[i])
      setI((n) => Math.max(0, n - 1))
      return refresh()
    }
    if (key.backspace || key.delete) return setText((t) => t.slice(0, -1))
    if (ch && !key.ctrl && !key.meta) setText((t) => t + ch)
  })

  const pointer = (on: boolean) => <Text color={on ? C.goldBright : C.faint}>{on ? '› ' : '  '}</Text>
  const scopeBar = (
    <Text>
      <Text color={C.faint}>Save changes for </Text>
      <Text color={scope === 'project' ? C.goldBright : C.faint} bold={scope === 'project'}>
        {scope === 'project' ? '[this project]' : ' this project '}
      </Text>
      <Text color={scope === 'user' ? C.goldBright : C.faint} bold={scope === 'user'}>
        {scope === 'user' ? '[just me]' : ' just me '}
      </Text>
      <Text color={C.faint}>{scope === 'project' ? '  .opencognit/settings.json, shared with the team' : '  your config folder, every project'}</Text>
    </Text>
  )

  if (view === 'rules') {
    return (
      <TitledBox title="Guardrail rules" color={C.gold} width={width}>
        {scopeBar}
        <Text> </Text>
        {RULES.map((r, n) => {
          const on = !s.disabledRules.includes(r.id)
          return (
            <Text key={r.id} wrap="truncate-end">
              {pointer(n === i)}
              <Text color={on ? C.success : C.faint}>{on ? '● ' : '○ '}</Text>
              <Text color={n === i ? C.strong : on ? C.text : C.faint}>{r.name.padEnd(32)}</Text>
              <Text color={TIER_COLOR[r.tier]}>{r.tier === 'approval' ? 'asks' : r.tier === 'block' ? 'blocks' : 'warns'}</Text>
            </Text>
          )
        })}
        <Text> </Text>
        <Text color={C.muted} wrap="wrap">
          {RULES[i]?.message}
        </Text>
        <Box marginTop={1}>
          <Text color={C.faint}>↑↓ choose · Space switch on/off · Tab where to save · Esc back</Text>
        </Box>
      </TitledBox>
    )
  }

  if (view === 'allow' || view === 'deny') {
    return (
      <TitledBox title={view === 'allow' ? 'Commands that never ask' : 'Commands that are always refused'} color={C.gold} width={width}>
        {scopeBar}
        <Text color={C.faint}>{'A command matches itself and longer forms ("npm test" also allows "npm test -- --watch"). * matches anything.'}</Text>
        <Text> </Text>
        {!list.length ? <Text color={C.faint}>  none yet</Text> : null}
        {list.map((p, n) => (
          <Text key={p}>
            {pointer(n === i && !text)}
            <Text color={view === 'allow' ? C.success : C.danger}>{p}</Text>
          </Text>
        ))}
        <Box marginTop={1}>
          <Text>
            <Text color={C.goldBright}>{'add › '}</Text>
            <Text color={C.strong}>{text}</Text>
            <Text color={C.gold}>▌</Text>
          </Text>
        </Box>
        <Box marginTop={1}>
          <Text color={C.faint}>Type and Enter to add · ↑↓ and Delete to remove · Tab where to save · Esc back</Text>
        </Box>
      </TitledBox>
    )
  }

  return (
    <TitledBox title="Settings" color={C.gold} width={width}>
      {scopeBar}
      <Text> </Text>
      {rows.map((r, n) => (
        <Text key={r.key} wrap="truncate-end">
          {pointer(n === i)}
          <Text color={n === i ? C.strong : C.text}>{r.label.padEnd(34)}</Text>
          <Text color={r.on === undefined ? C.goldBright : r.on ? C.success : C.faint}>{r.value}</Text>
          {r.sub ? <Text color={C.faint}>{'  ›'}</Text> : null}
          {r.origin && r.origin !== 'default' ? <Text color={C.faint}>{`   (${r.origin})`}</Text> : null}
        </Text>
      ))}
      <Box marginTop={1}>
        <Text color={C.faint}>↑↓ choose · Enter/Space change · ←→ step through · Tab where to save · Esc close</Text>
      </Box>
    </TitledBox>
  )
}
