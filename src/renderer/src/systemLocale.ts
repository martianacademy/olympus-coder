let locale: string | undefined;

/**
 * The region set in the OS (`AppState.locale`): the window's own locale can be another one, because Electron has no
 * en-IN and uses en-GB, with a 24-hour clock. Unset on a phone, where the browser's locale is the right one.
 */
export function setSystemLocale(l: string | undefined) {
  try {
    locale = l ? Intl.getCanonicalLocales(l)[0] : undefined;
  } catch {
    locale = undefined;
  }
}

export const systemLocale = () => locale;
