import fs from 'node:fs'
import path from 'node:path'

function normalizedProjectPath(projectPath: string): string {
  return path.resolve(projectPath).toLocaleLowerCase('en-US')
}

export function assertExpectedProjectPath(
  currentProjectPath: string | null,
  expectedProjectPath?: string,
): void {
  if (!expectedProjectPath) return
  if (
    !currentProjectPath
    || normalizedProjectPath(currentProjectPath) !== normalizedProjectPath(expectedProjectPath)
  ) {
    throw new Error('PROJECT_CONTEXT_CHANGED')
  }
}

export function assertRequiredExpectedProjectPath(
  currentProjectPath: string | null,
  expectedProjectPath: string | undefined,
): asserts expectedProjectPath is string {
  if (!expectedProjectPath) {
    throw new Error('PROJECT_CONTEXT_REQUIRED')
  }
  assertExpectedProjectPath(currentProjectPath, expectedProjectPath)
}

function assertContainedPath(root: string, target: string): void {
  const relative = path.relative(root, target)
  if (
    relative === '..'
    || relative.startsWith(`..${path.sep}`)
    || path.isAbsolute(relative)
  ) {
    throw new Error('PROJECT_FILE_OUTSIDE_PROJECT')
  }
}

function canonicalPath(filePath: string): string {
  return fs.realpathSync.native(filePath)
}

function canonicalWritableTarget(filePath: string): string {
  let existingAncestor = path.resolve(filePath)
  const missingSegments: string[] = []
  while (!fs.existsSync(existingAncestor)) {
    const parent = path.dirname(existingAncestor)
    if (parent === existingAncestor) {
      throw new Error('PROJECT_FILE_PARENT_UNRESOLVABLE')
    }
    missingSegments.unshift(path.basename(existingAncestor))
    existingAncestor = parent
  }
  return path.resolve(canonicalPath(existingAncestor), ...missingSegments)
}

export function assertProjectFilePath(
  filePath: string,
  expectedProjectPath: string,
  mode: 'existing' | 'writable' = 'existing',
): void {
  assertContainedPath(path.resolve(expectedProjectPath), path.resolve(filePath))
  const root = canonicalPath(expectedProjectPath)
  const target = mode === 'existing'
    ? canonicalPath(filePath)
    : canonicalWritableTarget(filePath)
  assertContainedPath(root, target)
}
