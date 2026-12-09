import {
  weekdays,
  type Weekday,
  type WeeklyHours as WeeklyHoursEntry,
} from "@/lib/api/public-business";

const weekdayNames: Record<Weekday, string> = {
  MONDAY: "Lunes",
  TUESDAY: "Martes",
  WEDNESDAY: "Miércoles",
  THURSDAY: "Jueves",
  FRIDAY: "Viernes",
  SATURDAY: "Sábado",
  SUNDAY: "Domingo",
};

/**
 * Weekly opening hours of the business calendar, in the business's local
 * time. This is not availability: it says nothing about free slots.
 */
export function WeeklyHours({ hours }: { hours: WeeklyHoursEntry[] }) {
  if (hours.length === 0) {
    return (
      <p className="text-sm text-muted">
        Este negocio todavía no publicó sus horarios.
      </p>
    );
  }

  return (
    <dl className="flex flex-col divide-y divide-border text-sm">
      {weekdays.map((weekday) => {
        const ranges = hours
          .filter((entry) => entry.weekday === weekday)
          .sort((a, b) => a.startTime.localeCompare(b.startTime));
        return (
          <div key={weekday} className="flex justify-between gap-4 py-2">
            <dt className="font-medium">{weekdayNames[weekday]}</dt>
            <dd
              className={`text-right tabular-nums ${ranges.length === 0 ? "text-muted" : ""}`}
            >
              {ranges.length === 0
                ? "Cerrado"
                : ranges.map(({ startTime, endTime }) => (
                    <span key={startTime} className="block">
                      {startTime} a {endTime}
                    </span>
                  ))}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
