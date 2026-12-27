import type {
  ConversationPage,
  ConversationSummary,
  MessageItem,
  MessagePage,
} from "@agendoxa/shared";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ArrowLeftIcon } from "@phosphor-icons/react/dist/ssr/ArrowLeft";
import { UserIcon } from "@phosphor-icons/react/dist/ssr/User";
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
  type ConversationFilter,
  type InboxAccess,
} from "@/lib/api/inbox";
import { readNow } from "../agenda/agenda-time";
import { changeConversationControl, sendReply } from "./inbox-actions";
import {
  authorLabel,
  avatarText,
  connectionBlock,
  contactName,
  controlKind,
  controlLabels,
  controlTones,
  deliveryState,
  escalationLabels,
  filterLabels,
  isConversationFilter,
  type ControlKind,
} from "./inbox-copy";
import {
  ControlForm,
  InboxRefresh,
  ReplyForm,
  ScrollToLatest,
  TakeoverDuration,
} from "./inbox-forms";
import { InboxSkeleton } from "./inbox-skeleton";

type Props = PageProps<"/crm/[tenantId]/inbox">;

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
  const requested = first(query.filter);
  const filter: ConversationFilter = isConversationFilter(requested)
    ? requested
    : "all";
  const filterParam = filter === "all" ? undefined : filter;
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
      listConversations(tenantId, listCursor, filter),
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
  const clock = new Intl.DateTimeFormat("es-AR", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const shortDate = new Intl.DateTimeFormat("es-AR", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
  });
  const longDate = new Intl.DateTimeFormat("es-AR", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone });
  const now = readNow();
  const today = dayKey.format(now);
  const yesterday = dayKey.format(now - 86_400_000);
  const dates: Dates = {
    at: (instant) => time.format(new Date(instant)),
    clock: (instant) => clock.format(new Date(instant)),
    day: (instant) => dayKey.format(new Date(instant)),
    dayLabel: (instant) => {
      const key = dayKey.format(new Date(instant));
      if (key === today) return "Hoy";
      if (key === yesterday) return "Ayer";
      return longDate.format(new Date(instant));
    },
    listStamp: (instant) =>
      dayKey.format(new Date(instant)) === today
        ? clock.format(new Date(instant))
        : shortDate.format(new Date(instant)),
  };

  return (
    <div className="animate-enter grid overflow-hidden rounded-2xl border border-border bg-surface shadow-(--raised) lg:h-[calc(100dvh-13rem)] lg:min-h-[34rem] lg:grid-cols-[23rem_minmax(0,1fr)]">
      <section
        aria-label="Conversaciones"
        className={`min-h-0 min-w-0 flex-col border-border lg:flex lg:border-r ${selectedId ? "hidden" : "flex"}`}
      >
        <div className="space-y-3 border-b border-border p-3">
          <div className="flex items-center justify-between gap-2 px-1">
            <h2 className="font-semibold">Conversaciones</h2>
            <InboxRefresh />
          </div>
          <nav
            aria-label="Filtrar conversaciones"
            className="flex flex-wrap gap-1.5"
          >
            {(Object.keys(filterLabels) as ConversationFilter[]).map((key) => (
              <Link
                key={key}
                href={href({ filter: key === "all" ? undefined : key })}
                aria-current={key === filter ? "true" : undefined}
                className="rounded-full border border-border px-3 py-1.5 text-xs font-medium text-muted hover:border-accent hover:text-foreground aria-[current=true]:border-accent aria-[current=true]:bg-(--selected) aria-[current=true]:text-accent"
              >
                {filterLabels[key]}
              </Link>
            ))}
          </nav>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {page.items.length === 0 && (
            <div className="grid justify-items-center gap-2 p-8 text-center text-sm text-muted">
              <Image
                src="/doxa-agent/states/doxa-waving.webp"
                alt=""
                width={96}
                height={96}
              />
              <p>
                {filter === "all"
                  ? "Todavía no hay conversaciones."
                  : "No hay conversaciones con este filtro."}
              </p>
            </div>
          )}
          <ul className="divide-y divide-border">
            {attentionFirst(page.items).map((conversation) => {
              const kind = controlKind(conversation);
              const current = conversation.id === selectedId;
              return (
                <li key={conversation.id}>
                  <Link
                    href={href({
                      conversation: conversation.id,
                      list: listCursor,
                      filter: filterParam,
                    })}
                    aria-current={current ? "true" : undefined}
                    className="flex min-h-11 gap-3 border-l-[3px] border-transparent px-3 py-3 hover:bg-background aria-[current=true]:border-accent aria-[current=true]:bg-(--selected)"
                  >
                    <Avatar conversation={conversation} />
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 truncate font-semibold">
                          {contactName(conversation)}
                        </span>
                        {conversation.lastMessageAt && (
                          <time
                            dateTime={conversation.lastMessageAt}
                            className="shrink-0 text-xs text-muted tabular-nums"
                          >
                            {dates.listStamp(conversation.lastMessageAt)}
                          </time>
                        )}
                      </span>
                      <span className="block truncate text-sm text-muted">
                        {conversation.connectionLabel}
                        {connectionBlock(conversation) && " · sin conexión"}
                      </span>
                      <span className="flex flex-wrap gap-1 pt-1">
                        <ControlChip kind={kind} />
                        <WaitingChips pacing={conversation.pacing} />
                        {conversation.control.ambiguitySuspended && (
                          <span className="rounded-full bg-status-no-show/15 px-2 py-0.5 text-xs font-medium text-status-no-show">
                            Requiere revisión
                          </span>
                        )}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {(listCursor || page.nextCursor) && (
            <nav
              aria-label="Paginación de conversaciones"
              className="flex flex-wrap justify-center gap-2 p-3"
            >
              {listCursor && (
                <Link
                  href={href({ conversation: selectedId, filter: filterParam })}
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
                    filter: filterParam,
                  })}
                  className={linkClass}
                >
                  Siguiente página
                </Link>
              )}
            </nav>
          )}
        </div>
      </section>

      {selectedId ? (
        <div className="flex min-h-[70dvh] min-w-0 flex-col lg:min-h-0">
          {threadFailed && (
            <div className="space-y-3 p-4">
              <BackLink
                href={href({ list: listCursor, filter: filterParam })}
              />
              <CrmAlert variant="warning">
                <p>No pudimos cargar esta conversación.</p>
              </CrmAlert>
            </div>
          )}
          {thread && (
            <Thread
              key={thread.conversation.id}
              tenantId={tenantId}
              access={access}
              conversation={thread.conversation}
              history={thread.history}
              dates={dates}
              backHref={href({ list: listCursor, filter: filterParam })}
              olderHref={
                thread.history.nextCursor
                  ? href({
                      conversation: selectedId,
                      list: listCursor,
                      filter: filterParam,
                      before: thread.history.nextCursor,
                    })
                  : null
              }
              latestHref={
                before
                  ? href({
                      conversation: selectedId,
                      list: listCursor,
                      filter: filterParam,
                    })
                  : null
              }
            />
          )}
        </div>
      ) : (
        <div className="hidden place-content-center justify-items-center gap-3 bg-background p-8 text-center lg:grid">
          <Image
            src="/doxa-agent/states/doxa-waving.webp"
            alt=""
            width={120}
            height={120}
          />
          <p className="font-semibold">Elegí una conversación</p>
          <p className="max-w-xs text-sm text-muted">
            Vas a ver el historial, quién la atiende y desde dónde responder.
          </p>
        </div>
      )}
    </div>
  );
}

