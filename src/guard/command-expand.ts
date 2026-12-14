// Guardrail bypass protection: unpack commands the way the shell would run them,
// before the rules look at them. Catches wrapped (bash -c, eval, $(…)), chained (&&, ;, |),
// disguised (g"i"t, \git, /usr/bin/git, git -C path) and variable-built commands.
// Pure module. Guards against accidents and simple tricks, not against every intent.

const SHELLS = /^(?:ba|z|da|k)?sh$/

// Split roughly into words (respect quotes, resolve backslash escapes)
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

// Split at separators (&&, ||, ;, |, &, newline) outside of quotes
export function splitSegments(command: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  let depth = 0 // do not split $( … )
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
    // & in redirections (2>&1, >&2, &>file, |&) does not separate commands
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

// Pull out the contents of $( … ) and `…` (they run too)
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

// Normalize a segment: substitute variables, drop prefixes and paths, shorten git options
function normalize(words: string[], vars: Map<string, string>): { words: string[]; assigned: [string, string][] } {
  const assigned: [string, string][] = []
  let w = words.map((x) => x.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (m, name: string) => vars.get(name) ?? m))
  // remember and drop leading assignments (FOO=bar cmd)
  while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) {
    const eq = w[0].indexOf('=')
    assigned.push([w[0].slice(0, eq), w[0].slice(eq + 1)])
    w = w.slice(1)
  }
  // skip prefixes like sudo/env/timeout 10
  while (w.length && PREFIX_COMMANDS.has(w[0].split('/').pop()!)) {
    w = w.slice(1)
    while (w.length && (w[0].startsWith('-') || /^\d+[smh]?$/.test(w[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))) w = w.slice(1)
  }
  if (w.length) w[0] = w[0].split('/').pop()!
  // drop git -C path / -c k=v / --git-dir=… / --no-pager: "git reset" stays "git reset"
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
  // every sub-command in plain text, as the rules should see it
  commands: string[]
  // obfuscated: decoded or downloaded content runs directly
  obfuscated: boolean
}

export function expandCommand(command: string, depth = 0): Expansion {
  const commands: string[] = []
  let obfuscated = false
  const vars = new Map<string, string>()
  const segments = splitSegments(command)
  // Decoded content straight into a shell (base64 -d | sh, xxd -r | bash, printf … | sh)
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

// Drop heredoc bodies ("cat > README.md <<'E' … E", "python3 - <<'EOF' … EOF"): that is text or
// a script for another program, not shell commands; a README containing "git push" pushes nothing.
// Exception: when a shell reads the heredoc ("bash <<EOF", "ssh host <<EOF", "sudo sh -s <<EOF"), they are
// commands, so the content stays and is checked too.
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
