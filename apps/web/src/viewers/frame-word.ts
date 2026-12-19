import { renderAsync } from 'docx-preview'
import { render } from './officeFrame'

render(async (root, file) => {
  await renderAsync(file, root, undefined, {
    renderAltChunks: false,
    ignoreFonts: true,
    useBase64URL: true,
    ignoreLastRenderedPageBreak: false,
    breakPages: true,
  })
  parent.postMessage({
    paragraphs: root.querySelectorAll('article p').length,
    tables: root.querySelectorAll('article table').length,
  }, '*')
})
