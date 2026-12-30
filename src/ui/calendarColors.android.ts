import { badgeInk, useColors } from './theme';

/** `elementColors` of a Material calendar: the list's colour marks days, everything else keeps the theme's. */
export function useCalendarColors(accent: string, containerColor: string) {
  const { onSurface } = useColors();
  const ink = badgeInk(accent);
  return {
    containerColor, todayDateBorderColor: accent, todayContentColor: onSurface,
    selectedDayContainerColor: accent, selectedDayContentColor: ink, selectedYearContainerColor: accent, selectedYearContentColor: ink,
  };
}
