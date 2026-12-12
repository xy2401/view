import { init } from 'pptx-preview'
import { render } from './officeFrame'

render(async (root, file) => {
  const slides = init(root, { width: 800, height: 450, mode: 'list' })
  await slides.preview(await file.arrayBuffer())
})
