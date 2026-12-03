/** When a message was written, for the chip under it: "2 Dec, 12:18 am", with the year when it is not this one. */
export function messageTime(ts: number, locale?: string, now = Date.now()): string {
  const d = new Date(ts);
  const year = d.getFullYear() === new Date(now).getFullYear() ? {} : ({ year: 'numeric' } as const);
  // 9:05 am, but 09:05 where the clock has 24 hours.
  const hour = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12 ? 'numeric' : '2-digit';
  return d.toLocaleString(locale, { day: 'numeric', month: 'short', ...year, hour, minute: '2-digit' });
}

/** The same moment in full, for the chip's tooltip. */
export function messageTimeFull(ts: number, locale?: string): string {
  return new Date(ts).toLocaleString(locale, { dateStyle: 'full', timeStyle: 'medium' });
}
