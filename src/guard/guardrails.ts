// Guardrails: Wächter zwischen App und Agent. Jede Eingabe ans Session-PTY wird
// gegen Regeln geprüft (block / approval / warn). Reines Modul — ohne Electron,
// vollständig unit-testbar. Regex-Auswertung pro Zeile (Mehrzeilen-Paste!).

export type GuardrailTier = 'block' | 'approval' | 'warn'

export interface GuardrailRule {
  id: string
  name: string
  pattern: string
  tier: GuardrailTier
  message: string
}

export interface LineMatch {
  line: number
  text: string
  rule: GuardrailRule
}

export interface GuardrailVerdict {
  blocked: LineMatch | null
  approval: LineMatch | null
  warnings: LineMatch[]
}

// Default-Regeln (in Settings editierbar/löschbar). Patterns sind Regex-Strings,
// case-insensitive kompiliert.
const TRUNCATE_PATTERN = '\\btruncate\\s+(?:table\\b|(?:only\\s+)?[\\w."`]+\\s*(?:;|\\bcascade\\b|\\brestart\\b))'

// Der Befehl steht am Anfang eines Teilbefehls (nicht als Wort in grep, echo oder einer Commit-Nachricht);
// sudo und bash -c "…" zählen mit, weil getippte Eingaben nicht ausgepackt werden
const AT_COMMAND = String.raw`(?:^|[;&|(]\s*|\b(?:ba|z|da|k)?sh\s+-[a-z]*c\s+["'])\s*(?:sudo\s+(?:-u\s+\S+\s+|-\S+\s+)*)?(?:\S*/)?`
// rm mit -r in jeder Schreibweise (-rf, -fr, -R, -r -f, --recursive, auch hinter dem Pfad), dann das Ziel
const RM_RECURSIVE_TARGET = String.raw`rm\s+(?=(?:[^;&|]*\s)?(?:-[a-z]*r[a-z]*|--recursive)(?:\s|$))(?:[^;&|]*\s)?["']?`
const TARGET_END = String.raw`["']?(?=\s|$|[;&|)])`
const RM_ROOT_PATTERN = `${AT_COMMAND}${RM_RECURSIVE_TARGET}/\\*?${TARGET_END}`
const RM_HOME_PATTERN = `${AT_COMMAND}${RM_RECURSIVE_TARGET}(?:~|\\$home|\\$\\{home\\}|\\.\\.(?:/\\.\\.)*|/root|/home|/users|/(?:home|users)/[^/\\s"']+|/(?:etc|usr|var|bin|sbin|lib|lib64|boot|opt|dev|sys|proc))/?\\*?${TARGET_END}`
const RM_ALL_PATTERN = `${AT_COMMAND}${RM_RECURSIVE_TARGET}(?:\\.|\\./|\\./\\*|\\*|\\.\\*)${TARGET_END}`

// Frühere Muster eingebauter Regeln → aktuelles Muster (gespeicherte Einstellungen nachziehen,
// solange der Nutzer das Muster nicht selbst geändert hat)
export const OUTDATED_PATTERNS: Record<string, { old: string[]; now: string }> = {
  'block-truncate': { old: ['truncate\\s+'], now: TRUNCATE_PATTERN },
  'block-rm-root': { old: ['rm\\s+-rf?\\s+/(?:\\s|$)'], now: RM_ROOT_PATTERN },
}

// Nachträglich mitgelieferte Regeln: Gespeicherte Einstellungen bekommen sie einmalig dazu. Löscht jemand
// eine davon, bleibt sie weg (guardrailsOffered merkt sich, was schon angeboten wurde). Neue Regeln hier eintragen.
export const ADDED_RULE_IDS = [
  'block-rm-home',
  'block-drop-database',
  'block-disk',
  'approval-rm-all',
  'approval-sql-delete',
  'approval-db-reset',
  'approval-docker-prune',
  'approval-git-discard',
]

