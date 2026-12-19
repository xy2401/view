export const engineNames = {
  browser: '浏览器',
  hardware: 'mpv 硬解',
  software: 'mpv 软解',
}
export type VideoEngine = keyof typeof engineNames
export type VideoOrder = readonly VideoEngine[]
export const defaultVideoOrder: VideoOrder = Object.keys(engineNames) as VideoEngine[]

export function readVideoOrder(value: unknown): VideoOrder {
  if (!Array.isArray(value)) return defaultVideoOrder
  // Retain the user's ranking and append any engines absent from older settings.
  const known = value.filter((v): v is VideoEngine => defaultVideoOrder.includes(v))
  return [...new Set([...known, ...defaultVideoOrder])]
}

export function formatVideoOrder(order: VideoOrder) {
  return order.map((engine) => engineNames[engine]).join(' → ')
}
