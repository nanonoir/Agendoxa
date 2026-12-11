"use client";

import type { CustomerSummary, FreeSlot } from "@agendoxa/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { clock } from "../../agenda/agenda-time";
import { formatCustomerName } from "../../customers/customer-copy";
import {
  freeSlotsAction,
  searchCustomersAction,
  type createBookingAction,
} from "./booking-actions";
import {
  attemptAfter,
  attemptFor,
  bookingBody,
  CUSTOMER_SEARCH_HINT,
  createFailureCopy,
  customerSearch,
  fieldsCopy,
  slotStarts,
  type Attempt,
} from "./booking-create.mjs";

type Option = { id: string; name: string };
export type ServiceOption = Option & { resources: Option[] };
type Notice = ReturnType<typeof createFailureCopy>;

const panelClass =
  "space-y-3 rounded-xl border border-border bg-surface p-4 sm:p-6";
const fieldClass =
  "min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground [color-scheme:light_dark]";
const buttonClass =
  "press inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:border-accent disabled:opacity-60";
const resultClass =
  "press flex min-h-11 w-full items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-left text-sm font-medium text-foreground hover:border-accent";
const choiceClass =
  "flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border bg-background px-3 text-sm has-checked:border-accent has-checked:font-semibold has-focus-visible:ring-2 has-focus-visible:ring-accent";
const legendClass = "mb-2 text-sm font-medium";

const isBlocked = (customer: CustomerSummary) =>
  customer.currentRestriction === "BLOCKED";