type Dates = {
  at: (instant: string) => string;
  clock: (instant: string) => string;
  day: (instant: string) => string;
  dayLabel: (instant: string) => string;
  listStamp: (instant: string) => string;
};

function Avatar({
  conversation,
  size = "size-11",
}: {
  conversation: ConversationSummary;
  size?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`${size} grid shrink-0 place-items-center rounded-full bg-(--selected) text-sm font-semibold text-accent tabular-nums`}
    >
      {avatarText(conversation)}
    </span>
  );
}

type Pacing = NonNullable<ConversationSummary["pacing"]>;

const waitingLabel = ({ elapsedMinutes }: Pacing) =>
  `En espera de Doxa · ${elapsedMinutes} min`;

/** Long waits move up within the loaded page; the rest keeps its order. */
const attentionFirst = (items: ConversationSummary[]) =>
  items.toSorted(
    (a, b) =>
      Number(b.pacing?.requiresAttention ?? false) -
      Number(a.pacing?.requiresAttention ?? false),
  );

function WaitingChips({ pacing }: { pacing: Pacing | undefined }) {
  if (!pacing) return null;
  return (
    <>
      {pacing.requiresAttention && (
        <span className="rounded-full bg-status-no-show/15 px-2 py-0.5 text-xs font-medium text-status-no-show">
          Requiere atención
        </span>
      )}
      <span className="rounded-full bg-status-hold/15 px-2 py-0.5 text-xs font-medium text-status-hold">
        {waitingLabel(pacing)}
      </span>
    </>
  );
}

