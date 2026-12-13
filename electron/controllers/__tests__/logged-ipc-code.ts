import { expect, vi } from 'vitest'

export function expectLoggedCode(code: string): void {
  expect(vi.mocked(console.error)).toHaveBeenLastCalledWith(expect.stringContaining('抛出未登记的错误'), expect.objectContaining({ message: code }))
}
