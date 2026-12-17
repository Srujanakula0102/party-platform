import type { CSSProperties } from 'react';

export const defaultThemeColor = '#591b57';

export function brandTheme(color?: string | null): CSSProperties {
  const background = color && /^#[0-9a-f]{6}$/i.test(color) ? color : defaultThemeColor;
  const channels = [1, 3, 5].map(offset => parseInt(background.slice(offset, offset + 2), 16) / 255);
  const [red, green, blue] = channels.map(value =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  const lightBackground = luminance > 0.179;
  return {
    '--brand-color': background,
    '--brand-on-color': lightBackground ? '#000' : '#fff',
    '--brand-shade': lightBackground ? '#fff' : '#000',
  } as CSSProperties;
}