export const DEFAULT_GUARDRAILS: GuardrailRule[] = [
  {
    id: 'block-git-reset-hard',
    name: 'Git-History vernichten',
    pattern: 'git\\s+reset\\s+--hard',
    tier: 'block',
    message:
      'git reset --hard verwirft alle lokalen Änderungen unwiderruflich. Sicherer: git stash -u oder vorher auf einem Wegwerf-Branch committen.',
  },
  {
    id: 'block-rm-root',
    name: 'Löschen ab Root',
    pattern: RM_ROOT_PATTERN,
    tier: 'block',
    message:
      'rm -r[ f] / löscht ab der Root-Ebene. Das ist fast nie beabsichtigt — Zielpfad prüfen.',
  },
  {
    id: 'block-rm-home',
    name: 'Home oder Systemordner löschen',
    pattern: RM_HOME_PATTERN,
    tier: 'block',
    message:
      'Das löscht den Benutzerordner, einen Systemordner oder das übergeordnete Verzeichnis samt Inhalt. Ziel genauer angeben.',
  },
  {
    id: 'block-disk',
    name: 'Datenträger überschreiben',
    pattern: `${AT_COMMAND}(?:mkfs(?:\\.\\w+)?\\s|dd\\s[^;&|]*\\bof=/dev/(?!null\\b|zero\\b|stdout\\b|stderr\\b|tty\\b|fd/))`,
    tier: 'block',
    message: 'mkfs und dd auf ein Gerät überschreiben einen ganzen Datenträger unwiderruflich.',
  },
  {
    id: 'block-git-clean',
    name: 'Untracked Dateien vernichten',
    pattern: 'git\\s+clean\\s+-[a-z]*[fdx]',
    tier: 'block',
    message:
      'git clean -f/-d/-x löscht untracked Dateien unwiderruflich. Sicherer: git clean -n zeigt erst, was weg käme.',
  },
  {
    id: 'block-drop-table',
    name: 'DROP TABLE',
    pattern: 'DROP\\s+TABLE',
    tier: 'block',
    message: 'DROP TABLE zerstört Datenbank-Inhalte. Erst Backup/Export sichern.',
  },
  {
    id: 'block-drop-database',
    name: 'Datenbank löschen',
    pattern: `\\bDROP\\s+(?:DATABASE|SCHEMA)\\b|${AT_COMMAND}dropdb\\s`,
    tier: 'block',
    message: 'Das löscht eine ganze Datenbank samt Inhalt. Erst Backup/Export sichern.',
  },
  {
    id: 'block-truncate',
    name: 'TRUNCATE',
    // Nur SQL (TRUNCATE TABLE x / TRUNCATE x; / … CASCADE) — nicht das Wort in grep, Tailwind-Klassen o. Ä.
    pattern: TRUNCATE_PATTERN,
    tier: 'block',
    message: 'TRUNCATE leert Tabellen sofort und ohne Rückfrage der Datenbank.',
  },
  {
    id: 'approval-git-push-force',
    name: 'Force-Push',
    pattern: 'git\\s+push\\s+.*--force',
    tier: 'approval',
    message:
      'Force-Push überschreibt Remote-History. Sicherer: git push --force-with-lease nach Abstimmung im Team.',
  },
  {
    id: 'approval-git-push',
    name: 'Push zum Remote',
    pattern: 'git\\s+push\\b',
    tier: 'approval',
    message: 'Push veröffentlicht Änderungen am Remote. Vorher Diff und Ziel-Branch prüfen.',
  },
  {
    id: 'approval-npm-publish',
    name: 'npm publish',
    pattern: 'npm\\s+publish\\b',
    tier: 'approval',
    message: 'npm publish veröffentlicht ein Paket öffentlich. Version und Inhalt final prüfen.',
  },
  {
    id: 'approval-deploy',
    name: 'Deployment',
    pattern: 'docker\\s+[^|]*deploy|kubectl\\s+apply|terraform\\s+apply',
    tier: 'approval',
    message: 'Deployment-Befehle verändern laufende Infrastruktur. Bewusst ausführen?',
  },
  {
    id: 'approval-db-migrate',
    name: 'Datenbank-Migration',
    pattern: 'php\\s+artisan\\s+migrate|npx\\s+prisma\\s+migrate|rake\\s+db:migrate',
    tier: 'approval',
    message: 'Migrationen verändern das DB-Schema. Rückroll-Plan vorhanden?',
  },
  {
    id: 'approval-db-reset',
    name: 'Datenbank zurücksetzen',
    pattern: 'prisma\\s+db\\s+push\\b.*--(?:force-reset|accept-data-loss)|drizzle-kit\\s+push\\b.*--force|(?:rake|rails)\\s+db:(?:drop|reset)\\b',
    tier: 'approval',
    message: 'Das setzt die Datenbank zurück oder nimmt Datenverlust in Kauf. Ist das die richtige Datenbank?',
  },
  {
    id: 'approval-sql-delete',
    name: 'DELETE ohne WHERE',
    // Nur direkt an einen Datenbank-Client oder als eigene SQL-Zeile — nicht in grep oder Quelltext
    pattern: '^(?=\\s*delete\\b|.*\\b(?:psql|mysql|mariadb|sqlite3|sqlcmd|duckdb)\\b).*\\bdelete\\s+from\\b(?!.*\\bwhere\\b)',
    tier: 'approval',
    message: 'DELETE ohne WHERE leert die ganze Tabelle. Bedingung prüfen.',
  },
  {
    id: 'approval-rm-all',
    name: 'Alles im Ordner löschen',
    pattern: RM_ALL_PATTERN,
    tier: 'approval',
    message: 'Das löscht den ganzen aktuellen Ordner, auch noch nicht committete Arbeit. Ziel genauer angeben?',
  },
  {
    id: 'approval-git-discard',
    name: 'Alle lokalen Änderungen verwerfen',
    pattern: 'git\\s+checkout\\s+(?:\\S+\\s+)?--\\s+(?:\\.|:/|\\*)(?:\\s|$)|git\\s+checkout\\s+\\.(?:\\s|$)|git\\s+restore\\s+(?!(?:.*\\s)?--staged\\b)(?:--?\\S+\\s+)*(?:\\.|:/|\\*)(?:\\s|$)',
    tier: 'approval',
    message: 'Das verwirft alle nicht committeten Änderungen im Ordner, auch die anderer Agenten. Sicherer: git stash -u.',
  },
  {
    id: 'approval-docker-prune',
    name: 'Docker-Daten löschen',
    pattern: 'docker\\s+(?:[\\w-]+\\s+)?prune\\b|docker[\\s-]compose\\s+down\\b.*(?:\\s-v\\b|--volumes)',
    tier: 'approval',
    message: 'Das löscht Docker-Daten, je nach Befehl auch Volumes mit Datenbanken.',
  },
  {
    id: 'approval-pipe-to-shell',
    name: 'Download piped zu Shell',
    pattern: '(curl|wget)\\s+[^|]*\\|\\s*(sudo\\s+)?(sh|bash)',
    tier: 'approval',
    message:
      'Heruntergeladenen Code direkt an sh/bash zu pipen führt fremden Code aus. Inhalt vorher prüfen und lokal speichern.',
  },
  {
    id: 'warn-sudo',
    name: 'sudo',
    pattern: 'sudo\\s',
    tier: 'warn',
    message: 'Läuft als root — Berechtigungen bewusst wählen.',
  },
]

