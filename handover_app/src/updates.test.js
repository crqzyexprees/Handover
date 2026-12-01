import { describe, expect, it } from 'vitest'
import { canSelfUpdate, downloadProgress, updateErrorText } from './updates.js'

describe('downloadProgress', () => {
  it('reports the downloaded fraction', () => {
    const seen = []
    const onEvent = downloadProgress((p) => seen.push(p))
    onEvent({ event: 'Started', data: { contentLength: 200 } })
    onEvent({ event: 'Progress', data: { chunkLength: 50 } })
    onEvent({ event: 'Progress', data: { chunkLength: 150 } })
    onEvent({ event: 'Finished' })
    expect(seen).toEqual([0, 0.25, 1, 1])
  })

  it('reports null while the size is unknown', () => {
    const seen = []
    const onEvent = downloadProgress((p) => seen.push(p))
    onEvent({ event: 'Started', data: {} })
    onEvent({ event: 'Progress', data: { chunkLength: 10 } })
    expect(seen).toEqual([null, null])
  })
})

describe('updateErrorText', () => {
  it('explains a bad signature and a missing manifest', () => {
    expect(updateErrorText('signature verification failed')).toMatch(/wasn't installed/)
    expect(updateErrorText(new Error('Could not fetch a valid release JSON: 404'))).toMatch(/GitHub/)
    expect(updateErrorText('network down')).toBe('network down')
  })
})

it('never offers updates outside the desktop app', async () => {
  expect(await canSelfUpdate()).toBe(false)
})
