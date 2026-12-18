"use client";

import Image from "next/image";
import { QrCodeIcon } from "@phosphor-icons/react/dist/ssr/QrCode";
import { CircleNotchIcon } from "@phosphor-icons/react/dist/ssr/CircleNotch";
import { CheckIcon } from "@phosphor-icons/react/dist/ssr/Check";
import { useFormStatus } from "react-dom";
import {
  createContext,
  useActionState,
  useContext,
  useEffect,
  useId,
  useState,
  type ReactNode,
} from "react";
import { CrmAlert, FieldError, fieldProps } from "@/components/crm-alert";
import {
  useFormValidation,
  type FieldErrors,
} from "@/components/use-form-validation";
import {
  connectionLabelLimit,
  type DemoQr,
  type WhatsAppConnection,
} from "@/lib/api/whatsapp-contract.mjs";
import type { WhatsAppAction, WhatsAppResult } from "./whatsapp-actions";

const input = "crm-field";
const button = "crm-button";

type ResourceOption = { id: string; name: string };

// The field errors of the WhatsAppForm a field sits in.
const ErrorsContext = createContext<FieldErrors>({});

function Feedback({ result }: { result: WhatsAppResult | null }) {
  return (
    result &&
    result.kind !== "qr" && (
      <CrmAlert variant={result.kind === "error" ? "error" : "success"}>
        <p>{result.message}</p>
      </CrmAlert>
    )
  );
}

/** The confirmation that retires a connection; the form refuses without it. */
export function RetireConfirmation() {
  const id = useId();
  const error = useContext(ErrorsContext).confirmed;
  return (
    <div className="space-y-1">
      <label className="crm-choice">
        <input
          type="checkbox"
          name="confirmed"
          id={id}
          required
          data-required-message="Confirmá el retiro de la conexión para continuar."
          className="size-4 accent-accent"
          {...fieldProps(id, error)}
        />
        Confirmo el retiro de esta conexión
      </label>
      <FieldError forId={id}>{error}</FieldError>
    </div>
  );
}

export function WhatsAppForm({
  action,
  label,
  children,
  onSuccess,
  checked,
  icon,
  variant = "",
}: {
  action: WhatsAppAction;
  label: string;
  children?: ReactNode;
  onSuccess?: () => void;
  checked?: boolean;
  icon?: ReactNode;
  variant?: "" | "primary" | "danger";
}) {
  const [result, submit, pending] = useActionState<
    WhatsAppResult | null,
    FormData
  >(async (previous, form) => {
    const next = await action(previous, form);
    if (next.kind === "ok") onSuccess?.();
    return next;
  }, null);
  const { errors, onSubmit, clear } = useFormValidation();

  return (
    <form
      action={submit}
      noValidate
      onSubmit={onSubmit}
      onInput={clear}
      aria-busy={pending}
      className="min-w-0 space-y-2"
    >
      <fieldset disabled={pending} className="space-y-3">
        <ErrorsContext value={errors}>{children}</ErrorsContext>
        {checked === undefined ? (
          <button type="submit" className={`${button} ${variant}`}>
            {icon}
            {pending ? "Guardando…" : label}
          </button>
        ) : (
          <button
            type="submit"
            role="switch"
            aria-label={label}
            aria-checked={checked}
            className="crm-switch"
          >
            {pending ? "Guardando…" : checked ? "Activada" : "Desactivada"}
            <span className="crm-switch-track" aria-hidden />
          </button>
        )}
      </fieldset>
      {pending ? (
        <span role="status" className="sr-only">
          Guardando cambios
        </span>
      ) : (
        <Feedback result={result} />
      )}
    </form>
  );
}

