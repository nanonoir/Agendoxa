import type { HandoffRequest } from '../runtime/model-port.js';
import { z } from 'zod';

/**
 * Model-facing functions. They take names, dates and option numbers, never
 * IDs: the backend resolves those against authorized data and the strict
 * AGT-02 schemas still validate the resulting proposal.
 */
const none = z.strictObject({});
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalText = z.string().trim().max(120).nullish();

export const DIALOGUE_TOOL_SCHEMAS = {
  ver_negocio: none,
  ver_servicios: none,
  buscar_horarios: z.strictObject({
    servicio: z.string().trim().min(1).max(120),
    desde: date,
    hasta: date.nullish(),
    profesional: optionalText,
    franja: z.enum(['mañana', 'tarde', 'noche']).nullish(),
    hora: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .nullish(),
  }),
  ofrecer_horarios: z.strictObject({
    opciones: z.array(z.number().int().min(1)).min(1).max(30),
    mensaje: z.string().trim().max(400).nullish(),
  }),
  reservar: z.strictObject({
    opcion: z.number().int().min(1),
    para: optionalText,
  }),
  ver_mis_turnos: none,
  cancelar_turno: z.strictObject({ turno: z.number().int().min(1).nullish() }),
  reprogramar_turno: z.strictObject({
    turno: z.number().int().min(1).nullish(),
    opcion: z.number().int().min(1),
  }),
  confirmar: none,
  descartar: z.strictObject({ mensaje: z.string().trim().max(400).nullish() }),
  derivar: z.strictObject({
    motivo: z.enum(['persona', 'borrar_datos', 'pagos']),
  }),
} as const;

export type DialogueToolName = keyof typeof DIALOGUE_TOOL_SCHEMAS;

export const HANDOFF_REASONS: Record<
  z.infer<(typeof DIALOGUE_TOOL_SCHEMAS)['derivar']>['motivo'],
  HandoffRequest
> = {
  persona: 'human_requested',
  borrar_datos: 'deletion_requested',
  pagos: 'monetary_consequence',
};

const text = (description: string) => ({ type: 'string', description });
const optionalTextParam = (description: string) => ({
  type: ['string', 'null'],
  description,
});
const number = (description: string) => ({ type: 'integer', description });
const optionalNumberParam = (description: string) => ({
  type: ['integer', 'null'],
  description,
});
const define = (
  name: DialogueToolName,
  description: string,
  properties: Record<string, object> = {},
  required: readonly string[] = [],
) => ({
  type: 'function' as const,
  function: {
    name,
    description,
    parameters: {
      type: 'object',
      properties,
      required: [...required],
      additionalProperties: false,
    },
  },
});

export const DIALOGUE_TOOLS = [
  define('ver_negocio', 'Nombre, zona horaria y horario de atención.'),
  define('ver_servicios', 'Servicios con duración y precio, y profesionales.'),
  define(
    'buscar_horarios',
    'Horarios libres de un servicio entre dos fechas.',
    {
      servicio: text('Nombre del servicio como lo dijo el cliente'),
      desde: text('AAAA-MM-DD'),
      hasta: optionalTextParam('AAAA-MM-DD, igual a desde si es un solo día'),
      profesional: optionalTextParam('Solo si el cliente nombró a alguien'),
      franja: {
        type: ['string', 'null'],
        enum: ['mañana', 'tarde', 'noche', null],
      },
      hora: optionalTextParam('HH:MM, solo si pidió una hora puntual'),
    },
    ['servicio', 'desde'],
  ),
  define(
    'ofrecer_horarios',
    'Muestra al cliente opciones de la última búsqueda. El sistema arma la lista.',
    {
      opciones: {
        type: 'array',
        items: { type: 'integer' },
        description: 'Números de la búsqueda, hasta 5',
      },
      mensaje: optionalTextParam(
        'Frase breve de introducción, sin repetir horarios',
      ),
    },
    ['opciones'],
  ),
  define(
    'reservar',
    'El cliente eligió una opción ya ofrecida.',
    {
      opcion: number('Número de la opción ofrecida'),
      para: optionalTextParam(
        'Nombre de quien asiste, solo si no es el cliente',
      ),
    },
    ['opcion'],
  ),
  define('ver_mis_turnos', 'Turnos vigentes del cliente.'),
  define(
    'cancelar_turno',
    'Prepara la cancelación de un turno listado (solo si NO hay una cancelación PENDIENTE DE CONFIRMAR).',
    {
      turno: optionalNumberParam('Número en ver_mis_turnos'),
    },
  ),
  define(
    'reprogramar_turno',
    'Prepara el cambio de un turno listado a un horario nuevo (solo si NO hay una reprogramación PENDIENTE DE CONFIRMAR).',
    {
      turno: optionalNumberParam('Número en ver_mis_turnos'),
      opcion: number('Número del horario nuevo'),
    },
    ['opcion'],
  ),
  define(
    'confirmar',
    'Ejecuta lo que está PENDIENTE DE CONFIRMAR en el CONTEXTO (reserva, cancelación o cambio) cuando el cliente acepta.',
  ),
  define('descartar', 'El cliente no quiere seguir con lo pendiente.', {
    mensaje: optionalTextParam('Respuesta breve para el cliente'),
  }),
  define(
    'derivar',
    'Pasa la conversación a una persona del equipo. Motivo persona solo si la pidió expresamente, nunca por una queja o un insulto.',
    { motivo: { type: 'string', enum: ['persona', 'borrar_datos', 'pagos'] } },
    ['motivo'],
  ),
];
