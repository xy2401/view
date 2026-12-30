import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, FolderTree, Search, Square, X } from 'lucide-react'
import { AppSelect } from '../AppSelect'
import { listEntries, type Entry, type Place } from '../sources'
import {
  compareEntries,
  fields,
  initialQuery,
  matchQuery,
  types,
  type FileQuery,
  type ObservedKinds,
} from '../sources/fileQuery'
import type { TreeRow } from './useTree'

interface SearchState {
  root?: string
  results: TreeRow[]
  scanning: boolean
  skipped: number
  stopped: boolean
}

const empty: SearchState = { results: [], scanning: false, skipped: 0, stopped: false }

// Scan once per scope. Editing the search text or changing sort order should
// only filter the in-memory results, never start another network traversal.
export function useFileSearch(
  place: Place | undefined,
  root: string | undefined,
  entries: Entry[],
  listedVersion: number,
  tree: TreeRow[],
  query: FileQuery,
  observed: ObservedKinds,
  onUnauthorized: () => void,
) {
  const [state, setState] = useState<SearchState>(empty)
  const stop = useRef<() => void>(() => {})
  const active = query.recursive || !!query.text.trim() || query.kind !== 'all'
  useEffect(() => {
    if (!root || !place || !query.recursive || !entries.length) {
      setState(empty)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const pending: Entry[][] = []
    const seen = new Set([root])
    const results: TreeRow[] = []
    let skipped = 0
    function collect(items: Entry[], parents: Entry[]) {
      for (const entry of items) {
        if (seen.has(entry.url)) continue
        seen.add(entry.url)
        if (parents.length) results.push({ entry, parents, siblings: items, result: true })
        if (entry.directory) pending.push([...parents, entry])
      }
    }
    const publish = (scanning: boolean, stopped = false) =>
      setState({ root, results: [...results], skipped, scanning, stopped })
    stop.current = () => {
      controller.abort()
      publish(false, true)
    }
    async function scan(source: Place) {
      collect(entries, [])
      let offset = 0,
        lastUpdate = -Infinity
      while (offset < pending.length) {
        if (performance.now() - lastUpdate > 100) {
          publish(true)
          lastUpdate = performance.now()
        }
        const batch = pending.slice(offset, offset + 4)
        offset += batch.length
        const groups = await Promise.all(
          batch.map(async (parents) => {
            try {
              return await listEntries(source, parents.at(-1)!.url, signal)
            } catch (error) {
              if (
                !signal.aborted &&
                source.kind === 'hosted' &&
                error instanceof Error &&
                'status' in error &&
                error.status === 401
              ) {
                controller.abort()
                onUnauthorized()
              }
              skipped++
              return []
            }
          }),
        )
        if (signal.aborted) return
        groups.forEach((items, i) => collect(items, batch[i]))
      }
      publish(false)
    }
    void scan(place)
    return () => controller.abort()
  }, [root, place, entries, listedVersion, query.recursive, onUnauthorized])

  const current = query.recursive && state.root === root ? state : empty
  const rows = useMemo(() => {
    if (!active) return tree
    const matches = matchQuery(query, observed)
    const next = tree
      .filter((r) => !r.parents.length && matches(r.entry))
      .map((r) => ({ ...r, result: true, branch: undefined }) as TreeRow)
    if (current.results.length) {
      for (const row of current.results) if (matches(row.entry)) next.push(row)
      const compare = compareEntries(query)
      next.sort((a, b) => compare(a.entry, b.entry))
    }
    return next
  }, [active, tree, query, current.results, observed])
  // A restored recursive search has one render before the scan effect starts.
  const starting = query.recursive && !!entries.length && state.root !== root
  return { ...current, rows, active, starting, stop: () => stop.current() }
}

export function FileFilters({
  query,
  change,
  search,
}: {
  query: FileQuery
  change: (next: FileQuery) => void
  search: ReturnType<typeof useFileSearch>
}) {
  const input = useRef<HTMLInputElement>(null)
  const update = (patch: Partial<FileQuery>) => change({ ...query, ...patch })
  const reset = () => update({ text: '', kind: initialQuery.kind, recursive: false })
  useEffect(() => {
    function focus(e: KeyboardEvent) {
      if (
        !(e.ctrlKey || e.metaKey) ||
        e.key.toLowerCase() !== 'f' ||
        !input.current?.offsetWidth ||
        document.querySelector('dialog[open]') ||
        input.current.closest('[inert]')
      )
        return
      e.preventDefault()
      input.current.select()
      input.current.focus()
    }
    window.addEventListener('keydown', focus)
    return () => window.removeEventListener('keydown', focus)
  }, [])
  return (
    <>
      <section className="file-filters" aria-label="文件搜索与排序">
        <div className="file-search">
          <Search />
          <input
            ref={input}
            aria-label="搜索文件"
            type="search"
            placeholder={query.recursive ? '含子目录' : '搜索文件'}
            title={query.recursive ? '搜索当前目录及子目录（Ctrl+F）' : '搜索当前目录（Ctrl+F）'}
            value={query.text}
            onChange={(e) => update({ text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                reset()
                input.current?.blur()
              }
            }}
          />
          <button
            className="scope-toggle"
            title="包含子目录"
            aria-label="搜索包含子目录"
            aria-pressed={query.recursive}
            onClick={() => update({ recursive: !query.recursive })}
          >
            <FolderTree />
          </button>
        </div>
        <AppSelect
          aria-label="筛选文件类型"
          title={types[query.kind]}
          value={query.kind}
          onChange={(e) => update({ kind: e.target.value as FileQuery['kind'] })}
        >
          {Object.entries(types).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </AppSelect>
        <div className="file-sort">
          <AppSelect
            aria-label="排序依据"
            title={fields[query.sort]}
            value={query.sort}
            onChange={(e) => update({ sort: e.target.value as FileQuery['sort'] })}
          >
            {Object.entries(fields).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </AppSelect>
          <button
            aria-label={query.descending ? '切换为升序' : '切换为降序'}
            title={query.descending ? '当前降序' : '当前升序'}
            onClick={() => update({ descending: !query.descending })}
          >
            {query.descending ? <ArrowDown /> : <ArrowUp />}
          </button>
        </div>
      </section>
      {search.active && (
        <div className="filter-status">
          <span role="status">
            {search.rows.length} 项匹配{query.recursive && ' · 含子目录'}
            {search.scanning && ' · 搜索中…'}
            {search.stopped && ' · 已停止'}
            {search.skipped > 0 && ' · 跳过 ' + search.skipped + ' 个目录'}
          </span>
          {search.scanning && (
            <button onClick={search.stop}>
              <Square />
              停止搜索
            </button>
          )}
          <button onClick={reset}>
            <X />
            清除筛选
          </button>
        </div>
      )}
    </>
  )
}
