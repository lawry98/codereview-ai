import { formatNumber, pluralise } from '@/lib/format';

/** "+9 −15" in the colours of the diff, and as words for screen readers. A zero is left out. */
export default function LineCounts({ added, removed }: { added: number; removed: number }) {
  return (
    <>
      <span aria-hidden className="space-x-1.5 font-medium">
        {added > 0 && <span className="text-diff-add-mark">+{formatNumber(added)}</span>}
        {removed > 0 && <span className="text-diff-del-mark">−{formatNumber(removed)}</span>}
      </span>
      <span className="sr-only">
        {pluralise(added, 'line')} added, {formatNumber(removed)} removed
      </span>
    </>
  );
}
