"use client";

import Image from "next/image";
import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { useEffect, useRef } from "react";
import { HouseIcon } from "@phosphor-icons/react/dist/ssr/House";
import { CalendarDotsIcon } from "@phosphor-icons/react/dist/ssr/CalendarDots";
import { CalendarCheckIcon } from "@phosphor-icons/react/dist/ssr/CalendarCheck";
import { ChatCircleIcon } from "@phosphor-icons/react/dist/ssr/ChatCircle";
import { BellIcon } from "@phosphor-icons/react/dist/ssr/Bell";
import { UsersIcon } from "@phosphor-icons/react/dist/ssr/Users";
import { GearIcon } from "@phosphor-icons/react/dist/ssr/Gear";
import { SunIcon } from "@phosphor-icons/react/dist/ssr/Sun";
import { MoonIcon } from "@phosphor-icons/react/dist/ssr/Moon";
import { CaretDownIcon } from "@phosphor-icons/react/dist/ssr/CaretDown";
import { NavLink } from "@/components/nav-link";
import { SessionControls } from "@/features/access/session-controls";

export type CrmNavSession = {
  userFullName: string;
  tenantName: string | null;
  roleName: string;
  canSwitchBusiness: boolean;
  csrfToken: string;
};

export function CrmNav({
  base,
  showAgenda,
  showBookings,
  showCustomers,
  showNotices,
  showInbox,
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
  const sections = [
    { path: null, label: "Operación", Icon: HouseIcon, visible: true },
    {
      path: "inbox",
      label: "Mensajes",
      Icon: ChatCircleIcon,
      visible: showInbox,
    },
    {
      path: "agenda",
      label: "Agenda",
      Icon: CalendarDotsIcon,
      visible: showAgenda,
    },
    {
      path: "bookings",
      label: "Turnos",
      Icon: CalendarCheckIcon,
      visible: showBookings,
    },
    {
      path: "customers",
      label: "Clientes",
      Icon: UsersIcon,
      visible: showCustomers,
    },
    {
      path: "notices",
      label: "Avisos",
      Icon: BellIcon,
      visible: showNotices,
    },
    {
      path: "settings",
      label: "Configuración",
      Icon: GearIcon,
      visible: showSettings,
    },
  ].filter((section) => section.visible);

  function links(mobile: boolean) {
    return sections.map(({ path, label, Icon }) => {
      const active = segment === path;
      return (
        <li key={label} className="min-w-0">
          <NavLink
            href={path ? `${base}/${path}` : base}
            active={active}
            variant={mobile ? "tab" : "pill"}
            icon={
              <Icon
                aria-hidden
                size={mobile ? 24 : 20}
                weight={active ? "fill" : "regular"}
              />
            }
          >
            {mobile && path === "settings" ? "Ajustes" : label}
          </NavLink>
        </li>
      );
    });
  }

  return (
    <>
      <header className="border-b border-border bg-bar">
        <div className="mx-auto flex h-[60px] max-w-[96rem] items-center gap-2 px-4 lg:h-16 lg:gap-5 lg:px-8">
          <div className="flex min-w-0 items-center gap-2">
            <Image
              src="/brand/agendoxa-icon-color.svg"
              alt=""
              width={32}
              height={32}
            />
            <span className="truncate font-semibold">
              {session?.tenantName ?? "Agendoxa"}
            </span>
          </div>
          <nav aria-label="Secciones del CRM" className="hidden lg:block">
            <ul className="flex items-center gap-1">{links(false)}</ul>
          </nav>
          <ThemeToggle />
          {session && <AccountMenu session={session} />}
        </div>
      </header>
      <nav
        aria-label="Secciones del CRM"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-bar pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        <ul className="mx-auto grid max-w-lg auto-cols-fr grid-flow-col px-1 py-1">
          {links(true)}
        </ul>
      </nav>
    </>
  );
}

function ThemeToggle() {
  return (
    <button
      type="button"
      className="crm-button ml-auto shrink-0"
      onClick={(event) => {
        const root =
          event.currentTarget.closest<HTMLElement>("[data-crm-theme]");
        if (!root) return;
        const dark =
          root.dataset.crmTheme === "dark" ||
          (root.dataset.crmTheme === "system" &&
            window.matchMedia("(prefers-color-scheme: dark)").matches);
        root.dataset.crmTheme = dark ? "light" : "dark";
        document.cookie = `crm-theme=${root.dataset.crmTheme}; Path=/crm; Max-Age=31536000; SameSite=Lax`;
      }}
    >
      <span className="dark:hidden">
        <MoonIcon size={20} aria-hidden />
        <span className="sr-only">Cambiar a tema oscuro</span>
      </span>
      <span className="hidden dark:block">
        <SunIcon size={20} aria-hidden />
        <span className="sr-only">Cambiar a tema claro</span>
      </span>
    </button>
  );
}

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
      } else if (!details.contains(event.target as Node)) details.open = false;
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  const initials =
    session.userFullName
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => word.charAt(0).toUpperCase())
      .join("") || "?";
  return (
    <details ref={menu} className="relative shrink-0">
      <summary className="flex min-h-11 min-w-11 cursor-pointer list-none items-center gap-1 rounded-xl [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden
          className="grid size-9 place-items-center rounded-full bg-foreground text-sm font-semibold text-background"
        >
          {initials}
        </span>
        <span className="sr-only">Cuenta de {session.userFullName}</span>
        <span
          aria-hidden
          className="hidden max-w-40 truncate px-1 text-sm xl:block"
        >
          {session.userFullName}
          <span className="block text-xs text-muted">{session.roleName}</span>
        </span>
        <CaretDownIcon size={16} aria-hidden />
      </summary>
      <div className="animate-enter absolute top-full right-0 z-40 mt-2 w-[min(22rem,calc(100vw-2rem))] space-y-4 rounded-xl border border-border bg-surface p-4 text-sm shadow-xl">
        <div className="wrap-anywhere">
          <p className="font-semibold">{session.userFullName}</p>
          <p className="text-muted">
            {session.roleName} {session.tenantName && `· ${session.tenantName}`}
          </p>
        </div>
        {session.canSwitchBusiness && (
          <Link href="/select-business" className="crm-button w-full">
            Cambiar negocio
          </Link>
        )}
        <div className="border-t border-border pt-4">
          <SessionControls csrfToken={session.csrfToken} />
        </div>
      </div>
    </details>
  );
}
