import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { listEntries, type Entry, type LocationRef, type Place } from '../sources'
import { folderError } from '../sources/folder'
import { compareEntries, initialQuery, type FileOrder } from '../sources/fileQuery'

export type Branch = { open: boolean; children?: Entry[]; error?: string }
export type TreeRow = {
  entry: Entry
  parents: LocationRef[]
  branch?: Branch
  siblings: Entry[]
  result?: boolean
}

export function useTree(
  place: Place | undefined,
  entries: Entry[],
  onUnauthorized: () => void,
  { sort, descending }: FileOrder,
) {
  const [branches, setBranches] = useState(new Map<string, Branch>())
  const snapshots = useRef(new WeakMap<Entry[], Map<string, Branch>>())
  const prior = useRef(entries)
  useLayoutEffect(() => {
    const saved = snapshots.current.get(entries)
    if (prior.current !== entries && saved && !branches.size) setBranches(saved)
    else if (entries.length && branches.size)
      snapshots.current.set(entries, new Map([...branches].filter(([, b]) => b.children)))
    prior.current = entries
  }, [entries, branches])
  const active = useRef(new Map<string, AbortController>())
  const scan = useRef<AbortController | null>(null)
  const [scanning, setScanning] = useState(false)

  const stop = useCallback(() => {
    scan.current?.abort()
    scan.current = null
    for (const request of active.current.values()) request.abort()
    active.current.clear()
    setScanning(false)
    setBranches(
      (prev) => new Map([...prev].filter(([, branch]) => branch.children || branch.error)),
    )
  }, [])
  const clear = useCallback(() => {
    stop()
    setBranches(new Map())
  }, [stop])
  // Navigation and inline expansion share the latest listing. Keep the disclosure state
  // when revisiting a parent, but never resurrect a failed or superseded read.
  const remember = useCallback((url: string, children?: Entry[]) => {
    setBranches((prev) => {
      const branch = prev.get(url)
      if (!branch || (branch.children === children && !branch.error)) return prev
      const next = new Map(prev)
      if (children) next.set(url, { open: branch.open, children })
      else next.delete(url)
      return next
    })
  }, [])
  useEffect(
    () => () => {
      scan.current?.abort()
      for (const request of active.current.values()) request.abort()
    },
    [],
  )

  const rows = useMemo(() => {
    const result: TreeRow[] = []
    // Folder scans and expanded branches already arrive in the default order.
    const compare =
      sort === initialQuery.sort && descending === initialQuery.descending
        ? null
        : compareEntries({ sort, descending })
    const visit = (items: Entry[], parents: LocationRef[]) => {
      for (const entry of compare ? [...items].sort(compare) : items) {
        const branch = entry.directory ? branches.get(entry.url) : undefined
        result.push({ entry, parents, branch, siblings: items })
        if (branch?.open && branch.children) visit(branch.children, [...parents, entry])
      }
    }
    visit(entries, [])
    return result
  }, [branches, entries, sort, descending])

  function update(url: string, branch: Branch) {
    setBranches((prev) => new Map(prev).set(url, branch))
  }
  async function expand(entry: Entry, refresh = false): Promise<Entry[]> {
    const url = entry.url
    if (!place || active.current.has(url)) return []
    const cached = branches.get(url)?.children
    if (cached && !refresh) {
      update(url, { open: true, children: cached })
      return cached
    }
    const controller = new AbortController()
    active.current.set(url, controller)
    update(url, { open: true })
    try {
      const children = await listEntries(place, url, controller.signal)
      if (controller.signal.aborted) return []
      update(url, { open: true, children })
      return children
    } catch (err) {
      if (!controller.signal.aborted) {
        if (
          place.kind === 'hosted' &&
          err instanceof Error &&
          'status' in err &&
          err.status === 401
        )
          onUnauthorized()
        else update(url, { open: true, error: folderError(err) })
      }
      return []
    } finally {
      if (active.current.get(url) === controller) active.current.delete(url)
    }
  }
  function toggle(entry: Entry) {
    const branch = branches.get(entry.url)
    if (branch?.open) {
      if (scan.current) stop()
      active.current.get(entry.url)?.abort()
      active.current.delete(entry.url)
      update(entry.url, { open: false, children: branch.children })
    } else void expand(entry, true)
  }
  // Only traverse descendants on explicit request. Bound concurrent directory reads on remote sources.
  async function expandLevels(roots: Entry[], depth: number, refresh = false) {
    if (scan.current || !place) return
    const controller = new AbortController()
    scan.current = controller
    setScanning(true)
    try {
      let level = roots.filter((e) => e.directory)
      for (let n = 0; n < depth && level.length && !controller.signal.aborted; n++) {
        const next: Entry[] = []
        for (let i = 0; i < level.length && !controller.signal.aborted; i += 4) {
          const groups = await Promise.all(
            level.slice(i, i + 4).map((entry) => expand(entry, refresh)),
          )
          for (const group of groups)
            for (const child of group) if (child.directory) next.push(child)
        }
        level = next
      }
    } finally {
      if (scan.current === controller) {
        scan.current = null
        setScanning(false)
      }
    }
  }
  function refreshOpen() {
    if (scanning) return
    const open = rows.filter((row) => row.branch?.open).map((row) => row.entry)
    if (open.length) void expandLevels(open, 1, true)
  }
  return { rows, branches, clear, stop, toggle, expandLevels, scanning, remember, refreshOpen }
}
