import fs from 'node:fs'
import path from 'node:path'
import { vi } from 'vitest'

export type ReportedLink = 'existing' | 'created'

export function withReFsHardLinkNames(reports: ReportedLink = 'existing', moved = new Map<string, string>()): () => void {
  const realpath = fs.realpathSync.native
  const link = fs.linkSync
  const otherLink = new Map<string, string>()
  const linkSpy = vi.spyOn(fs, 'linkSync').mockImplementation(((existing: fs.PathLike, created: fs.PathLike) => {
    link(existing, created)
    const [from, to] = reports === 'existing' ? [created, existing] : [existing, created]
    otherLink.set(path.resolve(String(from)), path.resolve(String(to)))
  }) as typeof fs.linkSync)
  const realpathSpy = vi.spyOn(fs.realpathSync, 'native').mockImplementation(((file: fs.PathLike, options?: unknown) => {
    const movedTo = moved.get(path.resolve(String(file)))
    if (movedTo) return movedTo
    const other = otherLink.get(path.resolve(String(file)))
    if (other && fs.existsSync(other) && fs.lstatSync(String(file)).nlink > 1) return realpath(other)
    return realpath(file, options as fs.EncodingOption)
  }) as typeof fs.realpathSync.native)
  return () => { linkSpy.mockRestore(); realpathSpy.mockRestore() }
}
