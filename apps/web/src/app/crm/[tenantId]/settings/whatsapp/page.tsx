import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SectionHeader } from "@/components/section-header";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  getWhatsAppSettings,
  whatsappMockEnabled,
} from "@/lib/api/mock-whatsapp-settings";
import type { WhatsAppConnection } from "@/lib/api/whatsapp-contract.mjs";
import { updateWhatsAppSettings } from "./whatsapp-actions";
import { ConnectionForm, PairingForm, WhatsAppForm } from "./whatsapp-forms";

type Props = PageProps<"/crm/[tenantId]/settings/whatsapp">;
const panel = "space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6";
const lifecycleLabels = {
  ACTIVE: "Habilitada",
  PAUSED: "Pausada",
  RETIRED: "Retirada",
};
const statusLabels = {
  CONNECTED: "Operativa",
  AWAITING_QR: "Pendiente de vinculación",
  DISCONNECTED: "Desconectada",
  FAILED: "Error técnico",
};

export default function WhatsAppSettingsPage({ params }: Props) {
  if (!whatsappMockEnabled()) notFound();
  return (
    <>
      <SectionHeader
        title="Conexiones WhatsApp e IA"
        description="Datos de prueba de WAHA."
      />
      <Suspense
        fallback={
          <p role="status" className="text-muted">
            Cargando conexiones…
          </p>
        }
      >
        <WhatsAppDetails params={params} />
      </Suspense>
    </>
  );
}

async function WhatsAppDetails({ params }: Pick<Props, "params">) {
  const { tenantId } = await params;
  let data;
  try {
    data = await getWhatsAppSettings(tenantId);
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    if (status === 401 || status === 403)
      return (
        <p role="alert">Solo un Admin puede gestionar estas conexiones.</p>
      );
    if (status === 404)
      return <p role="alert">No encontramos las conexiones de este negocio.</p>;
    return (
      <form method="get" className="space-y-3">
        <p role="alert">No pudimos cargar las conexiones de WhatsApp.</p>
        <button
          type="submit"
          className="min-h-11 rounded-md border border-border px-3 text-sm font-medium"
        >
          Reintentar
        </button>
      </form>
    );
  }
  const { aiEnabled, connections, resources } = data;
  return (
    <>
      <section aria-labelledby="whatsapp-ai" className={panel}>
        <h2 id="whatsapp-ai" className="text-lg font-semibold">
          IA global
        </h2>
        <p className="text-sm">
          {aiEnabled ? "IA global encendida" : "IA global apagada"}
        </p>
        <WhatsAppForm
          action={updateWhatsAppSettings.bind(null, tenantId, "ai", "")}
          label={aiEnabled ? "Apagar IA global" : "Encender IA global"}
        >
          <input name="enabled" type="hidden" value={String(!aiEnabled)} />
        </WhatsAppForm>
      </section>
      <section aria-labelledby="whatsapp-connections" className={panel}>
        <h2 id="whatsapp-connections" className="text-lg font-semibold">
          Conexiones
        </h2>
        <details className="rounded-md border border-border bg-background p-3">
          <summary className="cursor-pointer text-sm font-medium">
            Nueva conexión
          </summary>
          <div className="mt-3">
            <ConnectionForm
              action={updateWhatsAppSettings.bind(null, tenantId, "create", "")}
              resources={resources}
            />
          </div>
        </details>
        {connections.length === 0 && (
          <p className="text-sm text-muted">Sin conexiones.</p>
        )}
        {connections.map((connection) => (
          <ConnectionCard
            key={connection.id}
            connection={connection}
            tenantId={tenantId}
            resources={resources}
          />
        ))}
      </section>
    </>
  );
}

function ConnectionCard({
  connection,
  tenantId,
  resources,
}: {
  connection: WhatsAppConnection;
  tenantId: string;
  resources: { id: string; name: string }[];
}) {
  const { id, label, number, scope, lifecycle, status, error } = connection;
  const selectedResources =
    scope.kind === "RESOURCES"
      ? scope.resourceIds.map(
          (resourceId) =>
            resources.find((item) => item.id === resourceId)?.name ??
            "Recurso no disponible",
        )
      : [];
  return (
    <section
      aria-labelledby={`connection-${id}`}
      className="space-y-3 rounded-md border border-border bg-background p-3"
    >
      <div>
        <h3 id={`connection-${id}`} className="wrap-anywhere font-semibold">
          {label}
        </h3>
        <p className="text-sm text-muted">{number}</p>
      </div>
      <dl className="grid gap-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-muted">Estado de la conexión</dt>
          <dd>{lifecycleLabels[lifecycle]}</dd>
        </div>
        <div>
          <dt className="text-muted">Estado técnico</dt>
          <dd>{statusLabels[status]}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted">Alcance</dt>
          <dd className="wrap-anywhere">
            {scope.kind === "GENERAL"
              ? "General"
              : selectedResources.join(", ")}
          </dd>
        </div>
      </dl>
      {error === "PROVIDER_UNAVAILABLE" && (
        <p className="text-sm">
          WAHA no respondió en este escenario de prueba.
        </p>
      )}
      {lifecycle !== "RETIRED" && (
        <>
          <details className="border-t border-border pt-2">
            <summary className="cursor-pointer text-sm font-medium">
              Editar conexión
            </summary>
            <div className="mt-3">
              <ConnectionForm
                connection={connection}
                resources={resources}
                action={updateWhatsAppSettings.bind(null, tenantId, "edit", id)}
              />
            </div>
          </details>
          {lifecycle === "ACTIVE" && status !== "CONNECTED" && (
            <PairingForm
              action={updateWhatsAppSettings.bind(null, tenantId, "pair", id)}
            />
          )}
          <WhatsAppForm
            action={updateWhatsAppSettings.bind(
              null,
              tenantId,
              lifecycle === "ACTIVE" ? "pause" : "resume",
              id,
            )}
            label={
              lifecycle === "ACTIVE" ? "Pausar conexión" : "Reanudar conexión"
            }
          />
          <details className="border-t border-border pt-2">
            <summary className="cursor-pointer text-sm font-medium">
              Retiro de conexión
            </summary>
            <div className="mt-3 space-y-2">
              <p className="text-sm text-muted">
                Se conserva el historial y se libera el número.
              </p>
              <WhatsAppForm
                action={updateWhatsAppSettings.bind(
                  null,
                  tenantId,
                  "retire",
                  id,
                )}
                label="Retirar conexión"
              >
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="confirmed"
                    required
                    className="size-4 accent-accent"
                  />
                  Confirmo el retiro de esta conexión
                </label>
              </WhatsAppForm>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
