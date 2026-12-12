// Runs only inside the sandboxed frame. The document never receives access to the app origin.
export function render(renderFile: (container: HTMLElement, file: File) => Promise<void>) {
  const root = document.getElementById('document')!
  let loaded = false
  document.addEventListener(
    'click',
    (event) => {
      if ((event.target as Element)?.closest('a')) event.preventDefault()
    },
    true,
  )
  window.addEventListener('message', async (event) => {
    if (event.source !== parent) return
    if (typeof event.data?.zoom === 'number') {
      root.style.zoom = String(event.data.zoom)
      return
    }
    if (loaded || !(event.data instanceof File)) return
    loaded = true
    try {
      await renderFile(root, event.data)
      parent.postMessage('rendered', '*')
    } catch {
      root.replaceChildren()
      parent.postMessage('failed', '*')
    }
  })
}
