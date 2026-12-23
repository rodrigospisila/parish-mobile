import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { FontAwesome5, Ionicons } from '@expo/vector-icons';
import CommunitySelector from '../src/components/CommunitySelector';
import { Button, FONT_SIZE, MIN_TOUCH } from '../src/components/ui';
import { isManager, useAuth } from '../src/context/AuthContext';
import { useColors } from '../src/context/ThemeContext';
import { consumePendingCommunity } from '../src/utils/pendingCommunity';

export default function SelectCommunityScreen() {
  const { user, signOut } = useAuth();
  const router = useRouter();
  const colors = useColors();
  const styles = createStyles(colors);
  const firstName = (user?.name || '').trim().split(/\s+/)[0] || '';
  const [signingOut, setSigningOut] = useState(false);
  /**
   * Comunidade escolhida antes na página pública ("Participo desta comunidade"):
   * o seletor já abre com diocese, paróquia e comunidade preenchidas.
   * undefined = ainda lendo; null = nenhuma. Relida ao voltar do mapa.
   */
  const [preselectedId, setPreselectedId] = useState<string | null | undefined>(undefined);
  const manager = isManager(user);
  const accountDioceseId = preselectedId ? undefined : user?.dioceseId || undefined;

  useFocusEffect(
    useCallback(() => {
      let active = true;
      consumePendingCommunity().then((communityId) => {
        if (!active) return;
        setPreselectedId((current) => communityId ?? (current === undefined ? null : current));
      });
      return () => {
        active = false;
      };
    }, []),
  );

  // Saída do assistente: conta errada ou quem prefere voltar depois
  const confirmSignOut = () => {
    Alert.alert(
      'Sair desta conta?',
      'Você volta para a tela de entrada e pode entrar com outra conta.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Sair',
          style: 'destructive',
          onPress: async () => {
            setSigningOut(true);
            await signOut();
          },
        },
      ],
      { cancelable: true },
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <Stack.Screen options={{ title: 'Selecione sua Comunidade', headerShown: false }} />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <LinearGradient
          colors={[colors.primary, colors.primaryDark]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.hero}
        >
          <View style={styles.heroIcon}>
            <FontAwesome5 name="church" size={26} color="#fff" />
          </View>
          <Text style={styles.heroTitle}>{firstName ? `Bem-vindo(a), ${firstName}!` : 'Bem-vindo(a)!'}</Text>
          <Text style={styles.heroSubtitle}>
            {manager
              ? 'Escolha a comunidade que você quer acompanhar no app. Isso não muda o que você administra.'
              : 'Vamos configurar sua conta. Selecione onde você participa.'}
          </Text>
        </LinearGradient>

        {/* Sem comunidade vinda do mapa, abre já na diocese e na paróquia da conta (ex.: titular da paróquia) */}
        {preselectedId !== undefined && (
          <CommunitySelector
            key={preselectedId ?? 'vazio'}
            requireConsent
            submitLabel="Salvar e continuar"
            initialCommunityId={preselectedId ?? undefined}
            initialDioceseId={accountDioceseId}
            initialParishId={accountDioceseId ? user?.parishId || undefined : undefined}
          />
        )}

        <View style={styles.footerRow}>
          <Ionicons name="lock-closed" size={12} color={colors.textSecondary} />
          <Text style={styles.footerHint}>Você pode alterar isso depois em Perfil.</Text>
        </View>

        <View style={styles.helpBox}>
          <Text style={styles.helpTitle}>Não sabe qual é a sua?</Text>
          <Text style={styles.helpText}>
            Procure a igreja que você frequenta no mapa: lá aparecem a paróquia e a diocese dela.
          </Text>
          <Button
            label="Procurar no mapa"
            icon="map-marked-alt"
            variant="secondary"
            size="compact"
            onPress={() => router.push('/nearby-masses' as never)}
            style={styles.helpButton}
          />
        </View>

        <TouchableOpacity
          style={styles.signOut}
          onPress={confirmSignOut}
          disabled={signingOut}
          accessibilityRole="button"
          accessibilityState={{ disabled: signingOut, busy: signingOut }}
        >
          <Text style={styles.signOutText}>{signingOut ? 'Saindo…' : 'Sair desta conta'}</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.background },
    scroll: { flexGrow: 1, padding: 20, paddingTop: 16 },
    hero: {
      borderRadius: 20,
      paddingVertical: 28,
      paddingHorizontal: 22,
      alignItems: 'center',
      marginBottom: 18,
      shadowColor: colors.primary,
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.25,
      shadowRadius: 12,
      elevation: 6,
    },
    heroIcon: {
      width: 60,
      height: 60,
      borderRadius: 30,
      backgroundColor: 'rgba(255,255,255,0.2)',
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 14,
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.4)',
    },
    heroTitle: { fontSize: 24, fontWeight: '800', color: '#fff', textAlign: 'center' },
    heroSubtitle: {
      fontSize: 14.5,
      color: 'rgba(255,255,255,0.9)',
      textAlign: 'center',
      marginTop: 6,
      lineHeight: 20,
    },
    footerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 18 },
    footerHint: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, textAlign: 'center' },
    helpBox: {
      marginTop: 22,
      padding: 16,
      borderRadius: 16,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.borderLight,
    },
    helpTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
    helpText: { fontSize: 14, color: colors.textSecondary, lineHeight: 20, marginTop: 4 },
    helpButton: { marginTop: 12 },
    signOut: {
      alignSelf: 'center',
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
      paddingHorizontal: 16,
      marginTop: 12,
      marginBottom: 8,
    },
    signOutText: { fontSize: 15, fontWeight: '700', color: colors.error },
  });
