'use client';

import type { Ref } from 'react';

import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/** Filters a list on the page while somebody types. Esc empties it. */
export default function SearchField({
  ref,
  label,
  placeholder,
  value,
  onChange,
  className,
}: {
  ref?: Ref<HTMLInputElement>;
  /** For screen readers; the placeholder says what can be typed. */
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <Input
      ref={ref}
      aria-label={label}
      placeholder={placeholder}
      autoComplete="off"
      autoCapitalize="off"
      spellCheck={false}
      enterKeyHint="search"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        // While a word is composed, Esc belongs to the keyboard.
        if (event.key === 'Escape' && value !== '' && !event.nativeEvent.isComposing) onChange('');
      }}
      className={cn('h-7 text-sm', className)}
    />
  );
}

/** Whether a text has every word of the search in it, in any order. */
export function matchesSearch(search: string, ...texts: string[]): boolean {
  const text = texts.join(' ').toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}
