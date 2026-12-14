import { Suspense } from "react";
import Image from "next/image";
import { PlusIcon } from "@phosphor-icons/react/dist/ssr/Plus";
import { PhoneIcon } from "@phosphor-icons/react/dist/ssr/Phone";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/ssr/PencilSimple";
import { TrashIcon } from "@phosphor-icons/react/dist/ssr/Trash";
import { PauseIcon } from "@phosphor-icons/react/dist/ssr/Pause";
import { PlayIcon } from "@phosphor-icons/react/dist/ssr/Play";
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
const panel = "crm-panel space-y-4";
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
        title="WhatsApp y Doxa"
        description="Demostración con datos de prueba. No se envían mensajes reales."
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
      <section
        aria-labelledby="whatsapp-ai"
        className="crm-messaging crm-panel flex flex-wrap items-center gap-4"
      >
        <Image
          src="/doxa-agent/avatar/doxa-default.webp"
          alt=""
          width={64}
          height={64}
          className="rounded-full bg-background"
        />
        <div className="min-w-40 flex-1">
          <h2 id="whatsapp-ai" className="text-lg font-semibold">
            Atención automática de Doxa
          </h2>
          <p className="text-sm text-muted">
            Control de IA para todo el negocio. No modifica la vinculación de
            los teléfonos.
          </p>
        </div>
        <WhatsAppForm
          action={updateWhatsAppSettings.bind(null, tenantId, "ai", "")}
          label="Atención automática de Doxa para todo el negocio"
          checked={aiEnabled}
        >
          <input name="enabled" type="hidden" value={String(!aiEnabled)} />
        </WhatsAppForm>
      </section>
      <section
        aria-labelledby="whatsapp-connections"
        className="grid items-start gap-4 lg:grid-cols-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 lg:col-span-2 has-open:block">
          <h2 id="whatsapp-connections" className="text-lg font-semibold">
            Conexiones
          </h2>
          <details className="group open:mt-3 open:w-full">
            <summary className="crm-button primary">
              <PlusIcon
                size={20}
                aria-hidden
                className="group-open:rotate-45"
              />
              Nueva conexión
            </summary>
            <div className="crm-panel mt-3">
              <ConnectionForm
                action={updateWhatsAppSettings.bind(
                  null,
                  tenantId,
                  "create",
                  "",
                )}
                resources={resources}
              />
            </div>
          </details>
        </div>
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
      className={`${panel} min-w-0`}
    >
      <div className="flex items-center gap-3">
        <PhoneIcon
          weight="duotone"
          size={32}
          aria-hidden
          className="shrink-0 text-accent"
        />
        <div className="min-w-0">
          <h3 id={`connection-${id}`} className="wrap-anywhere font-semibold">
            {label}
          </h3>
          <p className="font-mono text-sm text-muted wrap-anywhere">{number}</p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3 rounded-lg bg-background p-3 text-sm wrap-anywhere">
        <div>
          <dt className="text-muted">Conexión</dt>
          <dd>{lifecycleLabels[lifecycle]}</dd>
        </div>
        <div>
          <dt className="text-muted">Estado técnico</dt>
          <dd
            className={`font-semibold ${status === "CONNECTED" ? "text-status-confirmed" : status === "FAILED" ? "text-status-no-show" : ""}`}
          >
            {statusLabels[status]}
          </dd>
        </div>
        <div className="col-span-2 min-w-0">
          <dt className="text-muted">Alcance</dt>
          <dd className="wrap-anywhere">
            {scope.kind === "GENERAL"
              ? "General"
              : selectedResources.join(", ")}
          </dd>
        </div>
      </dl>
      {error === "PROVIDER_UNAVAILABLE" && (
        <p className="text-sm text-status-no-show">
          WhatsApp no respondió en este escenario de prueba.
        </p>
      )}
      {lifecycle !== "RETIRED" && (
        <div className="flex flex-wrap items-start gap-2">
          <details className="open:w-full">
            <summary className="crm-button">
              <PencilSimpleIcon size={20} aria-hidden />
              Editar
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
            icon={
              lifecycle === "ACTIVE" ? (
                <PauseIcon size={20} aria-hidden />
              ) : (
                <PlayIcon size={20} aria-hidden />
              )
            }
            action={updateWhatsAppSettings.bind(
              null,
              tenantId,
              lifecycle === "ACTIVE" ? "pause" : "resume",
              id,
            )}
            label={lifecycle === "ACTIVE" ? "Pausar" : "Reanudar"}
          />
          <details className="w-full border-t border-border pt-3">
            <summary className="crm-button danger">
              <TrashIcon size={20} aria-hidden />
              Retirar conexión
            </summary>
            <div className="mt-3 space-y-2">
              <p className="text-sm text-muted">
                Se conserva el historial y se libera el número.
              </p>
              <WhatsAppForm
                variant="danger"
                action={updateWhatsAppSettings.bind(
                  null,
                  tenantId,
                  "retire",
                  id,
                )}
                label="Confirmar retiro"
              >
                <label className="crm-choice">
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
        </div>
      )}
    </section>
  );
}
