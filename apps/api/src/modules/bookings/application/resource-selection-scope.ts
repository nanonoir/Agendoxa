import { uuidSchema } from '@agendoxa/shared';
import type {
  AvailabilityAuthority,
  AvailabilityQuery,
} from '../contracts/availability-reader.js';

export function resolveResourceSelectionScope(
  authority: AvailabilityAuthority,
  resource: AvailabilityQuery['resource'],
) {
  if (authority.kind !== 'crm' && authority.kind !== 'whatsapp') {
    return { kind: 'refused', reason: 'not_found' } as const;
  }

  const tenantId = (
    authority.kind === 'crm' ? authority.context.tenantId : authority.tenantId
  ).toLowerCase();
  if (resource.mode !== 'ANY' && resource.mode !== 'SPECIFIC') {
    return { kind: 'refused', reason: 'invalid_query' } as const;
  }
  const resourceId =
    resource.mode === 'SPECIFIC' ? resource.resourceId : undefined;
  if (
    resource.mode === 'SPECIFIC' &&
    !uuidSchema.safeParse(resourceId).success
  ) {
    return { kind: 'refused', reason: 'invalid_query' } as const;
  }
  const normalizedId = resourceId?.toLowerCase();

  let allowedIds: readonly string[] | undefined;
  if (authority.kind === 'whatsapp') {
    const scope = authority.scope;
    if (scope?.kind === 'RESTRICTED') {
      if (
        !Array.isArray(scope.resourceIds) ||
        scope.resourceIds.some((id) => !uuidSchema.safeParse(id).success)
      ) {
        return { kind: 'refused', reason: 'not_found' } as const;
      }
      allowedIds = scope.resourceIds.map((id) => id.toLowerCase());
    } else if (scope?.kind !== 'GENERAL') {
      return { kind: 'refused', reason: 'not_found' } as const;
    }
  }
  if (normalizedId && allowedIds && !allowedIds.includes(normalizedId)) {
    return { kind: 'refused', reason: 'not_found' } as const;
  }
  return {
    kind: 'scoped',
    tenantId,
    resourceId: normalizedId,
    resourceIds: normalizedId ? [normalizedId] : allowedIds,
  } as const;
}
