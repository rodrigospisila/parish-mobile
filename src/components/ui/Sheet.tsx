import React from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColors } from '../../context/ThemeContext';
import { useModalAnimation } from '../../hooks/useReduceMotion';
import { IconButton } from './IconButton';

export type SheetProps = {
  visible: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  /** Área fixa embaixo (ex.: botão Enviar), sempre acima do teclado e da barra do sistema */
  footer?: React.ReactNode;
  /** false impede fechar tocando fora (ex.: envio em andamento) */
  dismissable?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
};

/**
 * Folha inferior padrão: sobe com o teclado (KeyboardAvoidingView), respeita a
 * barra de navegação do Android edge-to-edge e o indicador do iPhone
 * (insets.bottom), título como cabeçalho e "Fechar" de 44 pt.
 */
export function Sheet({ visible, onClose, title, children, footer, dismissable = true, contentStyle }: SheetProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const animationType = useModalAnimation();
  const close = dismissable ? onClose : () => {};
  return (
    <Modal visible={visible} transparent animationType={animationType} onRequestClose={close}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable
          style={[styles.backdrop, { backgroundColor: colors.overlay }]}
          onPress={close}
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
          <View style={styles.header}>
            <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
              {title}
            </Text>
            {dismissable ? <IconButton icon="times" label="Fechar" onPress={onClose} /> : null}
          </View>
          <ScrollView
            style={styles.flexShrink}
            contentContainerStyle={[styles.content, contentStyle]}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>
          {footer ? <View style={styles.footer}>{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, justifyContent: 'flex-end' },
  flexShrink: { flexShrink: 1 },
  backdrop: { ...StyleSheet.absoluteFillObject },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: 8,
    flexShrink: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 20,
    paddingRight: 8,
  },
  title: { flex: 1, fontSize: 18, fontWeight: '800' },
  content: { paddingHorizontal: 20, paddingBottom: 12 },
  footer: { paddingHorizontal: 20, paddingTop: 8 },
});
