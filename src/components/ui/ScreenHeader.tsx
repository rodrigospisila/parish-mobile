import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { useRouter } from 'expo-router';
import { useColors } from '../../context/ThemeContext';
import { IconButton } from './IconButton';
import { MIN_TOUCH } from './touch';

export type ScreenHeaderProps = {
  title: string;
  /** Padrão: volta a tela anterior (ou vai ao Início se não houver) */
  onBack?: () => void;
  /** false esconde a seta (ex.: tela raiz de aba) */
  showBack?: boolean;
  /** Ação à direita — use IconButton (44 × 44) */
  right?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
};

/**
 * Cabeçalho padrão de tela empilhada: seta de voltar (44 pt, "Voltar" para o
 * leitor), título como cabeçalho (rotor "Títulos" do VoiceOver) e ação opcional.
 * Não aplica a área segura: a tela continua usando SafeAreaView com edges.
 */
export function ScreenHeader({ title, onBack, showBack = true, right, style }: ScreenHeaderProps) {
  const colors = useColors();
  const router = useRouter();
  const goBack = onBack ?? (() => (router.canGoBack() ? router.back() : router.replace('/(tabs)' as never)));
  return (
    <View style={[styles.header, { borderBottomColor: colors.border }, style]}>
      {showBack ? <IconButton icon="arrow-left" label="Voltar" onPress={goBack} iconSize={17} /> : <View style={styles.side} />}
      <Text style={[styles.title, { color: colors.text }]} numberOfLines={2} accessibilityRole="header">
        {title}
      </Text>
      {right ?? <View style={styles.side} />}
    </View>
  );
}

/** Título de seção dentro da tela, exposto como cabeçalho ao leitor de tela */
export function SectionTitle({ children, style }: { children: React.ReactNode; style?: StyleProp<TextStyle> }) {
  const colors = useColors();
  return (
    <Text style={[styles.section, { color: colors.text }, style]} accessibilityRole="header">
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  side: { width: MIN_TOUCH, height: MIN_TOUCH },
  title: { flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '800' },
  section: { fontSize: 17, fontWeight: '800', marginBottom: 10 },
});
