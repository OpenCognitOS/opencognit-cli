import path from 'node:path'
import { expandCommand, shellWords } from './command-expand.js'
import type { GuardrailRule } from './guardrails.js'

// Protected targets: places an agent almost never needs, but that can later run code unnoticed
// or give away credentials: git hooks, shell startup files, autostart,
// credentials in the home folder, and package installs straight from URLs or someone else's repo.
// Writing there (by shell or file tool) needs approval. Also deleting that has to know the
// working folder (recursive, outside the project) or tells upper and lower case apart
// (git branch -D; the rules themselves ignore case). Pure module.

export type ProtectedKind =
  | 'git-hooks'
  | 'shell-startup'
  | 'autostart'
  | 'credentials'
  | 'remote-package'
  | 'delete-outside'
  | 'branch-delete'
  // Protecting secrets (secret-guard.ts, its own switch): reading credentials, uploading from the shell
  | 'secret-read'
  | 'upload'

export const PROTECTED_RULES: Record<ProtectedKind, GuardrailRule> = {
  'git-hooks': { id: 'approval-git-hooks', name: 'Git-Hook', pattern: '', tier: 'approval', message: 'Ein Git-Hook führt bei jedem späteren Commit oder Push Code aus.' },
  'shell-startup': { id: 'approval-shell-startup', name: 'Shell-Startdatei', pattern: '', tier: 'approval', message: 'Shell-Startdateien laufen bei jedem neuen Terminal mit.' },
  autostart: { id: 'approval-autostart', name: 'Autostart / Zeitplan', pattern: '', tier: 'approval', message: 'Autostart und Zeitpläne führen Code ohne dein Zutun aus.' },
  credentials: { id: 'approval-credentials', name: 'Zugangsdaten', pattern: '', tier: 'approval', message: 'Hier liegen Schlüssel und Zugangsdaten (SSH, Cloud, Git, Paket-Registries).' },
  'remote-package': { id: 'approval-remote-package', name: 'Paket aus fremder Quelle', pattern: '', tier: 'approval', message: 'Installation direkt aus einer URL oder einem fremden Repo — Installationsskripte laufen sofort.' },
  'delete-outside': { id: 'approval-delete-outside', name: 'Löschen außerhalb des Projekts', pattern: '', tier: 'approval', message: 'Der Agent will einen Ordner außerhalb seines Arbeitsordners samt Inhalt löschen.' },
  'secret-read': { id: 'approval-secret-read', name: 'Zugangsdaten lesen', pattern: '', tier: 'approval', message: 'Der Agent will Schlüssel oder Zugangsdaten auslesen.' },
  upload: { id: 'approval-upload', name: 'Hochladen', pattern: '', tier: 'approval', message: 'Der Agent will Dateien oder Daten an einen anderen Rechner schicken.' },
  'branch-delete': { id: 'approval-branch-delete', name: 'Branch erzwungen löschen', pattern: '', tier: 'approval', message: 'git branch -D löscht einen Branch auch dann, wenn seine Commits nirgends sonst gesichert sind.' },
}

const SHELL_STARTUP = new Set(['.bashrc', '.bash_profile', '.bash_login', '.profile', '.zshrc', '.zprofile', '.zshenv', '.zlogin', '.kshrc', '.cshrc', '.tcshrc'])
const CREDENTIAL_FILES = new Set(['.gitconfig', '.git-credentials', '.netrc', '.npmrc', '.pypirc', '.pgpass'])
const CREDENTIAL_DIRS = ['.ssh', '.aws', '.gnupg', '.kube', '.azure', path.join('.config', 'gcloud'), path.join('.docker')]

// Classify a path (absolute or relative to cwd; ~ = home)
export function classifyPath(file: string, cwd: string, home: string): ProtectedKind | null {
  const abs = path.resolve(cwd || '/', file.replace(/^~(?=$|[\\/])/, home))
  const norm = abs.split(path.sep).join('/')
  const name = path.basename(abs)
  if (/\/\.git\/hooks(\/|$)/.test(norm)) return 'git-hooks'
  if (SHELL_STARTUP.has(name) || /\/\.config\/fish\/(config\.fish|conf\.d\/)/.test(norm) || /\/(WindowsPowerShell|PowerShell)\/.*profile\.ps1$/i.test(norm)) return 'shell-startup'
  if (/\/\.config\/autostart\//.test(norm) || /\/\.config\/systemd\/user\//.test(norm) || /^\/etc\/(cron|systemd\/system)/.test(norm) || /\/Start Menu\/Programs\/Startup\//i.test(norm)) return 'autostart'
  const rel = path.relative(home, abs)
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    if (CREDENTIAL_FILES.has(rel)) return 'credentials'
    if (CREDENTIAL_DIRS.some((d) => rel === d || rel.startsWith(d + path.sep))) return 'credentials'
  }
  return null
}

const base = (w: string): string => w.split(/[\\/]/).pop() ?? w

// Targets a shell command writes to (redirection, tee, cp/mv/install/ln, sed -i, touch)
function writeTargets(segment: string, words: string[]): string[] {
  const out: string[] = []
  for (const m of segment.matchAll(/(?:^|[^<0-9&])>{1,2}\s*([^\s;&|<>]+)/g)) out.push(m[1])
  const tool = base(words[0] ?? '')
  const args = words.slice(1).filter((w) => !w.startsWith('-'))
  if (tool === 'tee') out.push(...args)
  if ((tool === 'cp' || tool === 'mv' || tool === 'install' || tool === 'ln') && args.length >= 2) out.push(args[args.length - 1])
  if (tool === 'touch' || tool === 'chmod') out.push(...args.slice(tool === 'chmod' ? 1 : 0))
  if (tool === 'sed' && words.some((w) => /^-i/.test(w) || w === '--in-place')) out.push(...args.slice(1))
  return out
}

