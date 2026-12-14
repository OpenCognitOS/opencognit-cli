import { Box, Text, useInput } from 'ink'
import { useState } from 'react'
import { keyFor, loadConfig, PRESETS, saveConfig, saveKey } from '../config.js'
import { listModels, type ModelEntry } from '../providers/models.js'
import { TitledBox } from './parts.js'
import { C } from './theme.js'

type Step = { kind: 'provider' } | { kind: 'key'; provider: string; error?: string } | { kind: 'models'; provider: string; key?: string; models?: ModelEntry[]; error?: string }

const ORDER = Object.keys(PRESETS)
const WINDOW = 10

// First-run setup and /model: pick a provider, paste a key, pick a model from the provider's own list
export function Setup({ width, onDone, onCancel }: { width: number; onDone: (spec: string) => void; onCancel?: () => void }) {
  const [step, setStep] = useState<Step>({ kind: 'provider' })
  const [index, setIndex] = useState(0)
  const [text, setText] = useState('')

  const loadModels = (provider: string, key?: string): void => {
    setStep({ kind: 'models', provider, key })
    setIndex(0)
    setText('')
    listModels(PRESETS[provider], key)
      .then((models) => setStep({ kind: 'models', provider, key, models }))
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        if (PRESETS[provider].keyEnv && /401|403|auth|key/i.test(msg)) setStep({ kind: 'key', provider, error: `The key was not accepted (${msg.slice(0, 80)})` })
        else setStep({ kind: 'models', provider, key, models: [], error: msg.slice(0, 160) })
      })
  }

  const choose = (provider: string): void => {
    const preset = PRESETS[provider]
    setText('')
    if (preset.keyEnv && !keyFor(provider, preset)) setStep({ kind: 'key', provider })
    else loadModels(provider, keyFor(provider, preset))
  }

  const models = step.kind === 'models' ? (step.models ?? []).filter((m) => m.id.toLowerCase().includes(text.toLowerCase())) : []

  useInput((ch, key) => {
    if (key.escape) {
      if (step.kind === 'provider') return onCancel?.()
      setText('')
      setIndex(ORDER.indexOf(step.provider))
      return setStep({ kind: 'provider' })
    }
    if (step.kind === 'provider') {
      if (key.upArrow) setIndex((i) => (i + ORDER.length - 1) % ORDER.length)
      else if (key.downArrow) setIndex((i) => (i + 1) % ORDER.length)
      else if (key.return) choose(ORDER[index])
      // k: enter a new key for this provider, even when one is saved
      else if (ch === 'k' && PRESETS[ORDER[index]].keyEnv) {
        setText('')
        setStep({ kind: 'key', provider: ORDER[index] })
      }
      return
    }
    if (step.kind === 'key') {
      if (key.return && text.trim()) loadModels(step.provider, text.trim())
      else if (key.backspace || key.delete) setText((t) => t.slice(0, -1))
      else if (ch && !key.ctrl && !key.meta) setText((t) => t + ch.trim())
      return
    }
    if (!step.models) return
    if (step.error && !step.models.length) {
      // nothing to list (e.g. Ollama not running): a model name can still be typed
      if (key.return && text.trim()) finish(step.provider, step.key, text.trim())
      else if (key.backspace || key.delete) setText((t) => t.slice(0, -1))
      else if (ch && !key.ctrl && !key.meta) setText((t) => t + ch)
      return
    }
    if (key.upArrow) setIndex((i) => Math.max(0, i - 1))
    else if (key.downArrow) setIndex((i) => Math.min(models.length - 1, i + 1))
    else if (key.return && models[index]) finish(step.provider, step.key, models[index].id)
    else if (key.backspace || key.delete) {
      setText((t) => t.slice(0, -1))
      setIndex(0)
    } else if (ch && !key.ctrl && !key.meta) {
      setText((t) => t + ch)
      setIndex(0)
    }
  })

  const finish = (provider: string, key: string | undefined, model: string): void => {
    const preset = PRESETS[provider]
    if (key && preset.keyEnv && process.env[preset.keyEnv] !== key) saveKey(provider, key)
    // remember the context window the provider reported, for the context bar
    const size = step.kind === 'models' ? step.models?.find((m) => m.id === model)?.context : undefined
    if (size) {
      const config = loadConfig()
      config.contextWindows = { ...config.contextWindows, [`${provider}/${model}`]: size }
      saveConfig(config)
    }
    onDone(`${provider}/${model}`)
  }

  const hint = (s: string) => <Text color={C.faint}>{s}</Text>

  if (step.kind === 'provider') {
    return (
      <TitledBox title="Choose a model provider" color={C.gold} width={width}>
        {ORDER.map((id, i) => {
          const p = PRESETS[id]
          const on = i === index
          return (
            <Text key={id} wrap="truncate-end">
              <Text color={on ? C.goldBright : C.faint}>{on ? '› ' : '  '}</Text>
              <Text color={on ? C.strong : C.text} bold={on}>
                {p.label.padEnd(20)}
              </Text>
              <Text color={p.tag?.includes('free') ? C.success : C.faint}>{p.tag ?? ''}</Text>
              {p.keyEnv && keyFor(id, p) ? <Text color={C.gold}>{`${p.tag ? '  ·  ' : ''}key saved`}</Text> : null}
            </Text>
          )
        })}
        <Box marginTop={1}>{hint('↑↓ choose · Enter select · k new key' + (onCancel ? ' · Esc close' : ''))}</Box>
      </TitledBox>
    )
  }

  const preset = PRESETS[step.provider]
  if (step.kind === 'key') {
    return (
      <TitledBox title={`${preset.label}: API key`} color={C.gold} width={width}>
        {preset.keyUrl ? (
          <Text>
            <Text color={C.muted}>Create a key at </Text>
            <Text color={C.goldBright}>{preset.keyUrl}</Text>
          </Text>
        ) : null}
        {preset.caution ? <Text color={C.warningText}>{preset.caution}</Text> : null}
        <Box marginTop={1}>
          <Text>
            <Text color={C.goldBright}>{'key › '}</Text>
            <Text color={C.strong}>{text ? '•'.repeat(Math.min(text.length, 40)) : ''}</Text>
            <Text color={C.gold}>▌</Text>
          </Text>
        </Box>
        {step.error ? <Text color={C.danger}>{step.error}</Text> : null}
        <Box marginTop={1}>{hint(`Paste the key and press Enter. Saved only on this computer (or set ${preset.keyEnv}). Esc back`)}</Box>
      </TitledBox>
    )
  }

  const start = Math.max(0, Math.min(index - Math.floor(WINDOW / 2), models.length - WINDOW))
  return (
    <TitledBox title={`${preset.label}: model`} color={C.gold} width={width}>
      {!step.models ? (
        <Text color={C.faint}>Asking {preset.label} which models it offers …</Text>
      ) : step.error && !step.models.length ? (
        <>
          <Text color={C.danger}>{`Could not list models: ${step.error}`}</Text>
          {step.provider === 'ollama' ? <Text color={C.muted}>Is Ollama running? Start it with `ollama serve`, or type a model name.</Text> : null}
          {step.provider === 'lmstudio' ? <Text color={C.muted}>Is LM Studio’s server on? Start it under Developer → Start server (port 1234), or type a model name.</Text> : null}
          {step.provider === 'llamacpp' ? <Text color={C.muted}>Is llama-server running? Start it with `llama-server -m model.gguf --jinja` (port 8080), or type a model name.</Text> : null}
          <Text>
            <Text color={C.goldBright}>{'model › '}</Text>
            <Text color={C.strong}>{text}</Text>
            <Text color={C.gold}>▌</Text>
          </Text>
        </>
      ) : (
        <>
          <Text>
            <Text color={C.goldBright}>{'filter › '}</Text>
            <Text color={C.strong}>{text}</Text>
            <Text color={C.gold}>▌</Text>
            <Text color={C.faint}>{`   ${models.length} models`}</Text>
          </Text>
          {models.slice(start, start + WINDOW).map((m, k) => {
            const on = start + k === index
            return (
              <Text key={m.id} wrap="truncate-end">
                <Text color={on ? C.goldBright : C.faint}>{on ? '› ' : '  '}</Text>
                <Text color={on ? C.strong : C.text} bold={on}>
                  {m.id}
                </Text>
                {m.free ? <Text color={C.success}>{'  free'}</Text> : null}
              </Text>
            )
          })}
          {!models.length ? <Text color={C.faint}>No model matches.</Text> : null}
        </>
      )}
      <Box marginTop={1}>{hint('Type to filter · ↑↓ choose · Enter use · Esc back')}</Box>
    </TitledBox>
  )
}
