import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getPublicBusiness } from "@/lib/api/public-business";
import { listPublicServices } from "@/lib/api/public-catalog";
import { WeeklyHours } from "./weekly-hours";
import { WhatsappLinks } from "./whatsapp-links";

// Informational landing (UC-01, BR-CH-02): business identity, active services,
// hours, location and WhatsApp links. No availability, form or booking.
const loadBusiness = cache(getPublicBusiness);

// Display formatting only: groups the API's exact decimal string without
// converting it to a float. Prices are decided by the API, never here.
// The public contract has no currency yet, so no symbol is shown.
function formatAmount(price: string): string {
  const [integer, decimals] = price.split(".");
  return `${integer.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${decimals}`;
}

export async function generateMetadata({
  params,
}: PageProps<"/businesses/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const business = await loadBusiness(slug);
  if (business.status !== "found") return {};
  const { name, branding } = business.profile;
  return { title: `${name} · Agendoxa`, description: branding ?? undefined };
}

function SectionTitle({ id, children }: { id: string; children: string }) {
  return (
    <h2 id={id} className="text-lg font-semibold tracking-tight">
      {children}
    </h2>
  );
}

export default async function BusinessLandingPage({
  params,
}: PageProps<"/businesses/[slug]">) {
  const { slug } = await params;
  const [business, catalog] = await Promise.all([
    loadBusiness(slug),
    listPublicServices(slug),
  ]);
  if (business.status === "not-found" || catalog.status === "not-found")
    notFound();

  // Without the profile the services stay visible and the page says what is
  // missing, instead of presenting it as empty.
  const profile = business.status === "found" ? business.profile : null;

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-10 px-4 py-10 sm:px-6 sm:py-16">
      <header className="flex flex-col gap-2">
        <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
          {profile?.name ?? slug}
        </h1>
        {profile?.branding ? (
          <p className="max-w-2xl text-lg text-muted">{profile.branding}</p>
        ) : null}
      </header>

      {profile ? (
        <section aria-labelledby="contact" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <SectionTitle id="contact">Escribinos por WhatsApp</SectionTitle>
            <p className="text-sm text-muted">
              Las consultas y los turnos se coordinan por WhatsApp.
            </p>
          </div>
          <WhatsappLinks links={profile.whatsappLinks} />
        </section>
      ) : (
        <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted">
          No pudimos cargar el WhatsApp ni los horarios del negocio. Volvé a
          intentar en unos minutos.
        </p>
      )}

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section aria-labelledby="services" className="flex flex-col gap-3">
          <SectionTitle id="services">Servicios</SectionTitle>
          {catalog.status === "unavailable" ? (
            <p className="text-muted">
              No pudimos cargar los servicios del negocio. Volvé a intentar en
              unos minutos.
            </p>
          ) : catalog.items.length === 0 ? (
            <p className="text-muted">
              Este negocio todavía no publicó servicios.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-border border-y border-border">
              {catalog.items.map((service) => (
                <li
                  key={service.id}
                  className="flex items-start justify-between gap-4 py-4"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="font-medium">{service.name}</h3>
                    {service.description ? (
                      <p className="text-sm text-muted">
                        {service.description}
                      </p>
                    ) : null}
                    <p className="text-sm text-muted">
                      {service.durationMinutes} min
                    </p>
                  </div>
                  <p className="font-medium tabular-nums">
                    {formatAmount(service.price)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {profile ? (
          <aside className="flex flex-col gap-10">
            <section aria-labelledby="hours" className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <SectionTitle id="hours">Horarios</SectionTitle>
                <p className="text-sm text-muted">Hora local del negocio.</p>
              </div>
              <WeeklyHours hours={profile.regularHours} />
            </section>

            {profile.location ? (
              <section
                aria-labelledby="location"
                className="flex flex-col gap-3"
              >
                <SectionTitle id="location">Ubicación</SectionTitle>
                <address className="text-sm not-italic">
                  {profile.location.address}
                </address>
                {profile.location.mapsUrl ? (
                  <a
                    href={profile.location.mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm font-medium underline underline-offset-4"
                  >
                    Ver en el mapa
                    <span className="sr-only"> (se abre en otra pestaña)</span>
                  </a>
                ) : null}
              </section>
            ) : null}
          </aside>
        ) : null}
      </div>
    </main>
  );
}