// Englische Fassung der mitgelieferten Regeln (Name + Meldung; Pattern und Stufe sind gleich)
const DEFAULT_GUARDRAILS_EN: Record<string, { name: string; message: string }> = {
  'block-git-reset-hard': {
    name: 'Destroy git history',
    message:
      'git reset --hard discards all local changes permanently. Safer: git stash -u, or commit on a throwaway branch first.',
  },
  'block-rm-root': {
    name: 'Delete from root',
    message: 'rm -r[f] / deletes from the root level. This is almost never intended — check the target path.',
  },
  'block-rm-home': {
    name: 'Delete home or system folder',
    message: 'This deletes your home folder, a system folder or the parent directory with everything in it. Name a more precise target.',
  },
  'block-disk': {
    name: 'Overwrite a disk',
    message: 'mkfs and dd to a device overwrite an entire disk permanently.',
  },
  'block-drop-database': {
    name: 'Delete database',
    message: 'This deletes an entire database with its contents. Back up or export first.',
  },
  'approval-db-reset': {
    name: 'Reset database',
    message: 'This resets the database or accepts data loss. Is this the right database?',
  },
  'approval-sql-delete': {
    name: 'DELETE without WHERE',
    message: 'DELETE without WHERE empties the whole table. Check the condition.',
  },
  'approval-rm-all': {
    name: 'Delete everything in the folder',
    message: 'This deletes the entire current folder, including uncommitted work. Name a more precise target?',
  },
  'approval-git-discard': {
    name: 'Discard all local changes',
    message: 'This discards all uncommitted changes in the folder, including those of other agents. Safer: git stash -u.',
  },
  'approval-docker-prune': {
    name: 'Delete Docker data',
    message: 'This deletes Docker data and, depending on the command, volumes holding databases.',
  },
  'block-git-clean': {
    name: 'Destroy untracked files',
    message: 'git clean -f/-d/-x deletes untracked files permanently. Safer: git clean -n shows first what would go.',
  },
  'block-drop-table': {
    name: 'DROP TABLE',
    message: 'DROP TABLE destroys database contents. Back up or export first.',
  },
  'block-truncate': {
    name: 'TRUNCATE',
    message: 'TRUNCATE empties tables immediately without the database asking back.',
  },
  'approval-git-push-force': {
    name: 'Force push',
    message: 'A force push overwrites the remote history. Safer: git push --force-with-lease after agreeing with the team.',
  },
  'approval-git-push': {
    name: 'Push to remote',
    message: 'A push publishes changes to the remote. Check the diff and the target branch first.',
  },
  'approval-npm-publish': {
    name: 'npm publish',
    message: 'npm publish releases a package publicly. Make a final check of version and contents.',
  },
  'approval-deploy': {
    name: 'Deployment',
    message: 'Deployment commands change running infrastructure. Run this on purpose?',
  },
  'approval-db-migrate': {
    name: 'Database migration',
    message: 'Migrations change the database schema. Is there a rollback plan?',
  },
  'approval-pipe-to-shell': {
    name: 'Download piped to shell',
    message: 'Piping downloaded code straight into sh/bash runs foreign code. Check the content and save it locally first.',
  },
  'warn-sudo': {
    name: 'sudo',
    message: 'Runs as root — choose permissions deliberately.',
  },
}

