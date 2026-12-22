import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View, type StyleProp, type ViewStyle } from 'react-native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../../context/ThemeContext';
import { MIN_TOUCH } from './touch';

type BaseProps = {
  /**
   * Texto completo lido pelo leitor de tela. Também é o texto visível quando
   * `children` não é passado.
   */
  label: string;
  /** Conteúdo visível no lugar do label (ex.: texto com trecho em negrito) */
  children?: React.ReactNode;
  disabled?: boolean;
  /** Destaca em vermelho (ex.: tentou continuar sem marcar) */
  invalid?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

export type CheckboxProps = BaseProps & {
  checked: boolean;
  onChange: (checked: boolean) => void;
};

/** Caixa de seleção: linha inteira tocável (≥ 44 pt), contorno ≥ 3:1, papel e estado para o leitor */
export function Checkbox({ checked, onChange, label, children, disabled = false, invalid = false, style, testID }: CheckboxProps) {
  const colors = useColors();
  const borderColor = invalid && !checked ? colors.error : checked ? colors.primary : colors.inputBorder;
  return (
    <TouchableOpacity
      style={[styles.row, disabled && styles.disabled, style]}
      onPress={() => onChange(!checked)}
      disabled={disabled}
      activeOpacity={0.7}
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      accessibilityLabel={label}
      testID={testID}
    >
      <View
        style={[
          styles.box,
          { borderColor, backgroundColor: checked ? colors.primary : colors.card },
        ]}
      >
        {checked && <FontAwesome5 name="check" size={14} color={colors.onPrimary} solid />}
      </View>
      <View style={styles.labelWrap}>
        {children ?? <Text style={[styles.label, { color: colors.text }]}>{label}</Text>}
      </View>
    </TouchableOpacity>
  );
}

export type RadioOptionProps = BaseProps & {
  selected: boolean;
  onSelect: () => void;
};

/** Opção de escolha única (rádio): mesmo alvo e contraste da caixa de seleção */
export function RadioOption({ selected, onSelect, label, children, disabled = false, invalid = false, style, testID }: RadioOptionProps) {
  const colors = useColors();
  const borderColor = invalid && !selected ? colors.error : selected ? colors.primary : colors.inputBorder;
  return (
    <TouchableOpacity
      style={[styles.row, disabled && styles.disabled, style]}
      onPress={onSelect}
      disabled={disabled}
      activeOpacity={0.7}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={label}
      testID={testID}
    >
      <View style={[styles.radio, { borderColor, backgroundColor: colors.card }]}>
        {selected && <View style={[styles.radioDot, { backgroundColor: colors.primary }]} />}
      </View>
      <View style={styles.labelWrap}>
        {children ?? <Text style={[styles.label, { color: colors.text }]}>{label}</Text>}
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: MIN_TOUCH,
    paddingVertical: 4,
  },
  disabled: { opacity: 0.5 },
  box: {
    width: 26,
    height: 26,
    borderRadius: 6,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radio: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDot: { width: 12, height: 12, borderRadius: 6 },
  labelWrap: { flex: 1 },
  label: { fontSize: 15, lineHeight: 21 },
});

export default Checkbox;
