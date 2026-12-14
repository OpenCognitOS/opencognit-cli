// Ported from the OpenCognit app: when a command commits, scan what the commit will take
// (staged changes, plus unstaged and new files when it also stages them) for secrets.
// git errors mean no findings: the scan never blocks by accident.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expandCommand } from './command-expand.js'
import { commitDir, inPaths, isCommit, scanDiff, stageScope, type SecretFinding } from './secret-scan.js'

export async function commitSecrets(workDir: string, command: string): Promise<SecretFinding[]> {
  const { commands } = expandCommand(command)
  if (!commands.some(isCommit)) return []
  const other = commitDir(command)
  const cwd = other ? path.resolve(workDir, other) : workDir
  const git = (...args: string[]): Promise<string> =>
    new Promise((resolve) => {
      execFile('git', args, { cwd, encoding: 'utf8', timeout: 8000, maxBuffer: 32 * 1024 * 1024 }, (err, out) => resolve(err ? '' : out))
    })
  let diff = await git('diff', '--cached', '--no-color', '--no-ext-diff')
  const scope = stageScope(commands)
  if (scope.tracked) diff += await git('diff', '--no-color', '--no-ext-diff')
  if (scope.untracked === 'all' || scope.untracked.length > 0) {
    const fresh = (await git('ls-files', '--others', '--exclude-standard')).split('\n').filter(Boolean)
    const added = scope.untracked === 'all' ? fresh : fresh.filter((f) => inPaths(f, scope.untracked as string[]))
    for (const file of added.slice(0, 500)) {
      try {
        const full = path.join(cwd, file)
        const body = fs.statSync(full).size <= 512 * 1024 ? fs.readFileSync(full, 'utf8') : ''
        diff += `\n+++ b/${file}\n${body.split('\n').map((l) => `+${l}`).join('\n')}\n`
      } catch {
        // unreadable
      }
    }
  }
  return scanDiff(diff)
}
