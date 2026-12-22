import type { ThemeColors } from '../../constants/Colors';

/**
 * Cores do <Switch> com contraste nos dois temas: trilho desligado em
 * inputBorder (≥ 3:1), ligado na cor de ação, bolinha sempre branca.
 * Uso: <Switch {...switchColors(colors)} accessibilityLabel="Lembretes de eventos" … />
 */
export function switchColors(colors: ThemeColors) {
  return {
    trackColor: { false: colors.inputBorder, true: colors.primary },
    thumbColor: colors.switchThumb,
    ios_backgroundColor: colors.inputBorder,
  };
}
