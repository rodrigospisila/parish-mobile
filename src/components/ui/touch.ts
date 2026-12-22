import type { Insets } from 'react-native';

/** Alvo de toque mínimo (Apple HIG / WCAG 2.5.5): 44 pt nos dois eixos */
export const MIN_TOUCH = 44;

/** hitSlop padrão para ícones e botões pequenos (ícone de 16–24 pt chega a 44 pt) */
export const HIT_SLOP: Insets = { top: 10, bottom: 10, left: 10, right: 10 };

/** hitSlop para controles lado a lado (não invade o vizinho com gap ≥ 8 pt) */
export const HIT_SLOP_SMALL: Insets = { top: 6, bottom: 6, left: 6, right: 6 };

/**
 * hitSlop que completa um elemento visível de `width` × `height` até 44 pt.
 * Ex.: chip de 30 pt de altura → hitSlopFor(80, 30) = 7 pt em cima e embaixo.
 */
export function hitSlopFor(width: number, height: number = width): Insets {
  const v = Math.max(0, Math.ceil((MIN_TOUCH - height) / 2));
  const h = Math.max(0, Math.ceil((MIN_TOUCH - width) / 2));
  return { top: v, bottom: v, left: h, right: h };
}
