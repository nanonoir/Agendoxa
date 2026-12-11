import type { DraftToolOutcome } from '../../modules/agent/tools/contracts.js';
import { MAX_OFFERED_SLOTS } from '../../modules/agent/runtime/runtime-state.js';
import { MAX_MANAGEABLE_BOOKING_CHOICES } from '../../modules/agent/runtime/booking-change-dialogue.js';

/** The offline model selects tools but does not author customer-facing facts. */
export function scriptedAgentReply(outcome: DraftToolOutcome | null): string {
  if (!outcome) return 'Hola, ¿en qué te puedo ayudar?';
  if (outcome.kind === 'refused') {
    switch (outcome.reason) {
      case 'slot_unavailable':
        return outcome.tool === 'rescheduleOwnBooking'
          ? 'Ese horario no está disponible. Tu turno original se mantiene.'
          : 'Ese horario ya no está disponible. Podemos buscar otra opción.';
      case 'deposit_required':
        return 'No puedo confirmar este turno por esta vía. El personal puede ayudarte.';
      case 'customer_evidence_required':
        return 'No pude verificar tu elección o confirmación. No inicié ese cambio.';
      case 'reconciliation_required':
        return 'Todavía no pude verificar el resultado de la operación. El personal puede revisarlo.';
      default:
        // No reasons, IDs or internal restriction labels in customer text.
        return 'No pude completar la gestión. El personal puede ayudarte.';
    }
  }

  const utc = (instant: string) =>
    `${new Date(instant).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  switch (outcome.tool) {
    case 'getBusinessInformation': {
      const { name, timezone, informationalHours } = outcome.value;
      return [
        name,
        `Zona horaria: ${timezone}`,
        ...informationalHours.slice(0, 7),
      ].join('\n');
    }
    case 'listServices':
      return outcome.value.items.length
        ? outcome.value.items
            .slice(0, 5)
            .map(
              (item) =>
                `${item.name} · ${item.durationMinutes} min · ${item.price}`,
            )
            .join('\n')
        : 'No hay servicios disponibles por esta conexión.';
    case 'findFreeSlots':
      return outcome.value.items.length
        ? outcome.value.items
            .slice(0, MAX_OFFERED_SLOTS)
            .map((item) => `${utc(item.selection.startAt)} · ${item.price}`)
            .join('\n')
        : 'No encontré horarios disponibles para esa consulta.';
    case 'listOwnBookings':
      return outcome.value.items.length
        ? outcome.value.items
            .slice(0, MAX_MANAGEABLE_BOOKING_CHOICES)
            .map(
              (item) =>
                `${item.serviceName} · ${utc(item.startAt)} · ${
                  item.status === 'CONFIRMED'
                    ? 'Confirmado'
                    : item.status === 'HOLD'
                      ? 'Pendiente de confirmación'
                      : 'Pendiente de revisión'
                }`,
            )
            .join('\n')
        : 'No encontré turnos que puedas gestionar por esta conexión.';
    case 'prepareCustomerAction':
      return [
        outcome.value.summary,
        outcome.value.lateConsequence?.notice,
        '¿Confirmás este cambio?',
      ]
        .filter(Boolean)
        .join('\n');
    case 'createHold':
      return outcome.value.payment.kind === 'NOT_REQUIRED'
        ? `El horario queda guardado hasta ${utc(outcome.value.holdExpiresAt)}. Todavía no está confirmado. ¿Confirmás el turno?`
        : 'El horario quedó guardado temporalmente. El personal debe revisar los próximos pasos; el turno no está confirmado.';
    case 'confirmHoldWithoutDeposit':
      return 'Tu turno quedó confirmado.';
    case 'cancelOwnBooking':
      return outcome.value.financialHandling === 'PERSONNEL_REQUIRED'
        ? 'Tu turno quedó cancelado. El personal debe revisar el pago.'
        : 'Tu turno quedó cancelado.';
    case 'rescheduleOwnBooking':
      return `Tu turno se reprogramó para ${utc(outcome.value.booking.startAt)}.`;
  }
}
