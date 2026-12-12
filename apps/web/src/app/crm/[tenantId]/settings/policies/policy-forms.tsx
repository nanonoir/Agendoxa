"use client";

import { useActionState, useRef, useState } from "react";
import {
  assignmentModes,
  maxPolicyNumber,
  type AssignmentMode,
  type NumericPolicyField,
  type PolicyFields,
} from "@/lib/api/policy-contract.mjs";
import type { PolicyAction, PolicyResult } from "./policy-actions";
import { assignmentLabels, policyNumberLabels } from "./policy-copy";

const input =
  "min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm";
const button =
  "min-h-11 rounded-md bg-accent px-4 text-sm font-medium text-background disabled:opacity-60";

function Result({ result }: { result: PolicyResult | null }) {
  return (
    result && (
      <p role={result.kind === "ok" ? "status" : "alert"} className="text-sm">
        {result.message}
      </p>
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
}: {
  action: PolicyAction;
  fields: PolicyFields;
  keys: readonly NumericPolicyField[];
}) {
  const [result, submit, pending] = usePolicyAction(action);
  const [draft, setDraft] = useState<
    Partial<Record<NumericPolicyField, string>>
  >(() =>
    Object.fromEntries(keys.map((key) => [key, fields[key]?.toString() ?? ""])),
  );
  return (
    <form
      action={submit}
      onReset={(event) => event.preventDefault()}
      className="space-y-3"
    >
      <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
        {keys.map((key) => (
          <label key={key} className="grid min-w-0 content-start gap-1 text-sm">
            {policyNumberLabels[key]}
            <input
              type="number"
              name={key}
              className={input}
              step={1}
              min={key === "futureBookingLimit" ? 1 : 0}
              max={maxPolicyNumber}
              value={draft[key] ?? ""}
              onChange={(event) =>
                setDraft({ ...draft, [key]: event.target.value })
              }
            />
          </label>
        ))}
      </fieldset>
      <button type="submit" className={button} disabled={pending}>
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
      onReset={(event) => event.preventDefault()}
      className="space-y-3"
    >
      <label className="grid gap-1 text-sm">
        Modo de asignación de recurso
        <select
          name="mode"
          className={input}
          disabled={pending}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        >
          {assignmentModes.map((item) => (
            <option key={item} value={item}>
              {assignmentLabels[item]}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className={button} disabled={pending}>
        {pending ? "Guardando…" : "Guardar asignación"}
      </button>
      <Result result={result} />
    </form>
  );
}
