import { useMemo } from 'react';
import { StyleSheet } from 'react-native';
import { useColors } from '../context/ThemeContext';
import { ThemeColors } from '../constants/Colors';

/**
 * Hook para criar estilos dinâmicos baseados no tema atual.
 * 
 * @example
 * const styles = useThemedStyles((colors) => ({
 *   container: {
 *     backgroundColor: colors.background,
 *   },
 *   text: {
 *     color: colors.text,
 *   },
 * }));
 */
export function useThemedStyles<T extends StyleSheet.NamedStyles<T>>(
  styleFactory: (colors: ThemeColors) => T
): T {
  const colors = useColors();
  
  return useMemo(() => {
    return StyleSheet.create(styleFactory(colors));
  }, [colors, styleFactory]);
}

/**
 * Hook para obter cores de eventos baseadas no tema atual.
 */
export function useEventColors() {
  const colors = useColors();
  
  return useMemo(() => ({
    MISSA: colors.eventMissa,
    REUNIAO: colors.eventReuniao,
    ATIVIDADE: colors.eventAtividade,
  }), [colors]);
}

/**
 * Cor do tipo de evento no tema atual (legível como texto no cartão nos dois
 * temas). Tipo desconhecido cai em OTHER. Texto sobre a cor cheia: textOn(cor).
 */
export function useEventTypeColor(): (type: string | null | undefined) => string {
  const colors = useColors();
  return useMemo(() => {
    const map = colors.eventTypes as Record<string, string>;
    return (type) => (type && map[type]) || colors.eventTypes.OTHER;
  }, [colors]);
}
