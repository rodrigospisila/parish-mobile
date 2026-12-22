import { useWindowDimensions } from 'react-native';

/** A partir daqui a fonte do sistema é "grande" (mesmo limite das telas de acesso) */
export const LARGE_FONT_SCALE = 1.3;

/**
 * Escala de fonte do sistema, para o layout acompanhar a letra aumentada
 * (nunca limitar allowFontScaling). Ex.: atalhos em 2 × 2 com `isLarge`,
 * célula de grade com `scaled(46)`.
 */
export function useFontScale() {
  const { fontScale } = useWindowDimensions();
  return {
    fontScale,
    isLarge: fontScale > LARGE_FONT_SCALE,
    /** Medida em pt multiplicada pela escala (para larguras/alturas fixas que contêm texto) */
    scaled: (size: number) => Math.round(size * Math.max(1, fontScale)),
  };
}