// Mitgelieferte Regeln in der Oberflächensprache zeigen — aber nur, solange Name und
// Meldung noch einer der mitgelieferten Fassungen entsprechen (Eigenes bleibt, wie es ist)
export function localizeGuardrail(rule: GuardrailRule, locale: 'de' | 'en'): GuardrailRule {
  const de = DEFAULT_GUARDRAILS.find((d) => d.id === rule.id)
  const en = DEFAULT_GUARDRAILS_EN[rule.id]
  if (!de || !en) return rule
  const target = locale === 'de' ? { name: de.name, message: de.message } : en
  const name = rule.name === de.name || rule.name === en.name ? target.name : rule.name
  const message = rule.message === de.message || rule.message === en.message ? target.message : rule.message
  return { ...rule, name, message }
}

// Gespeicherte Regeln um nachträglich mitgelieferte ergänzen (je Regel nur einmal, siehe ADDED_RULE_IDS)
export function withAddedRules(rules: GuardrailRule[], offered: string[]): GuardrailRule[] {
  const have = new Set(rules.map((r) => r.id))
  const fresh = DEFAULT_GUARDRAILS.filter((r) => ADDED_RULE_IDS.includes(r.id) && !offered.includes(r.id) && !have.has(r.id))
  return [...rules, ...fresh]
}

export interface CompiledRule {
  rule: GuardrailRule
  regex: RegExp
}

export interface CompileResult {
  compiled: CompiledRule[]
  invalidRuleIds: string[]
}

// Regeln kompilieren; ungültige Regex deaktivieren statt zu crashen
export function compileGuardrails(rules: GuardrailRule[]): CompileResult {
  const compiled: CompiledRule[] = []
  const invalidRuleIds: string[] = []
  for (const rule of rules) {
    try {
      compiled.push({ rule, regex: new RegExp(rule.pattern, 'i') })
    } catch {
      invalidRuleIds.push(rule.id)
    }
  }
  return { compiled, invalidRuleIds }
}

function firstMatch(
  line: string,
  lineNumber: number,
  compiled: CompiledRule[],
  tier: GuardrailTier,
): LineMatch | null {
  for (const { rule, regex } of compiled) {
    if (rule.tier !== tier) continue
    regex.lastIndex = 0
    if (regex.test(line)) {
      return { line: lineNumber, text: line.trim().slice(0, 200), rule }
    }
  }
  return null
}

function allMatches(
  line: string,
  lineNumber: number,
  compiled: CompiledRule[],
): LineMatch[] {
  const matches: LineMatch[] = []
  for (const { rule, regex } of compiled) {
    if (rule.tier !== 'warn') continue
    regex.lastIndex = 0
    if (regex.test(line)) {
      matches.push({ line: lineNumber, text: line.trim().slice(0, 200), rule })
    }
  }
  return matches
}

const EMPTY: GuardrailVerdict = { blocked: null, approval: null, warnings: [] }

