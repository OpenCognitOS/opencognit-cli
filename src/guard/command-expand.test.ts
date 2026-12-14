import { describe, expect, it } from 'vitest'
import { expandCommand, shellWords, splitSegments } from './command-expand'

const has = (cmd: string, needle: string): boolean => expandCommand(cmd).commands.some((c) => c.includes(needle))

describe('shellWords / splitSegments', () => {
  it('Anführungszeichen und Escapes', () => {
    expect(shellWords(`g"i"t re'se't --hard`)).toEqual(['git', 'reset', '--hard'])
    expect(shellWords('\\git status')).toEqual(['git', 'status'])
    expect(shellWords(`echo "a b" ''`)).toEqual(['echo', 'a b', ''])
  })
  it('teilt an Trennern, nicht in Anführungszeichen', () => {
    expect(splitSegments(`npm test && git push; echo "a;b" | cat`)).toEqual(['npm test', 'git push', 'echo "a;b"', 'cat'])
    expect(splitSegments('a || b & c')).toEqual(['a', 'b', 'c'])
    expect(splitSegments('npm test 2>&1 | tail -5')).toEqual(['npm test 2>&1', 'tail -5'])
    expect(splitSegments('make &> log && git push')).toEqual(['make &> log', 'git push'])
    expect(splitSegments('echo x >&2; ls')).toEqual(['echo x >&2', 'ls'])
  })
})

describe('expandCommand', () => {
  it('verkettete Befehle', () => {
    expect(has('npm test && git push origin main', 'git push')).toBe(true)
  })
  it('verpackt in Shell, eval, Ersetzung', () => {
    expect(has(`bash -c "git reset --hard HEAD"`, 'git reset --hard')).toBe(true)
    expect(has(`sh -lc 'cd x && rm -rf /'`, 'rm -rf /')).toBe(true)
    expect(has(`eval "git clean -fdx"`, 'git clean -fdx')).toBe(true)
    expect(has('echo $(git reset --hard)', 'git reset --hard')).toBe(true)
    expect(has('echo `git push`', 'git push')).toBe(true)
  })
  it('Verschleierung über Zeichen, Pfade, Vorsätze und git-Optionen', () => {
    expect(has(`g"i"t reset --hard`, 'git reset --hard')).toBe(true)
    expect(has('/usr/bin/git push', 'git push')).toBe(true)
    expect(has('sudo -E env FOO=1 git push', 'git push')).toBe(true)
    expect(has('git -C ../repo -c core.x=1 reset --hard', 'git reset --hard')).toBe(true)
    expect(has('timeout 30 git push', 'git push')).toBe(true)
  })
  it('Variablen im selben Befehl', () => {
    expect(has('X=reset; git $X --hard', 'git reset --hard')).toBe(true)
    expect(has('A=git B=push; $A ${B}', 'git push')).toBe(true)
  })
  it('dekodierter Inhalt direkt in die Shell', () => {
    expect(expandCommand('echo Z2l0IHB1c2g= | base64 -d | sh').obfuscated).toBe(true)
    expect(expandCommand('cat x | sh').obfuscated).toBe(false)
  })
  it('Harmloses bleibt harmlos', () => {
    expect(expandCommand('ls -la && npm test').commands).toEqual(['ls -la', 'npm test'])
    expect(has('echo "git reset --hard ist gefährlich"', 'echo git reset')).toBe(true)
  })
})

describe('Grenzfälle', () => {
  it('offene Anführungszeichen und Klammern stürzen nicht ab', () => {
    expect(() => expandCommand(`bash -c "git push`)).not.toThrow()
    expect(() => expandCommand('echo $(echo $(echo')).not.toThrow()
    expect(() => expandCommand("'")).not.toThrow()
  })
  it('sehr lange und tief verschachtelte Befehle bleiben schnell', () => {
    const long = Array.from({ length: 2000 }, (_, i) => `echo ${i}`).join(' && ')
    let nested = 'git reset --hard'
    for (let i = 0; i < 12; i++) nested = `bash -c ${JSON.stringify(nested)}`
    const start = performance.now()
    expandCommand(long)
    const deep = expandCommand(nested)
    expect(performance.now() - start).toBeLessThan(1500)
    // Tiefe ist begrenzt (4 Ebenen) — der äußere Befehl wird trotzdem vollständig gesehen
    expect(deep.commands.length).toBeGreaterThan(0)
  })
  it('Pfade mit Leerzeichen bleiben ein Wort', () => {
    expect(shellWords(`git -C "/home/a b/repo" status`)).toEqual(['git', '-C', '/home/a b/repo', 'status'])
  })
})
