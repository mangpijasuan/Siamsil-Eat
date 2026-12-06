import type { HoursPeriod } from "@/lib/hours";

const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function hourLabel(time: string) {
  if (time === "24:00") return "Midnight";
  const [hour, minute] = time.split(":");
  const h = Number(hour);
  return `${h % 12 || 12}:${minute} ${h < 12 ? "AM" : "PM"}`;
}

export function StorefrontHours({ periods }: { periods: HoursPeriod[] }) {
  if (!periods.length) return null;
  return <section aria-label="Pickup hours">
    <h2>Pickup hours</h2>
    <dl>{days.map((day, index) => {
      const ranges = periods.filter((period) => period.weekday === (index + 1) % 7).sort((a, b) => a.opens.localeCompare(b.opens));
      return <div key={day}><dt>{day}</dt><dd>{ranges.length ? ranges.map(({ opens, closes }) => `${hourLabel(opens)}–${hourLabel(closes)}`).join(", ") : "Closed"}</dd></div>;
    })}</dl>
  </section>;
}
