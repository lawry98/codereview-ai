'use client';

import type { ComponentProps } from 'react';
import { ThemeProvider as NextThemesProvider } from 'next-themes';

/**
 * System, light or dark. A blocking inline script (from next-themes) puts the `dark` class on `<html>` before the
 * first paint, so there is no flash; `<html suppressHydrationWarning>` covers that one attribute. The theme is not
 * known on the server: never render text or markup that depends on it, only CSS. The choice is stored under `theme` in
 * localStorage, and only when the visitor picks one.
 */
export default function ThemeProvider(props: ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      {...props}
    />
  );
}
