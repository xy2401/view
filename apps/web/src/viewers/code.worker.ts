import hljs from 'highlight.js/lib/common'

self.onmessage = ({ data: { text, extension } }) => {
  const aliases: Record<string, string> = {
    cc: 'cpp',
    h: 'c',
    htm: 'xml',
    html: 'xml',
    xht: 'xml',
    xhtml: 'xml',
    ncx: 'xml',
    opf: 'xml',
    rels: 'xml',
    mjs: 'javascript',
    jsx: 'javascript',
    tsx: 'typescript',
    sh: 'bash',
    toml: 'ini',
    yml: 'yaml',
  }
  const language = aliases[extension] || extension
  if (hljs.getLanguage(language))
    self.postMessage(hljs.highlight(text, { language, ignoreIllegals: true }).value)
}