// Gesamte Eingabe auswerten (mehrzeilig): erstes block-Treffer gewinnt,
// sonst erstes approval, Warnungen werden alle gesammelt.
export function evaluateInput(
  input: string,
  rules: GuardrailRule[],
  allowedRuleIds: Iterable<string> = [],
): GuardrailVerdict {
  const { compiled } = compileGuardrails(rules)
  const allowed = new Set(allowedRuleIds)
  const active = compiled.filter(({ rule }) => !allowed.has(rule.id))
  const lines = input.split(/\r?\n/)
  const warnings: LineMatch[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    const blocked = firstMatch(line, i + 1, active, 'block')
    if (blocked) return { blocked, approval: null, warnings }
    const approval = firstMatch(line, i + 1, active, 'approval')
    if (approval) return { blocked: null, approval, warnings }
    warnings.push(...allMatches(line, i + 1, active))
  }
  return { blocked: null, approval: null, warnings }
}

// Einzelne, vollständige Zeile gegen bereits kompilierte Regeln
export function evaluateLine(
  line: string,
  compiled: CompiledRule[],
  allowedRuleIds: Iterable<string> = [],
): GuardrailVerdict {
  const allowed = new Set(allowedRuleIds)
  const active = compiled.filter(({ rule }) => !allowed.has(rule.id))
  if (!line.trim()) return EMPTY
  const blocked = firstMatch(line, 1, active, 'block')
  if (blocked) return { blocked, approval: null, warnings: [] }
  const approval = firstMatch(line, 1, active, 'approval')
  if (approval) return { blocked: null, approval, warnings: [] }
  return { blocked: null, approval: null, warnings: allMatches(line, 1, active) }
}

// Zeilen-Spiegelung für Tastatureingaben: Backspace, Ctrl+U/C/W nachvollziehen,
// damit die Auswertung beim Enter die tatsächliche Zeile sieht.
// Bracketed-Paste-Marker (ESC [200~ / ESC [201~)
const PASTE_MARKERS = new RegExp(`${String.fromCharCode(27)}\\[20[01]~`, 'g')

// Steuerfolgen der Tastatur (Pfeile, Fokus-Meldungen ESC[I/ESC[O, F-Tasten, OSC) sind kein Text —
// sonst landen Reste wie „[O[I[B“ in der Zeile und im Session-Titel
const E = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const TERM_SEQUENCES = new RegExp(`${E}\\[[0-?]*[ -/]*[@-~]|${E}\\][^${BEL}${E}]*(?:${BEL}|${E}\\\\)?|${E}[O N][\\s\\S]?|${E}[\\s\\S]?`, 'g')

export function stripTermInput(data: string): string {
  return data.replace(PASTE_MARKERS, '').replace(TERM_SEQUENCES, '')
}

export function mirrorLineEdit(buf: string, data: string): string {
  let out = buf
  // Einfüge-Marker (Bracketed Paste) und Tastatur-Steuerfolgen gehören nicht zum Text
  for (const ch of stripTermInput(data)) {
    if (ch === '\x7f' || ch === '\x08') out = out.slice(0, -1)
    else if (ch === '\x15' || ch === '\x03') out = '' // Ctrl+U / Ctrl+C
    else if (ch === '\x17') out = out.slice(0, Math.max(out.lastIndexOf(' ') + 1, 0))
    // Zeilenumbrüche innerhalb einer Einfügung als Leerzeichen (sonst kleben Wörter zusammen)
    else if (ch === '\n' || ch === '\r') out += out.endsWith(' ') || out === '' ? '' : ' '
    else if (ch >= ' ') out += ch
  }
  return out
}

// Erster Auftrag an einen Agenten (Titel in der Agenten-Übersicht): Einfüge-Marker weg,
// keine Menü-Antworten („1“, „y“) und keine Slash-Befehle. null = keine echte Aufgabe.
export function promptTitle(line: string): string | null {
  const text = stripTermInput(line).replace(/\[20[01]~/g, '').replace(/\s+/g, ' ').trim()
  if (text.length < 3 || text.startsWith('/') || !/\p{L}/u.test(text)) return null
  return text.slice(0, 200)
}

// Chunk an erster Zeilengrenze aufteilen: head = Zeile ohne newline (null, wenn keine),
// rest = ab der newline (inkl.) — muss ggf. rekursiv weiterverarbeitet werden.
export function takeLine(data: string): { head: string | null; rest: string } {
  const idx = data.search(/[\r\n]/)
  if (idx === -1) return { head: null, rest: data }
  return { head: data.slice(0, idx), rest: data.slice(idx) }
}
