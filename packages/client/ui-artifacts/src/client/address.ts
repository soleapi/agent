/** Sidebar resource addresses of one artifact and of the canvas of a call creating one. */

const PREFIX = 'dsh-resource://artifact/'
const CALL_PREFIX = `${PREFIX}call/`
const ID = /^art_[a-z0-9]+_[a-f0-9]{8}$/u

/** Address pattern the artifact tab type claims. */
export const ARTIFACT_PATTERN = `${PREFIX}**`

/**
 * Address of one artifact's tab.
 * @param id - artifact id.
 * @returns the resource address.
 */
export function artifactAddress(id: string): string {
  return `${PREFIX}${encodeURIComponent(id)}`
}

/**
 * Read the artifact id of a saved or caller-supplied address.
 * @param address - address submitted to the sidebar.
 * @returns the artifact id, or undefined for another address.
 */
export function parseArtifactAddress(address: string): string | undefined {
  if (!address.startsWith(PREFIX)) return undefined
  const id = address.slice(PREFIX.length)
  return ID.test(id) ? id : undefined
}

/**
 * Address of the canvas a running `artifact_create` call opens before its artifact exists.
 * @param callId - the tool call id.
 * @returns the resource address, which the artifact tab type also claims.
 */
export function callAddress(callId: string): string {
  return `${CALL_PREFIX}${encodeURIComponent(callId)}`
}

/**
 * Read the tool call id of a call canvas address.
 * @param address - address submitted to the sidebar.
 * @returns the call id, or undefined for another address or a malformed escape.
 */
export function parseCallAddress(address: string): string | undefined {
  if (!address.startsWith(CALL_PREFIX)) return undefined
  try {
    const id = decodeURIComponent(address.slice(CALL_PREFIX.length))
    return id === '' ? undefined : id
  } catch (_malformed) {
    // A malformed percent escape names no call.
    return undefined
  }
}
