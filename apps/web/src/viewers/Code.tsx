import { useEffect, useState } from 'react'
import DOMPurify from 'dompurify'

export default function Code({ text, name }: { text: string; name: string }) {
  const [html, setHtml] = useState('')
  useEffect(() => {
    const worker = new Worker(new URL('./code.worker.ts', import.meta.url), { type: 'module' })
    const timer = setTimeout(() => worker.terminate(), 4000)
    worker.onmessage = ({ data }) => {
      setHtml(DOMPurify.sanitize(data, { ALLOWED_TAGS: ['span'], ALLOWED_ATTR: ['class'] }))
      worker.terminate()
    }
    worker.postMessage({ text, extension: name.split('.').at(-1)?.toLowerCase() })
    return () => {
      worker.terminate()
      clearTimeout(timer)
    }
  }, [name, text])
  return html ? (
    <pre className="source-code" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <pre>{text}</pre>
  )
}
