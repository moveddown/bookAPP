import { afterEach, describe, expect, it, vi } from 'vitest'

import { ignoreFailure, ignoreFailureSync, parseJsonOrUndefined } from '../ignore-failure'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ignoreFailure', () => {
  it('returns the result when the work succeeds without logging', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    await expect(ignoreFailure('unused', async () => 7)).resolves.toBe(7)
    expect(warn).not.toHaveBeenCalled()
  })

  it('logs the named reason with the error and resolves undefined when the work fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const failure = new Error('database is locked')

    await expect(ignoreFailure('draft list refresh failed', async () => { throw failure })).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith('[ignored] draft list refresh failed', failure)
  })
})

describe('ignoreFailureSync', () => {
  it('returns the result synchronously and logs only when the work throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const failure = new Error('storage is disabled')

    expect(ignoreFailureSync('unused', () => false)).toBe(false)
    expect(warn).not.toHaveBeenCalled()
    expect(ignoreFailureSync('preference unavailable', () => { throw failure })).toBeUndefined()
    expect(warn).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith('[ignored] preference unavailable', failure)
  })
})

describe('parseJsonOrUndefined', () => {
  it('parses valid JSON without logging', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    expect(parseJsonOrUndefined('{"projects":[]}', 'unused')).toEqual({ projects: [] })
    expect(parseJsonOrUndefined('null', 'unused')).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })

  it('logs only the named reason and returns undefined for malformed text', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    expect(parseJsonOrUndefined('sk-live-SECRET {"projects":', 'unreadable draft ledger: config')).toBeUndefined()
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0]).toEqual(['[ignored] unreadable draft ledger: config'])
  })
})
