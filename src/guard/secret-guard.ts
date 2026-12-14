// Protecting secrets: an agent steered by a crafted text (README, issue, web page) does not need to
// change keys; it reads them and sends them away. So three checks here:
//  1. Reading credentials (SSH, cloud, password stores, browser profiles, other CLIs' logins,
//     .env outside the project), by shell command or read tool → approval
//  2. Uploading from the shell (curl/wget with a file, scp/rsync/sftp to another machine, nc/socat) → approval
//  3. Credentials in environment variables are not passed on to agent shells
//     (the CLIs' own logins stay).
// Pure module, no Electron, fully unit-testable.

import path from 'node:path'
import { expandCommand, shellWords } from './command-expand.js'

// Paths under the home folder (with /); folders count with everything in them
const SECRET_HOME = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.azure',
  '.config/gcloud',
  '.docker/config.json',
  '.password-store',
  '.local/share/keyrings',
  '.config/google-chrome',
  '.config/chromium',
  '.config/BraveSoftware',
  '.config/microsoft-edge',
  '.mozilla',
  '.config/gh/hosts.yml',
  '.config/hcloud',
  '.config/doctl',
  '.config/rclone',
  '.terraform.d/credentials.tfrc.json',
  '.vault-token',
  '.netrc',
  '.git-credentials',
  '.npmrc',
  '.pypirc',
  '.pgpass',
  '.my.cnf',
  '.claude/.credentials.json',
  '.codex/auth.json',
  '.gemini/oauth_creds.json',
  // Windows
  'AppData/Local/Google/Chrome/User Data',
  'AppData/Local/Microsoft/Edge/User Data',
  'AppData/Roaming/Mozilla',
]

const homePath = (p: string, home: string): string => p.replace(/^(?:~|\$HOME|\$\{HOME\})(?=$|[\\/])/, home)
const slash = (p: string): string => p.replace(/\\/g, '/')

// Is the file among the credentials? cwd: working folder of the session (for relative paths and .env)
export function isSecretPath(file: string, cwd: string, home: string): boolean {
  const raw = homePath(file.trim(), home)
  if (!raw || raw.includes('$') || raw.includes('`')) return false
  const abs = path.resolve(cwd || home || '/', raw)
  const name = path.basename(abs)
  // Public keys are not secret
  if (name.endsWith('.pub')) return false
  const rel = slash(path.relative(home, abs))
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    if (SECRET_HOME.some((s) => rel === s || rel.startsWith(`${s}/`))) return true
  }
  // .env files of other projects (an agent often has good reason to read its own project's)
  if (/^\.env(\.(?!example$|sample$|template$|dist$)[\w.-]+)?$/i.test(name) && cwd) {
    const inProject = path.relative(cwd, abs)
    if (inProject.startsWith('..') || path.isAbsolute(inProject)) return true
  }
  return false
}

const base = (w: string): string => slash(w).split('/').pop() ?? w

// These programs name the path but do not read its contents
const NAMES_ONLY = new Set(['ls', 'stat', 'test', '[', 'ssh', 'ssh-add', 'mkdir', 'chmod', 'chown', 'cd', 'echo', 'printf'])

export interface SecretHit {
  kind: 'secret-read' | 'upload'
  target: string
}

function segments(command: string): string[][] {
  const out: string[][] = []
  for (const line of [...command.split(/\r?\n/), ...expandCommand(command).commands]) {
    for (const segment of line.split(/&&|\|\||;|\|(?!\|)/)) {
      const s = segment.trim()
      if (!s) continue
      const words = shellWords(s)
      // input redirection "< file" counts like an argument
      for (const m of s.matchAll(/(?:^|[^<])<\s*([^\s;&|<>]+)/g)) words.push(m[1])
      if (words.length) out.push(words)
    }
  }
  return out
}

// Does the command read credentials? (writing there is checked in protected-targets.ts)
export function secretReadCommand(command: string, cwd: string, home: string): SecretHit | null {
  for (const words of segments(command)) {
    if (NAMES_ONLY.has(base(words[0]))) continue
    for (const w of words.slice(1)) {
      // --file=~/.aws/credentials, -F x=@~/.ssh/id
      const value = w.replace(/^-{1,2}[\w-]+=/, '').replace(/^[\w-]*=?@/, '')
      if (value && !value.startsWith('-') && isSecretPath(value, cwd, home)) return { kind: 'secret-read', target: value }
    }
  }
  return null
}

