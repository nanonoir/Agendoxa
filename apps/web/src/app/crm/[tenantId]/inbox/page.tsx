import type {
  ConversationPage,
  ConversationSummary,
  MessagePage,
} from "@agendoxa/shared";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ArrowLeftIcon } from "@phosphor-icons/react/dist/ssr/ArrowLeft";
import { CaretRightIcon } from "@phosphor-icons/react/dist/ssr/CaretRight";
import { CrmAlert } from "@/components/crm-alert";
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
import { CrmSelect } from "../CrmSelect";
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
import { InboxSkeleton } from "./inbox-skeleton";

type Props = PageProps<"/crm/[tenantId]/inbox">;

const panel = "crm-panel";
const linkClass = "crm-button";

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
      <Suspense fallback={<InboxSkeleton />}>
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
        <CrmAlert>
          <p>Tu rol no permite ver las conversaciones de WhatsApp.</p>
        </CrmAlert>
      );
    return (
      <CrmAlert
        actions={
          <Link href={base} className={linkClass}>
            Reintentar
          </Link>
        }
      >
        <p>No pudimos cargar las conversaciones.</p>
      </CrmAlert>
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
    <div className="animate-enter grid items-start gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <section
        aria-label="Conversaciones"
        className={`min-w-0 space-y-3 ${selectedId ? "hidden lg:block" : ""}`}
      >
        <InboxRefresh />
        {page.items.length === 0 && (
          <div
            className={`${panel} grid justify-items-center text-center text-sm text-muted`}
          >
            <Image
              src="/doxa-agent/states/doxa-waving.webp"
              alt=""
              width={104}
              height={104}
            />
            <p>Todavía no hay conversaciones.</p>
          </div>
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
                className="press block min-h-11 space-y-1 rounded-xl border border-border bg-surface p-4 hover:border-accent aria-[current=true]:border-accent aria-[current=true]:bg-(--selected)"
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 truncate font-semibold">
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
                <span className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 wrap-anywhere">
                    {controlLabels[controlKind(conversation)]}
                    {conversation.control.ambiguitySuspended &&
                      " · Requiere revisión"}
                  </span>
                  <CaretRightIcon
                    size={16}
                    className="shrink-0 text-accent"
                    aria-hidden
                  />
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
            <ArrowLeftIcon size={20} aria-hidden /> Conversaciones
          </Link>
          {threadFailed && (
            <CrmAlert variant="warning">
              <p>No pudimos cargar esta conversación.</p>
            </CrmAlert>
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
          <h2 className="min-w-0 text-lg font-semibold wrap-anywhere">
            {contactName(conversation)}
          </h2>
          {customerId && access.canSeeCustomers && (
            <Link
              href={`/crm/${tenantId}/customers/${customerId}`}
              className="crm-button"
            >
              Ver ficha del cliente
            </Link>
          )}
        </div>
        <p className="text-sm text-muted wrap-anywhere">
          Conexión: {conversation.connectionLabel}
          {blocked ? ` · ${blocked}` : ""}
        </p>
        <p className="inline-flex max-w-full rounded-full border border-border bg-bar px-3 py-1 text-sm font-medium wrap-anywhere">
          {controlLabels[kind]}
          {control.takenOverByMembershipId === access.membershipId &&
            " · la tomaste vos"}
          {control.handoffKind === "TIMED" &&
            control.handoffExpiresAt &&
            ` · vuelve a Doxa ${at(control.handoffExpiresAt)}`}
          {control.handoffKind === "INDEFINITE" && " · hasta que la devuelvas"}
        </p>
        {control.escalationReason && (
          <CrmAlert variant="info">
            <p>
              {escalationLabels[control.escalationReason] ??
                "Doxa pidió ayuda."}{" "}
              {control.escalationSummary}
            </p>
          </CrmAlert>
        )}
        {control.ambiguitySuspended && (
          <CrmAlert variant="warning">
            <p>
              Hay un mensaje sin autor confirmado: las respuestas automáticas
              están suspendidas.
            </p>
          </CrmAlert>
        )}
        {access.canHandoff && (
          <div className="flex flex-wrap items-start gap-3">
            {!(kind === "crm" && control.handoffKind === "INDEFINITE") && (
              <ControlForm action={command("takeover")} label="Tomar control">
                <div className="grid min-w-48 gap-1 text-sm">
                  <span aria-hidden="true" className="font-medium">
                    Duración
                  </span>
                  <CrmSelect
                    label="Duración"
                    name="minutes"
                    defaultValue="0"
                    options={[
                      { value: "0", label: "Hasta que la devuelva" },
                      { value: "15", label: "15 minutos" },
                      { value: "30", label: "30 minutos" },
                      { value: "60", label: "60 minutos" },
                    ]}
                  />
                </div>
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
                className={`max-w-[92%] space-y-1 rounded-xl border p-3 sm:max-w-[85%] ${
                  message.direction === "OUTBOUND"
                    ? "ml-auto border-accent/40 bg-(--selected)"
                    : "border-border bg-background"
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
                    className={`text-xs ${delivery.tone ? "font-medium text-status-no-show" : "text-muted"}`}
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
        <section aria-label="Responder" className={`${panel} space-y-3`}>
          {blocked ? (
            <CrmAlert variant="warning">
              <p>{blocked} No se puede responder.</p>
            </CrmAlert>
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
