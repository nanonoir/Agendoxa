import type { StaffPermission } from "@/lib/api/staff-access-contract.mjs";

const groupByDomain: Record<string, string> = {
  schedule: "Agenda y turnos",
  bookings: "Agenda y turnos",
  customers: "Clientes",
  catalog: "Configuración",
  availability: "Configuración",
};

/** Groups for display only, by the domain prefix of each permission key. */
export function groupPermissions(permissions: StaffPermission[]) {
  const groups = new Map<string, StaffPermission[]>();
  for (const permission of permissions) {
    const label = groupByDomain[permission.key.split(".")[0]] ?? "Otros";
    groups.set(label, [...(groups.get(label) ?? []), permission]);
  }
  return [...groups];
}
