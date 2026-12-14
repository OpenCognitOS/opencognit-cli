// Umgehungsschutz für Guardrails: Befehle so „auspacken“, wie die Shell sie ausführen würde,
// bevor die Regeln greifen. Erkennt verpackte (bash -c, eval, $(…)), verkettete (&&, ;, |),
// verschleierte (g"i"t, \git, /usr/bin/git, git -C pfad) und über Variablen gebaute Befehle.
// Reines Modul. Schützt vor Versehen und einfachen Tricks — nicht vor jeder Absicht.

const SHELLS = /^(?:ba|z|da|k)?sh$/

// Grob in Wörter zerlegen (Anführungszeichen respektieren, Backslash-Escapes auflösen)
export function shellWords(segment: string): string[] {
  const words: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  let has = false
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]
    if (quote) {
      if (ch === quote) quote = null
      else if (ch === '\\' && quote === '"' && i + 1 < segment.length) cur += segment[++i]
      else cur += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      has = true
    } else if (ch === '\\' && i + 1 < segment.length) {
      cur += segment[++i]
      has = true
    } else if (/\s/.test(ch)) {
      if (has || cur) words.push(cur)
      cur = ''
      has = false
    } else {
      cur += ch
      has = true
    }
  }
  if (has || cur) words.push(cur)
  return words
}

