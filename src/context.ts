// Context window of a model, in tokens. Order: the user's setting, what the provider reported when the
// model was picked (saved in the config), then a small table of well-known models. null = unknown.
const KNOWN: [RegExp, number][] = [
  [/^claude-haiku-4-5/, 200_000],
  [/^claude-(opus|sonnet|haiku|fable|mythos)-/, 1_000_000],
  [/^deepseek-(chat|reasoner)/, 128_000],
  [/gemini-(2\.5|3)/, 1_048_576],
  [/^(qwen3-coder|qwen\/qwen3-coder)/, 262_144],
]

export function knownContextWindow(model: string): number | null {
  const m = model.toLowerCase()
  for (const [re, n] of KNOWN) if (re.test(m)) return n
  return null
}

// "███░░░░░ 42%": filled and empty part separately, so they can be colored apart
export function contextBar(used: number, size: number, cells = 8): { filled: string; empty: string; percent: number } {
  const ratio = Math.max(0, Math.min(1, used / size))
  const n = used > 0 ? Math.max(1, Math.round(ratio * cells)) : 0
  return { filled: '█'.repeat(n), empty: '░'.repeat(cells - n), percent: Math.round(ratio * 100) }
}
