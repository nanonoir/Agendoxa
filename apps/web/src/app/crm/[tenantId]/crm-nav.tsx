"use client";

import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { useEffect, useRef } from "react";
import { NavLink } from "@/components/nav-link";
import { SessionControls } from "@/features/access/session-controls";

export type CrmNavSession = {
  userFullName: string;
  tenantName: string | null;
  roleName: string;
  canSwitchBusiness: boolean;
  csrfToken: string;
};

type Section = {
  href: string;
  active: boolean;
  label: string;
  // Shorter label for the mobile bottom bar, when it differs.
  shortLabel?: string;
  icon: React.ReactNode;
};

// Navigation of the shared CRM layout: marks the active section by child
// segment and renders the active tenant context and session controls when
// protected by ACC-01. Hiding Configuración when the role lacks configuration
// permissions is usability only; the API still checks every request (API-DM-08).
//
// Desktop (lg and up) shows the sections as pills in the top bar; smaller
// screens show them in a bottom bar. Only one of the two navigations is
// displayed at a time, so assistive technology finds a single one.
export function CrmNav({
  base,
  showAgenda = false,
  showBookings = false,
  showCustomers = false,
  showNotices = false,
  showInbox = false,
  showSettings = true,
  session,
}: {
  base: string;
  showAgenda?: boolean;
  showBookings?: boolean;
  showCustomers?: boolean;
  showNotices?: boolean;
  showInbox?: boolean;
  showSettings?: boolean;
  session?: CrmNavSession;
}) {
  const segment = useSelectedLayoutSegment();

  const sections: Section[] = [
    {
      href: base,
      active: segment === null,
      label: "Operación",
      icon: <Icon d="M4 10.5 12 4l8 6.5V20h-5v-6H9v6H4z" />,
    },
  ];
  if (showInbox)
    sections.push({
      href: `${base}/inbox`,
      active: segment === "inbox",
      label: "Mensajes",
      icon: <Icon d="M4 5h16v11H9l-5 4z" />,
    });
  if (showAgenda)
    sections.push({
      href: `${base}/agenda`,
      active: segment === "agenda",
      label: "Agenda",
      icon: <Icon d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4" />,
    });
  if (showBookings)
    sections.push({
      href: `${base}/bookings`,
      active: segment === "bookings",
      label: "Reservas",
      icon: <Icon d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />,
    });
  if (showCustomers)
    sections.push({
      href: `${base}/customers`,
      active: segment === "customers",
      label: "Clientes",
      icon: (
        <Icon d="M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M16 3.5a4 4 0 0 1 0 7M22 21v-1a6 6 0 0 0-4-5.6" />
      ),
    });
  if (showNotices)
    sections.push({
      href: `${base}/notices`,
      active: segment === "notices",
      label: "Avisos",
      icon: (
        <Icon d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0" />
      ),
    });
  if (showSettings)
    sections.push({
      href: `${base}/settings`,
      active: segment === "settings",
      label: "Configuración",
      shortLabel: "Ajustes",
      icon: (
        <Icon d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
      ),
    });

  const brandName = session?.tenantName ?? "Agendoxa";

  return (
    <>
      <header className="border-b border-border bg-bar">
        <div className="mx-auto flex h-[60px] w-full max-w-7xl items-center gap-6 px-4 lg:h-16 lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden="true"
              className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-accent text-base font-semibold text-background"
            >
              A
            </span>
            <span className="truncate font-semibold text-foreground">
              {brandName}
            </span>
          </div>

          <nav aria-label="Secciones del CRM" className="hidden lg:block">
            <ul className="flex items-center gap-1">
              {sections.map((section) => (
                <li key={section.href}>
                  <NavLink
                    href={section.href}
                    active={section.active}
                    variant="pill"
                  >
                    {section.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>

          {session ? <AccountMenu session={session} /> : null}
        </div>
      </header>

      <nav
        aria-label="Secciones del CRM"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-bar pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        <ul
          className="mx-auto grid max-w-lg gap-1 px-2 py-1"
          style={{
            gridTemplateColumns: `repeat(${sections.length}, minmax(0, 1fr))`,
          }}
        >
          {sections.map((section) => (
            <li key={section.href}>
              <NavLink
                href={section.href}
                active={section.active}
                variant="tab"
                icon={section.icon}
              >
                {section.shortLabel ?? section.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}

// Role, name and an avatar that opens the account menu (business switch and
// session controls). A native <details> keeps it usable without JavaScript;
// the effect only closes it on an outside click or Escape. SessionControls
// stays mounted while closed, so its session recheck keeps running.
function AccountMenu({ session }: { session: CrmNavSession }) {
  const menu = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    function close(event: Event) {
      const details = menu.current;
      if (!details?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        details.open = false;
        details.querySelector("summary")?.focus();
        return;
      }
      if (!details.contains(event.target as Node)) details.open = false;
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  return (
    <div className="ml-auto flex shrink-0 items-center gap-3">
      <span className="hidden rounded-full border border-border bg-surface px-2.5 py-1 text-xs font-medium text-muted lg:inline">
        {session.roleName}
      </span>
      <span className="hidden max-w-48 truncate text-sm text-foreground lg:inline">
        {session.userFullName}
      </span>
      <details ref={menu} className="relative">
        <summary className="press grid min-h-11 min-w-11 cursor-pointer list-none place-items-center rounded-full [&::-webkit-details-marker]:hidden">
          <span
            aria-hidden="true"
            className="grid size-9 place-items-center rounded-full border border-border bg-surface text-sm font-semibold text-foreground"
          >
            {initials(session.userFullName)}
          </span>
          <span className="sr-only">Cuenta de {session.userFullName}</span>
        </summary>
        <div className="animate-enter absolute top-full right-0 z-40 mt-2 w-[min(22rem,calc(100vw-2rem))] space-y-4 rounded-xl border border-border bg-surface p-4 text-sm shadow-xl shadow-black/30">
          <div className="space-y-1">
            <p className="truncate font-semibold text-foreground">
              {session.userFullName}
            </p>
            <p className="flex min-w-0 items-center gap-2 text-muted">
              <span className="rounded-full border border-border bg-background px-2 py-0.5 text-xs font-medium">
                {session.roleName}
              </span>
              {session.tenantName ? (
                <span className="truncate">{session.tenantName}</span>
              ) : null}
            </p>
          </div>
          {session.canSwitchBusiness ? (
            <Link
              href="/select-business"
              className="press flex min-h-11 w-full items-center rounded-[10px] border border-border bg-background px-3 font-medium text-foreground hover:border-accent"
            >
              Cambiar negocio
            </Link>
          ) : null}
          <div className="border-t border-border pt-4">
            <SessionControls csrfToken={session.csrfToken} />
          </div>
        </div>
      </details>
    </div>
  );
}

function initials(fullName: string): string {
  const letters = fullName
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase());
  return letters.join("") || "?";
}

function Icon({ d }: { d: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}
