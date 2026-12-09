import { uuidSchema } from "@agendoxa/shared";

/** @typedef {{key: string, label: string}} StaffPermission */
/** @typedef {{id: string, name: string, systemKey: "ADMIN" | "STAFF" | null, isProtected: boolean, permissions: string[]}} StaffRole */
/** @typedef {{id: string, displayName: string, roleId: string, status: "ACTIVE" | "DEACTIVATED"}} StaffMembership */

export const roleNameLimit = 120;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
export function isStaffRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} value @returns {value is string} */
export function isRoleName(value) {
  return (
    typeof value === "string" &&
    Boolean(value.trim()) &&
    value.trim().length <= roleNameLimit
  );
}

/** @param {unknown} value @returns {value is string[]} */
export function isPermissionList(value) {
  return (
    Array.isArray(value) &&
    value.every((key) => typeof key === "string" && key.length > 0) &&
    new Set(value).size === value.length
  );
}

/** @param {unknown} value @returns {value is StaffPermission} */
export function isStaffPermission(value) {
  return (
    isStaffRecord(value) &&
    typeof value.key === "string" &&
    typeof value.label === "string"
  );
}

/** @param {unknown} value @returns {value is StaffRole} */
export function isStaffRole(value) {
  return (
    isStaffRecord(value) &&
    uuidSchema.safeParse(value.id).success &&
    typeof value.name === "string" &&
    (value.systemKey === "ADMIN" ||
      value.systemKey === "STAFF" ||
      value.systemKey === null) &&
    typeof value.isProtected === "boolean" &&
    isPermissionList(value.permissions)
  );
}

/** @param {unknown} value @returns {value is StaffMembership} */
export function isStaffMembership(value) {
  return (
    isStaffRecord(value) &&
    uuidSchema.safeParse(value.id).success &&
    uuidSchema.safeParse(value.roleId).success &&
    typeof value.displayName === "string" &&
    (value.status === "ACTIVE" || value.status === "DEACTIVATED")
  );
}
