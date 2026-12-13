import assert from 'node:assert/strict'
import { afterEach, it } from 'vitest'
import { trackOpenedSession, uiSession } from '../opened-session.mjs'

function appWithOpen(open) {
  const handlers = new Map([['project:open', open]])
  return { handlers, evaluate: async (fn, arg) => fn({ ipcMain: { _invokeHandlers: handlers } }, arg) }
}

afterEach(() => { delete globalThis.__driveOpened })

it('按授权打开作品时，记下的是打开后的项目路径，不是授权对象', async () => {
  const received = []
  const app = appWithOpen(async (...args) => {
    received.push(args)
    return { success: true, project: { id: 'p1', path: 'C:/books/灯塔', sessionLease: 'lease-1' } }
  })
  const event = { sender: { id: 7 } }
  await trackOpenedSession(app)
  await app.handlers.get('project:open')(event, { grantId: 'grant-1' }, 'token', null)
  assert.deepEqual(received, [[event, { grantId: 'grant-1' }, 'token', null]], '原样转给真正的 project:open')
  assert.deepEqual(await uiSession(app), { projectId: 'p1', projectPath: 'C:/books/灯塔', leaseId: 'lease-1' })
})

it('打开失败时不记会话', async () => {
  const app = appWithOpen(async () => ({ success: false, project: null }))
  await trackOpenedSession(app)
  await app.handlers.get('project:open')({}, 'C:/books/灯塔', 'token', null)
  assert.equal(globalThis.__driveOpened, undefined)
})
