import type { ReactNode } from "react";
import { CheckCircleIcon } from "@phosphor-icons/react/dist/ssr/CheckCircle";
import { InfoIcon } from "@phosphor-icons/react/dist/ssr/Info";
import { WarningCircleIcon } from "@phosphor-icons/react/dist/ssr/WarningCircle";
import { WarningIcon } from "@phosphor-icons/react/dist/ssr/Warning";
import "./crm-alert.css";

export type CrmAlertVariant = "error" | "warning" | "success" | "info";

const icons = {
  error: WarningCircleIcon,
  warning: WarningIcon,
  success: CheckCircleIcon,
  info: InfoIcon,
} as const;

/**
 * The one message box of the CRM: an error, a warning, a confirmation or a
 * notice. Errors and warnings are announced at once (role="alert"); the rest
 * politely (role="status"). Pass `role` to override, e.g. to keep an alert
 * that is already on screen from being announced again.
 */
export function CrmAlert({
  variant = "error",
  title,
  children,
  actions,
  id,
  role,
  className,
}: {
  variant?: CrmAlertVariant;
  title?: string;
  children?: ReactNode;
  /** Buttons or links the person can use about this message. */
  actions?: ReactNode;
  id?: string;
  role?: "alert" | "status" | "none";
  className?: string;
}) {
  const Icon = icons[variant];
  const resolved =
    role ?? (variant === "error" || variant === "warning" ? "alert" : "status");
  return (
    <div
      id={id}
      role={resolved === "none" ? undefined : resolved}
      data-variant={variant}
      className={className ? `crm-alert ${className}` : "crm-alert"}
    >
      <Icon className="crm-alert-icon" size={20} weight="fill" aria-hidden />
      <div className="crm-alert-body">
        {title ? <p className="crm-alert-title">{title}</p> : null}
        {children}
        {actions ? <div className="crm-alert-actions">{actions}</div> : null}
      </div>
    </div>
  );
}

/**
 * A page that could not read its data, by the HTTP status of the failure: no
 * permission, gone, or a failure to retry (a GET form that reloads the page).
 * Never shows the status or anything the API said.
 */
export function LoadFailure({
  status,
  forbidden,
  missing,
  failed,
  hidden,
  className,
}: {
  status: number | undefined;
  forbidden: string;
  missing: string;
  failed: string;
  /** Hidden fields that keep the page's filters on retry. */
  hidden?: ReactNode;
  className?: string;
}) {
  if (status === 401 || status === 403)
    return (
      <CrmAlert className={className}>
        <p>{forbidden}</p>
      </CrmAlert>
    );
  if (status === 404)
    return (
      <CrmAlert variant="warning" className={className}>
        <p>{missing}</p>
      </CrmAlert>
    );
  return (
    <form method="get" noValidate className={className}>
      {hidden}
      <CrmAlert
        actions={
          <button type="submit" className="crm-button">
            Reintentar
          </button>
        }
      >
        <p>{failed}</p>
      </CrmAlert>
    </form>
  );
}

/**
 * The text under a field that failed validation, for the control whose id
 * is `forId`: spread `fieldProps(forId, error)` on that control so it is
 * marked invalid and described by this text. Renders nothing without a
 * message.
 */
export function FieldError({
  forId,
  children,
}: {
  forId: string;
  children?: ReactNode;
}) {
  if (!children) return null;
  return (
    <p id={`${forId}-error`} role="alert" className="crm-field-error">
      <WarningCircleIcon size={16} weight="fill" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/** The ARIA attributes that tie a control to its FieldError. */
export function fieldProps(
  id: string,
  error: string | undefined,
  ...otherDescriptions: (string | undefined)[]
) {
  const described = [error ? `${id}-error` : undefined, ...otherDescriptions]
    .filter(Boolean)
    .join(" ");
  return {
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": described || undefined,
  };
}
