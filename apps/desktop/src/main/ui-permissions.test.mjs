import assert from 'node:assert/strict'
import test from 'node:test'
import { appUrl, registerUiPermissions } from './ui-permissions.mjs'

const main = {}
const origin = 'view-app://app/'
const page = { isMainFrame: true, requestingUrl: appUrl, securityOrigin: origin }
let check, request
registerUiPermissions({
  setPermissionCheckHandler(handler) { check = handler },
  setPermissionRequestHandler(handler) { request = handler },
}, () => main)

function granted(contents, permission, details) {
  let result
  request(contents, permission, (allowed) => { result = allowed }, details)
  return result
}

test('only microphone input passes the media check and the complete device request', () => {
  assert.equal(check(main, 'media', origin, { ...page, mediaType: 'audio' }), true)
  assert.equal(granted(main, 'media', { ...page, mediaTypes: ['audio'] }), true)
  for (const mediaType of ['video', 'unknown', undefined]) {
    assert.equal(check(main, 'media', origin, { ...page, mediaType }), false)
  }
  for (const mediaTypes of [['audio', 'video'], ['video'], [], undefined]) {
    assert.equal(granted(main, 'media', { ...page, mediaTypes }), false)
  }
  assert.equal(granted(main, 'display-capture', { ...page, mediaTypes: ['audio'] }), false)
})

test('microphone access is confined to the main View page in the active window', () => {
  for (const [contents, changes] of [
    [{}, {}], [null, {}], [main, { isMainFrame: false }],
    [main, { requestingUrl: undefined }], [main, { requestingUrl: origin + 'thumbnail.html' }],
    [main, { requestingUrl: 'view-file://app/index.html' }], [main, { securityOrigin: 'https://example.org/' }],
  ]) {
    assert.equal(check(contents, 'media', origin, { ...page, ...changes, mediaType: 'audio' }), false)
    assert.equal(granted(contents, 'media', { ...page, ...changes, mediaTypes: ['audio'] }), false)
  }
  assert.equal(check(main, 'media', 'view-app://app.invalid/', { ...page, mediaType: 'audio' }), false)
})

test('the UI keeps fullscreen and sanitized clipboard writes', () => {
  for (const permission of ['fullscreen', 'clipboard-sanitized-write']) {
    assert.equal(check(main, permission, origin, page), true)
    assert.equal(granted(main, permission, page), true)
  }
  assert.equal(granted(main, 'clipboard-read', page), false)
})
