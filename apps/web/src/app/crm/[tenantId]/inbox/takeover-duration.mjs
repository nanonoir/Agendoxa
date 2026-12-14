const indefinite = "indefinite";

export const takeoverDurationOptions = [
  { value: indefinite, label: "Hasta que la devuelva" },
  { value: "15", label: "15 minutos" },
  { value: "30", label: "30 minutos" },
  { value: "60", label: "60 minutos" },
];

/**
 * Map the non-empty select key to the original takeover form value.
 * @param {string} value
 */
export function serializeTakeoverMinutes(value) {
  return value === indefinite ? "" : value;
}