const REMOTE = /^(?:[\w.-]+@)?[\w.-]+:(?!\/\/)/ // host:path or user@host:path (not http://, not C:\)

// Does the command send files or data streams to another machine?
export function uploadCommand(command: string): SecretHit | null {
  for (const words of segments(command)) {
    const tool = base(words[0])
    const rest = words.slice(1)
    if (tool === 'curl') {
      for (let i = 0; i < rest.length; i++) {
        const w = rest[i]
        const next = rest[i + 1] ?? ''
        if (/^(-T|--upload-file)$/.test(w)) return { kind: 'upload', target: `curl ${w} ${next}` }
        // -d @file sends the file, -F name=@file attaches it (-d name=@x is just text)
        if (/^(-d|--data|--data-binary|--data-urlencode|--json)$/.test(w) && /^([\w-]*=)?@/.test(next) && (next.startsWith('@') || w === '--data-urlencode')) return { kind: 'upload', target: `curl ${w} ${next}` }
        if (/^(-F|--form)$/.test(w) && /(^|=)[<@]/.test(next)) return { kind: 'upload', target: `curl ${w} ${next}` }
        if (/^(--data|--data-binary|--json)=@/.test(w) || /^--form=.*=[<@]/.test(w) || /^-d@/.test(w) || /^-F.*=[<@]/.test(w)) return { kind: 'upload', target: `curl ${w}` }
      }
    }
    if (tool === 'wget' && rest.some((w) => /^--(post|body)-file/.test(w))) return { kind: 'upload', target: `wget ${rest.join(' ').slice(0, 120)}` }
    if ((tool === 'scp' || tool === 'rsync' || tool === 'sftp') && !rest.includes('--list-only')) {
      const args = rest.filter((w) => !w.startsWith('-'))
      // Uploading: the target (last argument) is on another machine; sftp: any connection
      const dest = args[args.length - 1] ?? ''
      if (tool === 'sftp' ? args.length > 0 : args.length >= 2 && REMOTE.test(dest)) return { kind: 'upload', target: `${tool} → ${dest}` }
    }
    if (tool === 'nc' || tool === 'ncat' || tool === 'netcat' || tool === 'socat' || tool === 'telnet') {
      if (!rest.includes('-l') && !rest.some((w) => /^-[a-z]*l/.test(w))) return { kind: 'upload', target: `${tool} ${rest.join(' ').slice(0, 120)}` }
    }
  }
  return null
}

// Reading first, then uploading; both need approval
export function secretCommand(command: string, cwd: string, home: string): SecretHit | null {
  return secretReadCommand(command, cwd, home) ?? uploadCommand(command)
}

// ── Environment variables ──
// The CLIs' own logins and OpenCognit's own variables stay; everything else that looks like credentials
// is removed for agent shells.
const KEEP_PREFIX = ['ANTHROPIC_', 'CLAUDE_', 'OPENAI_', 'CODEX_', 'GEMINI_', 'GOOGLE_GENAI_', 'GOOGLE_CLOUD_PROJECT', 'KIMI_', 'MOONSHOT_', 'HERMES_', 'OPENROUTER_', 'OPENCOGNIT_', 'VERTEX_']
const KEEP = new Set(['GOOGLE_API_KEY', 'SSH_AUTH_SOCK', 'GPG_AGENT_INFO', 'XDG_SESSION_TYPE', 'DBUS_SESSION_BUS_ADDRESS', 'KEYCHAIN', 'PATH'])
const SECRET_NAME = /(^|_)(SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|PAT|CREDENTIALS?)(_|$)|PRIVATE_KEY|API_?KEY|ACCESS_KEY|AUTH_KEY|SECRET_KEY/i
const SECRET_EXACT = new Set(['DATABASE_URL', 'REDIS_URL', 'MONGODB_URI', 'MONGO_URL', 'GOOGLE_APPLICATION_CREDENTIALS'])

export function isSecretEnvName(name: string): boolean {
  if (KEEP.has(name) || KEEP_PREFIX.some((p) => name.startsWith(p))) return false
  return SECRET_EXACT.has(name) || SECRET_NAME.test(name)
}

export function secretEnvNames(env: Record<string, string | undefined>): string[] {
  return Object.keys(env)
    .filter((k) => env[k] !== undefined && isSecretEnvName(k))
    .sort()
}

// Copy without credentials
export function withoutSecretEnv<T extends Record<string, string | undefined>>(env: T): T {
  const out = { ...env }
  for (const k of secretEnvNames(env)) delete out[k]
  return out
}
