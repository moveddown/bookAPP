const SHELL_READY = '[data-shell-presentation="stage"]'
const STARTUP_NOTICE = '[role="status"].fixed.inset-x-0.top-10'

export async function waitForShell(page, timeout) {
  await page.locator(SHELL_READY).first().waitFor({ state: 'visible', timeout })
}

export async function dismissStartupNotice(page) {
  const acknowledge = page.locator(STARTUP_NOTICE).getByRole('button', { name: '知道了', exact: true })
  if (await acknowledge.isVisible()) await acknowledge.click()
}

const completionToastIgnore = page =>
  page.getByRole('button', { name: '打开查看', exact: true }).locator('xpath=following-sibling::button[1]')

export async function waitForCompletionToast(page) {
  await completionToastIgnore(page).first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {})
}

export async function dismissCompletionToasts(page) {
  await page.waitForFunction(() => {
    const buttons = [...document.querySelectorAll('.pi-toast button + button')]
      .filter(button => ['打开查看', 'Open'].includes(button.previousElementSibling.textContent.trim()))
    for (const button of buttons) {
      if (button.closest('.pi-toast:not([data-exiting])')) button.click()
    }
    return buttons.length === 0
  })
}

export function firstInteractiveControl(page) {
  return page.getByRole('button', { name: '新建作品', exact: true }).or(page.getByRole('dialog').getByRole('button', { name: '知道了', exact: true }))
}

export async function requestWindowClose(app) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close())
}
