"use client";

import type { CustomerSummary, FreeSlot } from "@agendoxa/shared";
import Link from "next/link";
import { CalendarCheckIcon } from "@phosphor-icons/react/dist/ssr/CalendarCheck";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/ssr/MagnifyingGlass";
import { ClockIcon } from "@phosphor-icons/react/dist/ssr/Clock";
import { UserIcon } from "@phosphor-icons/react/dist/ssr/User";
import { StackIcon } from "@phosphor-icons/react/dist/ssr/Stack";
import { CheckIcon } from "@phosphor-icons/react/dist/ssr/Check";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { CrmAlert, FieldError, fieldProps } from "@/components/crm-alert";
import { clock, longDate } from "../../agenda/agenda-time";
import { CrmSelect } from "../../CrmSelect";
import { DateField } from "../../DateField";
import { formatCustomerName, formatPrice } from "../../customers/customer-copy";
import {
  freeSlotsAction,
  searchCustomersAction,
  type createBookingAction,
} from "./booking-actions";
import {
  attemptAfter,
  attemptFor,
  bookingBody,
  type BookingFormInput,
  CUSTOMER_SEARCH_HINT,
  createFailureCopy,
  customerSearch,
  fieldsCopy,
  slotStarts,
  type Attempt,
} from "./booking-create.mjs";

type Option = { id: string; name: string };
export type ServiceOption = Option & {
  durationMinutes: number;
  price: string;
  resources: Option[];
};
type Notice = ReturnType<typeof createFailureCopy>;

const panelClass = "crm-panel flex min-w-0 flex-col gap-4";
const stepClass = "flex items-center gap-2 text-lg font-semibold";
const labelClass = "flex flex-col gap-1.5 text-sm font-medium";
const fieldClass = "crm-field";
const buttonClass = "crm-button";
const resultClass =
  "press flex min-h-11 w-full items-center justify-between gap-2 rounded-[10px] border border-input bg-background px-3 py-2 text-left text-sm font-medium text-foreground hover:border-accent";
// Segmented control and free-slot grid: real radios, hidden inside the
// label a person taps; focus shows on the label.
const segmentClass = "crm-choice text-center";
const slotClass = "crm-choice crm-slot font-mono";
const legendClass = "mb-2 text-sm font-medium";

const isBlocked = (customer: CustomerSummary) =>
  customer.currentRestriction === "BLOCKED";

type FieldKey = "service" | "date" | "slot" | "customer" | "fullName" | "phone";
type Errors = Partial<Record<FieldKey, string>>;
// Same rule as phoneE164Schema: + then 2 to 15 digits, the first not 0.
const E164 = /^\+[1-9][0-9]{1,14}$/;

