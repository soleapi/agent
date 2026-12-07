/** Sidebar resource address of one artifact. */

const PREFIX = 'dsh-resource://artifact/'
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
