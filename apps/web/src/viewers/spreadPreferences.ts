export const maxSpreadGap = 32

export function readSpreadPreferences(value: Record<string, unknown>) {
  const { gap, cover, crop } = value
  return {
    gap: typeof gap === 'number' && Number.isInteger(gap) && gap >= 0 && gap <= maxSpreadGap ? gap : 0,
    cover: cover !== false,
    crop: crop === true,
  }
}

export type SpreadPreferences = ReturnType<typeof readSpreadPreferences>

export function pictureSpread(value: Record<string, unknown>) {
  return { spread: value.spread === true, ...readSpreadPreferences(value) }
}
