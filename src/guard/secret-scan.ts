// Geheimnisse im Commit: neu hinzugefügte Zeilen eines Diffs nach Schlüsseln, Tokens und
// privaten Schlüsseln durchsuchen, dazu heikle Dateien (.env, id_rsa, *.pem) erkennen.
// Bewusst strenger als redact.ts (das ist fürs Protokoll großzügig): hier soll ein Fund
// einen Commit stoppen, also nur eindeutige Muster — keine Fehlalarme bei „password: input“.
// Reines Modul.

export interface SecretFinding {
  file: string
  kind: string
  // gekürzter, geschwärzter Ausschnitt
  excerpt: string
}

const PATTERNS: [string, RegExp][] = [
  ['Privater Schlüssel', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Anthropic-Schlüssel', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI-Schlüssel', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/],
  ['GitHub-Token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{40,}/],
  ['GitLab-Token', /\bglpat-[A-Za-z0-9_-]{20,}/],
  ['Slack-Token', /\bxox[abprs]-[A-Za-z0-9-]{20,}/],
  ['AWS-Zugangsschlüssel', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Google-API-Schlüssel', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Stripe-Schlüssel', /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/],
  ['Kennwort in Verbindungs-URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s:/@]{6,}@[^\s/]+/i],
]

// Zuweisung eines festen, „zufällig aussehenden“ Werts an einen Geheimnis-Namen
const ASSIGNMENT = /\b[A-Za-z0-9_]*(?:secret|token|api[_-]?key|access[_-]?key|private[_-]?key|passw(?:or)?d|client[_-]?secret)[A-Za-z0-9_]*["']?\s*[:=]\s*["']([^"'\s]{16,})["']/i

function looksRandom(value: string): boolean {
  if (/^(?:x{4,}|\*{4,}|changeme|your[_-]|example|placeholder|dummy|test|<|\$\{|process\.env|os\.environ)/i.test(value)) return false
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(value)).length
  return classes >= 3 && new Set(value).size >= 10
}

// Heikle Dateien, die nie ins Repo gehören (Vorlagen wie .env.example sind erlaubt)
export function sensitiveFile(file: string): string | null {
  const name = file.split('/').pop()!.toLowerCase()
  if (/^\.env(\..+)?$/.test(name) && !/\.(example|sample|template|dist|defaults?)$/.test(name)) return 'Umgebungsdatei (.env)'
  if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(name)) return 'SSH-Schlüssel'
  if (/\.(pem|p12|pfx|keystore|jks)$/.test(name) || name === 'credentials.json' || name === '.npmrc' || name === '.pypirc') return 'Schlüssel-/Zugangsdatei'
  return null
}

function excerpt(line: string, at: number): string {
  const s = line.slice(Math.max(0, at - 12), at + 24).trim()
  return s.replace(/[A-Za-z0-9_\-+/=]{12,}/g, (m) => `${m.slice(0, 4)}…`)
}

// Unified-Diff (git diff) durchsuchen — nur hinzugefügte Zeilen zählen
export function scanDiff(diff: string): SecretFinding[] {
  const findings: SecretFinding[] = []
  const seen = new Set<string>()
  let file = ''
  const add = (f: SecretFinding): void => {
    const key = `${f.file}|${f.kind}`
    if (seen.has(key)) return
    seen.add(key)
    findings.push(f)
  }
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line.slice(4).replace(/^b\//, '').trim()
      const kind = file !== '/dev/null' ? sensitiveFile(file) : null
      if (kind) add({ file, kind, excerpt: file })
      continue
    }
    if (!line.startsWith('+') || line.startsWith('+++')) continue
    const text = line.slice(1)
    for (const [kind, re] of PATTERNS) {
      const m = re.exec(text)
      if (m) add({ file, kind, excerpt: excerpt(text, m.index) })
    }
    const a = ASSIGNMENT.exec(text)
    if (a && looksRandom(a[1])) add({ file, kind: 'Fest eingetragenes Geheimnis', excerpt: excerpt(text, a.index) })
  }
  return findings
}

