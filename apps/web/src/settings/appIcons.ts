export const appIcons = {
  A: { name: '文件预览', src: './assets/view-a.png' },
  D: { name: '媒体瀑布流', src: './assets/view-d.png' },
} as const

export type AppIcon = keyof typeof appIcons
