import { describe, expect, it } from 'vitest'
import { SECRET_KINDS, secretKindLabel, commitDir, inPaths, isCommit, scanDiff, sensitiveFile, stageScope, stagesAll } from './secret-scan'

const diff = (file: string, ...added: string[]): string => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n${added.map((l) => `+${l}`).join('\n')}\n`

describe('scanDiff', () => {
  it('findet bekannte Schlüssel', () => {
    expect(scanDiff(diff('src/a.ts', `const k = "sk-ant-api03-${'a1B2'.repeat(10)}"`))[0].kind).toBe('Anthropic-Schlüssel')
    expect(scanDiff(diff('cfg.yml', 'aws: AKIAIOSFODNN7EXAMPLE'))[0].kind).toBe('AWS-Zugangsschlüssel')
    expect(scanDiff(diff('k.txt', '-----BEGIN OPENSSH PRIVATE KEY-----'))[0].kind).toBe('Privater Schlüssel')
    expect(scanDiff(diff('db.ts', 'const url = "postgres://admin:Sup3rGeheim@db:5432/x"'))[0].kind).toBe('Kennwort in Verbindungs-URL')
  })
  it('fest eingetragene Geheimnisse, aber keine Fehlalarme', () => {
    expect(scanDiff(diff('a.ts', `const API_KEY = "Xk9#mP2vQ8rT4wZ7nB5c"`))).toHaveLength(1)
    expect(scanDiff(diff('a.ts', 'const password = req.body.password', 'token: process.env.TOKEN', 'API_KEY="your-api-key-here-please"'))).toEqual([])
  })
  it('nur hinzugefügte Zeilen; Schlüssel im Text wird nicht ausgegeben', () => {
    const removed = `diff --git a/a b/a\n--- a/a\n+++ b/a\n-key = "AKIAIOSFODNN7EXAMPLE"\n`
    expect(scanDiff(removed)).toEqual([])
    const [f] = scanDiff(diff('a', 'x = AKIAIOSFODNN7EXAMPLE'))
    expect(f.excerpt).not.toContain('IOSFODNN7EXAMPLE')
  })
  it('heikle Dateien', () => {
    expect(scanDiff(diff('.env', 'DEBUG=1'))[0].kind).toBe('Umgebungsdatei (.env)')
    expect(sensitiveFile('config/.env.example')).toBeNull()
    expect(sensitiveFile('.ssh/id_ed25519')).toBe('SSH-Schlüssel')
    expect(sensitiveFile('certs/server.pem')).toBe('Schlüssel-/Zugangsdatei')
  })
})

describe('Commit-Erkennung', () => {
  it('commit und Staging', () => {
    expect(isCommit('git commit -m x')).toBe(true)
    expect(isCommit('git commit-tree')).toBe(false)
    expect(stagesAll(['git add -A', 'git commit -m x'])).toBe(true)
    expect(stagesAll(['git commit -am x'])).toBe(true)
    expect(stagesAll(['git commit -m x'])).toBe(false)
  })
})

describe('Umfang des Commits', () => {
  it('git add mit Pfaden nimmt nur diese neuen Dateien mit', () => {
    expect(stageScope(['git add src/a.ts docs', 'git commit -m x'])).toEqual({ tracked: true, untracked: ['src/a.ts', 'docs'] })
    expect(inPaths('docs/x.md', ['docs'])).toBe(true)
    expect(inPaths('docsx/y', ['docs'])).toBe(false)
    expect(inPaths('src/a.ts', ['./src/a.ts'])).toBe(true)
  })
  it('alles, nur Bekanntes oder nichts', () => {
    expect(stageScope(['git add -A']).untracked).toBe('all')
    expect(stageScope(['git add .']).untracked).toBe('all')
    expect(stageScope(['git add -u'])).toEqual({ tracked: true, untracked: [] })
    expect(stageScope(['git commit -am x'])).toEqual({ tracked: true, untracked: [] })
    expect(stageScope(['git commit -m x'])).toEqual({ tracked: false, untracked: [] })
  })
})

describe('commitDir', () => {
  it('erkennt git -C', () => {
    expect(commitDir('git -C ../shop commit -m x')).toBe('../shop')
    expect(commitDir(`git -C "/a b" -c x=1 commit`)).toBe('/a b')
    expect(commitDir('git commit -m x')).toBeNull()
    expect(commitDir('git -C ../shop status')).toBeNull()
  })
})

describe('Grenzfälle', () => {
  it('großer Diff (50.000 Zeilen) bleibt schnell und findet den einen Schlüssel', () => {
    const lines = Array.from({ length: 50_000 }, (_, i) => `const wert${i} = ${i} // ${'x'.repeat(40)}`)
    lines[31_337] = 'const key = "AKIAIOSFODNN7EXAMPLE"'
    const start = performance.now()
    const found = scanDiff(diff('src/gross.ts', ...lines))
    expect(performance.now() - start).toBeLessThan(1500)
    expect(found).toHaveLength(1)
  })
  it('Leerzeichen, Umlaute und Sonderzeichen in Dateinamen', () => {
    const [f] = scanDiff(diff('mein ordner/äöü (kopie)/.env', 'X=1'))
    expect(f.file).toBe('mein ordner/äöü (kopie)/.env')
    expect(inPaths('mein ordner/a.ts', ['mein ordner'])).toBe(true)
  })
  it('leerer Diff (git fehlt oder kein Repo) → keine Funde', () => {
    expect(scanDiff('')).toEqual([])
  })
})

describe('Fundarten zweisprachig', () => {
  it('jede Fundart, die der Scanner melden kann, hat eine englische Bezeichnung', () => {
    const src = require('node:fs').readFileSync(require('node:path').join(__dirname, 'secret-scan.ts'), 'utf8') as string
    const used = new Set([...src.matchAll(/\['([^']+)', \//g), ...src.matchAll(/kind: '([^']+)'/g), ...src.matchAll(/return '([^']+)'/g)].map((m) => m[1]))
    for (const k of used) expect(SECRET_KINDS).toContain(k)
    expect(secretKindLabel('SSH-Schlüssel', 'en')).toBe('SSH key')
    expect(secretKindLabel('SSH-Schlüssel', 'de')).toBe('SSH-Schlüssel')
  })
})