// Startet dieser Befehl einen Commit? (nach dem Auspacken, siehe command-expand)
export function isCommit(command: string): boolean {
  return /^git commit(?:\s|$)/.test(command)
}
// Was nimmt der Commit zusätzlich zum bereits Gestagten mit?
// tracked: geänderte, bekannte Dateien (git commit -a, git add -u/-A/.)
// untracked: neue Dateien — alle (git add -A/./*) oder nur die genannten Pfade (git add a b)
export interface StageScope {
  tracked: boolean
  untracked: 'all' | string[]
}
export function stageScope(commands: string[]): StageScope {
  let tracked = false
  let untracked: 'all' | string[] = []
  for (const c of commands) {
    if (/^git commit\b.*\s-(?:[a-z]*a[a-z]*|-all)\b/.test(c)) tracked = true
    const add = /^git add\b(.*)$/.exec(c)
    if (!add) continue
    const words = add[1].trim().split(/\s+/).filter(Boolean)
    const opts = words.filter((w) => w.startsWith('-'))
    const paths = words.filter((w) => !w.startsWith('-'))
    if (opts.some((o) => /^-(?:[a-zA-Z]*[Au][a-zA-Z]*|-all|-update)$/.test(o)) || paths.some((p) => p === '.' || p === '*' || p === ':/')) {
      tracked = true
      if (!opts.some((o) => /^-(?:[a-zA-Z]*u[a-zA-Z]*|-update)$/.test(o))) untracked = 'all'
    }
    if (untracked !== 'all') untracked = [...untracked, ...paths.filter((p) => p !== '.' && p !== '*')]
    if (paths.length) tracked = true
  }
  return { tracked, untracked }
}

// Kompatibel: nimmt der Commit noch ungestagte Änderungen mit?
export function stagesAll(commands: string[]): boolean {
  const s = stageScope(commands)
  return s.tracked || s.untracked === 'all' || s.untracked.length > 0
}

// Gehört eine neue Datei zu den genannten Pfaden (Datei oder Ordner)?
export function inPaths(file: string, paths: string[]): boolean {
  return paths.some((p) => {
    const clean = p.replace(/^\.\//, '').replace(/\/$/, '')
    return file === clean || file.startsWith(`${clean}/`)
  })
}

// git -C <pfad> commit …: in welchem Ordner läuft der Commit wirklich? (null = Arbeitsordner)
export function commitDir(command: string): string | null {
  const m = /\bgit\s+(?:-c\s+\S+\s+)*-C\s+("[^"]+"|'[^']+'|\S+)(?:\s+-[cC]\s+\S+)*\s+commit\b/.exec(command)
  return m ? m[1].replace(/^["']|["']$/g, '') : null
}

// Bezeichnungen der Fundarten auf Englisch (die deutschen sind die Schlüssel)
const KIND_EN: Record<string, string> = {
  'Privater Schlüssel': 'Private key',
  'Anthropic-Schlüssel': 'Anthropic key',
  'OpenAI-Schlüssel': 'OpenAI key',
  'GitHub-Token': 'GitHub token',
  'GitLab-Token': 'GitLab token',
  'Slack-Token': 'Slack token',
  'AWS-Zugangsschlüssel': 'AWS access key',
  'Google-API-Schlüssel': 'Google API key',
  'Stripe-Schlüssel': 'Stripe key',
  'Kennwort in Verbindungs-URL': 'Password in connection URL',
  'Fest eingetragenes Geheimnis': 'Hard-coded secret',
  'Umgebungsdatei (.env)': 'Environment file (.env)',
  'SSH-Schlüssel': 'SSH key',
  'Schlüssel-/Zugangsdatei': 'Key/credentials file',
}
export function secretKindLabel(kind: string, locale: 'de' | 'en'): string {
  return locale === 'en' ? (KIND_EN[kind] ?? kind) : kind
}
export const SECRET_KINDS = Object.keys(KIND_EN)
