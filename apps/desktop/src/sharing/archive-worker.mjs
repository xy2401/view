import { readSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import create from '7z-wasm'
import { sevenZip } from './seven-zip.mjs'

const { fd, size, item } = workerData
const result = await sevenZip(create, size, (...args) => readSync(fd, ...args), item)
parentPort.postMessage(result, result instanceof Uint8Array ? [result.buffer] : [])
