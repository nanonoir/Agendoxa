import type { PublicWhatsappLink } from "@/lib/api/public-business";

const listFormat = new Intl.ListFormat("es", {
  style: "long",
  type: "conjunction",
});

function linkTitle(link: PublicWhatsappLink): string {
  if (link.scope === "GENERAL") return "Consultas generales";
  return `Para ${listFormat.format(link.resources.map(({ name }) => name))}`;
}

// The contract URL is https://wa.me/<E.164 digits without the plus>.
function phoneNumber(url: string): string {
  return `+${url.slice(url.lastIndexOf("/") + 1)}`;
}

/**
 * One call to action per public connection, in the API's order. Every link is
 * labeled with its scope and none is highlighted as the default (MSG-01).
 */
export function WhatsappLinks({ links }: { links: PublicWhatsappLink[] }) {
  if (links.length === 0) {
    return (
      <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted">
        Este negocio todavía no tiene un WhatsApp disponible para consultas.
      </p>
    );
  }

  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {links.map((link) => {
        const title = linkTitle(link);
        return (
          <li key={link.url}>
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Escribir por WhatsApp: ${title} (se abre en otra pestaña)`}
              className="flex h-full items-center justify-between gap-4 rounded-lg border border-border bg-surface p-4 transition-colors hover:border-accent"
            >
              <span className="flex min-w-0 flex-col gap-1">
                <span className="font-medium">{title}</span>
                <span className="text-sm text-muted tabular-nums">
                  {phoneNumber(link.url)}
                </span>
              </span>
              <span className="shrink-0 rounded-full bg-accent px-3 py-1.5 text-sm font-medium text-background">
                WhatsApp
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
