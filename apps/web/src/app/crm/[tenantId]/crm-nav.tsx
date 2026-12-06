"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import { NavLink } from "@/components/nav-link";

// The only client code of the CRM layout: it reads the child segment to mark
// the active section. Configuration owns "settings" and everything below it;
// any other path under /crm/[tenantId] belongs to Operation, so exactly one
// link is active. `base` comes from the layout as it appears in the URL and
// is not encoded again.
export function CrmNav({ base }: { base: string }) {
  const settingsActive = useSelectedLayoutSegment() === "settings";

  return (
    <nav aria-label="Secciones del CRM" className="border-b border-border">
      <ul className="mx-auto flex w-full max-w-3xl gap-1 px-2">
        <li>
          <NavLink href={base} active={!settingsActive}>
            Operación
          </NavLink>
        </li>
        <li>
          <NavLink href={`${base}/settings`} active={settingsActive}>
            Configuración
          </NavLink>
        </li>
      </ul>
    </nav>
  );
}