export function BookingCreateForm({
  tenantId,
  services,
  initialDate,
  initialSlots,
  base,
  listQuery,
  timeZone,
  createAction,
}: {
  tenantId: string;
  services: ServiceOption[];
  initialDate: string;
  initialSlots: FreeSlot[] | null;
  base: string;
  listQuery: string;
  timeZone: string;
  createAction: (
    input: Parameters<typeof createBookingAction>[2],
    key: string,
  ) => ReturnType<typeof createBookingAction>;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [customers, setCustomers] = useState<CustomerSummary[] | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const searchRequest = useRef(0);
  const activeCustomer = customers?.[activeIndex];
  const [customer, setCustomer] = useState<CustomerSummary | null>(null);
  // A new customer is created by POST /bookings itself (bookings.create).
  const [isNew, setIsNew] = useState(false);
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
  const [errors, setErrors] = useState<Errors>({});
  const [searching, startSearch] = useTransition();
  const [saving, startSave] = useTransition();
  const slotRequest = useRef(0);
  const slotsRef = useRef<HTMLFieldSetElement>(null);
  const serviceRef = useRef<HTMLInputElement>(null);
  const queryRef = useRef<HTMLInputElement>(null);
  const dateRef = useRef<HTMLDivElement>(null);
  const resources = services.find(({ id }) => id === serviceId)?.resources;
  const clearError = (...keys: FieldKey[]) =>
    setErrors((current) => {
      if (!keys.some((key) => key in current)) return current;
      const next = { ...current };
      for (const key of keys) delete next[key];
      return next;
    });

  // Always every professional: slotStarts filters by the chosen one, so going
  // back to "Cualquiera" needs no new read.
  function loadSlots(next: { serviceId: string; date: string }) {
    const request = ++slotRequest.current;
    setSlots(null);
    setSlotsFailed(false);
    setStartAt("");
    if (!next.date || !next.serviceId) {
      setSlots([]);
      return;
    }
    void freeSlotsAction(tenantId, next.serviceId, next.date)
      .catch(() => ({ ok: false as const }))
      .then((result) => {
        if (request !== slotRequest.current) return;
        setSlots(result.ok ? result.value : []);
        setSlotsFailed(!result.ok);
      });
  }

  function search(text: string) {
    const request = ++searchRequest.current;
    setActiveIndex(-1);
    setCustomers(null);
    const checked = customerSearch(text);
    if (!checked.ok) {
      setCustomers(null);
      setSearchNotice(checked.message);
      return;
    }
    startSearch(async () => {
      const result = await searchCustomersAction(tenantId, checked.query ?? "");
      if (request !== searchRequest.current) return;
      setCustomers(result.ok ? result.value : null);
      setSearchNotice(
        result.ok ? null : "No pudimos buscar clientes. Probá de nuevo.",
      );
    });
  }

  function selectCustomer(item: CustomerSummary) {
    setCustomer(item);
    setNotice(null);
    clearError("customer");
    setActiveIndex(-1);
  }

  // What is missing or wrong, in the order the form shows it.
  function fieldErrors(): Errors {
    const found: Errors = {};
    if (!serviceId) found.service = "Elegí un servicio.";
    if (!date) found.date = "Elegí el día del turno.";
    else if (slots !== null && !startAt)
      found.slot = starts.length
        ? "Elegí un horario libre."
        : "No hay horarios libres ese día. Probá con otro día.";
    if (isNew) {
      const name = fullName.trim();
      if (!name) found.fullName = "Escribí el nombre del cliente nuevo.";
      else if (Array.from(name).length > 120)
        found.fullName = "El nombre puede tener hasta 120 caracteres.";
      const number = phone.trim();
      if (number && !E164.test(number))
        found.phone =
          "Ingresá el teléfono con código de país, sin espacios (por ejemplo, +5491122334455), o dejalo vacío.";
    } else if (!customer) {
      found.customer = "Buscá y elegí un cliente, o cargá uno nuevo.";
    }
    return found;
  }

  function focusFirst(found: Errors) {
    const first = (
      ["service", "date", "slot", "customer", "fullName", "phone"] as const
    ).find((key) => found[key]);
    const target = {
      service: () => serviceRef.current,
      date: () =>
        dateRef.current?.querySelector<HTMLElement>("[role=spinbutton]"),
      slot: () => slotsRef.current,
      customer: () =>
        queryRef.current ?? document.getElementById("booking-customer-change"),
      fullName: () => document.getElementById("booking-new-name"),
      phone: () => document.getElementById("booking-new-phone"),
    };
    if (first) target[first]()?.focus();
  }

  async function save(input: BookingFormInput, current: Attempt) {
    let result: Awaited<ReturnType<typeof createAction>>;
    try {
      result = await createAction(input, current.key);
    } catch {
      // The outcome is unknown: keep the key so a retry replays, not repeats.
      setAttempt(current);
      setNotice(
        createFailureCopy({ kind: "unavailable", retryWithSameKey: true }),
      );
      return;
    }
    if (result.ok) {
      router.push(`${base}/${result.value.bookingId}${listQuery}`);
      return;
    }
    setAttempt(attemptAfter(current, result.failure));
    setNotice(createFailureCopy(result.failure));
  }

  function submit(acknowledgeBlockedCustomer = false) {
    const found = fieldErrors();
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setNotice(null);
      focusFirst(found);
      return;
    }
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
    startSave(() => save(input, current));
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
  const service = services.find(({ id }) => id === serviceId);
  const summary = [
    service?.name,
    resources?.find((resource) => resource.id === resourceId)?.name ??
      "Cualquier profesional",
    date ? longDate(date) : null,
    startAt ? clock(startAt, timeZone) : "Elegí un horario",
    isNew
      ? fullName.trim()
      : customer
        ? formatCustomerName(customer.fullName)
        : null,
  ].filter(Boolean);

  // Steps 1-2 belong to the booking form; step 3 holds the customer search,
  // its own form, so it follows it and its fields and the submit button join
  // the booking form through form="booking-form".
  return (
    <div className="crm-create mx-auto grid w-full min-w-0 max-w-6xl items-start gap-5 lg:grid-cols-[minmax(0,1fr)_21rem]">
      <form
        id="booking-form"
        aria-label="Datos del turno"
        noValidate
        className="animate-enter flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <section aria-labelledby="booking-step-service" className={panelClass}>
          <h2 id="booking-step-service" className={stepClass}>
            <StackIcon size={20} aria-hidden className="text-accent" />1 ·
            Servicio
          </h2>
          <div className={labelClass}>
            <span aria-hidden="true">Servicio</span>
            <CrmSelect
              ref={serviceRef}
              label="Servicio"
              searchable
              required
              invalid={!!errors.service}
              describedBy={errors.service ? "booking-service-error" : undefined}
              value={serviceId}
              onValueChange={(next) => {
                setServiceId(next);
                setResourceId("");
                clearError("service", "slot");
                loadSlots({ serviceId: next, date });
              }}
              options={services.map(({ id, name }) => ({
                value: id,
                label: name,
              }))}
            />
            <FieldError forId="booking-service">{errors.service}</FieldError>
          </div>
          {service ? (
            <p className="flex flex-wrap gap-x-3 text-sm text-muted">
              <span>{service.durationMinutes} min</span>
              <span className="font-mono text-foreground">
                {formatPrice(service.price)}
              </span>
            </p>
          ) : null}
        </section>

        <section aria-labelledby="booking-step-slot" className={panelClass}>
          <h2 id="booking-step-slot" className={stepClass}>
            <ClockIcon size={20} aria-hidden className="text-accent" />2 ·
            Profesional y horario
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className={labelClass}>
              <span aria-hidden="true">Profesional</span>
              <CrmSelect
                label="Profesional"
                searchable
                value={resourceId}
                onValueChange={(next) => {
                  setResourceId(next);
                  setStartAt("");
                }}
                options={[
                  { value: "", label: "Cualquiera" },
                  ...(resources ?? []).map(({ id, name }) => ({
                    value: id,
                    label: name,
                  })),
                ]}
              />
            </div>
            <div ref={dateRef} className={labelClass}>
              <span aria-hidden="true">Día</span>
              <DateField
                label="Día"
                value={date}
                required
                invalid={!!errors.date}
                describedBy={errors.date ? "booking-date-error" : undefined}
                timeZone={timeZone}
                onValueChange={(next) => {
                  setDate(next);
                  clearError("date", "slot");
                  loadSlots({ serviceId, date: next });
                }}
              />
              <FieldError forId="booking-date">{errors.date}</FieldError>
            </div>
          </div>

          <p role="status" className="sr-only">
            {slots === null
              ? "Buscando horarios"
              : slotsFailed
                ? ""
                : startAt
                  ? `Horario elegido: ${clock(startAt, timeZone)}`
                  : `${starts.length} horarios disponibles`}
          </p>
          <fieldset
            ref={slotsRef}
            tabIndex={-1}
            aria-busy={slots === null}
            aria-invalid={errors.slot ? true : undefined}
            aria-describedby={errors.slot ? "booking-slot-error" : undefined}
          >
            <legend className={legendClass}>Horario libre</legend>
            {slots === null ? (
              <p className="text-sm text-muted">Buscando horarios…</p>
            ) : slotsFailed ? (
              <CrmAlert
                actions={
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => loadSlots({ serviceId, date })}
                  >
                    Reintentar
                  </button>
                }
              >
                <p>No pudimos cargar los horarios.</p>
              </CrmAlert>
            ) : starts.length === 0 ? (
              <p className="text-sm text-muted">
                No hay horarios libres ese día.
              </p>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,5.5rem),1fr))] gap-2">
                {starts.map((start) => (
                  <label key={start} className={slotClass}>
                    <input
                      type="radio"
                      name="startAt"
                      value={start}
                      checked={startAt === start}
                      onChange={() => {
                        setStartAt(start);
                        clearError("slot");
                      }}
                      className="sr-only"
                    />
                    {startAt === start && <CheckIcon size={16} aria-hidden />}
                    {clock(start, timeZone)}
                  </label>
                ))}
              </div>
            )}
            <FieldError forId="booking-slot">{errors.slot}</FieldError>
          </fieldset>
        </section>
      </form>

      <section
        aria-labelledby="booking-customer"
        className={`animate-enter ${panelClass}`}
      >
        <h2 id="booking-customer" className={stepClass}>
          <UserIcon size={20} aria-hidden className="text-accent" />3 · Cliente
        </h2>
        <fieldset className="grid grid-cols-2 gap-2">
          <legend className="sr-only">Tipo de cliente</legend>
          {(
            [
              [false, "Ya registrado"],
              [true, "Cliente nuevo"],
            ] as const
          ).map(([value, label]) => (
            <label key={String(value)} className={segmentClass}>
              <input
                type="radio"
                name="customerKind"
                checked={isNew === value}
                onChange={() => {
                  setIsNew(value);
                  setNotice(null);
                  clearError("customer", "fullName", "phone");
                }}
                className="sr-only"
              />
              {isNew === value && <CheckIcon size={16} aria-hidden />}
              {label}
            </label>
          ))}
        </fieldset>
        {isNew ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={labelClass}>
              Nombre
              <input
                id="booking-new-name"
                form="booking-form"
                value={fullName}
                onChange={(event) => {
                  setFullName(event.target.value);
                  clearError("fullName");
                }}
                required
                maxLength={120}
                autoComplete="off"
                {...fieldProps("booking-new-name", errors.fullName)}
                className={fieldClass}
              />
              <FieldError forId="booking-new-name">
                {errors.fullName}
              </FieldError>
            </label>
            <label className={labelClass}>
              Teléfono (opcional)
              <input
                id="booking-new-phone"
                form="booking-form"
                type="tel"
                inputMode="tel"
                value={phone}
                onChange={(event) => {
                  setPhone(event.target.value);
                  clearError("phone");
                }}
                placeholder="+5491122334455"
                autoComplete="off"
                {...fieldProps(
                  "booking-new-phone",
                  errors.phone,
                  "booking-new-phone-hint",
                )}
                className={fieldClass}
              />
              <span
                id="booking-new-phone-hint"
                className="text-xs font-normal text-muted"
              >
                Con código de país, sin espacios.
              </span>
              <FieldError forId="booking-new-phone">{errors.phone}</FieldError>
            </label>
          </div>
        ) : customer ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-input bg-background p-3">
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
                <span className="block text-sm text-status-no-show">
                  Bloqueado
                </span>
              ) : null}
            </p>
            <button
              id="booking-customer-change"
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
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-2"
            >
              <label
                className="col-span-full text-sm font-medium"
                htmlFor="booking-customer-query"
              >
                Nombre o teléfono
              </label>
              <input
                id="booking-customer-query"
                ref={queryRef}
                type="search"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={!!customers?.length}
                aria-controls={
                  customers?.length ? "booking-results" : undefined
                }
                aria-activedescendant={
                  activeCustomer ? `match-${activeCustomer.id}` : undefined
                }
                onKeyDown={(event) => {
                  if (!customers?.length || event.nativeEvent.isComposing)
                    return;
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setCustomers(null);
                    setActiveIndex(-1);
                  } else if (event.key === "Enter" && activeCustomer) {
                    event.preventDefault();
                    selectCustomer(activeCustomer);
                  } else if (
                    event.key === "ArrowDown" ||
                    event.key === "ArrowUp"
                  ) {
                    event.preventDefault();
                    const next =
                      event.key === "ArrowDown"
                        ? (activeIndex + 1) % customers.length
                        : activeIndex <= 0
                          ? customers.length - 1
                          : activeIndex - 1;
                    setActiveIndex(next);
                    document
                      .getElementById(`match-${customers[next].id}`)
                      ?.scrollIntoView({ block: "nearest" });
                  }
                }}
                value={query}
                onChange={(event) => {
                  searchRequest.current++;
                  setCustomers(null);
                  setSearchNotice(null);
                  setActiveIndex(-1);
                  clearError("customer");
                  setQuery(event.target.value);
                }}
                maxLength={100}
                {...fieldProps(
                  "booking-customer-query",
                  errors.customer ?? searchNotice ?? undefined,
                  "booking-customer-hint",
                )}
                placeholder="Ej. Lucía o +5493794..."
                className={fieldClass}
              />
              <button
                type="submit"
                disabled={searching}
                className={buttonClass}
              >
                <MagnifyingGlassIcon size={16} aria-hidden />
                {searching ? "Buscando…" : "Buscar"}
              </button>
            </form>
            <p id="booking-customer-hint" className="text-xs text-muted">
              {CUSTOMER_SEARCH_HINT}
            </p>
            <FieldError forId="booking-customer-query">
              {errors.customer ?? searchNotice}
            </FieldError>
            {customers?.length === 0 ? (
              <p role="status" className="text-sm text-muted">
                No encontramos clientes con esa búsqueda.
              </p>
            ) : null}
            {customers?.length ? (
              <>
                <p role="status" className="sr-only">
                  {customers.length} resultados. Usá las flechas y Enter para
                  elegir.
                </p>
                <ul
                  id="booking-results"
                  role="listbox"
                  className="max-h-64 space-y-2 overflow-auto p-1"
                  aria-label="Clientes encontrados"
                >
                  {customers.map((item) => (
                    <li
                      key={item.id}
                      id={`match-${item.id}`}
                      role="option"
                      aria-selected={activeCustomer === item}
                      className={`${resultClass} cursor-pointer aria-selected:ring-2 aria-selected:ring-focus`}
                      onClick={() => selectCustomer(item)}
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
                        <span className="text-xs text-status-no-show">
                          Bloqueado
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        )}
        <label className={labelClass}>
          Quién asiste (opcional)
          <input
            form="booking-form"
            value={attendeeName}
            onChange={(event) => setAttendeeName(event.target.value)}
            autoComplete="off"
            className={fieldClass}
          />
          <span className="text-xs font-normal text-muted">
            Solo si no es el cliente.
          </span>
        </label>
      </section>

      <aside
        className="crm-panel min-w-0 lg:sticky lg:top-6 lg:col-start-2 lg:row-span-2 lg:row-start-1"
        aria-label="Resumen del turno"
      >
        <div className="flex flex-col gap-4">
          <h2 className={stepClass}>Resumen del turno</h2>
          <ul className="space-y-1 text-sm text-muted wrap-anywhere">
            {summary.map((line, index) => (
              <li
                key={index}
                className="first:text-base first:font-semibold first:text-foreground"
              >
                {line}
              </li>
            ))}
          </ul>
          {service && (
            <p className="flex flex-wrap justify-between gap-2 border-t border-border pt-3 font-mono text-sm">
              <span>{service.durationMinutes} min</span>
              <strong>{formatPrice(service.price)}</strong>
            </p>
          )}
          {notice ? (
            <CrmAlert
              variant={
                notice.action === "acknowledge" || notice.action === "sign-in"
                  ? "warning"
                  : "error"
              }
              className="max-h-[40vh] overflow-y-auto md:max-h-none"
              actions={
                notice.action === "sign-in" ? (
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
                ) : undefined
              }
            >
              <p>{notice.message}</p>
            </CrmAlert>
          ) : null}
          <div className="grid gap-2">
            <Link href={base + listQuery} className={buttonClass}>
              Cancelar
            </Link>
            <button
              type="submit"
              form="booking-form"
              disabled={saving}
              className="crm-button primary"
            >
              <CalendarCheckIcon size={20} aria-hidden />
              {saving ? "Guardando…" : "Confirmar turno"}
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
