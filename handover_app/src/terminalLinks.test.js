import { describe, expect, it, vi } from 'vitest'
import { isWebUrl, linkCallbacks, shouldOpenLink } from './terminalLinks.js'

describe('terminal links', () => {
  it('accepts only http and https', () => {
    expect(isWebUrl('https://example.com/a?b=1')).toBe(true)
    expect(isWebUrl('http://localhost:3000')).toBe(true)
    expect(isWebUrl('file:///etc/passwd')).toBe(false)
    expect(isWebUrl('javascript:alert(1)')).toBe(false)
    expect(isWebUrl('vscode://file/x')).toBe(false)
    expect(isWebUrl('not a url')).toBe(false)
  })

  it('opens only on Ctrl (or Cmd) click', () => {
    expect(shouldOpenLink({ ctrlKey: true }, 'https://a.dev')).toBe(true)
    expect(shouldOpenLink({ metaKey: true }, 'https://a.dev')).toBe(true)
    expect(shouldOpenLink({}, 'https://a.dev')).toBe(false)
    expect(shouldOpenLink({ ctrlKey: true }, 'file:///x')).toBe(false)
  })

  it('opens through the given opener and shows a hint while hovered', () => {
    const element = { title: '', removeAttribute: vi.fn(function () { this.title = '' }) }
    const open = vi.fn()
    const links = linkCallbacks(() => element, open)
    links.activate({ ctrlKey: false }, 'https://a.dev')
    expect(open).not.toHaveBeenCalled()
    links.activate({ ctrlKey: true, preventDefault() {} }, 'https://a.dev')
    expect(open).toHaveBeenCalledWith('https://a.dev')
    links.hover({}, 'https://a.dev')
    expect(element.title).toBe('Ctrl+click to open: https://a.dev')
    links.leave()
    expect(element.removeAttribute).toHaveBeenCalledWith('title')
  })
})
