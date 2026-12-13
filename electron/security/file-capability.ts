import type { SecureFileCapability } from './windows-safe-file-system'

export function childFileCapability(
  parent: SecureFileCapability,
  name: string,
): SecureFileCapability {
  return {
    rootPath: parent.rootPath,
    relativePath: parent.relativePath ? `${parent.relativePath}\\${name}` : name,
    rootIdentity: parent.rootIdentity,
  }
}
