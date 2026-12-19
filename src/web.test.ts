import { describe, expect, it } from 'vitest'
import { htmlToText, parseUrl } from './web'

describe('web_fetch helpers', () => {
  it('turns a page into readable text with headings and links', () => {
    const html = `<html><head><title>Docs &amp; more</title><script>evil()</script></head><body>
      <nav><a href="/">Home</a></nav>
      <h2>Install</h2><p>Run <code>npm i</code> &mdash; done.</p>
      <ul><li>one</li><li><a href="https://x.dev/a">two</a></li></ul>
      <footer>legal</footer></body></html>`
    const text = htmlToText(html)
    expect(text.startsWith('# Docs & more')).toBe(true)
    expect(text).toContain('## Install')
    expect(text).toContain('- [two](https://x.dev/a)')
    expect(text).not.toContain('evil')
    expect(text).not.toContain('legal')
    expect(text).not.toContain('Home')
  })

  it('accepts only http and https', () => {
    expect(parseUrl('https://example.com/x')).toBeInstanceOf(URL)
    expect(parseUrl('file:///etc/passwd')).toBe('Only http and https URLs can be fetched.')
    expect(typeof parseUrl('not a url')).toBe('string')
  })
})
