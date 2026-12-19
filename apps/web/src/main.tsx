import { createRoot } from 'react-dom/client'
import App from './App'
import './style.css'

const diagnostics = window.viewDesktop?.diagnostics
if (diagnostics) {
  // Do not send error messages, stack traces, source URLs or rejected values.
  window.addEventListener('error', (event) => {
    void diagnostics.report('error', event.lineno, event.colno).catch(() => {})
  })
  window.addEventListener('unhandledrejection', () => {
    void diagnostics.report('rejection').catch(() => {})
  })
}

createRoot(document.getElementById('root')!).render(<App />)
