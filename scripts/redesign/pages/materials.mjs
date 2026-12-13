async function confirmSend(page) {
  await page.getByRole('button', { name: '发送并提取', exact: true }).click()
}

export async function importCharacterCards(page, source) {
  await page.getByRole('button', { name: '粘贴 / 导入角色卡' }).first().click()
  await page.getByLabel('角色卡全文').fill(source)
  await page.getByRole('button', { name: 'AI 提取并预览' }).click()
  await confirmSend(page)
}
