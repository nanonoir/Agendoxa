"use client";

import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { NavLink } from "@/components/nav-link";
import { SessionControls } from "@/features/access/session-controls";

export type CrmNavSession = {
  userFullName: string;
  tenantName: string | null;
  roleName: string;
  canSwitchBusiness: boolean;
  csrfToken: string;
};

// Navigation of the shared CRM layout: marks the active section by child
// segment and renders the active tenant context and session controls when
// protected by ACC-01. Hiding Configuración when the role lacks configuration
// permissions is usability only; the API still checks every request (API-DM-08).
export function CrmNav({
  base,
  showAgenda = false,
  showBookings = false,
  showCustomers = false,
  showSettings = true,
  session,
}: {
  base: string;
  showAgenda?: boolean;
  showBookings?: boolean;
  showCustomers?: boolean;
  showSettings?: boolean;
  session?: CrmNavSession;
}) {
  const segment = useSelectedLayoutSegment();
  const settingsActive = segment === "settings";

  return (
    <header className="border-b border-border bg-surface">
      {session ? (
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 text-sm">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {session.tenantName ? (
              <span className="truncate font-semibold text-foreground">
                {session.tenantName}
              </span>
            ) : null}
            <span className="rounded-md border border-border bg-background px-2 py-0.5 text-xs font-medium text-muted">
              {session.roleName}
            </span>
            <span className="truncate text-xs text-muted">
              {session.userFullName}
            </span>
          </div>
          <div className="flex flex-wrap items-start gap-2">
            {session.canSwitchBusiness ? (
              <Link
                href="/select-business"
                className="press inline-flex min-h-11 items-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:border-accent"
              >
                Cambiar negocio
              </Link>
            ) : null}
            <SessionControls csrfToken={session.csrfToken} compact />
          </div>
        </div>
      ) : null}
      <nav aria-label="Secciones del CRM">
        <ul className="mx-auto flex w-full max-w-3xl flex-wrap gap-x-1 px-2">
          <li>
            <NavLink href={base} active={segment === null}>
              Operación
            </NavLink>
          </li>
          {showAgenda ? (
            <li>
              <NavLink href={`${base}/agenda`} active={segment === "agenda"}>
                Agenda
              </NavLink>
            </li>
          ) : null}
          {showBookings ? (
            <li>
              <NavLink
                href={`${base}/bookings`}
                active={segment === "bookings"}
              >
                Reservas
              </NavLink>
            </li>
          ) : null}
          {showCustomers ? (
            <li>
              <NavLink
                href={`${base}/customers`}
                active={segment === "customers"}
              >
                Clientes
              </NavLink>
            </li>
          ) : null}
          {showSettings ? (
            <li>
              <NavLink href={`${base}/settings`} active={settingsActive}>
                Configuración
              </NavLink>
            </li>
          ) : null}
        </ul>
      </nav>
    </header>
  );
}
