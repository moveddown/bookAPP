import { describe, expect, it } from 'vitest'
import { usageStatsSetup } from '../setup'

const installed = { packaged: true, userDataOverridden: false, env: {}, platform: 'win32' }
const testEndpoint = (value: string) => ({ AI_NOVEL_USAGE_STATS_TEST_ENDPOINT: value })

describe('usageStatsSetup', () => {
  it('正式安装包发往接收地址，启动两分钟后检查', () => {
    expect(usageStatsSetup(installed)).toEqual({ endpoint: 'https://stats.orz.md/report', startDelayMs: 120_000, platform: 'windows' })
    expect(usageStatsSetup({ ...installed, platform: 'darwin' })?.platform).toBe('macos')
  })

  it.each([
    ['开发运行', { ...installed, packaged: false }],
    ['隔离数据目录', { ...installed, env: { AI_NOVEL_APP_DATA_HOME: 'C:/isolated' } }],
    ['换了用户数据目录', { ...installed, userDataOverridden: true }],
    ['没有安装包的平台', { ...installed, platform: 'linux' }],
  ])('%s不启用', (_case, input) => {
    expect(usageStatsSetup(input)).toBeNull()
  })

  it('测试开关只接受本机假服务器，连隔离环境一起打开', () => {
    const isolated = { packaged: false, userDataOverridden: true, platform: 'win32' }
    expect(usageStatsSetup({ ...isolated, env: { AI_NOVEL_APP_DATA_HOME: 'C:/isolated', ...testEndpoint('http://127.0.0.1:8123/report') } }))
      .toEqual({ endpoint: 'http://127.0.0.1:8123/report', startDelayMs: 500, platform: 'windows' })
    for (const url of ['', 'https://stats.orz.md/report', 'http://127.0.0.1.example.com/report', 'http://192.168.1.2/report']) {
      expect(usageStatsSetup({ ...isolated, env: testEndpoint(url) })).toBeNull()
      expect(usageStatsSetup({ ...installed, env: testEndpoint(url) })).toBeNull()
    }
  })
})
