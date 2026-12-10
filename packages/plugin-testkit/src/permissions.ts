import {PluginError} from '@bilimusic/plugin-sdk'
import {PERMISSIONS} from '@bilimusic/plugin-sdk/permissions'
import type {PermissionName, PermissionRequest} from '@bilimusic/plugin-sdk'

const KNOWN_PERMISSIONS: ReadonlySet<string> = new Set(PERMISSIONS)

/** Narrows a string to a permission the installed SDK defines. */
export function isPermissionName(value: string): value is PermissionName {
  return KNOWN_PERMISSIONS.has(value)
}

/**
 * Validates a manifest permission list against the installed SDK and returns
 * the names in declaration order without duplicates.
 *
 * @param requests - Permission requests from a plugin manifest.
 * @returns Validated permission names.
 * @throws {PluginError} With `invalid_argument` when a name is not in `PERMISSIONS`.
 */
export function validatePermissionRequests(requests: readonly PermissionRequest[]): PermissionName[] {
  const names: PermissionName[] = []
  for (const request of requests) {
    if (!isPermissionName(request.name)) {
      throw new PluginError('invalid_argument', `unknown permission: ${String(request.name)}`, {field: 'permissions'})
    }
    if (!names.includes(request.name)) names.push(request.name)
  }
  return names
}

/**
 * Checks that every requested permission is both known and granted.
 *
 * @param requested - Permissions a tool or setting needs.
 * @param granted - Permission set of the plugin under test.
 * @throws {PluginError} With `permission_denied` listing the missing names.
 */
export function assertGranted(requested: readonly PermissionName[], granted: ReadonlySet<PermissionName>): void {
  const missing = requested.filter(name => !granted.has(name))
  if (missing.length > 0) {
    throw new PluginError('permission_denied', `missing permissions: ${missing.join(', ')}`, {
      field: 'requiredPermissions'
    })
  }
}
