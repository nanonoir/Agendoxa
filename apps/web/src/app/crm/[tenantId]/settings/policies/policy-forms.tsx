"use client";

import { useActionState, useRef, useState } from "react";
import { FloppyDiskIcon } from "@phosphor-icons/react/dist/ssr/FloppyDisk";
import { CrmAlert, FieldError, fieldProps } from "@/components/crm-alert";
import { useFormValidation } from "@/components/use-form-validation";
import { CrmSelect } from "../../CrmSelect";
import {
  assignmentModes,
  maxPolicyNumber,
  type AssignmentMode,
  type NumericPolicyField,
  type PolicyFields,
} from "@/lib/api/policy-contract.mjs";
import type { PolicyAction, PolicyResult } from "./policy-actions";
import { assignmentLabels, policyNumberLabels } from "./policy-copy";

function Result({ result }: { result: PolicyResult | null }) {
  return (
    result && (
      <CrmAlert variant={result.kind === "ok" ? "success" : "error"}>
        <p>{result.message}</p>
      </CrmAlert>
    )
  );
}

function usePolicyAction(action: PolicyAction) {
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  return useActionState<PolicyResult | null, FormData>(
    async (previous, form) => {
      const signature = JSON.stringify(
        [...form.entries()].filter(([name]) => !name.startsWith("$ACTION_")),
      );
      const key =
        attempt.current?.signature === signature
          ? attempt.current.key
          : crypto.randomUUID();
      attempt.current = { signature, key };
      form.set("requestKey", key);
      const result = await action(previous, form);
      if (!result.retry) attempt.current = null;
      return result;
    },
    null,
  );
}

export function PolicyForm({
  action,
  fields,
  keys,
  emptyLabel,
}: {
  action: PolicyAction;
  fields: PolicyFields;
  keys: readonly NumericPolicyField[];
  emptyLabel: string;
}) {
  const [result, submit, pending] = usePolicyAction(action);
  const [draft, setDraft] = useState<
    Partial<Record<NumericPolicyField, string>>
  >(() =>
    Object.fromEntries(keys.map((key) => [key, fields[key]?.toString() ?? ""])),
  );
  const { errors, onSubmit, clear } = useFormValidation();
  return (
    <form
      action={submit}
      noValidate
      onSubmit={onSubmit}
      onInput={clear}
      onResetCapture={(event) => event.preventDefault()}
      className="space-y-3"
    >
      <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
        {keys.map((key) => (
          <label key={key} className="grid min-w-0 content-start gap-1 text-sm">
            {policyNumberLabels[key]}
            <input
              id={`policy-${key}`}
              type="number"
              name={key}
              className="crm-field"
              placeholder={emptyLabel}
              step={1}
              min={key === "futureBookingLimit" ? 1 : 0}
              max={maxPolicyNumber}
              value={draft[key] ?? ""}
              onChange={(event) =>
                setDraft({ ...draft, [key]: event.target.value })
              }
              {...fieldProps(`policy-${key}`, errors[key])}
            />
            <FieldError forId={`policy-${key}`}>{errors[key]}</FieldError>
          </label>
        ))}
      </fieldset>
      <button type="submit" className="crm-button primary" disabled={pending}>
        <FloppyDiskIcon aria-hidden="true" size={18} />
        {pending ? "Guardando…" : "Guardar política"}
      </button>
      <Result result={result} />
    </form>
  );
}

export function AssignmentForm({
  mode,
  action,
}: {
  mode: AssignmentMode;
  action: PolicyAction;
}) {
  const [result, submit, pending] = usePolicyAction(action);
  const [draft, setDraft] = useState<string>(mode);
  return (
    <form
      action={submit}
      noValidate
      onResetCapture={(event) => event.preventDefault()}
      className="space-y-3"
    >
      <div className="grid gap-1 text-sm">
        <span aria-hidden="true">Modo de asignación de recurso</span>
        <CrmSelect
          label="Modo de asignación de recurso"
          name="mode"
          disabled={pending}
          value={draft}
          options={assignmentModes.map((item) => ({
            value: item,
            label: assignmentLabels[item],
          }))}
          onValueChange={setDraft}
        />
      </div>
      <button type="submit" className="crm-button primary" disabled={pending}>
        <FloppyDiskIcon aria-hidden="true" size={18} />
        {pending ? "Guardando…" : "Guardar asignación"}
      </button>
      <Result result={result} />
    </form>
  );
}
