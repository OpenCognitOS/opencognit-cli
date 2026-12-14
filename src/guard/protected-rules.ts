// English names and messages for the extra protections (protected-targets.ts and secret-guard.ts,
// vendored from the OpenCognit app). Same ids as in the app, so allowing one works the same way.
import type { GuardrailRule } from './guardrails.js'
import type { ProtectedKind } from './protected-targets.js'

export const PROTECTED_RULES_EN: Record<ProtectedKind, GuardrailRule> = {
  'git-hooks': { id: 'approval-git-hooks', name: 'Git hook', pattern: '', tier: 'approval', message: 'A git hook runs code on every later commit or push.' },
  'shell-startup': { id: 'approval-shell-startup', name: 'Shell startup file', pattern: '', tier: 'approval', message: 'Shell startup files run in every new terminal.' },
  autostart: { id: 'approval-autostart', name: 'Autostart or schedule', pattern: '', tier: 'approval', message: 'Autostart entries and schedules run code without you doing anything.' },
  credentials: { id: 'approval-credentials', name: 'Credentials folder', pattern: '', tier: 'approval', message: 'Keys and logins live here (SSH, cloud, git, package registries).' },
  'remote-package': { id: 'approval-remote-package', name: 'Package from a URL', pattern: '', tier: 'approval', message: 'Installing straight from a URL or someone else’s repo runs install scripts right away.' },
  'delete-outside': { id: 'approval-delete-outside', name: 'Delete outside the project', pattern: '', tier: 'approval', message: 'The agent wants to delete a folder outside its working folder, with everything in it.' },
  'secret-read': { id: 'approval-secret-read', name: 'Read credentials', pattern: '', tier: 'approval', message: 'The agent wants to read keys or credentials.' },
  upload: { id: 'approval-upload', name: 'Upload', pattern: '', tier: 'approval', message: 'The agent wants to send files or data to another machine.' },
  'branch-delete': { id: 'approval-branch-delete', name: 'Force-delete a branch', pattern: '', tier: 'approval', message: 'git branch -D deletes a branch even if its commits are not saved anywhere else.' },
}

export const PROTECTED_RULE_LIST: GuardrailRule[] = Object.values(PROTECTED_RULES_EN)
