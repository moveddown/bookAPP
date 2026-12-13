import fs from 'node:fs'
import path from 'node:path'

function normalized(value: string): string {
  const result = path.resolve(value).replace(/^\\\\\?\\/u, '')
  return process.platform === 'win32' ? result.toLocaleLowerCase('en-US') : result
}

function same(left: fs.BigIntStats, right: fs.BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

export function physicalPath(entry: string, info: fs.BigIntStats, pairedLink?: string): boolean {
  const real = fs.realpathSync.native(entry)
  if (normalized(real) === normalized(entry)) return true
  return pairedLink !== undefined && info.nlink === 2n && normalized(real) === normalized(pairedLink)
    && same(fs.lstatSync(real, { bigint: true }), info)
    && normalized(fs.realpathSync.native(path.dirname(entry))) === normalized(path.dirname(entry))
}
