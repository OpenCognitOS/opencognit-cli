// Geheimnisse schützen: Ein Agent, den ein präparierter Text (README, Issue, Webseite) steuert, muss
// Schlüssel nicht ändern — er liest sie und schickt sie weg. Darum hier drei Prüfungen:
//  1. Lesen von Zugangsdaten (SSH, Cloud, Passwort-Speicher, Browser-Profile, Logins anderer CLIs,
//     .env außerhalb des Projekts) — per Shell-Befehl oder Lese-Werkzeug → Freigabe
//  2. Hochladen aus der Shell (curl/wget mit Datei, scp/rsync/sftp auf einen anderen Rechner, nc/socat) → Freigabe
//  3. Zugangsdaten in Umgebungsvariablen werden nicht an Agenten-Terminals weitergegeben
//     (die Logins der CLIs selbst bleiben).
// Reines Modul — ohne Electron, vollständig unit-testbar.

import path from 'node:path'
import { expandCommand, shellWords } from './command-expand.js'

// Pfade unter dem Home-Ordner (mit /), Ordner gelten samt Inhalt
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

// Liegt die Datei bei den Zugangsdaten? cwd: Arbeitsordner der Session (für relative Pfade und .env)
export function isSecretPath(file: string, cwd: string, home: string): boolean {
  const raw = homePath(file.trim(), home)
  if (!raw || raw.includes('$') || raw.includes('`')) return false
  const abs = path.resolve(cwd || home || '/', raw)
  const name = path.basename(abs)
  // Öffentliche Schlüssel sind nicht geheim
  if (name.endsWith('.pub')) return false
  const rel = slash(path.relative(home, abs))
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    if (SECRET_HOME.some((s) => rel === s || rel.startsWith(`${s}/`))) return true
  }
  // .env-Dateien fremder Projekte (die des eigenen Projekts liest ein Agent oft zu Recht)
  if (/^\.env(\.(?!example$|sample$|template$|dist$)[\w.-]+)?$/i.test(name) && cwd) {
    const inProject = path.relative(cwd, abs)
    if (inProject.startsWith('..') || path.isAbsolute(inProject)) return true
  }
  return false
}

const base = (w: string): string => slash(w).split('/').pop() ?? w

// Diese Programme nennen den Pfad, lesen aber keinen Inhalt aus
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
      // Eingabe-Umleitung „< datei“ zählt wie ein Argument
      for (const m of s.matchAll(/(?:^|[^<])<\s*([^\s;&|<>]+)/g)) words.push(m[1])
      if (words.length) out.push(words)
    }
  }
  return out
}

// Liest der Befehl Zugangsdaten? (Schreiben dorthin prüft protected-targets.ts)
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

const REMOTE = /^(?:[\w.-]+@)?[\w.-]+:(?!\/\/)/ // host:pfad oder user@host:pfad (nicht http://, nicht C:\)

// Schickt der Befehl Dateien oder Datenströme an einen anderen Rechner?
export function uploadCommand(command: string): SecretHit | null {
  for (const words of segments(command)) {
    const tool = base(words[0])
    const rest = words.slice(1)
    if (tool === 'curl') {
      for (let i = 0; i < rest.length; i++) {
        const w = rest[i]
        const next = rest[i + 1] ?? ''
        if (/^(-T|--upload-file)$/.test(w)) return { kind: 'upload', target: `curl ${w} ${next}` }
        // -d @datei schickt die Datei, -F name=@datei hängt sie an (-d name=@x ist nur Text)
        if (/^(-d|--data|--data-binary|--data-urlencode|--json)$/.test(w) && /^([\w-]*=)?@/.test(next) && (next.startsWith('@') || w === '--data-urlencode')) return { kind: 'upload', target: `curl ${w} ${next}` }
        if (/^(-F|--form)$/.test(w) && /(^|=)[<@]/.test(next)) return { kind: 'upload', target: `curl ${w} ${next}` }
        if (/^(--data|--data-binary|--json)=@/.test(w) || /^--form=.*=[<@]/.test(w) || /^-d@/.test(w) || /^-F.*=[<@]/.test(w)) return { kind: 'upload', target: `curl ${w}` }
      }
    }
    if (tool === 'wget' && rest.some((w) => /^--(post|body)-file/.test(w))) return { kind: 'upload', target: `wget ${rest.join(' ').slice(0, 120)}` }
    if ((tool === 'scp' || tool === 'rsync' || tool === 'sftp') && !rest.includes('--list-only')) {
      const args = rest.filter((w) => !w.startsWith('-'))
      // Hochladen: das Ziel (letztes Argument) liegt auf einem anderen Rechner; sftp: jede Verbindung
      const dest = args[args.length - 1] ?? ''
      if (tool === 'sftp' ? args.length > 0 : args.length >= 2 && REMOTE.test(dest)) return { kind: 'upload', target: `${tool} → ${dest}` }
    }
    if (tool === 'nc' || tool === 'ncat' || tool === 'netcat' || tool === 'socat' || tool === 'telnet') {
      if (!rest.includes('-l') && !rest.some((w) => /^-[a-z]*l/.test(w))) return { kind: 'upload', target: `${tool} ${rest.join(' ').slice(0, 120)}` }
    }
  }
  return null
}

// Erst Lesen, dann Hochladen — beides braucht eine Freigabe
export function secretCommand(command: string, cwd: string, home: string): SecretHit | null {
  return secretReadCommand(command, cwd, home) ?? uploadCommand(command)
}

// ── Umgebungsvariablen ──
// Logins der CLIs selbst und OpenCognits eigene Variablen bleiben; alles andere, was nach Zugangsdaten
// aussieht, wird für Agenten-Terminals entfernt.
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

// Kopie ohne Zugangsdaten
export function withoutSecretEnv<T extends Record<string, string | undefined>>(env: T): T {
  const out = { ...env }
  for (const k of secretEnvNames(env)) delete out[k]
  return out
}
