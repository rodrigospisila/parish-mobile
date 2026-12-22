import { StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useColors } from '../src/context/ThemeContext';
import { Button, EmptyState } from '../src/components/ui';

/** Link antigo (notificação, compartilhamento) para uma tela que não existe mais. */
export default function NotFoundScreen() {
  const router = useRouter();
  const colors = useColors();

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <View style={styles.content}>
        <EmptyState
          compact
          icon="compass"
          title="Página não encontrada"
          message="Esta página não existe mais ou o link está incompleto."
        />
        <Button label="Voltar para o início" icon="home" onPress={() => router.replace('/')} style={styles.button} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { flex: 1, justifyContent: 'center', padding: 24 },
  button: { alignSelf: 'center', minWidth: 240 },
});
