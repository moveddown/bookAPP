import assert from 'node:assert/strict'

export async function trackOpenedSession(app) {
  await app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const original = handlers.get('project:open')
    if (typeof original !== 'function') throw new Error('project:open 未注册，记不下界面会话')
    handlers.set('project:open', async (...args) => {
      const result = await original(...args)
      if (result?.success) globalThis.__driveOpened = { projectId: result.project.id, projectPath: result.project.path, leaseId: result.project.sessionLease }
      return result
    })
  })
}

export async function uiSession(app) {
  const session = await app.evaluate(() => globalThis.__driveOpened)
  assert.ok(session?.leaseId, '记下了界面打开作品的会话')
  return session
}
