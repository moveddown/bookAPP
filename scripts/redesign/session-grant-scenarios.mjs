import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { chooseProjectDirectoryGrant } from '../project-directory-grant.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { seedStageSample } from './scenarios.mjs'

export const SESSION_GRANT_SCENARIOS = {
  'session-grant-open': { model: false, setup: context => seedStageSample(context, { open: false }), run: async ({ app, page, invoke, samplePath }) => {
    await trackOpenedSession(app)
    const grant = await chooseProjectDirectoryGrant(app, page, samplePath, 'project-open')
    const opened = await invoke(page, 'project:open', { grantId: grant.grantId }, randomUUID(), null)
    assert.equal(opened.success, true, opened.error)
    const session = await uiSession(app)
    assert.equal(session.projectPath, opened.project.path, '授权打开后记下的是项目路径')
    const latest = await invoke(page, 'db:draft-get-latest', 3, session.projectPath, session)
    assert.equal(latest?.chapterNumber, 3, `用记下的会话读得到第 3 章草稿：${JSON.stringify(latest)}`)
    return { samplePath, recorded: session.projectPath }
  } },
}
