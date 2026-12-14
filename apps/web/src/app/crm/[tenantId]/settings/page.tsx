import Link from "next/link";
import { StorefrontIcon } from "@phosphor-icons/react/dist/ssr/Storefront";
import { InfoIcon } from "@phosphor-icons/react/dist/ssr/Info";
import { Suspense } from "react";
import { CrmAlert } from "@/components/crm-alert";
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
  // Navigation to the sections lives in SettingsNav (settings/layout.tsx),
  // which applies the same WhatsApp visibility rule.
  const whatsappDemo =
    whatsappMockEnabled() &&
    Object.values(whatsappDemoTenants).some((tenant) => tenant === tenantId);

  if (!profileEnabled || whatsappDemo) {
    return (
      <>
        <SectionHeader title="Configuración" description={description} />
      </>
    );
  }

  return (
    <>
      <SectionHeader
        title="General"
        description="Identidad y datos de referencia del negocio."
      />
      <section
        aria-labelledby="business-profile-title"
        className="crm-panel grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(15rem,30%)]"
      >
        <h2
          id="business-profile-title"
          className="col-span-full flex items-center gap-2 text-lg font-semibold"
        >
          <StorefrontIcon className="text-accent" size={20} aria-hidden />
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
      return (
        <CrmAlert variant="warning" className="col-span-full">
          <p>No encontramos el perfil de este negocio.</p>
        </CrmAlert>
      );
    if (real && status === 401) {
      return (
        <CrmAlert
          variant="warning"
          className="col-span-full"
          actions={
            <Link className="crm-button" href="/login?reason=expired">
              Volver a iniciar sesión
            </Link>
          }
        >
          <p>Tu sesión terminó.</p>
        </CrmAlert>
      );
    }
    if (status === 401 || status === 403)
      return (
        <CrmAlert className="col-span-full">
          <p>No tenés permiso para ver este perfil.</p>
        </CrmAlert>
      );
    return (
      <form method="get" noValidate className="col-span-full">
        <CrmAlert
          actions={
            <button type="submit" className="crm-button">
              Reintentar
            </button>
          }
        >
          <p>No pudimos cargar el perfil del negocio.</p>
        </CrmAlert>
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
        <div className="min-w-0 space-y-3">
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
        </div>
      )}
      <aside className="min-w-0 space-y-4 border-border max-lg:border-t max-lg:pt-4 lg:border-l lg:pl-6">
        <h3 className="flex items-center gap-2 font-semibold">
          <InfoIcon size={20} aria-hidden className="text-accent" />
          Datos del negocio
        </h3>
        <dl className="grid gap-4 sm:grid-cols-3 lg:grid-cols-1">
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
      </aside>
    </>
  );
}
