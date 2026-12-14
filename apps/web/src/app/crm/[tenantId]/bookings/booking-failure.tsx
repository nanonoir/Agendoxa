import Link from "next/link";
import type { BookingFailure } from "@/lib/api/bookings";
import { CrmAlert } from "@/components/crm-alert";
import { ACTION_LABELS } from "@/lib/api/crm-errors.mjs";

const actionClass = "crm-button";

// A failed booking read, by what the person can do about it. The retry is a
// plain link so the browser reloads the page and reads again.
export function BookingFailureNotice({
  failure,
  subject,
  notFound,
  retryHref,
}: {
  failure: BookingFailure;
  subject: string;
  notFound: string;
  retryHref: string;
}) {
  if (failure.kind === "unauthenticated")
    return (
      <CrmAlert
        variant="warning"
        actions={
          <Link href="/login?reason=expired" className={actionClass}>
            {ACTION_LABELS.signIn}
          </Link>
        }
      >
        <p>Tu sesión venció. Volvé a iniciar sesión para ver {subject}.</p>
      </CrmAlert>
    );
  if (failure.kind === "forbidden")
    return (
      <CrmAlert>
        <p>Tu rol no tiene permiso para ver {subject}.</p>
      </CrmAlert>
    );
  if (failure.kind === "not_found")
    return (
      <CrmAlert variant="warning">
        <p>{notFound}</p>
      </CrmAlert>
    );
  return (
    <CrmAlert
      actions={
        <a href={retryHref} className={actionClass}>
          {ACTION_LABELS.retry}
        </a>
      }
    >
      <p>No pudimos cargar {subject}. Probá de nuevo en unos segundos.</p>
    </CrmAlert>
  );
}
