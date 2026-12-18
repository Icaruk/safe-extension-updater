/**
 * Normalized, validated shapes shared by every gallery client.
 * All gallery payloads are narrowed into these types before use.
 */

import type { OsvFinding } from './osv.js'

export interface GalleryVersion {
  readonly version: string
  /** ISO-8601 publication date */
  readonly lastUpdated: string
  readonly prerelease: boolean
  /** `engines.vscode` value; '' when the source does not provide one (treated as compatible) */
  readonly engine: string
}

export interface GalleryExtension {
  /** publisher.name */
  readonly id: string
  readonly displayName: string
  /** Icon URL from the gallery; undefined when the source omits it */
  readonly iconUrl?: string
  readonly versions: readonly GalleryVersion[]
}

export interface PendingUpdate {
  readonly id: string
  readonly displayName: string
  readonly installedVersion: string
  readonly availableVersion: string
  /** ISO-8601 publication date of the available version */
  readonly releasedAt: string
  readonly iconUrl?: string
  /** ALL active OSV findings affecting the available version (CVEs and MAL-* alike);
   * any finding blocks one-click install and offers the security report */
  readonly malicious?: readonly OsvFinding[]
  /** OSV entries filed for this extension that do not affect the available version */
  readonly pastVulns?: number
  /** OSV findings affecting the INSTALLED version: the update fixes these, install it now */
  readonly installedVulns?: readonly OsvFinding[]
  /** OSV findings in the bundled npm dependencies of the installed extension */
  readonly depVulns?: readonly {
    readonly name: string
    readonly version: string
    readonly ids: readonly OsvFinding[]
  }[]
}

export interface ExtensionGalleryClient {
  /**
   * Query several extension ids at once. Batched where the source allows it;
   * extensions missing from the source are simply omitted from the result.
   * Throws when the source itself is unreachable or returns an error.
   */
  readonly query: (ids: readonly string[]) => Promise<readonly GalleryExtension[]>
}
