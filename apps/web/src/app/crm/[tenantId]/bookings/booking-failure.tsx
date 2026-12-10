import Link from "next/link";
import type { BookingFailure } from "@/lib/api/bookings";

const actionClass =
  "press inline-flex min-h-11 items-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:border-accent";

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
  const content =
    failure.kind === "unauthenticated" ? (
      <>
        <p>Tu sesión venció. Volvé a iniciar sesión para ver {subject}.</p>
        <Link href="/login?reason=expired" className={actionClass}>
          Iniciar sesión
        </Link>
      </>
    ) : failure.kind === "forbidden" ? (
      <p>Tu rol no tiene permiso para ver {subject}.</p>
    ) : failure.kind === "not_found" ? (
      <p>{notFound}</p>
    ) : (
      <>
        <p>No pudimos cargar {subject}. Probá de nuevo en unos segundos.</p>
        <a href={retryHref} className={actionClass}>
          Reintentar
        </a>
      </>
    );
  return (
    <div
      role="alert"
      className="space-y-3 rounded-xl border border-border bg-surface p-4 sm:p-6"
    >
      {content}
    </div>
  );
}
