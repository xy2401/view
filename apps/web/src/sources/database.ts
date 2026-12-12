let pending: Promise<IDBDatabase> | undefined
export function database() {
  if (!pending) {
    pending = new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('view-library', 1)
      open.onupgradeneeded = () => {
        for (const key of ['files', 'index', 'sites']) open.result.createObjectStore(key)
      }
      open.onsuccess = () => {
        const db = open.result
        db.onversionchange = () => {
          db.close()
          pending = undefined
        }
        resolve(db)
      }
      open.onerror = () => reject(open.error)
    })
    pending.catch(() => {
      pending = undefined
    })
  }
  return pending
}

export function result<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function committed(write: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    write.oncomplete = () => resolve()
    write.onabort = () => reject(write.error ?? new Error('保存失败，请检查本机存储容量。'))
  })
}
