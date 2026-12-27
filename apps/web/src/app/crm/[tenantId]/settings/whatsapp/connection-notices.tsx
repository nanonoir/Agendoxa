import { CrmAlert } from "@/components/crm-alert";
import {
  reconnectBlocked,
  recoveryNotice,
  type WhatsAppConnection,
} from "@/lib/api/whatsapp-contract.mjs";

/** Provider restriction, new-contact cap and recovery notices of one number. */
export function ConnectionNotices({
  connection,
  tenantAiActive,
  timeZone,
}: {
  connection: WhatsAppConnection;
  /** AI of the whole business, right now. */
  tenantAiActive: boolean;
  timeZone?: string;
}) {
  const {
    error,
    lifecycle,
    status,
    restrictedUntil,
    bannedUntil,
    requiresRelink,
    newContactsCapped,
    warning,
  } = connection;
  const restricted = error === "PROVIDER_RESTRICTED";
  // Until a temporary ban ends, the only thing to say is when to reconnect.
  const blockedUntil = reconnectBlocked(connection) ? bannedUntil : null;
  const recovery = recoveryNotice(connection, tenantAiActive);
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
          {!bannedUntil && !requiresRelink && restrictedUntil && (
            <p>
              Fin estimado:{" "}
              <time dateTime={restrictedUntil}>{when(restrictedUntil)}</time>
            </p>
          )}
          {blockedUntil ? (
            <p>
              Vas a poder reconectar el número desde el{" "}
              <time dateTime={blockedUntil}>{when(blockedUntil)}</time>.
            </p>
          ) : requiresRelink ? (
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
      {recovery.visible && (
        <CrmAlert
          variant="success"
          title="Las respuestas automáticas ya están habilitadas"
        >
          {recovery.draining && (
            <p>Los mensajes pendientes se van a responder de a poco.</p>
          )}
        </CrmAlert>
      )}
    </>
  );
}
