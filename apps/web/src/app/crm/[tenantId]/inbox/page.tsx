import type {
  ConversationPage,
  ConversationSummary,
  MessagePage,
} from "@agendoxa/shared";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SectionHeader } from "@/components/section-header";
import { ApiHttpError } from "@/lib/api/http-client";
import {
  getConversation,
  getInboxAccess,
  getInboxTimeZone,
  inboxEnabled,
  listConversations,
  listMessages,
  type InboxAccess,
} from "@/lib/api/inbox";
import { changeConversationControl, sendReply } from "./inbox-actions";
import {
  authorLabel,
  connectionBlock,
  contactName,
  controlKind,
  controlLabels,
  deliveryState,
  escalationLabels,
} from "./inbox-copy";
import { ControlForm, InboxRefresh, ReplyForm } from "./inbox-forms";

type Props = PageProps<"/crm/[tenantId]/inbox">;

const panel = "rounded-xl border border-border bg-surface p-4";
const linkClass =
  "press inline-flex min-h-11 items-center rounded-md border border-border bg-background px-3 text-sm font-medium";

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

export default function InboxPage({ params, searchParams }: Props) {
  if (!inboxEnabled()) notFound();
  return (
    <div data-crm-wide className="flex flex-col gap-6">
      <SectionHeader
        title="Mensajes"
        description="Conversaciones de WhatsApp: respondé, tomá el control y devolvelo a Doxa."
      />
      {/* No key: refreshing must keep a half-written reply. */}
      <Suspense
        fallback={
          <p role="status" className="text-muted">
            Cargando conversaciones…
          </p>
        }
      >
        <Inbox params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Inbox({ params, searchParams }: Props) {
  const { tenantId } = await params;
  const query = await searchParams;
  const selectedId = first(query.conversation);
  const listCursor = first(query.list);
  const before = first(query.before);
  const base = `/crm/${tenantId}/inbox`;
  const href = (values: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    for (const [name, value] of Object.entries(values))
      if (value) next.set(name, value);
    return next.size ? `${base}?${next}` : base;
  };

  let access: InboxAccess;
  let page: ConversationPage;
  let timeZone: string;
  try {
    access = await getInboxAccess(tenantId);
    [page, timeZone] = await Promise.all([
      listConversations(tenantId, listCursor),
      getInboxTimeZone(tenantId),
    ]);
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : undefined;
    if (status === 401 || status === 403)
      return (
        <p role="alert">
          Tu rol no permite ver las conversaciones de WhatsApp.
        </p>
      );
    return (
      <div role="alert" className="space-y-3">
        <p>No pudimos cargar las conversaciones.</p>
        <Link href={base} className={linkClass}>
          Reintentar
        </Link>
      </div>
    );
  }

  let selected: { conversation: ConversationSummary; history: MessagePage };
  let thread: typeof selected | null = null;
  let threadFailed = false;
  if (selectedId) {
    try {
      const [conversation, history] = await Promise.all([
        getConversation(tenantId, selectedId),
        listMessages(tenantId, selectedId, before),
      ]);
      selected = { conversation, history };
      thread = selected;
    } catch {
      threadFailed = true;
    }
  }

  const time = new Intl.DateTimeFormat("es-AR", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const at = (instant: string) => time.format(new Date(instant));

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <section
        aria-label="Conversaciones"
        className={`space-y-2 ${selectedId ? "hidden lg:block" : ""}`}
      >
        <InboxRefresh />
        {page.items.length === 0 && (
          <p className={`${panel} text-sm text-muted`}>
            Todavía no hay conversaciones.
          </p>
        )}
        <ul className="space-y-2">
          {page.items.map((conversation) => (
            <li key={conversation.id}>
              <Link
                href={href({
                  conversation: conversation.id,
                  list: listCursor,
                })}
                aria-current={
                  conversation.id === selectedId ? "true" : undefined
                }
                className="press block space-y-1 rounded-xl border border-border bg-surface p-3 hover:border-accent aria-[current=true]:border-accent"
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-semibold">
                    {contactName(conversation)}
                  </span>
                  {conversation.lastMessageAt && (
                    <span className="shrink-0 text-xs text-muted">
                      {at(conversation.lastMessageAt)}
                    </span>
                  )}
                </span>
                <span className="block truncate text-xs text-muted">
                  {conversation.connectionLabel}
                </span>
                <span className="block text-xs">
                  {controlLabels[controlKind(conversation)]}
                  {conversation.control.ambiguitySuspended &&
                    " · Requiere revisión"}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {(listCursor || page.nextCursor) && (
          <nav
            aria-label="Paginación de conversaciones"
            className="flex flex-wrap gap-2"
          >
            {listCursor && (
              <Link
                href={href({ conversation: selectedId })}
                className={linkClass}
              >
                Volver al inicio
              </Link>
            )}
            {page.nextCursor && (
              <Link
                href={href({
                  conversation: selectedId,
                  list: page.nextCursor,
                })}
                className={linkClass}
              >
                Siguiente página
              </Link>
            )}
          </nav>
        )}
      </section>

      {selectedId ? (
        <div className="min-w-0 space-y-3">
          <Link
            href={href({ list: listCursor })}
            className={`${linkClass} lg:hidden`}
          >
            ← Conversaciones
          </Link>
          {threadFailed && (
            <p role="alert" className={panel}>
              No pudimos cargar esta conversación.
            </p>
          )}
          {thread && (
            <Thread
              key={thread.conversation.id}
              tenantId={tenantId}
              access={access}
              conversation={thread.conversation}
              history={thread.history}
              at={at}
              olderHref={
                thread.history.nextCursor
                  ? href({
                      conversation: selectedId,
                      list: listCursor,
                      before: thread.history.nextCursor,
                    })
                  : null
              }
              latestHref={
                before
                  ? href({ conversation: selectedId, list: listCursor })
                  : null
              }
            />
          )}
        </div>
      ) : (
        <p className={`${panel} hidden text-sm text-muted lg:block`}>
          Elegí una conversación.
        </p>
      )}
    </div>
  );
}

function Thread({
  tenantId,
  access,
  conversation,
  history,
  at,
  olderHref,
  latestHref,
}: {
  tenantId: string;
  access: InboxAccess;
  conversation: ConversationSummary;
  history: MessagePage;
  at: (instant: string) => string;
  olderHref: string | null;
  latestHref: string | null;
}) {
  const { id, control, customerId } = conversation;
  const kind = controlKind(conversation);
  const blocked = connectionBlock(conversation);
  const command = (name: "takeover" | "handback" | "review") =>
    changeConversationControl.bind(null, tenantId, id, name);
  return (
    <>
      <section
        aria-label="Estado de la conversación"
        className={`${panel} space-y-3`}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">{contactName(conversation)}</h2>
          {customerId && access.canSeeCustomers && (
            <Link
              href={`/crm/${tenantId}/customers/${customerId}`}
              className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
            >
              Ver ficha del cliente
            </Link>
          )}
        </div>
        <p className="text-sm text-muted">
          Conexión: {conversation.connectionLabel}
          {blocked ? ` · ${blocked}` : ""}
        </p>
        <p className="text-sm font-medium">
          {controlLabels[kind]}
          {control.takenOverByMembershipId === access.membershipId &&
            " · la tomaste vos"}
          {control.handoffKind === "TIMED" &&
            control.handoffExpiresAt &&
            ` · vuelve a Doxa ${at(control.handoffExpiresAt)}`}
          {control.handoffKind === "INDEFINITE" && " · hasta que la devuelvas"}
        </p>
        {control.escalationReason && (
          <p className="text-sm">
            {escalationLabels[control.escalationReason] ?? "Doxa pidió ayuda."}{" "}
            {control.escalationSummary}
          </p>
        )}
        {control.ambiguitySuspended && (
          <p className="text-sm">
            Hay un mensaje sin autor confirmado: las respuestas automáticas
            están suspendidas.
          </p>
        )}
        {access.canHandoff && (
          <div className="flex flex-wrap items-start gap-3">
            {!(kind === "crm" && control.handoffKind === "INDEFINITE") && (
              <ControlForm action={command("takeover")} label="Tomar control">
                <label className="grid gap-1 text-sm">
                  Duración
                  <select
                    name="minutes"
                    className="min-h-11 rounded-md border border-border bg-background px-3 text-sm"
                  >
                    <option value="">Hasta que la devuelva</option>
                    <option value="15">15 minutos</option>
                    <option value="30">30 minutos</option>
                    <option value="60">60 minutos</option>
                  </select>
                </label>
              </ControlForm>
            )}
            {control.controlMode === "HUMAN" && (
              <ControlForm
                action={command("handback")}
                label="Devolver a Doxa"
              />
            )}
            {control.ambiguitySuspended && (
              <ControlForm
                action={command("review")}
                label="Marcar como revisada"
              />
            )}
          </div>
        )}
      </section>

      <section
        aria-label="Historial de mensajes"
        className={`${panel} space-y-3`}
      >
        {olderHref && (
          <Link href={olderHref} className={linkClass}>
            Ver mensajes anteriores
          </Link>
        )}
        {history.items.length === 0 && (
          <p className="text-sm text-muted">Sin mensajes.</p>
        )}
        <ol className="space-y-2">
          {history.items.toReversed().map((message) => {
            const delivery =
              message.delivery && deliveryState(message.delivery);
            return (
              <li
                key={message.id}
                className={`max-w-[85%] space-y-1 rounded-xl border border-border p-3 ${
                  message.direction === "OUTBOUND"
                    ? "ml-auto bg-bar"
                    : "bg-background"
                }`}
              >
                <p className="text-xs text-muted">
                  {authorLabel(message, access.membershipId)} ·{" "}
                  {at(message.occurredAt)}
                </p>
                <p className="text-sm wrap-anywhere whitespace-pre-wrap">
                  {message.contentKind === "TEXT"
                    ? message.body
                    : `[${message.contentKind === "IMAGE" ? "Imagen" : message.contentKind === "PDF" ? "PDF" : "Contenido no compatible"}] ${message.body ?? ""}`}
                </p>
                {delivery && (
                  <p
                    className={`text-xs ${delivery.tone ? "text-status-no-show" : "text-muted"}`}
                  >
                    {delivery.label}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
        {latestHref && (
          <Link href={latestHref} className={linkClass}>
            Ir a los mensajes recientes
          </Link>
        )}
      </section>

      {access.canReply && (
        <section aria-label="Responder" className={`${panel} space-y-2`}>
          {blocked ? (
            <p className="text-sm">{blocked} No se puede responder.</p>
          ) : (
            <>
              {control.controlMode === "AI" && (
                <p className="text-sm text-muted">
                  Al enviar, tomás la conversación por un tiempo y Doxa deja de
                  responder.
                </p>
              )}
              <ReplyForm action={sendReply.bind(null, tenantId, id)} />
            </>
          )}
        </section>
      )}
    </>
  );
}
