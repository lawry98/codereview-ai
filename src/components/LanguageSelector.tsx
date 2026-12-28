'use client';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from '@/types';

interface LanguageSelectorProps {
  /** Id of the control, for the `<label htmlFor>` that names it. */
  id: string;
  value: SupportedLanguage;
  onChange: (value: SupportedLanguage) => void;
  className?: string;
}

/** The language of the pasted code, as tall as the button beside it. */
export default function LanguageSelector({ id, value, onChange, className }: LanguageSelectorProps) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        id={id}
        className={cn('data-[size=default]:h-9 data-[size=default]:max-md:h-11 data-[size=default]:pointer-coarse:h-11', className)}
      >
        <SelectValue placeholder="Choose a language" />
      </SelectTrigger>
      <SelectContent>
        {SUPPORTED_LANGUAGES.map((language) => (
          <SelectItem key={language.value} value={language.value}>
            {language.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
