import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { commandMatches, mergeSettings, patternFor, SettingsStore } from './settings'

describe('settings', () => {
  it('matches commands and their longer forms', () => {
    expect(commandMatches('npm test', 'npm test')).toBe(true)
    expect(commandMatches('npm test', 'npm test -- --watch')).toBe(true)
    expect(commandMatches('npm test', 'npm testing')).toBe(false)
    expect(commandMatches('npm run *', 'npm run build')).toBe(true)
    expect(commandMatches('git *', 'gitk')).toBe(false)
  })
  it('remembers commands by program and subcommand', () => {
    expect(patternFor('npm test -- --watch')).toBe('npm test')
    expect(patternFor('npm run build:prod')).toBe('npm run build:prod')
    expect(patternFor('git status --short')).toBe('git status')
    expect(patternFor('ls -la')).toBe('ls')
  })
  it('lets project values win and combines lists', () => {
    const m = mergeSettings({ memory: false, allow: ['ls'] }, { memory: true, allow: ['npm test'] })
    expect(m.memory).toBe(true)
    expect(m.allow).toEqual(['ls', 'npm test'])
    expect(m.secretScan).toBe(true)
  })
  it('saves for the project in .opencognit/settings.json and for the user in the config folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-set-'))
    process.env.OPENCOGNIT_HOME = path.join(dir, '.home')
    const s = new SettingsStore(dir)
    s.set('project', 'secretScan', false)
    s.set('user', 'defaultMode', 'edits')
    s.addTo('project', 'allow', 'npm test')
    expect(JSON.parse(fs.readFileSync(path.join(dir, '.opencognit', 'settings.json'), 'utf8'))).toEqual({ secretScan: false, allow: ['npm test'] })
    expect(s.get()).toMatchObject({ secretScan: false, defaultMode: 'edits', allow: ['npm test'] })
    expect(s.origin('defaultMode')).toBe('user')
    s.removeFrom('allow', 'npm test')
    expect(s.get().allow).toEqual([])
  })
})
