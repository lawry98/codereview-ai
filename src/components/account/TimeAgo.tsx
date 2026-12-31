import { formatDateTime } from '@/lib/format';
import { relativeDay, relativeTime } from '@/lib/relative-time';

/**
 * How long ago something was, with the exact time on hover. `now` is the moment the list was loaded: keep it with the list,
 * so all rows count from the same one. Only for what the browser loaded, see `relative-time.ts`.
 */
export default function TimeAgo({
  iso,
  now,
  unit = 'time',
}: {
  iso: string;
  now: number;
  /** `day`: "today" instead of hours and minutes. */
  unit?: 'time' | 'day';
}) {
  return (
    <time dateTime={iso} title={formatDateTime(iso)}>
      {unit === 'day' ? relativeDay(iso, now) : relativeTime(iso, now)}
    </time>
  );
}
