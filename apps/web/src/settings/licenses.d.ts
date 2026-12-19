declare module 'virtual:view-licenses' {
  export interface LicenseInfo {
    license: string
    files: { name: string; text: string }[]
  }

  export interface Library extends LicenseInfo {
    name: string
    version: string
    kind: 'direct' | 'indirect' | 'resource'
    targets: ('web' | 'desktop')[]
    purpose?: string
    requiredBy?: string[]
  }

  const catalog: {
    version: string
    project: LicenseInfo
    components: Library[]
  }
  export default catalog
}
