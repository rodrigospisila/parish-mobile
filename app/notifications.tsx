import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../src/context/ThemeContext';
import { useAuth } from '../src/context/AuthContext';
import { AppNotification, getMyNotifications } from '../src/services/catechesisService';
import { getNoticesLastSeenAt, markNoticesSeen } from '../src/services/notificationService';
import { TITHE_HIDDEN } from '../src/config/storeRules';
import { canCoordinateSchedules } from '../src/utils/pastoralCoordination';
import { isTitheNotification, resolveNotificationRoute, withTapMark } from '../src/utils/notificationRoute';
import {
  Chip,
  EmptyState,
  ErrorState,
  LoadingState,
  Notice,
  ScreenHeader,
  FONT_SIZE,
  formatRelativeDate,
} from '../src/components/ui';

/** Item da central: o servidor novo manda também a carga do push (`data`) */
type NoticeItem = AppNotification & { data?: Record<string, unknown> | null };

// Valores REAIS do enum NotificationType do backend
const TYPE_META: Record<string, { label: string; icon: string }> = {
  CATECHESIS: { label: 'Catequese', icon: 'book' },
  SCHEDULE_REMINDER: { label: 'Escala', icon: 'clipboard-list' },
  ASSIGNMENT_CREATED: { label: 'Escala', icon: 'clipboard-list' },
  ASSIGNMENT_DECLINED: { label: 'Escala', icon: 'clipboard-list' },
  ASSIGNMENT_REPLACED: { label: 'Escala', icon: 'clipboard-list' },
  SCHEDULE_CANCELLED: { label: 'Escala', icon: 'clipboard-list' },
  TEAM_BROADCAST: { label: 'Pastoral', icon: 'users' },
  PASTORAL_JOIN_REQUEST: { label: 'Pastoral', icon: 'users' },
  EVENT_REMINDER: { label: 'Evento', icon: 'calendar-alt' },
  URGENT_NOTICE: { label: 'Aviso urgente', icon: 'bullhorn' },
  NEWS: { label: 'Notícia', icon: 'newspaper' },
  CLERGY_MESSAGE: { label: 'Palavra Pastoral', icon: 'scroll' },
  PRAYER_REQUEST: { label: 'Oração', icon: 'praying-hands' },
  MASS_INTENTION_CONFIRMED: { label: 'Intenção de missa', icon: 'church' },
  DAILY_LITURGY: { label: 'Liturgia', icon: 'book-open' },
  TITHE: { label: 'Dízimo', icon: 'hand-holding-heart' },
};

/** Alertas da própria conta (`data.kind` security-*: novo acesso, senha/e-mail/celular alterados) */
const SECURITY_META = { label: 'Segurança', icon: 'shield-alt' };

const isSecurityNotice = (notice: NoticeItem) => String(notice.data?.kind ?? '').startsWith('security-');

// O endpoint aceita UM type; os grupos são filtrados aqui a partir de 'Todos'
const FILTERS: Array<{ key: string | null; label: string; types?: string[] }> = [
  { key: null, label: 'Todos' },
  { key: 'catechesis', label: 'Catequese', types: ['CATECHESIS'] },
  {
    key: 'schedule',
    label: 'Escala',
    types: ['SCHEDULE_REMINDER', 'ASSIGNMENT_CREATED', 'ASSIGNMENT_DECLINED', 'ASSIGNMENT_REPLACED', 'SCHEDULE_CANCELLED', 'TEAM_BROADCAST'],
  },
  { key: 'event', label: 'Eventos', types: ['EVENT_REMINDER'] },
  { key: 'parish', label: 'Paróquia', types: ['NEWS', 'URGENT_NOTICE', 'CLERGY_MESSAGE'] },
];

