import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View, type StyleProp, type ViewStyle } from 'react-native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../../context/ThemeContext';
import { hitSlopFor } from './touch';

export type ChipProps = {
  label: string;
  selected: boolean;
  onPress: () => void;
  /**
   * 'button' para filtro (padrão); 'tab' quando o grupo troca a visão da tela
   * (ex.: Agenda/Semana/Mês) — o contêiner do grupo leva accessibilityRole="tablist".
   */
  role?: 'button' | 'tab';
  /** Ícone FontAwesome5 opcional antes do texto */
  icon?: string;
  /** Número ao lado do texto (ex.: não lidos) */
  count?: number;
  /** Padrão = label (+ count). Use para dar o contexto completo (ex.: "quarta, 23 de dezembro") */
  accessibilityLabel?: string;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

const CHIP_HEIGHT = 36;

/**
 * Chip de filtro ou de alternância. Selecionado = cheio na cor de ação com
 * onPrimary (não depende só do matiz); o leitor de tela ouve "selecionado".
 * Visível com 36 pt, alvo de toque completado até 44 pt.
 */
export function Chip({
  label,
  selected,
  onPress,
  role = 'button',
  icon,
  count,
  accessibilityLabel,
  disabled = false,
  style,
  testID,
}: ChipProps) {
  const colors = useColors();
  const fg = selected ? colors.onPrimary : colors.text;
  return (
    <TouchableOpacity
      style={[
        styles.chip,
        selected
          ? { backgroundColor: colors.primary, borderColor: colors.primary }
          : { backgroundColor: colors.card, borderColor: colors.inputBorder },
        disabled && styles.disabled,
        style,
      ]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.75}
      hitSlop={hitSlopFor(CHIP_HEIGHT * 2, CHIP_HEIGHT)}
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel ?? (count != null ? `${label}, ${count}` : label)}
      accessibilityState={{ selected, disabled }}
      testID={testID}
    >
      <View style={styles.row}>
        {icon ? <FontAwesome5 name={icon} size={12} color={fg} solid /> : null}
        <Text style={[styles.text, { color: fg }]}>{label}</Text>
        {count != null ? <Text style={[styles.count, { color: fg }]}>{count}</Text> : null}
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: CHIP_HEIGHT,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: CHIP_HEIGHT / 2,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: { opacity: 0.5 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  text: { fontSize: 14, fontWeight: '600' },
  count: { fontSize: 13, fontWeight: '800' },
});

export default Chip;
