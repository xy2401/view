import { isPageLayout, type PageLayout } from './progress'
import { readSpreadPreferences } from './spreadPreferences'
import { readViewerSettings } from './viewerSettings'

function readZoom(value: unknown) {
  return typeof value === 'number' && value >= 0.5 && value <= 3 && Number.isInteger(value * 4) ? value : 1
}

export function readPdfPreferences(value = readViewerSettings('pdf')) {
  const { layout, fit, rotation, paneZoom, screenZoom } = value
  return {
    layout: isPageLayout(layout) ? layout : 'auto' as PageLayout,
    ...readSpreadPreferences(value),
    fit: fit === 'page' || fit === 'width' ? fit : undefined,
    rotation: rotation === 90 || rotation === 180 || rotation === 270 ? rotation : 0,
    paneZoom: readZoom(paneZoom),
    screenZoom: readZoom(screenZoom),
  }
}

function savedEpub() {
  const saved = readViewerSettings('epub')
  try {
    // Older builds stored typography and speech separately from page layout.
    return { ...JSON.parse(localStorage.getItem('view.reader.v1') || '{}'), ...saved }
  } catch {
    return saved
  }
}

export function readEpubPreferences(value: Record<string, unknown> = savedEpub()) {
  return {
    ...readSpreadPreferences(value),
    size: typeof value.size === 'number' && Number.isInteger(value.size) ? Math.max(13, Math.min(32, value.size)) : 18,
    theme: value.theme === 'paper' || value.theme === 'sepia' || value.theme === 'night' ? value.theme : 'auto',
    serif: value.serif !== false,
    spacing: value.spacing === 1.5 || value.spacing === 2.1 ? value.spacing : 1.8,
    voiceURI: typeof value.voiceURI === 'string' ? value.voiceURI : '',
    layout: isPageLayout(value.layout) ? value.layout : 'auto' as PageLayout,
    flow: value.flow === 'paged' ? 'paged' : 'scroll',
  }
}
