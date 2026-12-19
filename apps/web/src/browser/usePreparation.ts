import { useEffect, useEffectEvent, useState } from 'react'
import { listEntries, networkPlace, type Entry, type Place } from '../sources'
import { isArchive, treeFolders } from '../sources/archive'
import type { Browsing } from '../settings/browsing'
import type { FileLayout } from './Panes'
import { photoBusy } from '../viewers/photoCache'

type Status = { done: number; total: number; failed: number; running: boolean; paused: boolean }
const initial: Status = { done: 0, total: 0, failed: 0, running: false, paused: false }
export type Preparation = {
  available: boolean
  status: Status
  start: () => void
  stop: () => void
}
const generated = new WeakMap<Entry, string>()
export function markThumbnail(entry: Entry, profile?: string) {
  generated.set(entry, profile ?? '')
}

export function usePreparation(
  place: Place | undefined,
  url: string | undefined,
  entries: Entry[],
  layout: FileLayout,
  prefs: Browsing,
  profile: string | undefined,
  ready: boolean,
  suspended: boolean,
): Preparation {
  const [manual, setManual] = useState(false)
  const [stopped, setStopped] = useState(false)
  const [status, setStatus] = useState(initial)
  const network = networkPlace(place)
  const suspendedNow = useEffectEvent(() => suspended)
  const supported = place?.kind === 'local' || place?.kind === 'hosted'
  const eligible = ready && supported && (!network || prefs.network)
  const available = ready && supported && entries.some((e) => e.thumbnailUrl || e.directory || isArchive(place, e))
  useEffect(() => {
    setManual(false)
    setStopped(false)
    setStatus(initial)
  }, [url, profile, prefs.warm, prefs.children, prefs.network])
  useEffect(() => {
    if (
      !place ||
      !ready ||
      !supported ||
      stopped ||
      (!manual && (!eligible || prefs.warm === 'off' || layout === 'list'))
    ) {
      setStatus((previous) => (previous.running ? initial : previous))
      return
    }
    const all = manual || prefs.warm === 'idle'
    const workers = network ? 1 : Math.min(3, prefs.workers || 2)
    const controller = new AbortController()
    const signal = controller.signal
    const scroller = document.querySelector('.file-scroll')
    const stack: Entry[] = []
    const directories = prefs.children && all ? treeFolders(place, entries) : []
    const seen = new Set<string>()
    const add = (items: Entry[]) => {
      for (const entry of items)
        if (
          entry.thumbnailUrl &&
          !isArchive(place, entry) &&
          !seen.has(entry.url) &&
          (manual || generated.get(entry) !== (profile ?? ''))
        ) {
          stack.push(entry)
          seen.add(entry.url)
        }
    }
    let timer = 0,
      idle = 0,
      done = 0,
      failed = 0,
      index = 0,
      child = 0,
      last = 0,
      resumeAt = 0
    const inFlight = new Set<AbortController>()
    function report(running: boolean, paused = false) {
      if (signal.aborted) return
      if (!manual && !all) return
      if (running && !paused && done > 0 && performance.now() - last < 180) return
      last = performance.now()
      setStatus({ running, paused, done, total: stack.length, failed })
    }
    function pause() {
      return (
        suspendedNow() ||
        document.hidden ||
        photoBusy() ||
        Array.from(document.querySelectorAll('video,audio')).some(
          (v) => !(v as HTMLMediaElement).paused,
        )
      )
    }
    function schedule(delay: number) {
      clearTimeout(timer)
      if (idle) window.cancelIdleCallback?.(idle)
      timer = window.setTimeout(() => {
        if (!manual && window.requestIdleCallback)
          idle = window.requestIdleCallback(() => void run(), { timeout: 1200 })
        else void run()
      }, delay)
    }
    function scroll() {
      resumeAt = performance.now() + 800
      if (!all) {
        stack.length = 0
        index = 0
        seen.clear()
        done = 0
        failed = 0
      }
      for (const job of inFlight) job.abort()
      schedule(800)
    }
    function suspend() {
      if (!pause()) return
      for (const job of inFlight) job.abort()
      report(true, true)
      schedule(900)
    }
    const retries: Entry[] = []
    async function warm(entry: Entry) {
      const job = new AbortController()
      inFlight.add(job)
      try {
        const target = new URL(entry.thumbnailUrl!)
        target.searchParams.set('priority', 'idle')
        const response = await fetch(target, {
          signal: job.signal,
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
        })
        void response.body?.cancel().catch(() => {})
        if (response.ok) markThumbnail(entry, profile)
        else failed++
      } catch {
        if (job.signal.aborted) {
          if (all) retries.push(entry)
          return
        }
        failed++
      } finally {
        inFlight.delete(job)
      }
      done++
    }
    let working = false
    async function run() {
      if (working || signal.aborted) return
      const delay = resumeAt - performance.now()
      if (delay > 0) {
        schedule(Math.ceil(delay))
        return
      }
      if (pause()) {
        report(true, true)
        schedule(900)
        return
      }
      if (!all && !stack.length) {
        const top = scroller?.getBoundingClientRect().top ?? 0
        const first = Array.from(
          scroller?.querySelectorAll<HTMLElement>('[data-entry-url]') ?? [],
        ).find((node) => node.getBoundingClientRect().bottom > top)
        const start = Math.max(
          0,
          entries.findIndex((e) => e.url === first?.dataset.entryUrl),
        )
        add(entries.slice(start, start + 64))
        add(entries.slice(Math.max(0, start - 32), start).reverse())
      }
      working = true
      try {
        if (index === stack.length && !retries.length && child < directories.length) {
          const dir = directories[child++]
          try {
            add(await listEntries(place!, dir.url, signal))
          } catch {
            if (!signal.aborted) failed++
          }
        }
        if (signal.aborted) return
        if (pause() || performance.now() < resumeAt) {
          report(true, true)
          schedule(900)
          return
        }
        const batch: Promise<void>[] = []
        while (batch.length < workers && (retries.length || index < stack.length)) {
          const next = retries.pop() ?? stack[index++]
          if (!manual && generated.get(next) === (profile ?? '')) {
            done++
            continue
          }
          batch.push(warm(next))
        }
        await Promise.all(batch)
        if (signal.aborted) return
        if (index < stack.length || retries.length || child < directories.length) {
          report(true)
          schedule(manual ? 12 : 100)
        } else {
          report(false)
          if (all) {
            setStopped(true)
            setManual(false)
          }
        }
      } finally {
        working = false
      }
    }
    if (all) add(entries)
    report(true)
    schedule(manual ? 0 : 2200)
    scroller?.addEventListener('scroll', scroll, { passive: true })
    document.addEventListener('playing', suspend, true)
    document.addEventListener('visibilitychange', suspend)
    return () => {
      controller.abort()
      for (const job of inFlight) job.abort()
      clearTimeout(timer)
      if (idle) window.cancelIdleCallback?.(idle)
      scroller?.removeEventListener('scroll', scroll)
      document.removeEventListener('playing', suspend, true)
      document.removeEventListener('visibilitychange', suspend)
    }
  }, [
    place,
    url,
    entries,
    layout,
    prefs.warm,
    prefs.children,
    prefs.workers,
    profile,
    manual,
    ready,
    eligible,
    stopped,
    supported,
    network,
  ])
  return {
    status,
    available,
    start() {
      setStopped(false)
      setManual(true)
    },
    stop() {
      setManual(false)
      setStopped(true)
      setStatus(initial)
    },
  }
}
