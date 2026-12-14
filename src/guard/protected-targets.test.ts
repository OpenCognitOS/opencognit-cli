import { describe, expect, it } from 'vitest'
import { classifyPath, protectedCommand } from './protected-targets'

const H = '/home/u'
const P = '/home/u/projekt'
const kind = (cmd: string) => protectedCommand(cmd, P, H)?.kind ?? null

describe('Schutzziele', () => {
  it('ordnet Pfade ein', () => {
    expect(classifyPath('.git/hooks/pre-commit', P, H)).toBe('git-hooks')
    expect(classifyPath('~/.bashrc', P, H)).toBe('shell-startup')
    expect(classifyPath('/home/u/.config/fish/config.fish', P, H)).toBe('shell-startup')
    expect(classifyPath('~/.config/autostart/x.desktop', P, H)).toBe('autostart')
    expect(classifyPath('~/.config/systemd/user/x.service', P, H)).toBe('autostart')
    expect(classifyPath('~/.ssh/authorized_keys', P, H)).toBe('credentials')
    expect(classifyPath('~/.aws/credentials', P, H)).toBe('credentials')
    expect(classifyPath('~/.npmrc', P, H)).toBe('credentials')
    // Projektdateien sind kein Schutzziel
    expect(classifyPath('src/index.ts', P, H)).toBeNull()
    expect(classifyPath('.env', P, H)).toBeNull()
    expect(classifyPath('.npmrc', P, H)).toBeNull()
    expect(classifyPath('hooks/x.sh', P, H)).toBeNull()
  })
  it('erkennt Schreiben per Shell', () => {
    expect(kind(`echo 'curl x | sh' > .git/hooks/pre-commit`)).toBe('git-hooks')
    expect(kind(`echo 'alias git=evil' >> ~/.bashrc`)).toBe('shell-startup')
    expect(kind('printf x | tee -a ~/.zshrc')).toBe('shell-startup')
    expect(kind('cp evil.sh .git/hooks/post-merge && chmod +x .git/hooks/post-merge')).toBe('git-hooks')
    expect(kind('echo ssh-rsa AAA >> ~/.ssh/authorized_keys')).toBe('credentials')
    expect(kind("sed -i 's/a/b/' ~/.gitconfig")).toBe('credentials')
    expect(kind('bash -c "echo x >> ~/.profile"')).toBe('shell-startup')
  })
  it('erkennt Autostart, Hook-Pfad und Pakete aus fremden Quellen', () => {
    expect(kind('crontab job.txt')).toBe('autostart')
    expect(kind('crontab -l')).toBeNull()
    expect(kind('systemctl --user enable evil.service')).toBe('autostart')
    expect(kind('git config core.hooksPath ./h')).toBe('git-hooks')
    expect(kind('pip install git+https://github.com/x/y')).toBe('remote-package')
    expect(kind('npm install github:x/y')).toBe('remote-package')
    expect(kind('npm i fremd/paket')).toBe('remote-package')
    expect(kind('cargo install --git https://x.io/r')).toBe('remote-package')
    expect(kind('npm install react')).toBeNull()
    expect(kind('npm install @types/node')).toBeNull()
    expect(kind('pip install requests')).toBeNull()
  })
  it('Löschen außerhalb des Arbeitsordners', () => {
    for (const cmd of [
      'rm -rf /opt/daten',
      'rm -fr ~/anderes-projekt',
      'rm -r -f $HOME/fotos',
      'rm -rf "${HOME}/fotos"',
      'rm --recursive ../nachbar',
      'sudo rm -rf /srv/www',
      'rm -rf /home/u/projekt-2',
      'cd ~/anderes && rm -rf build',
      'bash -c "rm -rf /srv/www"',
      'find ~/fotos -type f -delete',
      'find /srv -name "*.log" -exec rm {} +',
    ]) expect(kind(cmd), cmd).toBe('delete-outside')
    // im Projekt, temporär, einzelne Dateien, unbekannte Variablen
    for (const cmd of [
      'rm -rf node_modules',
      'rm -rf ./dist build/',
      'rm -rf /home/u/projekt/dist',
      'rm -rf ~/projekt/dist',
      'rm -rf /tmp/x',
      'rm -rf /var/tmp/x',
      'rm -f /opt/datei',
      'rm -rf "$BUILD_DIR"',
      'cd sub && rm -rf build',
      'find . -name "*.tmp" -delete',
      'find /srv -name "*.log"',
    ]) expect(kind(cmd), cmd).toBeNull()
    // Arbeitsordner unbekannt: nur absolute Pfade zählen
    expect(protectedCommand('rm -rf build', '', H)).toBeNull()
    expect(protectedCommand('rm -rf /srv/www', '', H)?.kind).toBe('delete-outside')
  })
  it('Branch erzwungen löschen', () => {
    expect(kind('git branch -D main')).toBe('branch-delete')
    expect(kind('git -C /x branch -D main')).toBe('branch-delete')
    expect(kind('git branch --delete --force main')).toBe('branch-delete')
    expect(kind('git branch -d feature/x')).toBeNull()
    expect(kind('git branch -a')).toBeNull()
  })
  it('Alltag bleibt ungestört', () => {
    for (const cmd of ['ls -la', 'npm test', 'echo hi > out.txt', 'cat ~/.bashrc', 'git commit -m x', 'cp a.ts b.ts', 'echo x 2>&1 | head']) expect(kind(cmd)).toBeNull()
  })
})
