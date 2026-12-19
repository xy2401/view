import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronRight, Folder, FolderOpen } from 'lucide-react'
import { SourceError, type Entry, type LocationRef, type Place } from '../sources'
import { folderError, listFolders, savedFolder } from '../sources/folder'
import { treeFolders } from '../sources/archive'
import { addressOf, type Directory } from './navigation'
import type { FavoriteMenuHandler } from './Favorites'
import type { Branch as InlineBranch } from './useTree'

type Tree = {
  place: Place
  visible: boolean
  // The selected path belongs to the sidebar. Only currentUrl owns the main listing.
  trail?: LocationRef[]
  currentUrl?: string
  entries?: Entry[]
  error?: string
  branches?: ReadonlyMap<string, InlineBranch>
  onOpen: (directory: Directory) => void
  onMenu?: FavoriteMenuHandler
  onUnauthorized: () => void
}

type Listing = { folders: LocationRef[]; error?: string; needsLogin?: boolean }
const pageSize = 64

// Keep the directory names when the main pane moves on. Expansion in either
// pane is independent, but an already loaded listing can feed both panes.
function useFolders(tree: Tree, url: string, open: boolean, ancestor: boolean) {
  const { place, onUnauthorized } = tree
  const current = tree.currentUrl === url
  const inline = tree.branches?.get(url)
  const source = current ? tree.entries : inline?.children
  const error = current ? tree.error : undefined
  const [listing, setListing] = useState<Listing>()
  useLayoutEffect(() => {
    if (!open) return
    if (source) setListing({ folders: treeFolders(place, source) })
    else if (error) setListing({ folders: [], error })
  }, [open, source, error, place])

  const pending = inline?.open && !inline.children && !inline.error
  useEffect(() => {
    if (!open || current || source || pending || listing) return
    const cached = ancestor && place.kind === 'local' && savedFolder(place, url)
    if (cached) {
      setListing({ folders: treeFolders(place, cached) })
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    void listFolders(place, url, signal)
      .then((folders) => {
        if (!signal.aborted) setListing({ folders })
      })
      .catch((err) => {
        if (signal.aborted) return
        if (place.kind === 'hosted' && err instanceof SourceError && err.status === 401)
          return onUnauthorized()
        setListing({
          folders: [],
          error: folderError(err),
          needsLogin: place.kind === 'webdav' && err instanceof SourceError && err.status === 401,
        })
      })
    return () => controller.abort()
  }, [open, current, source, pending, listing, place, url, ancestor, onUnauthorized])
  return { listing, reset: () => setListing(undefined) }
}

function Branch({ tree, path, visible }: { tree: Tree; path: LocationRef[]; visible: boolean }) {
  const item = path.at(-1)!
  const depth = path.length - 1
  const onPath = tree.trail?.[depth]?.url === item.url
  const selected = onPath && tree.trail?.length === path.length
  const next = onPath ? tree.trail?.[depth + 1] : undefined
  const [open, setOpen] = useState(onPath)
  const [limit, setLimit] = useState(pageSize)
  const label = useRef<HTMLButtonElement>(null)
  const revealed = useRef<Tree['trail']>(undefined)
  const { listing, reset } = useFolders(tree, item.url, open && visible, !!next)
  const empty = !!listing && !listing.error && !listing.folders.length && !next
  const expanded = open && !empty
  const directory = { place: tree.place, trail: path }

  useLayoutEffect(() => {
    if (onPath) setOpen(true)
  }, [tree.trail, onPath])
  useLayoutEffect(() => {
    if (!selected || !visible || revealed.current === tree.trail) return
    revealed.current = tree.trail
    label.current?.scrollIntoView({ block: 'nearest' })
  }, [tree.trail, selected, visible])

  function toggle() {
    if (open) {
      reset()
      setLimit(pageSize)
    }
    setOpen(!open)
  }

  function horizontal(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const row = event.currentTarget
    switch (event.key) {
      case 'ArrowRight':
        if (!expanded && !empty) toggle()
        else row.nextElementSibling?.querySelector<HTMLButtonElement>('.sidebar-place')?.focus()
        break
      case 'ArrowLeft':
        if (expanded) toggle()
        else
          row
            .closest('[role="group"]')
            ?.previousElementSibling?.querySelector<HTMLButtonElement>('.sidebar-place')
            ?.focus()
        break
      default:
        return
    }
    event.preventDefault()
  }

  const folders = listing?.folders.slice(0, limit) ?? []
  // Manual location can land beyond the first page or under an unreadable parent.
  if (next && !folders.some((child) => child.url === next.url)) folders.push(next)
  const action = (expanded ? '收起目录树 ' : '展开目录树 ') + item.name
  return (
    <div
      role="treeitem"
      aria-label={item.name}
      aria-expanded={empty ? undefined : expanded}
      aria-selected={selected}
    >
      <div
        className="tree-row"
        onKeyDown={horizontal}
        onContextMenu={(event) => tree.onMenu?.(event, item.url)}
        style={{ paddingLeft: `min(${depth * 14}px, 35%)` }}
      >
        {empty ? (
          <span className="tree-toggle" />
        ) : (
          <button
            className="tree-toggle"
            tabIndex={-1}
            aria-label={action}
            title={action}
            aria-expanded={expanded}
            onClick={toggle}
          >
            <ChevronRight />
          </button>
        )}
        <button
          ref={label}
          className="sidebar-place"
          aria-current={selected && tree.currentUrl === item.url ? 'page' : undefined}
          tabIndex={selected || (onPath && !expanded) || (!tree.trail && !depth) ? 0 : -1}
          title={addressOf(directory)}
          onClick={() => tree.onOpen(directory)}
        >
          {expanded ? <FolderOpen /> : <Folder />}
          <span>{item.name}</span>
        </button>
      </div>
      {expanded && (
        <div role="group">
          {!listing && !next && (
            <small className="tree-hint" role="status">
              正在读取子目录…
            </small>
          )}
          {listing?.error && (
            <button
              className="tree-more"
              title={listing.error}
              onClick={() =>
                tree.currentUrl === item.url || listing.needsLogin
                  ? tree.onOpen(directory)
                  : reset()
              }
            >
              {listing.needsLogin ? '登录 WebDAV' : '读取失败，重试'}
            </button>
          )}
          {/* Resolve missing ancestors in order. A deep link can show its path immediately,
              but scrolling to it has to wait for all preceding siblings to be in place. */}
          {folders.map((child) => (
            <Branch
              key={child.url}
              tree={tree}
              path={[...path, child]}
              visible={visible && !!listing}
            />
          ))}
          {listing && listing.folders.length > folders.length && (
            <button className="tree-more" onClick={() => setLimit(limit + pageSize)}>
              显示更多文件夹
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function move(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (!['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
  const target = event.target as HTMLButtonElement
  const label = target.closest('.tree-row')?.querySelector<HTMLButtonElement>('.sidebar-place')
  const nodes = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('.sidebar-place, .tree-more'),
  )
  const index = nodes.indexOf(label ?? target)
  event.preventDefault()
  if (event.key === 'Home') nodes[0]?.focus()
  else if (event.key === 'End') nodes.at(-1)?.focus()
  else nodes[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
}

export const DirectoryTree = memo(function DirectoryTree(tree: Tree) {
  return (
    <div
      className="directory-tree"
      role="tree"
      aria-label={tree.place.name + ' 目录树'}
      onKeyDown={move}
    >
      <Branch tree={tree} path={[tree.place]} visible={tree.visible} />
    </div>
  )
})
