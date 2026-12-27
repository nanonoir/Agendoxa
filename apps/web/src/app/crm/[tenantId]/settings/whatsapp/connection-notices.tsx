import { CrmAlert } from "@/components/crm-alert";
import type { WhatsAppConnection } from "@/lib/api/whatsapp-contract.mjs";

/** How long the recovery notice stays on screen. */
const RECOVERY_NOTICE_MS = 24 * 60 * 60 * 1000;

const isRecent = (instant: string) =>
  Date.now() - Date.parse(instant) < RECOVERY_NOTICE_MS;

/** Provider restriction, new-contact cap and recovery notices of one number. */
export function ConnectionNotices({
  connection,
  timeZone,
}: {
  connection: WhatsAppConnection;
  timeZone?: string;
}) {
  const {
    error,
    lifecycle,
    status,
    restrictedUntil,
    requiresRelink,
    restrictionEndedAt,
    newContactsCapped,
    warning,
  } = connection;
  const restricted = error === "PROVIDER_RESTRICTED";
  const when = (instant: string) =>
    new Intl.DateTimeFormat("es-AR", {
      timeZone,
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(instant));
  return (
    <>
      {restricted && (
        <CrmAlert title="WhatsApp restringió las respuestas automáticas temporalmente">
          <p>Tampoco se pueden enviar mensajes manuales.</p>
          {!requiresRelink && restrictedUntil && (
            <p>
              Fin estimado:{" "}
              <time dateTime={restrictedUntil}>{when(restrictedUntil)}</time>
            </p>
          )}
          {requiresRelink ? (
            <p>
              {lifecycle === "PAUSED"
                ? "Para volver a usar el número, reanudá la conexión y escaneá un QR nuevo."
                : "Para volver a usar el número, escaneá un QR nuevo."}
            </p>
          ) : (
            status !== "CONNECTED" && (
              <p>
                {lifecycle === "PAUSED"
                  ? "El número está desconectado: reanudá la conexión para poder reconectarlo."
                  : "El número está desconectado: pedí un QR para reconectarlo."}
              </p>
            )
          )}
        </CrmAlert>
      )}
      {newContactsCapped ? (
        <CrmAlert variant="warning">
          <p>
            WhatsApp limitó los mensajes a contactos nuevos de este número. Las
            conversaciones con contactos conocidos siguen.
          </p>
        </CrmAlert>
      ) : (
        warning && (
          <CrmAlert variant="warning">
            <p>
              {warning === "FIRST"
                ? "WhatsApp envió una advertencia sobre los mensajes a contactos nuevos de este número."
                : "WhatsApp envió una segunda advertencia sobre los mensajes a contactos nuevos de este número."}
            </p>
          </CrmAlert>
        )
      )}
      {!restricted && restrictionEndedAt && isRecent(restrictionEndedAt) && (
        <CrmAlert
          variant="success"
          title="Las respuestas automáticas ya están habilitadas"
        >
          <p>Los mensajes pendientes se van a responder de a poco.</p>
        </CrmAlert>
      )}
    </>
  );
}
