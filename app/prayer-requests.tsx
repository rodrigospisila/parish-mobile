import React, { useCallback, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  Alert,
  Modal,
  Pressable,
  TextInput,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../src/context/ThemeContext';
import { useAuth } from '../src/context/AuthContext';
import { useCommunity } from '../src/context/CommunityContext';
import { usePlanLock } from '../src/context/EntitlementsContext';
import { PlanLockedScreen } from '../src/components/PlanLockedState';
import {
  Button,
  Checkbox,
  Chip,
  ChoiceSheet,
  EmptyState,
  ErrorState,
  IconButton,
  LoadingState,
  Notice,
  type ChoiceOption,
} from '../src/components/ui';
import {
  PrayerRequest,
  PrayerCategory,
  HiddenPrayers,
  PRAYER_CATEGORY_LABELS,
  PRAYER_STATUS_LABELS,
  PRAYER_PAGE_SIZE,
  getApprovedPrayerRequests,
  getMyPrayerRequests,
  deleteMyPrayerRequest,
  reportPrayerRequest,
  createPrayerRequest,
  prayForRequest,
  getHiddenPrayers,
  addHiddenPrayer,
  clearHiddenPrayers,
} from '../src/services/prayerRequestService';

const CATEGORIES = Object.keys(PRAYER_CATEGORY_LABELS) as PrayerCategory[];

const NO_HIDDEN: HiddenPrayers = { requestIds: [], authorKeys: [] };

// Motivos da denúncia (vão para a coordenação; a pessoa escolhe um)
const REPORT_REASONS = [
  'Ofensivo ou desrespeitoso',
  'Expõe outra pessoa ou dados pessoais',
  'Não é um pedido de oração',
  'Outro motivo',
];

// "Meus pedidos" mostra os mais recentes; o resto abre em "Ver todos"
const MINE_PREVIEW = 3;

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });

/** Mural de oração: pedidos aprovados da comunidade + envio de novo pedido. */
export default function PrayerRequestsScreen() {
  const router = useRouter();
  const colors = useColors();
  const { user } = useAuth();
  const userId = user?.id;
  const { activeCommunityId } = useCommunity();
  const styles = createStyles(colors);

  const [requests, setRequests] = useState<PrayerRequest[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  // Paginação do mural ("carregar mais" ao chegar no fim da lista)
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  // ids pelos quais já rezei NESTA visita — evita spam de toques no contador
  const [prayed, setPrayed] = useState<Record<string, boolean>>({});
  // "Meus pedidos" (null = servidor sem a rota: a seção some)
  const [myRequests, setMyRequests] = useState<PrayerRequest[] | null>(null);
  const [showAllMine, setShowAllMine] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  // Pedidos e autores que a pessoa não quer mais ver (guardados neste aparelho)
  const [hidden, setHidden] = useState<HiddenPrayers>(NO_HIDDEN);
  // Folhas de opções do cartão e de motivo da denúncia (montadas sempre; só `visible` muda)
  const [menuTarget, setMenuTarget] = useState<PrayerRequest | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportTarget, setReportTarget] = useState<PrayerRequest | null>(null);
  const [reportOpen, setReportOpen] = useState(false);

  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    title: '',
    description: '',
    category: 'OTHER' as PrayerCategory,
    isAnonymous: false,
  });
  const [submitting, setSubmitting] = useState(false);
  // Mural fora do plano da comunidade: estado calmo, não lista vazia nem Alert
  const reloadOnRecheck = React.useRef<() => void>(() => undefined);
  const { locked: planLocked, scope: planScope, track: trackPlan } = usePlanLock('prayer-requests', {
    communityId: activeCommunityId,
    onRecheck: () => reloadOnRecheck.current(),
  });

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setIsRefreshing(true);
      try {
        const [items, mine, hiddenNow] = await Promise.all([
          getApprovedPrayerRequests(activeCommunityId),
          // "Meus pedidos" é secundário: se falhar, o mural carrega e a lista anterior fica
          getMyPrayerRequests().catch(() => undefined),
          userId ? getHiddenPrayers(userId) : Promise.resolve(NO_HIDDEN),
        ]);
        setRequests(items);
        setHasMore(items.length >= PRAYER_PAGE_SIZE);
        setMoreError(false);
        if (mine !== undefined) setMyRequests(mine);
        setHidden(hiddenNow);
        setLoadError(null);
        trackPlan(null);
      } catch (error) {
        if (trackPlan(error)) setRequests([]);
        else setLoadError(error);
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [activeCommunityId, trackPlan, userId],
  );
  reloadOnRecheck.current = () => void load();

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const loadMore = async (manual = false) => {
    if (!hasMore || loadingMore || isLoading || requests.length === 0) return;
    if (moreError && !manual) return;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const page = await getApprovedPrayerRequests(activeCommunityId, requests[requests.length - 1].createdAt);
      // Servidor antigo ignora a página e devolve tudo de novo: só entram os que faltam
      const known = new Set(requests.map((item) => item.id));
      const fresh = page.filter((item) => !known.has(item.id));
      setRequests((current) => [...current, ...fresh]);
      setHasMore(fresh.length > 0 && page.length >= PRAYER_PAGE_SIZE);
    } catch (error) {
      if (!trackPlan(error)) setMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  };

  const ownIds = useMemo(() => new Set((myRequests ?? []).map((item) => item.id)), [myRequests]);

  const visibleRequests = useMemo(
    () =>
      requests.filter(
        (item) =>
          !hidden.requestIds.includes(item.id) && !(item.authorKey && hidden.authorKeys.includes(item.authorKey)),
      ),
    [requests, hidden],
  );
  const hasHidden = hidden.requestIds.length > 0 || hidden.authorKeys.length > 0;

  const hideLocally = async (item: { requestId?: string; authorKey?: string }) => {
    if (!userId) {
      setHidden((current) => ({
        requestIds: item.requestId ? [...current.requestIds, item.requestId] : current.requestIds,
        authorKeys: item.authorKey ? [...current.authorKeys, item.authorKey] : current.authorKeys,
      }));
      return;
    }
    setHidden(await addHiddenPrayer(userId, item));
  };

  const showHiddenAgain = async () => {
    setHidden(NO_HIDDEN);
    if (userId) await clearHiddenPrayers(userId);
  };

  const submitReport = async (request: PrayerRequest, reason: string) => {
    // Some do mural deste aparelho na hora, mesmo se o envio falhar
    await hideLocally({ requestId: request.id });
    try {
      await reportPrayerRequest(request.id, reason);
      Alert.alert('Denúncia enviada', 'Obrigado. O pedido saiu do mural e a coordenação vai analisar.');
    } catch (error: any) {
      if (trackPlan(error)) return;
      Alert.alert(
        'Não foi possível enviar a denúncia',
        `${error?.message ?? 'Tente novamente.'} O pedido foi ocultado neste aparelho. Se precisar, fale com a secretaria da paróquia.`,
      );
    }
  };

  const confirmHideAuthor = (request: PrayerRequest) => {
    if (!request.authorKey) return;
    const name = request.member?.fullName ?? 'esta pessoa';
    Alert.alert(
      'Não ver mais pedidos desta pessoa?',
      `Os pedidos de ${name} deixam de aparecer no seu mural neste aparelho.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Não ver mais', onPress: () => void hideLocally({ authorKey: request.authorKey ?? undefined }) },
      ],
      { cancelable: true },
    );
  };

  const openMenu = (request: PrayerRequest) => {
    setMenuTarget(request);
    setMenuOpen(true);
  };

  const menuOptions: ChoiceOption[] = menuTarget
    ? [
        {
          label: 'Denunciar pedido',
          icon: 'flag',
          destructive: true,
          accessibilityHint: 'O pedido sai do mural e a coordenação vai analisar',
          onPress: () => {
            setReportTarget(menuTarget);
            setReportOpen(true);
          },
        },
        ...(menuTarget.authorKey
          ? [{ label: 'Não ver mais pedidos desta pessoa', icon: 'user-slash', onPress: () => confirmHideAuthor(menuTarget) }]
          : []),
        { label: 'Ocultar este pedido', icon: 'eye-slash', onPress: () => void hideLocally({ requestId: menuTarget.id }) },
      ]
    : [];

  const reportOptions: ChoiceOption[] = reportTarget
    ? REPORT_REASONS.map((reason) => ({ label: reason, onPress: () => void submitReport(reportTarget, reason) }))
    : [];

  const removeMine = (request: PrayerRequest) => {
    Alert.alert(
      'Apagar este pedido?',
      'Ele sai do mural e da sua lista. Isso não pode ser desfeito.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Apagar',
          style: 'destructive',
          onPress: async () => {
            setRemovingId(request.id);
            try {
              await deleteMyPrayerRequest(request.id);
              setMyRequests((current) => (current ?? []).filter((item) => item.id !== request.id));
              setRequests((current) => current.filter((item) => item.id !== request.id));
            } catch (error: any) {
              Alert.alert('Não foi possível apagar', error?.message ?? 'Tente novamente.');
            } finally {
              setRemovingId(null);
            }
          },
        },
      ],
      { cancelable: true },
    );
  };

  const handlePray = async (request: PrayerRequest) => {
    if (prayed[request.id]) return;
    setPrayed((current) => ({ ...current, [request.id]: true }));
    setRequests((current) =>
      current.map((item) =>
        item.id === request.id ? { ...item, prayerCount: item.prayerCount + 1 } : item,
      ),
    );
    try {
      const count = await prayForRequest(request.id);
      if (count > 0) {
        setRequests((current) =>
          current.map((item) => (item.id === request.id ? { ...item, prayerCount: count } : item)),
        );
      }
    } catch (error: any) {
      // Reverte o otimismo — o toque não foi registrado (offline, pedido removido...)
      setPrayed((current) => {
        const next = { ...current };
        delete next[request.id];
        return next;
      });
      setRequests((current) =>
        current.map((item) =>
          item.id === request.id ? { ...item, prayerCount: Math.max(0, item.prayerCount - 1) } : item,
        ),
      );
      // Recurso desativado no meio da visita: a tela vira o estado calmo, sem Alert
      if (trackPlan(error)) return;
      Alert.alert('Oração', error?.message ?? 'Não foi possível registrar agora. Tente novamente.');
    }
  };

  const handleSubmit = async () => {
    if (form.title.trim().length < 3) {
      Alert.alert('Pedido de oração', 'Dê um título curto ao pedido.');
      return;
    }
    if (form.description.trim().length < 5) {
      Alert.alert('Pedido de oração', 'Descreva o pedido em poucas palavras.');
      return;
    }
    if (!activeCommunityId) {
      Alert.alert('Pedido de oração', 'Vincule-se a uma comunidade para enviar.');
      return;
    }
    setSubmitting(true);
    try {
      await createPrayerRequest({
        title: form.title.trim(),
        description: form.description.trim(),
        category: form.category,
        isAnonymous: form.isAnonymous,
        communityId: activeCommunityId,
      });
      setShowForm(false);
      setForm({ title: '', description: '', category: 'OTHER', isAnonymous: false });
      Alert.alert(
        'Pedido enviado',
        'A coordenação vai aprovar e seu pedido aparece no mural para a comunidade rezar junto. Acompanhe em "Meus pedidos".',
      );
      void load();
    } catch (error: any) {
      if (trackPlan(error)) {
        setShowForm(false);
        return;
      }
      Alert.alert('Não foi possível enviar', error?.message ?? 'Tente novamente.');
    } finally {
      setSubmitting(false);
    }
  };

  if (planLocked) return <PlanLockedScreen title="Mural de oração" scope={planScope} />;

  const mineToShow = myRequests ? (showAllMine ? myRequests : myRequests.slice(0, MINE_PREVIEW)) : [];

  const listHeader = (
    <View style={styles.headerBlock}>
      <Button label="Fazer um pedido de oração" icon="plus" onPress={() => setShowForm(true)} />
      <Text style={styles.moderationNote}>
        Os pedidos passam pela coordenação antes de aparecer aqui. Se algum não deveria estar no mural, toque nos três
        pontinhos do pedido para denunciar.
      </Text>

      {myRequests && myRequests.length > 0 ? (
        <View style={styles.mineBox}>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            Meus pedidos
          </Text>
          {mineToShow.map((request) => {
            const status = request.status ?? 'PENDING';
            const statusColor =
              status === 'APPROVED' ? colors.success : status === 'PENDING' ? colors.warning : colors.textSecondary;
            return (
              <View key={request.id} style={styles.mineRow}>
                <View style={styles.mineText}>
                  <Text style={styles.mineTitle} numberOfLines={2}>
                    {request.title}
                  </Text>
                  <Text style={[styles.mineStatus, { color: statusColor }]}>
                    {PRAYER_STATUS_LABELS[status]} · {shortDate(request.createdAt)}
                  </Text>
                </View>
                <Button
                  label="Apagar"
                  variant="secondary"
                  size="compact"
                  loading={removingId === request.id}
                  onPress={() => removeMine(request)}
                  accessibilityLabel={`Apagar o pedido ${request.title}`}
                />
              </View>
            );
          })}
          {myRequests.length > MINE_PREVIEW ? (
            <TouchableOpacity
              style={styles.linkBtn}
              onPress={() => setShowAllMine((value) => !value)}
              accessibilityRole="button"
            >
              <Text style={styles.linkText}>
                {showAllMine ? 'Mostrar menos' : `Ver todos os meus pedidos (${myRequests.length})`}
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}

      {loadError && requests.length > 0 ? (
        <Notice
          tone="warning"
          message="Não foi possível atualizar o mural agora."
          actionLabel="Tentar de novo"
          onAction={() => void load(true)}
        />
      ) : null}
    </View>
  );

  const listEmpty = isLoading ? (
    <LoadingState compact label="Carregando o mural…" />
  ) : loadError ? (
    <ErrorState
      compact
      error={loadError}
      title="Não foi possível carregar o mural"
      onRetry={() => void load(true)}
      retrying={isRefreshing}
    />
  ) : (
    <EmptyState
      compact
      icon="praying-hands"
      title={requests.length > 0 ? 'Você ocultou os pedidos do mural' : 'Nenhum pedido no mural ainda'}
      message={
        requests.length > 0
          ? 'Os pedidos que você escolheu não ver ficam escondidos neste aparelho.'
          : 'Seja quem começa a corrente de oração.'
      }
    />
  );

  const listFooter = (
    <View style={styles.footer}>
      {loadingMore ? <ActivityIndicator color={colors.primary} /> : null}
      {moreError ? (
        <Notice
          tone="warning"
          message="Não foi possível carregar mais pedidos."
          actionLabel="Tentar de novo"
          onAction={() => void loadMore(true)}
        />
      ) : null}
      {hasHidden ? (
        <TouchableOpacity style={styles.linkBtn} onPress={() => void showHiddenAgain()} accessibilityRole="button">
          <Text style={styles.linkText}>Mostrar de novo os pedidos que ocultei</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );

  const renderItem = ({ item: request }: { item: PrayerRequest }) => {
    const done = !!prayed[request.id];
    const author = request.isAnonymous ? 'Pedido anônimo' : request.member?.fullName ?? 'Comunidade';
    return (
      <View style={styles.card}>
        <View style={styles.cardTop}>
          <View style={styles.cardHeading}>
            <Text style={styles.cardTitle}>{request.title}</Text>
            <Text style={styles.cardCategory}>{PRAYER_CATEGORY_LABELS[request.category] ?? request.category}</Text>
          </View>
          {ownIds.has(request.id) ? null : (
            <IconButton
              icon="ellipsis-h"
              label={`Mais opções do pedido ${request.title}`}
              color={colors.textSecondary}
              onPress={() => openMenu(request)}
            />
          )}
        </View>
        <Text style={styles.cardMeta} numberOfLines={1}>
          {author} · {shortDate(request.createdAt)}
        </Text>
        <Text style={styles.cardBody}>{request.description}</Text>
        <TouchableOpacity
          style={[styles.prayBtn, done && styles.prayBtnDone]}
          onPress={() => void handlePray(request)}
          disabled={done}
          accessibilityRole="button"
          accessibilityLabel={
            done
              ? `Você rezou por este pedido. ${request.prayerCount} orações`
              : `Rezei por isso. ${request.prayerCount} orações`
          }
        >
          <FontAwesome5
            name={done ? 'check' : 'praying-hands'}
            size={13}
            color={done ? colors.textSecondary : colors.primary}
          />
          <Text style={[styles.prayBtnText, done && styles.prayBtnTextDone]}>
            {done ? 'Você rezou' : 'Rezei por isso'} · {request.prayerCount}
          </Text>
        </TouchableOpacity>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Voltar" style={styles.headerBtn} onPress={() => router.back()} hitSlop={10}>
          <FontAwesome5 name="arrow-left" size={17} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} accessibilityRole="header">
          Mural de oração
        </Text>
        <View style={styles.headerBtn} />
      </View>

      <FlatList
        data={visibleRequests}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={listFooter}
        ItemSeparatorComponent={() => <View style={styles.separator} />}
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={() => load(true)} />}
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.4}
        showsVerticalScrollIndicator={false}
      />

      <ChoiceSheet
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        title={menuTarget?.title ?? 'Pedido de oração'}
        options={menuOptions}
      />
      <ChoiceSheet
        visible={reportOpen}
        onClose={() => setReportOpen(false)}
        title="Denunciar pedido"
        message="Por que este pedido não deveria estar no mural? Ele sai do mural na hora e a coordenação vai analisar."
        options={reportOptions}
      />

      <Modal visible={showForm} transparent animationType="fade" onRequestClose={() => setShowForm(false)}>
        <Pressable style={styles.overlay} onPress={() => !submitting && setShowForm(false)}>
          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ width: '100%' }}>
            <Pressable style={styles.sheet} onPress={() => {}}>
              <Text style={styles.sheetTitle} accessibilityRole="header">
                Novo pedido de oração
              </Text>
              <TextInput
                style={styles.input}
                placeholder="Título (ex.: Pela saúde da minha mãe)"
                placeholderTextColor={colors.placeholder}
                maxLength={80}
                value={form.title}
                onChangeText={(title) => setForm({ ...form, title })}
                accessibilityLabel="Título do pedido"
              />
              <TextInput
                style={[styles.input, styles.inputMultiline]}
                placeholder="Conte em poucas palavras pelo que rezar"
                placeholderTextColor={colors.placeholder}
                maxLength={500}
                multiline
                value={form.description}
                onChangeText={(description) => setForm({ ...form, description })}
                accessibilityLabel="Descrição do pedido"
              />
              <View style={styles.categoryRow}>
                {CATEGORIES.map((category) => (
                  <Chip
                    key={category}
                    label={PRAYER_CATEGORY_LABELS[category]}
                    selected={form.category === category}
                    onPress={() => setForm({ ...form, category })}
                  />
                ))}
              </View>
              <Checkbox
                checked={form.isAnonymous}
                onChange={(isAnonymous) => setForm({ ...form, isAnonymous })}
                label="Manter meu nome anônimo no mural"
              />
              <View style={styles.sheetActions}>
                <TouchableOpacity
                  style={styles.cancelBtn}
                  disabled={submitting}
                  onPress={() => setShowForm(false)}
                  accessibilityRole="button"
                >
                  <Text style={styles.cancelBtnText}>Cancelar</Text>
                </TouchableOpacity>
                <Button
                  label="Enviar pedido"
                  busyLabel="Enviando…"
                  size="compact"
                  loading={submitting}
                  onPress={() => void handleSubmit()}
                />
              </View>
            </Pressable>
          </KeyboardAvoidingView>
        </Pressable>
      </Modal>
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
    scroll: { padding: 16, paddingBottom: 40 },
    headerBlock: { gap: 10, marginBottom: 10 },
    moderationNote: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
    sectionTitle: { fontSize: 14, fontWeight: '700', color: colors.textSecondary, textTransform: 'uppercase' },
    mineBox: {
      backgroundColor: colors.card,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 14,
      gap: 10,
    },
    mineRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    mineText: { flex: 1 },
    mineTitle: { fontSize: 14.5, fontWeight: '700', color: colors.text },
    mineStatus: { fontSize: 12.5, fontWeight: '700', marginTop: 2 },
    linkBtn: { minHeight: 44, justifyContent: 'center', alignItems: 'center' },
    linkText: { color: colors.primary, fontWeight: '700', fontSize: 14 },
    separator: { height: 10 },
    footer: { gap: 10, marginTop: 10 },
    card: {
      backgroundColor: colors.card,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 14,
      gap: 4,
    },
    cardTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 4 },
    cardHeading: { flex: 1, gap: 2 },
    cardTitle: { fontSize: 15.5, fontWeight: '700', color: colors.text },
    cardCategory: { fontSize: 12, fontWeight: '700', color: colors.primary },
    cardMeta: { fontSize: 12, color: colors.textSecondary },
    cardBody: { fontSize: 14, color: colors.text, lineHeight: 21, marginTop: 4 },
    prayBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      alignSelf: 'flex-start',
      minHeight: 44,
      borderWidth: 1,
      borderColor: colors.primary,
      borderRadius: 999,
      paddingHorizontal: 14,
      marginTop: 8,
    },
    prayBtnDone: { borderColor: colors.border, backgroundColor: colors.surface },
    prayBtnText: { color: colors.primary, fontWeight: '700', fontSize: 13 },
    prayBtnTextDone: { color: colors.textSecondary },
    overlay: {
      flex: 1,
      backgroundColor: colors.overlay,
      justifyContent: 'center',
      padding: 20,
    },
    sheet: {
      backgroundColor: colors.card,
      borderRadius: 16,
      padding: 18,
      gap: 10,
    },
    sheetTitle: { fontSize: 16.5, fontWeight: '800', color: colors.text },
    input: {
      borderWidth: 1,
      borderColor: colors.inputBorder,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 14.5,
      color: colors.text,
      backgroundColor: colors.surface,
    },
    inputMultiline: { minHeight: 90, textAlignVertical: 'top' },
    categoryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    sheetActions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 10, marginTop: 4 },
    cancelBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14 },
    cancelBtnText: { color: colors.textSecondary, fontWeight: '700' },
  });