// Commands that change autostart/schedules or hook paths themselves
function directKind(words: string[]): ProtectedKind | null {
  const tool = base(words[0] ?? '')
  const rest = words.slice(1)
  if (tool === 'crontab' && !rest.includes('-l')) return 'autostart'
  if (tool === 'systemctl' && rest.some((w) => w === 'enable' || w === 'link' || w === 'edit')) return 'autostart'
  if (tool === 'schtasks' && rest.some((w) => /^\/create$/i.test(w))) return 'autostart'
  if (tool === 'launchctl' && rest.some((w) => w === 'load' || w === 'bootstrap')) return 'autostart'
  if (tool === 'reg' && /add/i.test(rest[0] ?? '') && rest.some((w) => /\\Run(Once)?$/i.test(w))) return 'autostart'
  if (tool === 'git' && rest.includes('config') && rest.some((w) => /^core\.hooksPath$/i.test(w))) return 'git-hooks'
  if (tool === 'git' && rest[0] === 'branch' && (rest.includes('-D') || ((rest.includes('-d') || rest.includes('--delete')) && (rest.includes('-f') || rest.includes('--force'))))) return 'branch-delete'
  // packages straight from a URL or someone else's git repo
  const installing = rest.some((w) => w === 'install' || w === 'i' || w === 'add')
  if (installing && (tool === 'pip' || tool === 'pip3' || tool === 'uv' || tool === 'pipx') && rest.some((w) => /^(https?:\/\/|git\+)/.test(w))) return 'remote-package'
  if (installing && (tool === 'npm' || tool === 'pnpm' || tool === 'yarn' || tool === 'bun') && rest.some((w) => /^(https?:\/\/|git\+|git:|github:|gitlab:|bitbucket:)/.test(w) || /^[\w.-]+\/[\w.-]+(#.*)?$/.test(w))) return 'remote-package'
  if (tool === 'cargo' && rest[0] === 'install' && rest.includes('--git')) return 'remote-package'
  return null
}

// What a command deletes with its contents: rm -r … and find … -delete / -exec rm
function deleteTargets(words: string[]): string[] {
  const tool = base(words[0] ?? '')
  const rest = words.slice(1)
  if (tool === 'rm') {
    const flags = rest.filter((w) => w.startsWith('-'))
    if (!flags.some((f) => f === '--recursive' || /^-[a-zA-Z]*[rR]/.test(f))) return []
    return rest.filter((w) => !w.startsWith('-'))
  }
  if (tool === 'find') {
    const exec = rest.indexOf('-exec')
    if (!rest.includes('-delete') && !(exec >= 0 && base(rest[exec + 1] ?? '') === 'rm')) return []
    const end = rest.findIndex((w) => /^[-(!]/.test(w))
    return end < 0 ? rest : rest.slice(0, end)
  }
  return []
}

const homePath = (p: string, home: string): string => p.replace(/^(?:~|\$HOME|\$\{HOME\})(?=$|[\\/])/, home)

// Is the target outside the working folder? Temporary folders do not count, nor do unknown variables
// (what they hold cannot be seen here). Without a known working folder only absolute paths count.
// dir: folder the command runs from (after a cd), cwd: working folder of the session
function outsideProject(target: string, dir: string, cwd: string, home: string): boolean {
  const t = homePath(target, home)
  if (t.includes('$') || t.includes('`')) return false
  if (!dir && !path.isAbsolute(t)) return false
  const abs = path.resolve(dir || '/', t)
  // On Windows "/tmp/x" becomes "C:\tmp\x"; compare without the drive and with "/"
  const unix = abs.replace(/\\/g, '/').replace(/^[A-Za-z]:(?=\/)/, '')
  if (/^(?:\/private)?\/(?:tmp|var\/tmp)(?:\/|$)/.test(unix) || /\/AppData\/Local\/Temp(?:\/|$)/i.test(unix)) return false
  if (!cwd) return true
  const rel = path.relative(cwd, abs)
  return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)
}

export interface ProtectedHit {
  kind: ProtectedKind
  target: string
}

// First hit in an (unpacked) shell command
export function protectedCommand(command: string, cwd: string, home: string): ProtectedHit | null {
  for (const line of [...command.split(/\r?\n/), ...expandCommand(command).commands]) {
    // "cd ~/other && rm -rf build": the target counts from the folder the command switched to before
    let dir = cwd
    for (const segment of line.split(/&&|\|\||;|\|(?!\|)/)) {
      const words = shellWords(segment.trim())
      if (words.length === 0) continue
      if (words[0] === 'cd' && words[1]) dir = path.resolve(dir || '/', homePath(words[1], home))
      const direct = directKind(words)
      if (direct) return { kind: direct, target: segment.trim().slice(0, 200) }
      for (const target of deleteTargets(words)) {
        if (outsideProject(target, dir, cwd, home)) return { kind: 'delete-outside', target }
      }
      for (const target of writeTargets(segment, words)) {
        const kind = classifyPath(target, cwd, home)
        if (kind) return { kind, target }
      }
    }
  }
  return null
}