/** Central de avisos: tudo que chegou por push, para reler com calma. */
export default function NotificationsScreen() {
  const router = useRouter();
  const colors = useColors();
  const styles = createStyles(colors);
  const { user } = useAuth();
  const canCoordinate = canCoordinateSchedules(user);

  const [items, setItems] = useState<NoticeItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [filter, setFilter] = useState<string | null>(null);
  // Última abertura ANTES desta visita: o que chegou depois aparece como "Novo"
  const [lastSeenAt, setLastSeenAt] = useState(0);

  const load = useCallback(async (refresh = false) => {
    if (refresh) setIsRefreshing(true);
    try {
      const list = (await getMyNotifications()) as NoticeItem[];
      setItems(list);
      setError(null);
      void markNoticesSeen();
    } catch (loadError) {
      // Falha nunca vira "nenhum aviso": a tela mostra o erro com "Tentar de novo"
      setError(loadError);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  const retry = () => {
    if (!isRefreshing) void load(true);
  };

  // No iOS o dízimo fica escondido (TITHE_HIDDEN): os avisos dele também
  const allowed = TITHE_HIDDEN ? items.filter((notice) => !isTitheNotification(notice.data, notice.type)) : items;
  const activeTypes = FILTERS.find((option) => option.key === filter)?.types;
  // Os alertas da conta também chegam como URGENT_NOTICE, mas não são da paróquia
  const visible = activeTypes
    ? allowed.filter(
        (notice) => activeTypes.includes(notice.type) && !(filter === 'parish' && isSecurityNotice(notice)),
      )
    : allowed;

  useFocusEffect(
    useCallback(() => {
      let active = true;
      void (async () => {
        const seen = await getNoticesLastSeenAt();
        if (active) setLastSeenAt(seen);
        await load();
      })();
      return () => {
        active = false;
      };
    }, [load]),
  );

  /** Tela do aviso (escala, catequese, Palavra Pastoral…); null = só para ler aqui */
  const targetOf = (notice: NoticeItem) => {
    const target = resolveNotificationRoute(
      { type: notice.type, ...(notice.data ?? {}) },
      { title: notice.title, canCoordinate },
    );
    return target && target !== '/notifications' ? target : null;
  };

  const renderNotice = (notice: NoticeItem) => {
    // Os alertas da conta vão como URGENT_NOTICE: "Aviso urgente" assustava a cada login
    const meta = isSecurityNotice(notice)
      ? SECURITY_META
      : (TYPE_META[notice.type ?? ''] ?? { label: 'Aviso', icon: 'bell' });
    const isNew = lastSeenAt > 0 && new Date(notice.createdAt).getTime() > lastSeenAt;
    const target = targetOf(notice);
    const content = (
      <>
        <View style={styles.cardTop}>
          <View style={styles.cardIcon}>
            <FontAwesome5 name={meta.icon as never} size={13} color={colors.primary} />
          </View>
          <Text style={styles.cardTitle}>{notice.title}</Text>
          {isNew ? <Text style={styles.newBadge}>Novo</Text> : null}
          <Text style={styles.cardDate}>{formatRelativeDate(notice.createdAt)}</Text>
        </View>
        <Text style={styles.cardBody}>{notice.body}</Text>
        <View style={styles.cardBottom}>
          <Text style={styles.cardKind}>{meta.label}</Text>
          {target ? <FontAwesome5 name="chevron-right" size={12} color={colors.textTertiary} /> : null}
        </View>
      </>
    );

    if (!target) {
      return (
        <View key={notice.id} style={styles.card} accessible>
          {content}
        </View>
      );
    }
    return (
      <TouchableOpacity
        key={notice.id}
        style={styles.card}
        activeOpacity={0.75}
        onPress={() => router.push(withTapMark(target, `${notice.id}-${Date.now()}`))}
        accessibilityRole="button"
        accessibilityHint="Abre a tela deste aviso"
      >
        {content}
      </TouchableOpacity>
    );
  };

  const renderList = () => {
    if (isLoading && items.length === 0) return <LoadingState label="Carregando os avisos…" compact />;
    if (error && items.length === 0) {
      return (
        <ErrorState
          compact
          error={error}
          title="Não foi possível carregar os avisos"
          message="Verifique sua internet e tente de novo."
          onRetry={retry}
          retrying={isRefreshing}
        />
      );
    }
    return (
      <>
        {error ? (
          <Notice
            tone="warning"
            message="Não foi possível atualizar os avisos. Mostrando os que já estavam na tela."
            actionLabel="Tentar de novo"
            onAction={retry}
          />
        ) : null}
        {visible.length === 0 ? (
          <EmptyState
            compact
            icon="bell-slash"
            title={filter ? 'Nenhum aviso deste tipo' : 'Nenhum aviso por aqui ainda'}
            message={
              filter
                ? 'Escolha "Todos" para ver os outros avisos.'
                : 'Quando a paróquia, a catequese ou a sua escala mandarem um aviso, ele aparece aqui.'
            }
          />
        ) : (
          visible.map(renderNotice)
        )}
      </>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader title="Avisos" style={styles.header} />

      <View style={styles.filterRow}>
        {FILTERS.map((option) => (
          <Chip
            key={option.label}
            label={option.label}
            selected={filter === option.key}
            onPress={() => setFilter(option.key)}
          />
        ))}
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={() => load(true)} />}
        showsVerticalScrollIndicator={false}
      >
        {renderList()}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.background },
    header: { backgroundColor: colors.surface },
    // Quebra a linha com fonte grande em tela estreita (os chips não saem da tela)
    filterRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    scroll: { padding: 16, paddingTop: 4, paddingBottom: 40, gap: 10 },
    card: {
      backgroundColor: colors.card,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 14,
      gap: 4,
    },
    cardTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    cardIcon: {
      width: 26,
      height: 26,
      borderRadius: 13,
      backgroundColor: colors.primary + '15',
      alignItems: 'center',
      justifyContent: 'center',
    },
    cardTitle: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.text },
    newBadge: {
      fontSize: FONT_SIZE.badge,
      fontWeight: '800',
      color: colors.onPrimary,
      backgroundColor: colors.primary,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 8,
      overflow: 'hidden',
    },
    cardDate: { fontSize: 13, color: colors.textSecondary, fontWeight: '600' },
    cardBody: { fontSize: 15, color: colors.text, lineHeight: 21 },
    cardBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    cardKind: { fontSize: 13, color: colors.textSecondary, fontWeight: '600' },
  });
