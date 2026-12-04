import { describe, expect, it } from 'vitest'
import { findCountLabel, findDecorations, mixColors } from './terminalFind.js'

describe('terminal find', () => {
  it('mixes colors', () => {
    expect(mixColors('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixColors('#000', '#fff', 1)).toBe('#ffffff')
    // Anything that isn't hex falls back to the defaults.
    expect(mixColors('rgba(0,0,0,0.5)', 'red', 0)).toBe('#1e1e1e')
  })

  it('builds decorations in #rrggbb from the theme', () => {
    const d = findDecorations({ background: '#000000', yellow: '#ffff00' })
    expect(d.activeMatchBorder).toBe('#ffff00')
    expect(d.matchBackground).toBe('#4d4d00')
    for (const value of Object.values(d)) expect(value).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('labels the count', () => {
    expect(findCountLabel('', { resultIndex: 0, resultCount: 3 })).toBe('')
    expect(findCountLabel('x', { resultIndex: -1, resultCount: 0 })).toBe('No results')
    expect(findCountLabel('x', { resultIndex: 2, resultCount: 12 })).toBe('3 of 12')
    expect(findCountLabel('x', { resultIndex: -1, resultCount: 1000 })).toBe('1000+ matches')
  })
})
