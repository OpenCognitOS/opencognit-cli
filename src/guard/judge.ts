// Vendored from the OpenCognit app (electron/agent-hook.ts): check a shell command the way the
// shell will run it — lines, chained parts, bash -c / eval / $(…), obfuscated forms.
import { expandCommand, withoutHeredocs } from './command-expand.js'
import { compileGuardrails, evaluateLine, type CompiledRule, type GuardrailRule, type GuardrailVerdict } from './guardrails.js'

// Decoded or transformed content piped straight into a shell: always needs approval
export const OBFUSCATED_RULE: GuardrailRule = {
  id: 'approval-obfuscated',
  name: 'Obfuscated command',
  pattern: '',
  tier: 'approval',
  message: 'Decoded or transformed content is executed directly, so what actually runs cannot be seen.',
}

export function judgeCommand(command: string, rules: CompiledRule[], allowedRuleIds: Iterable<string> = []): GuardrailVerdict {
  const allowed = [...allowedRuleIds]
  const warnings: GuardrailVerdict['warnings'] = []
  let approval: GuardrailVerdict['approval'] = null
  // Heredoc bodies are text (a README, a Python script) unless a shell reads them
  const shell = withoutHeredocs(command)
  const expansion = expandCommand(shell)
  const candidates = [...shell.split(/\r?\n/), ...expansion.commands]
  for (const line of candidates) {
    const verdict = evaluateLine(line, rules, allowed)
    if (verdict.blocked) return { blocked: verdict.blocked, approval: null, warnings }
    approval ??= verdict.approval
    warnings.push(...verdict.warnings)
  }
  if (!approval && expansion.obfuscated && !allowed.includes(OBFUSCATED_RULE.id)) {
    approval = { line: 1, text: command.trim().slice(0, 200), rule: OBFUSCATED_RULE }
  }
  const uniqueWarnings = warnings.filter((w, i) => warnings.findIndex((x) => x.rule.id === w.rule.id) === i)
  return { blocked: null, approval, warnings: uniqueWarnings }
}

export { compileGuardrails }
