import React from 'react';
import { StyleSheet, TouchableOpacity, type StyleProp, type ViewStyle } from 'react-native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../../context/ThemeContext';
import { MIN_TOUCH } from './touch';

export type IconButtonProps = {
  /** Nome do ícone FontAwesome5 (ex.: 'times' para fechar, 'arrow-left' para voltar) */
  icon: string;
  /** Obrigatório: é o que o leitor de tela fala (ex.: "Fechar", "Aprovar inscrição de Ana") */
  label: string;
  onPress: () => void;
  /** Cor do ícone; padrão colors.text */
  color?: string;
  /** Tamanho do ícone (o alvo de toque é sempre 44 × 44) */
  iconSize?: number;
  /** Ícone cheio (estrela marcada, coração etc.) */
  solid?: boolean;
  disabled?: boolean;
  /** Estado de alternância (ex.: favorito marcado) */
  selected?: boolean;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** Botão só de ícone: 44 × 44 pt e rótulo obrigatório para o leitor de tela */
export function IconButton({
  icon,
  label,
  onPress,
  color,
  iconSize = 18,
  solid = false,
  disabled = false,
  selected,
  accessibilityHint,
  style,
  testID,
}: IconButtonProps) {
  const colors = useColors();
  return (
    <TouchableOpacity
      style={[styles.button, disabled && styles.disabled, style]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={selected === undefined ? { disabled } : { disabled, selected }}
      testID={testID}
    >
      <FontAwesome5 name={icon} size={iconSize} color={color ?? colors.text} solid={solid} />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: MIN_TOUCH / 2,
  },
  disabled: { opacity: 0.5 },
});

export default IconButton;
