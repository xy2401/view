export const defaultCoverRules: string
export const maxCoverRulesLength: number
export function coverRules(value: unknown): string
export function archiveCandidates(names: string[], rules?: string): number[]
export function coverCandidates<T>(
  photos: T[],
  rules: string,
  fallback: T[],
  nameOf: (photo: T) => string,
): T[]
