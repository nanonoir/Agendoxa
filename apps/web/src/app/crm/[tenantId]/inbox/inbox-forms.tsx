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
    <button
      type="button"
      onClick={() => router.refresh()}
      aria-label="Actualizar conversaciones"
      title="Actualizar"
      className="grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-(--selected) hover:text-accent"
    >
      <ArrowClockwiseIcon size={18} aria-hidden />
    </button>
  );
}

/**
 * Keeps the history scrolled to the newest message: on open, and when a
 * message arrives while the reader is already near the bottom.
 */
export function ScrollToLatest({
  count,
  children,
  className,
}: {
  count: number;
  children: React.ReactNode;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  useEffect(() => {
    const element = box.current;
    if (element && nearBottom.current) element.scrollTop = element.scrollHeight;
  }, [count]);
  return (
    <div
      ref={box}
      onScroll={(event) => {
        const element = event.currentTarget;
        nearBottom.current =
          element.scrollHeight - element.scrollTop - element.clientHeight < 80;
      }}
      className={className}
    >
      {children}
    </div>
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
      className="space-y-2"
    >
      <div className="flex items-end gap-2">
        <label htmlFor={fieldId} className="sr-only">
          Respuesta manual
        </label>
        <textarea
          id={fieldId}
          {...fieldProps(fieldId, errors.text)}
          name="text"
          required
          data-required-message={TEXT_REQUIRED}
          rows={1}
          maxLength={4096}
          value={text}
          readOnly={pending}
          placeholder="Escribí un mensaje…"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends, Shift+Enter adds a line, like WhatsApp Web.
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          className="crm-field field-sizing-content max-h-40 min-h-11 flex-1 resize-none rounded-3xl px-4 py-2.5"
        />
        <button
          type="submit"
          disabled={pending}
          aria-label={pending ? "Enviando…" : "Enviar"}
          title="Enviar"
          className="grid size-11 shrink-0 place-items-center rounded-full bg-accent text-background hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
        >
          <PaperPlaneRightIcon size={20} weight="fill" aria-hidden />
        </button>
      </div>
      <FieldError forId={fieldId}>{errors.text}</FieldError>
      <Feedback result={result} />
    </form>
  );
}

/** `compact` hides the visible caption; the select keeps its label. */
export function TakeoverDuration({ compact = false }: { compact?: boolean }) {
  const defaultValue = takeoverDurationOptions[0].value;
  const [duration, setDuration] = useState(defaultValue);
  return (
    <div className={`grid gap-1 text-sm ${compact ? "min-w-44" : "min-w-48"}`}>
      <span aria-hidden="true" className={compact ? "sr-only" : "font-medium"}>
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
