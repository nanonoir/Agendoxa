import Link from "next/link";
import { Suspense } from "react";
import { SectionHeader } from "@/components/section-header";
import { ApiHttpError } from "@/lib/api/http-client";
import { getIdentityBusinessProfile } from "@/lib/api/identity-business-profile";
import { whatsappMockEnabled } from "@/lib/api/mock-whatsapp-settings";
import { whatsappDemoTenants } from "@/lib/api/whatsapp-contract.mjs";
import { isLegacyUnauthenticatedDemo } from "@/lib/api/session";
import {
  getBusinessProfile,
  getBusinessProfilePermissions,
  isBusinessProfileMockEnabled,
} from "@/lib/api/mock-business-profile";
import { BusinessProfileForm } from "./business-profile-form";
import { saveBusinessProfile } from "./save-business-profile";

export default async function SettingsPage({
  params,
}: PageProps<"/crm/[tenantId]/settings">) {
  // The explicit CFG-01 mock, or the real API behind the ACC-01 session. The
  // other standalone demos have no session, so they have no profile section.
  const profileEnabled =
    isBusinessProfileMockEnabled() || !isLegacyUnauthenticatedDemo();
  const description = profileEnabled
    ? undefined
    : "Datos del negocio, servicios, recursos, horarios y personal. Sección en preparación.";
  const { tenantId } = await params;
  const showWhatsApp =
    whatsappMockEnabled() &&
    Object.values(whatsappDemoTenants).some((tenant) => tenant === tenantId);

  if (!profileEnabled || showWhatsApp) {
    return (
      <>
        <SectionHeader title="Configuración" description={description} />
      </>
    );
  }

  return (
    <>
      <SectionHeader title="Configuración" />
      <section
        aria-labelledby="business-profile-title"
        className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6"
      >
        <h2 id="business-profile-title" className="text-lg font-semibold">
          Perfil del negocio
        </h2>
        <Suspense
          fallback={
            <p role="status" className="text-muted">
              Cargando perfil…
            </p>
          }
        >
          <BusinessProfileDetails params={params} />
        </Suspense>
      </section>
    </>
  );
}

async function BusinessProfileDetails({
  params,
}: Pick<PageProps<"/crm/[tenantId]/settings">, "params">) {
  const { tenantId } = await params;
  const real = !isBusinessProfileMockEnabled();
  let details;
  try {
    if (real) {
      const { profile, canEdit, expectedUserId } =
        await getIdentityBusinessProfile(tenantId);
      details = [profile, { canEdit }, expectedUserId] as const;
    } else {
      const [profile, permissions] = await Promise.all([
        getBusinessProfile(tenantId),
        getBusinessProfilePermissions(tenantId),
      ]);
      details = [profile, permissions, null] as const;
    }
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    if (status === 404)
      return <p role="alert">No encontramos el perfil de este negocio.</p>;
    if (real && status === 401) {
      return (
        <p role="alert">
          Tu sesión terminó.{" "}
          <Link
            className="underline underline-offset-4"
            href="/login?reason=expired"
          >
            Volver a iniciar sesión
          </Link>
        </p>
      );
    }
    if (status === 401 || status === 403)
      return <p role="alert">No tenés permiso para ver este perfil.</p>;
    return (
      <form method="get" className="space-y-3">
        <p role="alert">No pudimos cargar el perfil del negocio.</p>
        <button
          type="submit"
          className="min-h-11 rounded-md border border-border px-3 font-medium outline-focus"
        >
          Reintentar
        </button>
      </form>
    );
  }

  const [profile, { canEdit }, expectedUserId] = details;
  return (
    <>
      {canEdit ? (
        <BusinessProfileForm
          key={`${profile.id}:${expectedUserId ?? "mock"}`}
          expectedUserId={expectedUserId}
          profile={profile}
          saveProfileAction={saveBusinessProfile.bind(null, tenantId)}
        />
      ) : (
        <>
          <p className="text-sm text-muted">Solo lectura</p>
          <dl className="grid gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-sm text-muted">Nombre del negocio</dt>
              <dd className="wrap-break-word">{profile.name}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-sm text-muted">Marca</dt>
              <dd className="wrap-break-word whitespace-pre-wrap">
                {profile.branding ?? "Sin marca"}
              </dd>
            </div>
          </dl>
        </>
      )}
      <dl className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-sm text-muted">Identificador público</dt>
          <dd className="wrap-break-word">{profile.slug}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-sm text-muted">Zona horaria</dt>
          <dd className="wrap-break-word">{profile.timezone}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted">Moneda</dt>
          <dd>{profile.currency}</dd>
        </div>
      </dl>
    </>
  );
}
