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
        <CrmAlert title="WhatsApp restringió este número temporalmente">
          <p>Doxa y los envíos manuales están detenidos en este número.</p>
          {restrictedUntil && (
            <p>
              Fin informado por WhatsApp:{" "}
              <time dateTime={restrictedUntil}>{when(restrictedUntil)}</time>{" "}
              (es orientativo: los envíos no se reanudan por horario)
            </p>
          )}
          <p>
            {requiresRelink
              ? lifecycle === "PAUSED"
                ? "WhatsApp también cerró la sesión. Reanudá la conexión y volvé a vincular el número con un QR nuevo."
                : "WhatsApp también cerró la sesión. Volvé a vincular el número con un QR nuevo."
              : "Se reanuda solo cuando WhatsApp confirme que terminó."}
          </p>
          {!requiresRelink && status !== "CONNECTED" && (
            <p>
              {lifecycle === "PAUSED"
                ? "Además, el número está desconectado. Reanudá la conexión para poder reconectarlo."
                : "Además, el número está desconectado. Pedí un QR para reconectarlo: si WhatsApp cerró la sesión, vas a tener que vincularlo de nuevo. Pedir el QR no levanta la restricción."}
            </p>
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
        <CrmAlert variant="success" title="La restricción terminó">
          <p>
            Revisá en Mensajes lo recibido durante la restricción: Doxa no lo
            responde automáticamente.
          </p>
        </CrmAlert>
      )}
    </>
  );
}