function ConnectionFields({
  connection,
  resources,
}: {
  connection?: WhatsAppConnection;
  resources: ResourceOption[];
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const numberId = `${id}-number`;
  const [label, setLabel] = useState(connection?.label ?? "");
  const [number, setNumber] = useState("");
  const [scope, setScope] = useState<string>(
    connection?.scope.kind ?? "GENERAL",
  );
  const [selected, setSelected] = useState(
    connection?.scope.kind === "RESOURCES" ? connection.scope.resourceIds : [],
  );
  const errors = useContext(ErrorsContext);
  return (
    <div className="space-y-3">
      <div className="grid gap-1 text-sm">
        <label htmlFor={labelId}>Nombre de la conexión</label>
        <input
          id={labelId}
          name="label"
          className={input}
          required
          data-required-message="Ingresá un nombre para la conexión."
          maxLength={connectionLabelLimit}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          {...fieldProps(labelId, errors.label)}
        />
        <FieldError forId={labelId}>{errors.label}</FieldError>
      </div>
      {!connection && (
        <div className="grid gap-1 text-sm">
          <label htmlFor={numberId}>Número internacional</label>
          <input
            id={numberId}
            name="number"
            className={input}
            type="tel"
            placeholder="+12025550103"
            required
            data-required-message="Ingresá el número internacional con + y código de país, sin espacios."
            pattern="\+[1-9][0-9]{1,14}"
            data-pattern-message="Ingresá el número internacional con + y código de país, sin espacios."
            value={number}
            onChange={(event) => setNumber(event.target.value)}
            {...fieldProps(numberId, errors.number)}
          />
          <FieldError forId={numberId}>{errors.number}</FieldError>
        </div>
      )}
      <fieldset className="flex flex-wrap gap-2 text-sm">
        <legend className="mb-2">Alcance</legend>
        {["GENERAL", "RESOURCES"].map((value) => (
          <label key={value} className="crm-choice">
            <input
              type="radio"
              name="scope"
              value={value}
              checked={scope === value}
              onChange={() => setScope(value)}
            />
            {value === "GENERAL" ? "Todo el negocio" : "Elegir recursos"}
          </label>
        ))}
      </fieldset>
      {scope === "RESOURCES" && (
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm">Recursos de la conexión</legend>
          {resources.length === 0 && (
            <p className="text-sm text-muted">
              Sin recursos activos disponibles.
            </p>
          )}
          {resources.map(({ id, name }) => (
            <label key={id} className="crm-choice wrap-anywhere">
              <input
                type="checkbox"
                name="resourceIds"
                value={id}
                checked={selected.includes(id)}
                className="size-4 accent-accent"
                onChange={(event) =>
                  setSelected(
                    event.target.checked
                      ? [...selected, id]
                      : selected.filter((item) => item !== id),
                  )
                }
              />
              {name}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

export function ConnectionForm({
  action,
  connection,
  resources,
}: {
  action: WhatsAppAction;
  connection?: WhatsAppConnection;
  resources: ResourceOption[];
}) {
  const [revision, setRevision] = useState(0);
  return (
    <WhatsAppForm
      action={action}
      label={connection ? "Guardar conexión" : "Crear conexión"}
      variant="primary"
      icon={<CheckIcon size={20} aria-hidden />}
      onSuccess={
        connection ? undefined : () => setRevision((value) => value + 1)
      }
    >
      <ConnectionFields
        key={
          connection
            ? JSON.stringify([connection.label, connection.scope])
            : revision
        }
        connection={connection}
        resources={resources}
      />
    </WhatsAppForm>
  );
}

// Must render inside the form: useFormStatus exposes the submitted intent.
function QrButton({ idleLabel }: { idleLabel: string }) {
  const { pending, data } = useFormStatus();
  const preparing = pending && data?.get("intent") === "qr";
  return (
    <>
      <button type="submit" name="intent" value="qr" className={button}>
        {preparing ? (
          <CircleNotchIcon size={20} aria-hidden className="animate-spin" />
        ) : (
          <QrCodeIcon size={20} aria-hidden />
        )}
        {preparing ? "Preparando QR…" : pending ? "Cargando…" : idleLabel}
      </button>
      {preparing && (
        <span role="status" className="sr-only">
          Preparando QR…
        </span>
      )}
    </>
  );
}

export function PairingForm({
  action,
  demo,
}: {
  action: WhatsAppAction;
  demo: boolean;
}) {
  const [qr, setQr] = useState<DemoQr | null>(null);
  const [expired, setExpired] = useState(false);
  const [result, submit, pending] = useActionState<
    WhatsAppResult | null,
    FormData
  >(async (previous, data) => {
    setQr(null);
    setExpired(false);
    const next = await action(previous, data);
    if (next.kind === "qr") setQr(next.qr);
    return next.kind === "qr" ? null : next;
  }, null);

  useEffect(() => {
    if (!qr) return;
    const timer = window.setTimeout(
      () => {
        setQr(null);
        setExpired(true);
      },
      Math.max(0, Date.parse(qr.expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [qr]);

  return (
    <form
      action={submit}
      noValidate
      aria-busy={pending}
      className="min-w-0 space-y-2 has-[img]:w-full"
    >
      <fieldset disabled={pending} className="space-y-3">
        <QrButton
          idleLabel={
            qr
              ? demo
                ? "Renovar QR de prueba"
                : "Renovar QR"
              : demo
                ? "Obtener QR de prueba"
                : "Obtener QR para vincular"
          }
        />
        {qr && (
          <div
            className="grid justify-items-center gap-3 rounded-xl bg-background p-4 text-center"
            role="status"
          >
            <p className="text-sm font-medium">
              {demo ? "Vinculación simulada" : "Escaneá con WhatsApp"}
            </p>
            <Image
              src={`data:image/png;base64,${qr.imageBase64}`}
              width={168}
              height={168}
              alt={demo ? "QR de prueba de WAHA" : "QR para vincular WhatsApp"}
              unoptimized
            />
            <p className="text-sm text-muted">
              {demo
                ? "El QR de prueba vence en un minuto y contiene texto de demostración."
                : "En el teléfono: WhatsApp › Dispositivos vinculados › Vincular un dispositivo. El QR vence pronto; después de escanearlo, actualizá los estados."}
            </p>
            <div className="flex flex-wrap gap-2">
              {demo && (
                <button
                  type="submit"
                  name="intent"
                  value="demo-link"
                  className={button}
                >
                  Simular vinculación
                </button>
              )}
              <button
                type="button"
                onClick={() => setQr(null)}
                className={button}
              >
                Cerrar QR
              </button>
            </div>
          </div>
        )}
      </fieldset>
      {expired && (
        <CrmAlert variant="warning">
          <p>El QR venció. Podés solicitar uno nuevo.</p>
        </CrmAlert>
      )}
      <Feedback result={result} />
    </form>
  );
}
