"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/ssr/ArrowClockwise";
import { PaperPlaneRightIcon } from "@phosphor-icons/react/dist/ssr/PaperPlaneRight";
import { CrmAlert, FieldError, fieldProps } from "@/components/crm-alert";
import { useFormValidation } from "@/components/use-form-validation";
import { CrmSelect } from "../CrmSelect";
import type { InboxAction, InboxResult } from "./inbox-actions";
import {
  serializeTakeoverMinutes,
  takeoverDurationOptions,
} from "./takeover-duration.mjs";

const REFRESH_MS = 10_000;

const button = "crm-button";

const TEXT_REQUIRED = "Escribí el mensaje antes de enviarlo.";

function Feedback({ result }: { result: InboxResult | null }) {
  return (
    result && (
      <CrmAlert variant={result.kind === "error" ? "error" : "success"}>
        <p>{result.message}</p>
      </CrmAlert>
    )
  );
}

/** New messages arrive while the tab is visible; typed text is kept. */
export function InboxRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [router]);
  return (
    <button type="button" onClick={() => router.refresh()} className={button}>
      <ArrowClockwiseIcon size={20} aria-hidden /> Actualizar
    </button>
  );
}

export function ReplyForm({ action }: { action: InboxAction }) {
  const [text, setText] = useState("");
  // Kept while the outcome of the same text is unknown, so a retry or a
  // second click can never send it twice.
  const attempt = useRef<{ text: string; key: string } | null>(null);
  const [result, submit, pending] = useActionState<
    InboxResult | null,
    FormData
  >(async (_previous, form) => {
    if (attempt.current?.text !== text)
      attempt.current = { text, key: `crm-${crypto.randomUUID()}` };
    form.set("idempotencyKey", attempt.current.key);
    let next: InboxResult;
    try {
      next = await action(form);
    } catch {
      next = {
        kind: "error",
        message:
          "No pudimos confirmar el resultado. Reintentá sin cambiar el texto: no se duplica.",
        retrySameRequest: true,
      };
    }
    if (!next.retrySameRequest) attempt.current = null;
    if (next.clearDraft) setText("");
    return next;
  }, null);

  const { errors, onSubmit, clear } = useFormValidation();
  const fieldId = `${useId()}-reply-text`;

  return (
    <form
      action={submit}
      noValidate
      onSubmit={onSubmit}
      onInput={clear}
      className="space-y-3"
    >
      <div className="space-y-1">
        <label
          htmlFor={fieldId}
          className="block text-sm font-medium text-foreground"
        >
          Respuesta manual
        </label>
        <textarea
          id={fieldId}
          {...fieldProps(fieldId, errors.text)}
          name="text"
          required
          data-required-message={TEXT_REQUIRED}
          rows={3}
          maxLength={4096}
          value={text}
          readOnly={pending}
          onChange={(event) => setText(event.target.value)}
          className="crm-field min-h-24 resize-y"
        />
        <FieldError forId={fieldId}>{errors.text}</FieldError>
      </div>
      <button type="submit" disabled={pending} className="crm-button primary">
        <PaperPlaneRightIcon size={20} aria-hidden />
        {pending ? "Enviando…" : "Enviar"}
      </button>
      <Feedback result={result} />
    </form>
  );
}

export function TakeoverDuration() {
  const defaultValue = takeoverDurationOptions[0].value;
  const [duration, setDuration] = useState(defaultValue);
  return (
    <div className="grid min-w-48 gap-1 text-sm">
      <span aria-hidden="true" className="font-medium">
        Duración
      </span>
      <CrmSelect
        label="Duración"
        defaultValue={defaultValue}
        onValueChange={setDuration}
        options={takeoverDurationOptions}
      />
      <input
        type="hidden"
        name="minutes"
        value={serializeTakeoverMinutes(duration)}
      />
    </div>
  );
}

export function ControlForm({
  action,
  label,
  children,
}: {
  action: InboxAction;
  label: string;
  children?: React.ReactNode;
}) {
  const [result, submit, pending] = useActionState<
    InboxResult | null,
    FormData
  >((_previous, form) => action(form), null);
  return (
    <form action={submit} className="space-y-1">
      <div className="flex flex-wrap items-end gap-2">
        {children}
        <button type="submit" disabled={pending} className={button}>
          {pending ? "Guardando…" : label}
        </button>
      </div>
      <Feedback result={result} />
    </form>
  );
}
