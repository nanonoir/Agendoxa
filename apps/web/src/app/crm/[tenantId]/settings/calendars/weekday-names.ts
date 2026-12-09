import type { WeeklyRule } from "@/lib/api/calendar-contract.mjs";

export const weekdayNames: Record<WeeklyRule["weekday"], string> = {
  MONDAY: "Lunes",
  TUESDAY: "Martes",
  WEDNESDAY: "Miércoles",
  THURSDAY: "Jueves",
  FRIDAY: "Viernes",
  SATURDAY: "Sábado",
  SUNDAY: "Domingo",
};
