import { useMemo } from 'react'
import { Marked } from 'marked'
import DOMPurify from 'dompurify'

// Reading an untrusted document must not load embedded URLs or navigate out of View.
const markdown = new Marked({
  renderer: {
    html: () => '',
    image: ({ text }) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;'),
    link({ tokens }) {
      return this.parser.parseInline(tokens)
    },
    checkbox: ({ checked }) => (checked ? '☑ ' : '☐ '),
  },
})
export default function Markdown({ text }: { text: string }) {
  const html = useMemo(
    () =>
      DOMPurify.sanitize(markdown.parse(text, { async: false }), {
        ALLOWED_TAGS: [
          'h1',
          'h2',
          'h3',
          'h4',
          'h5',
          'h6',
          'p',
          'br',
          'hr',
          'blockquote',
          'pre',
          'code',
          'strong',
          'em',
          'del',
          'ol',
          'ul',
          'li',
          'table',
          'thead',
          'tbody',
          'tr',
          'th',
          'td',
        ],
        ALLOWED_ATTR: [],
        ALLOW_DATA_ATTR: false,
      }),
    [text],
  )
  return <article className="markdown" dangerouslySetInnerHTML={{ __html: html }} />
}
