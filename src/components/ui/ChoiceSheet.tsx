import React, { useEffect, useRef } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../../context/ThemeContext';
import { useModalAnimation } from '../../hooks/useReduceMotion';
import { Button } from './Button';
import { MIN_TOUCH } from './touch';

export type ChoiceOption = {
  /** Texto da opção, sem emoji (use `icon`) */
  label: string;
  onPress: () => void;
  /** Ícone FontAwesome5 (ex.: 'camera', 'images', 'file-pdf', 'trash-alt') */
  icon?: string;
  /** Ação que apaga/remove: texto e ícone em vermelho */
  destructive?: boolean;
  accessibilityHint?: string;
};

export type ChoiceSheetProps = {
  visible: boolean;
  /** Chamado ao cancelar, tocar fora, voltar do Android ou escolher uma opção */
  onClose: () => void;
  title: string;
  message?: string;
  options: ChoiceOption[];
  cancelLabel?: string;
};

// Reserva caso o iOS não chame onDismiss do Modal (a ação espera a folha sumir)
const IOS_DISMISS_FALLBACK_MS = 600;

/**
 * Lista de escolhas em folha inferior, no lugar de Alert com mais de 3 botões
 * (no Android o Alert mostra só os 3 primeiros e não fecha tocando fora).
 * Todas as opções aparecem, "Cancelar" fica sempre no fim, o botão voltar do
 * Android e o toque fora fecham. A ação escolhida roda DEPOIS que a folha some,
 * para poder abrir câmera, galeria, seletor de arquivo ou outro Alert no iOS.
 * Mantenha o componente montado e controle só `visible`.
 */
export function ChoiceSheet({ visible, onClose, title, message, options, cancelLabel = 'Cancelar' }: ChoiceSheetProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const animationType = useModalAnimation();
  const pending = useRef<(() => void) | null>(null);

  const runPending = () => {
    const action = pending.current;
    pending.current = null;
    action?.();
  };

  useEffect(() => {
    if (visible || !pending.current) return;
    if (Platform.OS === 'ios') {
      setTimeout(runPending, IOS_DISMISS_FALLBACK_MS);
    } else {
      runPending();
    }
  }, [visible]);

  useEffect(
    () => () => {
      if (pending.current) setTimeout(runPending, Platform.OS === 'ios' ? IOS_DISMISS_FALLBACK_MS : 0);
    },
    [],
  );

  const choose = (option: ChoiceOption) => {
    pending.current = option.onPress;
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType={animationType} onRequestClose={onClose} onDismiss={runPending}>
      <View style={styles.flex}>
        <Pressable
          style={[styles.backdrop, { backgroundColor: colors.overlay }]}
          onPress={onClose}
          importantForAccessibility="no"
          accessibilityElementsHidden
        />
        <View
          style={[
            styles.sheet,
            { backgroundColor: colors.modalBackground, paddingBottom: Math.max(insets.bottom, 16), marginTop: insets.top + 24 },
          ]}
          accessibilityViewIsModal
        >
          <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
            {title}
          </Text>
          {message ? <Text style={[styles.message, { color: colors.textSecondary }]}>{message}</Text> : null}
          <ScrollView style={styles.list} bounces={false}>
            {options.map((option) => {
              const tint = option.destructive ? colors.error : colors.text;
              return (
                <TouchableOpacity
                  key={option.label}
                  style={[styles.option, { borderTopColor: colors.border }]}
                  onPress={() => choose(option)}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel={option.label}
                  accessibilityHint={option.accessibilityHint}
                >
                  {option.icon ? (
                    <FontAwesome5
                      name={option.icon}
                      size={18}
                      color={option.destructive ? colors.error : colors.primary}
                      style={styles.optionIcon}
                    />
                  ) : null}
                  <Text style={[styles.optionText, { color: tint }]}>{option.label}</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
          <Button label={cancelLabel} onPress={onClose} variant="secondary" style={styles.cancel} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: 18,
    paddingHorizontal: 20,
    flexShrink: 1,
  },
  title: { fontSize: 18, fontWeight: '800' },
  message: { fontSize: 15, lineHeight: 21, marginTop: 6 },
  list: { flexShrink: 1, marginTop: 10 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: MIN_TOUCH + 8,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  optionIcon: { width: 28, textAlign: 'center', marginRight: 12 },
  optionText: { flex: 1, fontSize: 16, fontWeight: '600' },
  cancel: { marginTop: 12 },
});

export default ChoiceSheet;
