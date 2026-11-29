import { describe, expect, it } from 'vitest'
import {
  formatMemoryLimit,
  hasNewOutOfMemoryKill,
  isBelowRecommended,
  memoryLimitChoices,
  memoryLimitGb,
  memoryStatus,
} from './memoryLimit.js'

describe('memory limit', () => {
  it('reads sizes', () => {
    expect(memoryLimitGb('2g')).toBe(2)
    expect(memoryLimitGb('512m')).toBe(0.5)
    expect(memoryLimitGb('1.5G')).toBe(1.5)
    expect(memoryLimitGb('lots')).toBe(0)
  })

  it('formats sizes', () => {
    expect(formatMemoryLimit('2g')).toBe('2 GB')
    expect(formatMemoryLimit('512m')).toBe('512 MB')
  })

  it('offers 1, 2, 4 and 8 GB', () => {
    expect(memoryLimitChoices('2g').map((o) => o.value)).toEqual(['1g', '2g', '4g', '8g'])
  })

  it('keeps a value from a settings file that is not a standard choice', () => {
    const choices = memoryLimitChoices('512m')
    expect(choices[0]).toEqual({ value: '512m', label: '512 MB (custom)' })
    expect(choices).toHaveLength(5)
  })

  it('flags limits under 1 GB only', () => {
    expect(isBelowRecommended('512m')).toBe(true)
    expect(isBelowRecommended('1g')).toBe(false)
    expect(isBelowRecommended('garbage')).toBe(false)
  })
})

describe('terminal memory status', () => {
  it('says native terminals have no limit', () => {
    expect(memoryStatus({ mem_used_mb: 900, mem_limit_mb: 0 }, 'native').text).toBe(
      '900MB · no limit',
    )
  })

  it('shows a docker terminal against its limit, and when it ran out', () => {
    const stats = { mem_used_mb: 300, mem_limit_mb: 512, oom_kills: 0 }
    expect(memoryStatus(stats, 'docker')).toEqual({
      text: '300MB / 512MB',
      outOfMemory: false,
    })
    expect(memoryStatus({ ...stats, oom_kills: 1 }, 'docker')).toEqual({
      text: '300MB / 512MB · 1 program stopped (out of memory)',
      outOfMemory: true,
    })
  })

  it('reports a kill only when the count goes up after the first reading', () => {
    expect(hasNewOutOfMemoryKill(null, { oom_kills: 3 })).toBe(false)
    expect(hasNewOutOfMemoryKill({ oom_kills: 0 }, { oom_kills: 1 })).toBe(true)
    expect(hasNewOutOfMemoryKill({ oom_kills: 1 }, { oom_kills: 1 })).toBe(false)
  })
})