// An Trennern (&&, ||, ;, |, &, Zeilenumbruch) außerhalb von Anführungszeichen teilen
export function splitSegments(command: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  let depth = 0 // $( … ) nicht zerteilen
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote) {
      if (ch === quote) quote = null
      else if (ch === '\\' && quote === '"') cur += ch + (command[++i] ?? '')
      if (ch !== '\\' || quote !== '"') cur += ch
      continue
    }
    if (ch === '\\') {
      cur += ch + (command[++i] ?? '')
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    if (ch === '$' && command[i + 1] === '(') depth++
    else if (ch === ')' && depth > 0) depth--
    // & in Umleitungen (2>&1, >&2, &>datei, |&) trennt keine Befehle
    const redirect = ch === '&' && (command[i - 1] === '>' || command[i - 1] === '<' || command[i + 1] === '>')
    if (depth === 0 && !redirect && (ch === ';' || ch === '\n' || ch === '|' || ch === '&')) {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
      if ((ch === '|' || ch === '&') && command[i + 1] === ch) i++
      continue
    }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

// Inhalt von $( … ) und `…` herausholen (werden ebenfalls ausgeführt)
function substitutions(command: string): string[] {
  const found: string[] = []
  for (const m of command.matchAll(/`([^`]+)`/g)) found.push(m[1])
  let i = command.indexOf('$(')
  while (i >= 0) {
    let depth = 1
    let j = i + 2
    for (; j < command.length && depth > 0; j++) {
      if (command[j] === '(') depth++
      else if (command[j] === ')') depth--
    }
    found.push(command.slice(i + 2, j - 1))
    i = command.indexOf('$(', i + 2)
  }
  return found
}

const PREFIX_COMMANDS = new Set(['sudo', 'doas', 'command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'env', 'xargs', 'timeout', 'stdbuf'])

// Ein Segment normalisieren: Variablen einsetzen, Vorsätze und Pfade entfernen, git-Optionen kürzen
function normalize(words: string[], vars: Map<string, string>): { words: string[]; assigned: [string, string][] } {
  const assigned: [string, string][] = []
  let w = words.map((x) => x.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (m, name: string) => vars.get(name) ?? m))
  // reine Zuweisungen vorne (FOO=bar cmd) merken und entfernen
  while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) {
    const eq = w[0].indexOf('=')
    assigned.push([w[0].slice(0, eq), w[0].slice(eq + 1)])
    w = w.slice(1)
  }
  // Vorsätze wie sudo/env/timeout 10 überspringen
  while (w.length && PREFIX_COMMANDS.has(w[0].split('/').pop()!)) {
    w = w.slice(1)
    while (w.length && (w[0].startsWith('-') || /^\d+[smh]?$/.test(w[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))) w = w.slice(1)
  }
  if (w.length) w[0] = w[0].split('/').pop()!
  // git -C pfad / -c k=v / --git-dir=… / --no-pager entfernen: „git reset“ bleibt „git reset“
  if (w[0] === 'git') {
    const rest: string[] = []
    for (let i = 1; i < w.length; i++) {
      if (rest.length === 0 && (w[i] === '-C' || w[i] === '-c')) i++
      else if (rest.length === 0 && /^--(git-dir|work-tree|namespace|no-pager|paginate|bare)/.test(w[i])) continue
      else rest.push(w[i])
    }
    w = ['git', ...rest]
  }
  return { words: w, assigned }
}

export interface Expansion {
  // alle Teilbefehle in Klartext, wie die Regeln sie sehen sollen
  commands: string[]
  // verschleiert: dekodierter oder heruntergeladener Inhalt wird direkt ausgeführt
  obfuscated: boolean
}

export function expandCommand(command: string, depth = 0): Expansion {
  const commands: string[] = []
  let obfuscated = false
  const vars = new Map<string, string>()
  const segments = splitSegments(command)
  // Dekodiertes direkt in eine Shell (base64 -d | sh, xxd -r | bash, printf … | sh)
  for (let i = 1; i < segments.length; i++) {
    const first = shellWords(segments[i])[0]?.split('/').pop() ?? ''
    if ((SHELLS.test(first) || first === 'eval' || first === 'source') && /\b(base64|xxd|openssl\s+enc|rev|tr|printf|gunzip|zcat)\b/.test(segments[i - 1])) obfuscated = true
  }
  for (const segment of segments) {
    const { words, assigned } = normalize(shellWords(segment), vars)
    for (const [k, v] of assigned) vars.set(k, v)
    if (!words.length) continue
    const text = words.join(' ')
    commands.push(text)
    if (depth < 4) {
      // bash -c '…', sh -lc "…", eval "…"
      const head = words[0]
      if (SHELLS.test(head)) {
        const c = words.findIndex((x, i) => i > 0 && /^-[a-z]*c[a-z]*$/.test(x))
        if (c > 0 && words[c + 1]) {
          const inner = expandCommand(words[c + 1], depth + 1)
          commands.push(...inner.commands)
          obfuscated ||= inner.obfuscated
        }
      } else if (head === 'eval' && words.length > 1) {
        const inner = expandCommand(words.slice(1).join(' '), depth + 1)
        commands.push(...inner.commands)
        obfuscated ||= inner.obfuscated
      }
    }
  }
  if (depth < 4) {
    for (const sub of substitutions(command)) {
      const inner = expandCommand(sub, depth + 1)
      commands.push(...inner.commands)
      obfuscated ||= inner.obfuscated
    }
  }
  return { commands: [...new Set(commands)], obfuscated }
}

// Inhalt von Heredocs entfernen („cat > README.md <<'E' … E“, „python3 - <<'EOF' … EOF“): Das ist Text oder
// ein Skript für ein anderes Programm, keine Shell-Befehle — ein README mit „git push“ pusht nichts.
// Ausnahme: Liest eine Shell den Heredoc („bash <<EOF“, „ssh host <<EOF“, „sudo sh -s <<EOF“), sind es
// Befehle — dann bleibt der Inhalt stehen und wird mitgeprüft.
const SHELL_READER = /(?:^|[\s;&|(])(?:sudo\s+(?:-\S+\s+)*)?(?:(?:ba|z|da|k|fi)?sh|ssh|eval|xargs|source|\.)(?:\s|$)/

export function withoutHeredocs(command: string): string {
  const out: string[] = []
  let end: { tag: string; tabs: boolean } | null = null
  for (const line of command.split(/\r?\n/)) {
    if (end) {
      if ((end.tabs ? line.replace(/^\t+/, '') : line).trim() === end.tag) end = null
      continue
    }
    out.push(line)
    const clean = line.replace(/<<</g, '')
    const m = /<<(-?)\s*(['"]?)([A-Za-z_][\w-]*)\2/.exec(clean)
    if (m && !SHELL_READER.test(clean.slice(0, m.index))) end = { tag: m[3], tabs: m[1] === '-' }
  }
  return out.join('\n')
}