function ControlChip({ kind }: { kind: ControlKind }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${controlTones[kind]}`}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {controlLabels[kind]}
    </span>
  );
}

function BackLink({ href }: { href: string }) {
  return (
    <Link
      href={href}
      aria-label="Volver a las conversaciones"
      className="grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-(--selected) hover:text-accent lg:hidden"
    >
      <ArrowLeftIcon size={20} aria-hidden />
    </Link>
  );
}

const contentLabel = (kind: MessageItem["contentKind"]) =>
  kind === "IMAGE"
    ? "Imagen"
    : kind === "PDF"
      ? "PDF"
      : "Contenido no compatible";

/** Who wrote an outbound or unconfirmed message changes its bubble. */
function bubbleClass(message: MessageItem) {
  if (message.direction === "INBOUND")
    return "mr-auto rounded-bl-md border border-border bg-surface";
  if (message.authorKind === "HUMAN")
    return "ml-auto rounded-br-md bg-accent text-background";
  return "ml-auto rounded-br-md border border-accent/30 bg-(--selected)";
}

function Thread({
  tenantId,
  access,
  conversation,
  history,
  dates,
  backHref,
  olderHref,
  latestHref,
}: {
  tenantId: string;
  access: InboxAccess;
  conversation: ConversationSummary;
  history: MessagePage;
  dates: Dates;
  backHref: string;
  olderHref: string | null;
  latestHref: string | null;
}) {
  const { id, control, customerId } = conversation;
  const kind = controlKind(conversation);
  const blocked = connectionBlock(conversation);
  const command = (name: "takeover" | "handback" | "review") =>
    changeConversationControl.bind(null, tenantId, id, name);
  const messages = history.items.toReversed();
  return (
    <>
      <section
        aria-label="Estado de la conversación"
        className="space-y-3 border-b border-border px-4 py-3"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <BackLink href={backHref} />
          <Avatar conversation={conversation} size="size-10" />
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="truncate leading-tight font-semibold">
              {contactName(conversation)}
            </h2>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
              <ControlChip kind={kind} />
              <span className="min-w-0 wrap-anywhere">
                {[
                  conversation.connectionLabel,
                  blocked,
                  control.takenOverByMembershipId === access.membershipId &&
                    "la tomaste vos",
                  control.handoffKind === "TIMED" &&
                    control.handoffExpiresAt &&
                    `vuelve a Doxa ${dates.at(control.handoffExpiresAt)}`,
                  control.handoffKind === "INDEFINITE" &&
                    "hasta que la devuelvas",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {customerId && access.canSeeCustomers && (
              <Link
                href={`/crm/${tenantId}/customers/${customerId}`}
                className="crm-button"
              >
                <UserIcon size={18} aria-hidden /> Ver ficha
              </Link>
            )}
            {access.canHandoff && (
              <>
                {!(kind === "crm" && control.handoffKind === "INDEFINITE") && (
                  <ControlForm
                    action={command("takeover")}
                    label="Tomar control"
                  >
                    <TakeoverDuration compact />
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
              </>
            )}
          </div>
        </div>
        {conversation.pacing &&
          (conversation.pacing.requiresAttention ? (
            <CrmAlert
              variant="warning"
              role="status"
              title="Requiere atención"
              actions={
                access.canHandoff ? (
                  <ControlForm
                    action={command("takeover")}
                    label="Responder yo"
                  />
                ) : undefined
              }
            >
              <p>{waitingLabel(conversation.pacing)}</p>
            </CrmAlert>
          ) : (
            <p className="text-xs text-muted">
              {waitingLabel(conversation.pacing)}
            </p>
          ))}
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
      </section>

      <ScrollToLatest
        count={messages.length}
        className="min-h-0 flex-1 overflow-y-auto bg-background px-3 py-4 sm:px-6"
      >
        <section aria-label="Historial de mensajes" className="space-y-2">
          {olderHref && (
            <p className="text-center">
              <Link href={olderHref} className={linkClass}>
                Ver mensajes anteriores
              </Link>
            </p>
          )}
          {messages.length === 0 && (
            <p className="py-8 text-center text-sm text-muted">Sin mensajes.</p>
          )}
          <ol className="space-y-2">
            {messages.map((message, index) => {
              const delivery =
                message.delivery && deliveryState(message.delivery);
              const newDay =
                index === 0 ||
                dates.day(messages[index - 1]!.occurredAt) !==
                  dates.day(message.occurredAt);
              const fromTeam = message.authorKind === "HUMAN";
              return (
                <li key={message.id} className="space-y-2">
                  {newDay && (
                    <p className="flex justify-center pt-2">
                      <span className="rounded-full border border-border bg-surface px-3 py-1 text-xs text-muted first-letter:uppercase">
                        {dates.dayLabel(message.occurredAt)}
                      </span>
                    </p>
                  )}
                  <div
                    className={`w-fit max-w-[88%] space-y-1 rounded-2xl px-3.5 py-2 shadow-(--raised) sm:max-w-[75%] ${bubbleClass(message)}`}
                  >
                    {message.authorKind !== "CUSTOMER" && (
                      <p
                        className={`text-xs font-semibold ${fromTeam && message.direction === "OUTBOUND" ? "opacity-85" : "text-accent"}`}
                      >
                        {authorLabel(message, access.membershipId)}
                      </p>
                    )}
                    <p className="text-sm wrap-anywhere whitespace-pre-wrap">
                      {message.contentKind === "TEXT"
                        ? message.body
                        : `[${contentLabel(message.contentKind)}] ${message.body ?? ""}`}
                    </p>
                    <p
                      className={`text-right text-[0.6875rem] tabular-nums ${fromTeam && message.direction === "OUTBOUND" ? "opacity-80" : "text-muted"}`}
                    >
                      <time dateTime={message.occurredAt}>
                        {dates.clock(message.occurredAt)}
                      </time>
                      {delivery && !delivery.tone && ` · ${delivery.label}`}
                    </p>
                  </div>
                  {delivery?.tone && (
                    <p
                      className={`max-w-[88%] text-xs font-medium text-status-no-show sm:max-w-[75%] ${message.direction === "OUTBOUND" ? "ml-auto text-right" : ""}`}
                    >
                      {delivery.label}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
          {latestHref && (
            <p className="text-center">
              <Link href={latestHref} className={linkClass}>
                Ir a los mensajes recientes
              </Link>
            </p>
          )}
        </section>
      </ScrollToLatest>

      {access.canReply && (
        <section
          aria-label="Responder"
          className="space-y-2 border-t border-border bg-surface px-3 py-3"
        >
          {blocked ? (
            <CrmAlert variant="warning">
              <p>{blocked} No se puede responder.</p>
            </CrmAlert>
          ) : (
            <>
              {control.controlMode === "AI" && (
                <p className="px-1 text-xs text-muted">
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
