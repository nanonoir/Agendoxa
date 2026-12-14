// Illustrative WhatsApp conversation with Doxa. A small state machine: each
// step lists Doxa's messages and the replies the visitor can pick. Nothing
// is booked; times and businesses are examples.

export type DoxaState =
  | "default"
  | "waving"
  | "happy"
  | "thinking"
  | "working"
  | "typing"
  | "booking"
  | "booking-confirmed"
  | "celebrating"
  | "reminder"
  | "sorry"
  | "support"
  | "ok";

export type Context = {
  business: string;
  service: string;
  day: string;
  slot: string;
};

export type DoxaMessage = {
  text: (context: Context) => string;
  // Doxa's figure while this message is being written and once it lands.
  thinking?: DoxaState[];
  state: DoxaState;
  card?: (context: Context) => { title: string; lines: string[] };
};

export type Reply = {
  label: (context: Context) => string;
  // What the visitor "sends"; defaults to the label.
  says?: (context: Context) => string;
  set?: Partial<Context>;
  next: StepId | "whatsapp" | "restart";
};

export type StepId =
  | "start"
  | "service"
  | "slots"
  | "otherDay"
  | "confirm"
  | "confirmed"
  | "noSlot"
  | "notify"
  | "human";

export type Step = { doxa: DoxaMessage[]; replies: Reply[] };

const rubros = {
  barber: {
    business: "Barbería Centro",
    hello: "Hola! Quiero sacar un turno para cortarme el pelo 💈",
    services: ["Corte", "Corte y barba"],
  },
  beauty: {
    business: "Estudio Lumi",
    hello: "Hola! Quería un turno para un tratamiento ✨",
    services: ["Limpieza facial", "Manicura"],
  },
  courts: {
    business: "Complejo La Cancha",
    hello: "Hola! ¿Tienen cancha libre? ⚽",
    services: ["Fútbol 5", "Pádel"],
  },
} as const;
export type Rubro = keyof typeof rubros;

const label = (text: string) => () => text;

export function buildScript(rubro: Rubro): Record<StepId, Step> {
  const r = rubros[rubro];
  const slotReplies = (slots: string[], day: string): Reply[] => [
    ...slots.map((slot) => ({
      label: label(slot),
      says: () => `${day[0].toUpperCase()}${day.slice(1)} a las ${slot}`,
      set: { slot, day },
      next: "confirm" as const,
    })),
  ];
  return {
    start: {
      doxa: [],
      replies: (Object.keys(rubros) as Rubro[]).map((key) => ({
        label: label(rubros[key].hello),
        set: { business: rubros[key].business },
        next: "service",
      })),
    },
    service: {
      doxa: [
        {
          state: "waving",
          text: ({ business }) =>
            `¡Hola! 👋 Soy *Doxa*, el agente de turnos de ${business}.`,
        },
        {
          state: "happy",
          text: () => "¿Qué servicio querés reservar?",
        },
      ],
      replies: r.services.map((service) => ({
        label: label(service),
        set: { service },
        next: "slots" as const,
      })),
    },
    slots: {
      doxa: [
        {
          thinking: ["thinking", "working"],
          state: "booking",
          text: ({ service }) =>
            `Para *${service}* mañana tengo estos horarios disponibles:`,
        },
      ],
      replies: [
        ...slotReplies(["10:30", "16:00", "18:30"], "mañana"),
        { label: label("Otro día"), next: "otherDay" },
        { label: label("Ninguno me sirve"), next: "noSlot" },
      ],
    },
    otherDay: {
      doxa: [
        {
          thinking: ["thinking", "working"],
          state: "booking",
          text: () => "Dale. El *jueves* tengo estos horarios:",
        },
      ],
      replies: [
        ...slotReplies(["11:00", "15:30"], "el jueves"),
        { label: label("Ninguno me sirve"), next: "noSlot" },
      ],
    },
    confirm: {
      doxa: [
        {
          state: "booking",
          text: ({ service, day, slot }) =>
            `Perfecto. Te reservo *${service}* ${day} a las *${slot}*. ¿Lo confirmo?`,
        },
      ],
      replies: [
        { label: label("Sí, confirmar"), next: "confirmed" },
        { label: label("Cambiar horario"), next: "slots" },
      ],
    },
    confirmed: {
      doxa: [
        {
          state: "booking-confirmed",
          text: () => "¡Listo! Tu turno quedó confirmado ✅",
          card: ({ business, service, day, slot }) => ({
            title: business,
            lines: [
              service,
              `${day[0].toUpperCase()}${day.slice(1)} · ${slot} hs`,
            ],
          }),
        },
        {
          state: "celebrating",
          text: () => "Te espero 🙌",
        },
        {
          state: "reminder",
          text: () =>
            "Te voy a mandar un recordatorio por acá el día anterior 🔔",
        },
      ],
      replies: [
        { label: label("Probalo en WhatsApp"), next: "whatsapp" },
        { label: label("Empezar de nuevo"), next: "restart" },
      ],
    },
    noSlot: {
      doxa: [
        {
          state: "sorry",
          text: () => "Uh, perdón 😕 Esta semana no me quedan otros horarios.",
        },
        {
          state: "sorry",
          text: () =>
            "¿Querés que te avise si se libera un lugar, o preferís hablar con alguien del equipo?",
        },
      ],
      replies: [
        { label: label("Avisame si se libera"), next: "notify" },
        { label: label("Hablar con una persona"), next: "human" },
      ],
    },
    notify: {
      doxa: [
        {
          state: "ok",
          text: () => "Hecho. Si se libera un turno, te escribo por acá 👌",
        },
      ],
      replies: [
        { label: label("Probalo en WhatsApp"), next: "whatsapp" },
        { label: label("Empezar de nuevo"), next: "restart" },
      ],
    },
    human: {
      doxa: [
        {
          state: "support",
          text: ({ business }) =>
            `Te paso con el equipo de ${business}. En un ratito te responden por este mismo chat 🙌`,
        },
      ],
      replies: [
        { label: label("Probalo en WhatsApp"), next: "whatsapp" },
        { label: label("Empezar de nuevo"), next: "restart" },
      ],
    },
  };
}

export function rubroOf(business: string): Rubro {
  return (
    (Object.keys(rubros) as Rubro[]).find(
      (key) => rubros[key].business === business,
    ) ?? "barber"
  );
}

// Figures shown in the big Doxa; preloaded when the chat comes into view.
export const chatStates: DoxaState[] = [
  "default",
  "waving",
  "happy",
  "thinking",
  "working",
  "typing",
  "booking",
  "booking-confirmed",
  "celebrating",
  "reminder",
  "sorry",
  "support",
  "ok",
];
