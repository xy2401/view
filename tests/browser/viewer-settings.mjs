export async function openViewerSettings(page, name) {
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  await settings.getByRole('button', { name: '预览器', exact: true }).click()
  await settings.getByRole('button', { name, exact: true }).click()
}
