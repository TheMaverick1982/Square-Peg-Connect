/** Optional "Type of event" for catering orders only, with its color. (Pizza classes have their own section; use Reclassify.) */
export const EVENT_TYPES = [
  { value: "EZ Cater", badge: "bg-orange-100 text-orange-800 border border-orange-300", calendar: "bg-orange-200 text-orange-900 border-orange-400" },
] as const;

export const eventTypeStyle = (value?: string | null) => EVENT_TYPES.find((t) => t.value === value);

export function EventTypeBadge({ value }: { value?: string | null }) {
  const t = eventTypeStyle(value);
  if (!t) return null;
  return <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold ${t.badge}`}>{t.value}</span>;
}
