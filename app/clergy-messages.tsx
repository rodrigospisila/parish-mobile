import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../src/context/ThemeContext';
import { useCommunity } from '../src/context/CommunityContext';
import { usePlanLock } from '../src/context/EntitlementsContext';
import { PlanLockedScreen } from '../src/components/PlanLockedState';
import { CachedDataNotice, EmptyState, ErrorState, LoadingState, Notice } from '../src/components/ui';
import {
  ClergyMessage,
  getClergyMessages,
  getAudienceLabel,
} from '../src/services/clergyMessageService';

/** Histórico completo da Palavra Pastoral, com leitura integral. */
export default function ClergyMessagesScreen() {
  const router = useRouter();
  const colors = useColors();
  const { activeCommunityId } = useCommunity();
  const styles = createStyles(colors);

  const [messages, setMessages] = useState<ClergyMessage[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  // Lista salva de antes (sem internet ou servidor fora): a tela avisa a data
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [cacheError, setCacheError] = useState<unknown>(null);
  // Palavra Pastoral fora do plano da comunidade: estado calmo, não lista vazia
  const reloadOnRecheck = React.useRef<() => void>(() => undefined);
  const { locked: planLocked, scope: planScope, track: trackPlan } = usePlanLock('clergy-messages', {
    communityId: activeCommunityId,
    onRecheck: () => reloadOnRecheck.current(),
  });

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setIsRefreshing(true);
      try {
        const {
          messages: items,
          fromCache,
          cachedAt: savedAt,
          error: cacheReason,
        } = await getClergyMessages(50, activeCommunityId);
        setMessages(items);
        setCachedAt(fromCache && savedAt ? savedAt : null);
        setCacheError(fromCache ? cacheReason ?? null : null);
        setLoadError(null);
        trackPlan(null);
      } catch (error) {
        if (trackPlan(error)) setMessages([]);
        else setLoadError(error);
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [activeCommunityId, trackPlan],
  );
  reloadOnRecheck.current = () => void load();

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  if (planLocked) return <PlanLockedScreen title="Palavra Pastoral" scope={planScope} />;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Voltar" style={styles.headerBtn} onPress={() => router.back()} hitSlop={10}>
          <FontAwesome5 name="arrow-left" size={17} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} accessibilityRole="header">
          Palavra Pastoral
        </Text>
        <View style={styles.headerBtn} />
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={() => load(true)} />}
        showsVerticalScrollIndicator={false}
      >
        {cachedAt ? (
          <CachedDataNotice cachedAt={cachedAt} error={cacheError ?? undefined} onRetry={() => void load(true)} />
        ) : null}
        {loadError && messages.length > 0 ? (
          <Notice
            tone="warning"
            message="Não foi possível atualizar a Palavra Pastoral agora."
            actionLabel="Tentar de novo"
            onAction={() => void load(true)}
          />
        ) : null}
        {isLoading ? (
          <LoadingState compact label="Carregando a Palavra Pastoral…" />
        ) : loadError && messages.length === 0 ? (
          <ErrorState
            compact
            error={loadError}
            title="Não foi possível carregar a Palavra Pastoral"
            onRetry={() => void load(true)}
            retrying={isRefreshing}
          />
        ) : messages.length === 0 ? (
          <EmptyState
            compact
            icon="scroll"
            title="Nenhuma mensagem por aqui ainda"
            message="Quando o pároco ou a coordenação publicar uma mensagem, ela aparece aqui."
          />
        ) : (
          messages.map((message) => {
            const hasBody = !!message.body?.trim();
            // Mensagem só em vídeo não tem o que expandir: o cartão mostra tudo
            const expanded = !hasBody || expandedId === message.id;
            const header = (
              <>
                <View style={styles.cardTop}>
                  <Text style={styles.cardTitle} numberOfLines={expanded ? undefined : 1}>
                    {message.title}
                  </Text>
                  <Text style={styles.cardDate}>
                    {new Date(message.publishedAt).toLocaleDateString('pt-BR', {
                      day: '2-digit',
                      month: '2-digit',
                      year: 'numeric',
                    })}
                  </Text>
                </View>
                <Text style={styles.cardMeta} numberOfLines={1}>
                  {message.senderLabel || 'Palavra Pastoral'} · {getAudienceLabel(message)}
                </Text>
              </>
            );
            return (
              <View key={message.id} style={styles.card}>
                {hasBody ? (
                  <TouchableOpacity
                    style={styles.cardMain}
                    activeOpacity={0.85}
                    onPress={() => setExpandedId(expanded ? null : message.id)}
                    accessibilityRole="button"
                    accessibilityState={{ expanded }}
                  >
                    {header}
                    <Text style={styles.cardBody} numberOfLines={expanded ? undefined : 3}>
                      {message.body}
                    </Text>
                    <Text style={styles.cardToggle}>{expanded ? 'Recolher' : 'Ler completa'}</Text>
                  </TouchableOpacity>
                ) : (
                  <View style={styles.cardMain}>{header}</View>
                )}
                {message.videoUrl ? (
                  <TouchableOpacity
                    style={styles.videoButton}
                    onPress={() => Linking.openURL(message.videoUrl!).catch(() => undefined)}
                    accessibilityRole="link"
                    accessibilityLabel={`Assistir vídeo: ${message.title}`}
                  >
                    <FontAwesome5 name="play-circle" size={15} color={colors.primary} />
                    <Text style={styles.videoText}>Assistir vídeo</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            );
          })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
      backgroundColor: colors.surface,
    },
    headerBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
    headerTitle: { fontSize: 17, fontWeight: '800', color: colors.text },
    scroll: { padding: 16, paddingBottom: 40, gap: 10 },
    card: {
      backgroundColor: colors.card,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 14,
      gap: 4,
    },
    cardMain: { gap: 4 },
    videoButton: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      gap: 8,
      minHeight: 44,
      paddingRight: 8,
    },
    videoText: { fontSize: 14, fontWeight: '700', color: colors.primary },
    cardTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
    cardTitle: { flex: 1, fontSize: 15.5, fontWeight: '700', color: colors.text },
    cardDate: { fontSize: 12, color: colors.textTertiary, fontWeight: '600' },
    cardMeta: { fontSize: 12, color: colors.textSecondary },
    cardBody: { fontSize: 14, color: colors.text, lineHeight: 21, marginTop: 4 },
    cardToggle: { fontSize: 12.5, fontWeight: '700', color: colors.primary, marginTop: 6 },
  });
