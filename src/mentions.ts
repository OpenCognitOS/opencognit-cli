import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ImagePart } from './providers/types.js'
import { rel, walk } from './tools.js'

// @-mentions in a prompt: "@src/form.tsx" attaches the file, "@docs/" lists a folder, and an
// image (mentioned, or a path dropped into the terminal) goes to the model as a picture.

export const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}
const MAX_IMAGE = 5 * 1024 * 1024
const MAX_IMAGES = 8
const MAX_FILE = 100_000
const MAX_LIST = 200

export interface Expanded {
  // the prompt with attached files appended
  text: string
  images: ImagePart[]
  // what was attached, as the user sees it
  attached: string[]
  // mentioned but not attached, with the reason
  skipped: string[]
}

const expandHome = (p: string): string => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p)
const isImage = (p: string): boolean => path.extname(p).toLowerCase() in IMAGE_TYPES

// "@path", '@"path with spaces"', and image paths a terminal pastes on drop ('/a/b c.png' or /a/b.png)
export function findMentions(prompt: string): string[] {
  const out: string[] = []
  const mention = /(^|\s)@(?:"([^"]+)"|(\S+))/g
  for (const m of prompt.matchAll(mention)) out.push(m[2] ?? m[3]!.replace(/[,.;:!?)\]]+$/, ''))
  const dropped = /(^|\s)(?:'([^']+\.(?:png|jpe?g|gif|webp))'|((?:~|\/)\S+\.(?:png|jpe?g|gif|webp)))(?=\s|$)/gi
  for (const m of prompt.matchAll(dropped)) out.push(m[2] ?? m[3]!)
  return [...new Set(out.filter(Boolean))]
}

export function expandMentions(prompt: string, cwd: string): Expanded {
  const result: Expanded = { text: prompt, images: [], attached: [], skipped: [] }
  const files: string[] = []
  for (const raw of findMentions(prompt)) {
    const full = path.resolve(cwd, expandHome(raw))
    // forward slashes on every system, as the model and the menu show paths
    const shown = rel(cwd, full).split(path.sep).join('/')
    let stat: fs.Stats
    try {
      stat = fs.statSync(full)
    } catch {
      // "@someone" in normal text is not a file: leave it alone
      continue
    }
    if (stat.isDirectory()) {
      const list = walk(full, MAX_LIST).map((f) => rel(full, f).split(path.sep).join('/'))
      files.push(`<folder path="${shown}">\n${list.join('\n')}${list.length >= MAX_LIST ? '\n…' : ''}\n</folder>`)
      result.attached.push(`${shown}/`)
    } else if (isImage(full)) {
      if (stat.size > MAX_IMAGE) result.skipped.push(`${shown} (over 5 MB)`)
      else if (result.images.length >= MAX_IMAGES) result.skipped.push(`${shown} (at most ${MAX_IMAGES} images)`)
      else {
        result.images.push({ mediaType: IMAGE_TYPES[path.extname(full).toLowerCase()]!, data: fs.readFileSync(full).toString('base64') })
        result.attached.push(shown)
      }
    } else {
      const buf = fs.readFileSync(full)
      if (buf.subarray(0, 8000).includes(0)) {
        result.skipped.push(`${shown} (binary)`)
        continue
      }
      const text = buf.toString('utf8')
      const cut = text.length > MAX_FILE
      files.push(`<file path="${shown}">\n${cut ? text.slice(0, MAX_FILE) + '\n… (cut off, read the rest with read_file)' : text}\n</file>`)
      result.attached.push(shown)
    }
  }
  if (files.length) result.text = `${prompt}\n\n${files.join('\n\n')}`
  return result
}

// Files for the @ menu: those whose path contains the typed text, best matches first
export function matchFiles(all: string[], query: string, limit = 50): string[] {
  const q = query.toLowerCase()
  const scored: [number, string][] = []
  for (const f of all) {
    const lower = f.toLowerCase()
    const at = lower.indexOf(q)
    if (at < 0) continue
    const base = lower.lastIndexOf('/') + 1
    // name starts with it, then name contains it, then path contains it; shorter paths first
    const score = (lower.startsWith(q, base) ? 0 : at >= base ? 1 : lower.startsWith(q) ? 2 : 3) * 10_000 + f.length
    scored.push([score, f])
  }
  return scored
    .sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]))
    .slice(0, limit)
    .map(([, f]) => f)
}

// Project files relative to cwd, for the @ menu (skips .git, node_modules and the like)
export function projectFiles(cwd: string, limit = 20_000): string[] {
  return walk(cwd, limit).map((f) => rel(cwd, f).split(path.sep).join('/'))
}
