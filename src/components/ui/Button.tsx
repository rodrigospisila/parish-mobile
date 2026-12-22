import React from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../../context/ThemeContext';
import type { ThemeColors } from '../../constants/Colors';
import { MIN_TOUCH } from './touch';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'success' | 'warning';

export type ButtonProps = {
  label: string;
  onPress: () => void;
  /** primary (cheio, cor de ação) · secondary (contorno) · danger/success/warning (cheios de status) */
  variant?: ButtonVariant;
  /** Mostra o carregamento e bloqueia novos toques (evita envio duplo) */
  loading?: boolean;
  /** Texto durante o carregamento (ex.: "Enviando…"); padrão = label */
  busyLabel?: string;
  disabled?: boolean;
  /** Ícone FontAwesome5 opcional antes do texto */
  icon?: string;
  /** compact = 44 pt (listas, cartões); normal = 48 pt (ação principal da tela) */
  size?: 'normal' | 'compact';
  /** Padrão = label. Use quando o texto visível não basta (ex.: "Aprovar inscrição de Ana") */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

function fillOf(colors: ThemeColors, variant: ButtonVariant): { bg: string; fg: string } {
  switch (variant) {
    case 'danger':
      return { bg: colors.errorFill, fg: colors.onFill };
    case 'success':
      return { bg: colors.successFill, fg: colors.onFill };
    case 'warning':
      return { bg: colors.warningFill, fg: colors.onFill };
    case 'secondary':
      return { bg: 'transparent', fg: colors.text };
    default:
      return { bg: colors.primary, fg: colors.onPrimary };
  }
}

/**
 * Botão padrão do app: alvo ≥ 44 pt, papel/estado para o leitor de tela,
 * carregamento que bloqueia o duplo toque e texto com contraste AA nos dois temas.
 * Desabilitado mantém a cor (opacidade 0,5) em vez de cinza com texto apagado.
 */
export function Button({
  label,
  onPress,
  variant = 'primary',
  loading = false,
  busyLabel,
  disabled = false,
  icon,
  size = 'normal',
  accessibilityLabel,
  accessibilityHint,
  style,
  testID,
}: ButtonProps) {
  const colors = useColors();
  const { bg, fg } = fillOf(colors, variant);
  const text = loading ? busyLabel ?? label : label;
  const secondary = variant === 'secondary';

  return (
    <TouchableOpacity
      style={[
        styles.base,
        { minHeight: size === 'compact' ? MIN_TOUCH : 48, backgroundColor: bg },
        secondary && { borderWidth: 1.5, borderColor: colors.inputBorder },
        disabled && !loading && styles.disabled,
        loading && styles.busy,
        style,
      ]}
      onPress={onPress}
      disabled={disabled || loading}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={loading ? text : accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      testID={testID}
    >
      <View style={styles.row}>
        {loading ? (
          <ActivityIndicator color={fg} />
        ) : icon ? (
          <FontAwesome5 name={icon} size={15} color={fg} solid />
        ) : null}
        <Text style={[styles.text, { color: fg }, size === 'compact' && styles.textCompact]}>{text}</Text>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  base: {
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  disabled: { opacity: 0.5 },
  busy: { opacity: 0.85 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, flexShrink: 1 },
  text: { fontSize: 16, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  textCompact: { fontSize: 15 },
});

export default Button;