export function BookingCreateForm({
  tenantId,
  services,
  initialDate,
  initialSlots,
  cancelHref,
  timeZone,
  canSearchCustomers,
  createAction,
}: {
  tenantId: string;
  services: ServiceOption[];
  initialDate: string;
  initialSlots: FreeSlot[] | null;
  cancelHref: string;
  timeZone: string;
  canSearchCustomers: boolean;
  createAction: (
    input: Parameters<typeof createBookingAction>[2],
    key: string,
  ) => ReturnType<typeof createBookingAction>;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [customers, setCustomers] = useState<CustomerSummary[] | null>(null);
  const [customer, setCustomer] = useState<CustomerSummary | null>(null);
  // A new customer is created by POST /bookings itself (bookings.create).
  const [isNew, setIsNew] = useState(!canSearchCustomers);
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [serviceId, setServiceId] = useState(services[0]?.id ?? "");
  const [resourceId, setResourceId] = useState("");
  const [date, setDate] = useState(initialDate);
  // null while loading; a failed read keeps [] and says so.
  const [slots, setSlots] = useState<FreeSlot[] | null>(initialSlots ?? []);
  const [slotsFailed, setSlotsFailed] = useState(initialSlots === null);
  const [startAt, setStartAt] = useState("");
  const [attendeeName, setAttendeeName] = useState("");
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [searching, startSearch] = useTransition();
  const [saving, startSave] = useTransition();
  const slotRequest = useRef(0);
  const slotsRef = useRef<HTMLFieldSetElement>(null);
  const serviceRef = useRef<HTMLSelectElement>(null);
  const queryRef = useRef<HTMLInputElement>(null);
  const resources = services.find(({ id }) => id === serviceId)?.resources;

  // Always every professional: slotStarts filters by the chosen one, so going
  // back to "Cualquiera" needs no new read.
  function loadSlots(next: { serviceId: string; date: string }) {
    const request = ++slotRequest.current;
    setSlots(null);
    setSlotsFailed(false);
    setStartAt("");
    void freeSlotsAction(tenantId, next.serviceId, next.date)
      .catch(() => ({ ok: false as const }))
      .then((result) => {
        if (request !== slotRequest.current) return;
        setSlots(result.ok ? result.value : []);
        setSlotsFailed(!result.ok);
      });
  }

  function search(text: string) {
    if (!canSearchCustomers) return;
    const checked = customerSearch(text);
    if (!checked.ok) {
      setCustomers(null);
      setSearchNotice(checked.message);
      return;
    }
    startSearch(async () => {
      const result = await searchCustomersAction(tenantId, checked.query ?? "");
      setCustomers(result.ok ? result.value : null);
      setSearchNotice(
        result.ok ? null : "No pudimos buscar clientes. Probá de nuevo.",
      );
    });
  }

  function submit(acknowledgeBlockedCustomer = false) {
    const input = {
      ...(isNew
        ? { newCustomer: { fullName, phone } }
        : { customerId: customer?.id ?? "" }),
      serviceId,
      resourceId,
      startAt,
      attendeeName,
      acknowledgeBlockedCustomer,
    };
    const built = bookingBody(input);
    if (!built.ok) {
      setNotice({
        message: fieldsCopy(built.fields),
        action: "none",
        label: "",
      });
      return;
    }
    // Same body as the failed try that was not stored: same key (API-DM-10).
    const current = attemptFor(attempt, built.body);
    setAttempt(current);
    setNotice(null);
    startSave(async () => {
      const result = await createAction(input, current.key);
      if (result.ok) {
        router.push(`${cancelHref}/${result.value.bookingId}`);
        return;
      }
      setAttempt(attemptAfter(current, result.failure));
      const feedback = createFailureCopy(result.failure);
      setNotice(
        !canSearchCustomers && feedback.action === "use-existing"
          ? {
              message:
                "Ese teléfono ya está registrado. La búsqueda de clientes existentes todavía no está disponible.",
              action: "none",
              label: "",
            }
          : feedback,
      );
    });
  }

  function act(action: Notice["action"]) {
    if (action === "acknowledge") submit(true);
    if (action === "retry") submit();
    if (action === "reload") window.location.reload();
    // The phone belongs to a customer already: find that record by it.
    if (action === "use-existing") {
      setIsNew(false);
      setCustomer(null);
      setNotice(null);
      setQuery(phone.trim());
      if (phone.trim()) search(phone.trim());
      queryRef.current?.focus();
    }
    if (action === "pick-service" || action === "fix")
      serviceRef.current?.focus();
    if (action === "pick-slot") {
      loadSlots({ serviceId, date });
      slotsRef.current?.focus();
    }
  }

  const starts = slotStarts(slots ?? [], resourceId);

  return (
    <div className="animate-enter space-y-4">
      <section aria-labelledby="booking-customer" className={panelClass}>
        <h2 id="booking-customer" className="font-semibold">
          Cliente
        </h2>
        <fieldset className="grid grid-cols-2 gap-2">
          <legend className="sr-only">Tipo de cliente</legend>
          {(
            [
              [false, "Cliente existente"],
              [true, "Cliente nuevo"],
            ] as const
          ).map(([value, label]) => (
            <label key={String(value)} className={choiceClass}>
              <input
                type="radio"
                name="customerKind"
                disabled={!value && !canSearchCustomers}
                checked={isNew === value}
                onChange={() => {
                  setIsNew(value);
                  setNotice(null);
                }}
                className="sr-only"
              />
              {label}
            </label>
          ))}
        </fieldset>
        {!canSearchCustomers && (
          <p className="text-sm text-muted">
            La búsqueda de clientes existentes todavía no está disponible. Podés
            dar el turno con un cliente nuevo.
          </p>
        )}
        {isNew ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm font-medium">
              Nombre
              <input
                value={fullName}
                onChange={(event) => setFullName(event.target.value)}
                required
                maxLength={120}
                autoComplete="off"
                className={fieldClass}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              Teléfono (opcional)
              <input
                type="tel"
                inputMode="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                placeholder="+5491122334455"
                autoComplete="off"
                aria-describedby="booking-new-phone-hint"
                className={fieldClass}
              />
              <span
                id="booking-new-phone-hint"
                className="text-xs font-normal text-muted"
              >
                Con código de país, sin espacios.
              </span>
            </label>
          </div>
        ) : customer ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="wrap-break-word">
              <span className="font-medium">
                {formatCustomerName(customer.fullName)}
              </span>
              {customer.phone ? (
                <span className="block text-sm text-muted">
                  {customer.phone}
                </span>
              ) : null}
              {isBlocked(customer) ? (
                <span className="block text-sm text-muted">Bloqueado</span>
              ) : null}
            </p>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                setCustomer(null);
                setNotice(null);
              }}
            >
              Cambiar
            </button>
          </div>
        ) : (
          <>
            <form
              role="search"
              onSubmit={(event) => {
                event.preventDefault();
                search(query);
              }}
              className="flex gap-2"
            >
              <label className="sr-only" htmlFor="booking-customer-query">
                Nombre o teléfono
              </label>
              <input
                id="booking-customer-query"
                ref={queryRef}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                maxLength={100}
                aria-describedby="booking-customer-hint"
                placeholder="Ej. Lucía o +5493794..."
                className={fieldClass}
              />
              <button
                type="submit"
                disabled={searching}
                className={buttonClass}
              >
                Buscar
              </button>
            </form>
            <p id="booking-customer-hint" className="text-xs text-muted">
              {CUSTOMER_SEARCH_HINT}
            </p>
            {searchNotice ? <p role="alert">{searchNotice}</p> : null}
            {customers?.length === 0 ? (
              <p className="text-muted">
                No encontramos clientes con esa búsqueda.
              </p>
            ) : null}
            {customers?.length ? (
              <ul className="space-y-2" aria-label="Clientes encontrados">
                {customers.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={resultClass}
                      onClick={() => {
                        setCustomer(item);
                        setNotice(null);
                      }}
                    >
                      <span className="wrap-break-word">
                        {formatCustomerName(item.fullName)}
                        {item.phone ? (
                          <span className="block text-xs text-muted">
                            {item.phone}
                          </span>
                        ) : null}
                      </span>
                      {isBlocked(item) ? (
                        <span className="text-xs text-muted">Bloqueado</span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </section>

      <form
        aria-label="Datos del turno"
        className={`${panelClass} space-y-4`}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-sm font-medium">
            Servicio
            <select
              ref={serviceRef}
              value={serviceId}
              onChange={(event) => {
                const next = event.target.value;
                setServiceId(next);
                setResourceId("");
                loadSlots({ serviceId: next, date });
              }}
              className={fieldClass}
            >
              {services.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Profesional
            <select
              value={resourceId}
              onChange={(event) => {
                setResourceId(event.target.value);
                setStartAt("");
              }}
              className={fieldClass}
            >
              <option value="">Cualquiera</option>
              {resources?.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Día
            <input
              type="date"
              value={date}
              required
              onChange={(event) => {
                setDate(event.target.value);
                if (event.target.value)
                  loadSlots({ serviceId, date: event.target.value });
              }}
              className={fieldClass}
            />
          </label>
        </div>

        <fieldset ref={slotsRef} tabIndex={-1} aria-busy={slots === null}>
          <legend className={legendClass}>Horario libre</legend>
          {slots === null ? (
            <p className="text-muted">Buscando horarios…</p>
          ) : slotsFailed ? (
            <p role="alert" className="flex flex-wrap items-center gap-2">
              No pudimos cargar los horarios.
              <button
                type="button"
                className={buttonClass}
                onClick={() => loadSlots({ serviceId, date })}
              >
                Reintentar
              </button>
            </p>
          ) : starts.length === 0 ? (
            <p className="text-muted">No hay horarios libres ese día.</p>
          ) : (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {starts.map((start) => (
                <label key={start} className={`${choiceClass} justify-center`}>
                  <input
                    type="radio"
                    name="startAt"
                    value={start}
                    checked={startAt === start}
                    onChange={() => setStartAt(start)}
                    className="sr-only"
                  />
                  {clock(start, timeZone)}
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <label className="flex flex-col gap-1 text-sm font-medium">
          Quién asiste (opcional)
          <input
            value={attendeeName}
            onChange={(event) => setAttendeeName(event.target.value)}
            autoComplete="off"
            className={fieldClass}
          />
          <span className="text-xs font-normal text-muted">
            Solo si no es el cliente.
          </span>
        </label>

        {notice ? (
          <div
            role="alert"
            className="space-y-2 rounded-md border border-border p-3"
          >
            <p>{notice.message}</p>
            {notice.action === "sign-in" ? (
              <Link href="/login?reason=expired" className={buttonClass}>
                {notice.label}
              </Link>
            ) : notice.label ? (
              <button
                type="button"
                disabled={saving}
                className={buttonClass}
                onClick={() => act(notice.action)}
              >
                {notice.label}
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={saving}
            className="press min-h-11 rounded-md bg-accent px-4 text-sm font-semibold text-background disabled:opacity-60"
          >
            {saving ? "Guardando…" : "Dar turno"}
          </button>
          <Link href={cancelHref} className={buttonClass}>
            Cancelar
          </Link>
        </div>
      </form>
    </div>
  );
}
