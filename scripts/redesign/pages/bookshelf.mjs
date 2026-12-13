export async function createProject(page, name) {
  await page.getByRole('button', { name: '新建作品', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建作品', exact: true })
  await dialog.getByRole('textbox').first().fill(name)
  await dialog.getByRole('button', { name: '选择', exact: true }).click()
  await dialog.getByRole('button', { name: '创建作品', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
}
