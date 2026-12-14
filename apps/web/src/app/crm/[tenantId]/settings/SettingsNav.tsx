"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import { NavLink } from "@/components/nav-link";
import { StorefrontIcon } from "@phosphor-icons/react/dist/ssr/Storefront";
import { StackIcon } from "@phosphor-icons/react/dist/ssr/Stack";
import { ClockIcon } from "@phosphor-icons/react/dist/ssr/Clock";
import { SlidersIcon } from "@phosphor-icons/react/dist/ssr/Sliders";
import { UsersIcon } from "@phosphor-icons/react/dist/ssr/Users";
import { WhatsappLogoIcon } from "@phosphor-icons/react/dist/ssr/WhatsappLogo";

const destinations = [
  [null, "General", StorefrontIcon],
  ["catalog", "Servicios y recursos", StackIcon],
  ["calendars", "Horarios", ClockIcon],
  ["policies", "Políticas", SlidersIcon],
  ["staff", "Equipo", UsersIcon],
  ["whatsapp", "WhatsApp e IA", WhatsappLogoIcon],
] as const;

export function SettingsNav({
  base,
  sections,
}: {
  base: string;
  sections: Record<NonNullable<(typeof destinations)[number][0]>, boolean>;
}) {
  const current = useSelectedLayoutSegment();
  return (
    <nav
      aria-label="Secciones de configuración"
      className="flex flex-wrap gap-1 border-b border-border pb-3"
    >
      {destinations.map(([path, label, Icon]) => {
        if (path && !sections[path]) return null;
        const active = current === path;
        return (
          <NavLink
            key={label}
            href={path ? `${base}/${path}` : base}
            active={active}
            variant="pill"
            icon={
              <Icon
                size={20}
                weight={active ? "fill" : "regular"}
                aria-hidden
              />
            }
          >
            {label}
          </NavLink>
        );
      })}
    </nav>
  );
}
