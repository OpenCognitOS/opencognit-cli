// web_fetch: read a web page as plain text. Pure helpers here, the tool lives in tools.ts.

const MAX_BYTES = 3 * 1024 * 1024

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', copy: '©',
  laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', auml: 'ä', ouml: 'ö', uuml: 'ü', szlig: 'ß',
}
const decode = (s: string): string =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })

// HTML to readable text: drops scripts, styles and navigation chrome, keeps headings, list items and links
export function htmlToText(html: string): string {
  let s = html
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(s)?.[1]?.trim()
  const main = /<(main|article)[^>]*>([\s\S]*?)<\/\1>/i.exec(s)?.[2]
  if (main && main.length > 500) s = main
  s = s
    .replace(/<(script|style|noscript|svg|template|iframe|head)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(nav|footer|aside)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n: string, t: string) => `\n\n${'#'.repeat(Number(n))} ${t}\n\n`)
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, t: string) => {
      const label = t.replace(/<[^>]+>/g, '').trim()
      return label && !href.startsWith('#') && !href.startsWith('javascript:') ? `[${label}](${href})` : label
    })
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|tr|ul|ol|pre|blockquote|table)>/gi, '\n\n')
    .replace(/<(td|th)[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
  s = decode(s)
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return title ? `# ${decode(title)}\n\n${s}` : s
}

export function parseUrl(raw: string): URL | string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return `Not a valid URL: ${raw}`
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Only http and https URLs can be fetched.'
  return url
}

export async function fetchPage(url: URL, signal?: AbortSignal): Promise<{ text: string; status: number; type: string; finalUrl: string }> {
  const timeout = AbortSignal.timeout(20_000)
  const res = await fetch(url, {
    redirect: 'follow',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { 'user-agent': 'opencognit-cli (web_fetch)', accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5' },
  })
  const type = res.headers.get('content-type') ?? ''
  const reader = res.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.length
    if (size > MAX_BYTES) {
      await reader.cancel()
      break
    }
  }
  const body = Buffer.concat(chunks).toString('utf8')
  const text = /html/i.test(type) || /^\s*<(!doctype|html)/i.test(body) ? htmlToText(body) : body
  return { text, status: res.status, type, finalUrl: res.url || url.href }
}
