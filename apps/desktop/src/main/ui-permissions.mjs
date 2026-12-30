const appOrigin = 'view-app://app'
export const appUrl = appOrigin + '/index.html'

function isAppUrl(url) {
  return typeof url === 'string' && (url === appOrigin || url.startsWith(appOrigin + '/'))
}

export function registerUiPermissions(session, getMainContents) {
  function allowed(contents, permission, details, audioOnly) {
    if (!contents || contents !== getMainContents() || !details.isMainFrame) return false
    const { requestingUrl, securityOrigin } = details
    if (!isAppUrl(requestingUrl)) return false
    if (permission === 'media') {
      return audioOnly && requestingUrl.split(/[?#]/)[0] === appUrl &&
        (securityOrigin === undefined || isAppUrl(securityOrigin))
    }
    return permission === 'clipboard-sanitized-write' || permission === 'fullscreen'
  }

  // Electron checks one device at a time, but a request can include both camera and microphone.
  session.setPermissionCheckHandler((contents, permission, origin, details) =>
    isAppUrl(origin) && allowed(contents, permission, details, details.mediaType === 'audio'),
  )
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const { mediaTypes } = details
    callback(allowed(contents, permission, details, mediaTypes?.length === 1 && mediaTypes[0] === 'audio'))
  })
}
