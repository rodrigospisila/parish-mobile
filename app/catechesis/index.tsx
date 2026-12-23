import React, { useCallback, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  Alert,
  Modal,
  Pressable,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Switch,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../../src/context/ThemeContext';
import { useEntitlements, usePlanLock } from '../../src/context/EntitlementsContext';
import { isPlanRequiredError } from '../../src/utils/planErrors';
import { PlanLockedScreen } from '../../src/components/PlanLockedState';
import {
  FamilyCatechesisItem,
  getMyCatechesisClasses,
  classPendingTotal,
  classPendingParts,
  getMyFamilyCatechesis,
  MyCatechesisClass,
  shareCatechesisCertificate,
  shareCatechesisDeclaration,
  CatechesisAssessment,
  RATING_LABELS,
  getEnrollmentAssessments,
  submitCatechesisDocument,
  submitCatechesisDeclaration,
  applyCatechesisDocCorrection,
  getClassDocRequirements,
  CatechesisDocRequirement,
  getEnrollmentAttendance,
  getMyNotifications,
  EnrollmentAttendanceItem,
  AppNotification,
  shareFeeReceipt,
  getCommunityCatechesisClasses,
  isConsentPending,
  isConsentAwaitingGuardian,
  canChangeImageConsent,
  canAnswerAiDocCheck,
  canCancelApplication,
  cancelCatechesisApplication,
  setCatechesisAiDocCheckConsent,
  pickUploadAsset,
  UploadSource,
} from '../../src/services/catechesisService';
import { CATECHESIS_CONSENT_TEXT } from '../../src/constants/catechesisConsent';
import { useAuth } from '../../src/context/AuthContext';
import { useCommunity } from '../../src/context/CommunityContext';
import { useTrackScreen } from '../../src/services/analytics';
import { Chip, ChoiceSheet, ErrorState, FONT_SIZE, Notice, formatBRL, switchColors } from '../../src/components/ui';
import { countLabel } from '../../src/types';
import { useModalAnimation } from '../../src/hooks/useReduceMotion';

const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const WEEKDAYS_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

/** Tipos de pendência que o painel da coordenação conta e filtra. */
type PendKind = 'aprovar' | 'documentos' | 'mensagens' | 'chamadas' | 'mensalidades';
type SortKey = 'pendencias' | 'nome' | 'etapa' | 'dia';

const PEND_META: Record<PendKind, { label: string; one: string; icon: string; get: (k: MyCatechesisClass) => number }> = {
  aprovar: { label: 'inscrições para aprovar', one: 'inscrição para aprovar', icon: 'user-check', get: (k) => k.pendingApprovals ?? 0 },
  documentos: { label: 'documentos para conferir', one: 'documento para conferir', icon: 'file-alt', get: (k) => k.documentsToReview ?? 0 },
  mensagens: { label: 'mensagens da família', one: 'mensagem da família', icon: 'comment-dots', get: (k) => k.unreadFamilyMessages ?? 0 },
  chamadas: { label: 'chamadas em aberto', one: 'chamada em aberto', icon: 'clipboard-check', get: (k) => k.sessionsWithoutAttendance ?? 0 },
  mensalidades: { label: 'mensalidades em aberto', one: 'mensalidade em aberto', icon: 'hand-holding-usd', get: (k) => k.feesPendingCount ?? 0 },
};
const PEND_ORDER: PendKind[] = ['aprovar', 'documentos', 'mensagens', 'chamadas', 'mensalidades'];

/** Soma das pendências mostradas à coordenação — inclui mensalidade, que o
 *  total do catequista (classPendingTotal) não conta. */
const coordPendingTotal = (klass: MyCatechesisClass): number =>
  PEND_ORDER.reduce((acc, kind) => acc + PEND_META[kind].get(klass), 0);

const stripAccents = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Mensagem em português do serviço (getErrorMessage); sem ela, o texto padrão do ErrorState */
const loadErrorMessage = (error: unknown): string | undefined =>
  error instanceof Error && error.message ? error.message : undefined;

/** Minhas turmas de catequese (catequista/auxiliar). */
export default function CatechesisClassesScreen() {
  useTrackScreen('screen_catechesis');
  // Rotas "minhas" (my-classes, my-family): o servidor decide pela comunidade
  // da turma (a família da capela com a turma na Matriz paga passa). O estado
  // calmo só aparece quando TODAS as chamadas da tela voltam PLAN_REQUIRED
  const { refresh: refreshPlan } = useEntitlements();
  const reloadOnRecheck = useRef<() => void>(() => undefined);
  const { locked: planLocked, track: trackPlan } = usePlanLock('catechesis', {
    onRecheck: () => reloadOnRecheck.current(),
  });
  const router = useRouter();
  const colors = useColors();
  const styles = createStyles(colors);
  // Modais respeitam "Reduzir movimento" do celular
  const fadeAnimation = useModalAnimation('fade');
  const { user } = useAuth();
  const isCoordinatorRole = ['PASTORAL_COORDINATOR', 'COMMUNITY_COORDINATOR', 'PARISH_ADMIN', 'DIOCESAN_ADMIN', 'SYSTEM_ADMIN'].includes(
    String(user?.role ?? ''),
  );

  const [classes, setClasses] = useState<MyCatechesisClass[]>([]);
  const [family, setFamily] = useState<FamilyCatechesisItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  /** Falha de rede/servidor na última carga (null = carregou) */
  const [loadError, setLoadError] = useState<unknown>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [assessView, setAssessView] = useState<{ name: string; items: CatechesisAssessment[] } | null>(null);
  const [uploadingDoc, setUploadingDoc] = useState<string | null>(null);
  /** Declaração ("não tenho": matrícula + documento) ou correção ("fix:" + id do documento) em envio */
  const [docAction, setDocAction] = useState<string | null>(null);
  const [savingAiFor, setSavingAiFor] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  // O que cada turma pede na inscrição (obrigatório / "não tenho" / outra denominação)
  const [docReqsByClass, setDocReqsByClass] = useState<Record<string, CatechesisDocRequirement[]>>({});
  // Modal para informar a denominação do batismo (Android não tem Alert.prompt)
  const [denomView, setDenomView] = useState<{ enrollmentId: string; kind: string } | null>(null);
  const [denomText, setDenomText] = useState('');
  const [savingDenom, setSavingDenom] = useState(false);
  const [noticeView, setNoticeView] = useState<AppNotification[] | null>(null);
  const [attendanceView, setAttendanceView] = useState<{ name: string; items: EnrollmentAttendanceItem[] } | null>(null);
  const [agendaView, setAgendaView] = useState<{ name: string; items: Array<{ date: string; topic?: string | null }> } | null>(null);
  // Filtros da visão da coordenação (a lista da comunidade pode passar de 30 turmas)
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState<string | null>(null);
  const [pendFilter, setPendFilter] = useState<PendKind | null>(null);
  const [sortBy, setSortBy] = useState<SortKey>('pendencias');
  const [filtersOpen, setFiltersOpen] = useState(false);

  const openNotices = async () => {
    try {
      const items = await getMyNotifications('CATECHESIS');
      if (!items.length) {
        Alert.alert('Avisos', 'Nenhum aviso da catequese recebido ainda.');
        return;
      }
      setNoticeView(items);
    } catch (error: any) {
      Alert.alert('Avisos', error?.message ?? 'Não foi possível carregar.');
    }
  };

  const openAttendanceDetail = async (enrollmentId: string, name: string) => {
    try {
      const items = await getEnrollmentAttendance(enrollmentId);
      if (!items.length) {
        Alert.alert('Frequência', 'Nenhuma chamada registrada ainda.');
        return;
      }
      setAttendanceView({ name, items });
    } catch (error: any) {
      Alert.alert('Frequência', error?.message ?? 'Não foi possível carregar.');
    }
  };

  /** Escolhe o arquivo (tamanho e formato conferidos antes) e envia. */
  const pickAndSubmitDocument = async (enrollmentId: string, kind: string, source: UploadSource) => {
    const asset = await pickUploadAsset(source, 'documento');
    if (!asset) return;
    setUploadingDoc(enrollmentId + kind);
    try {
      await submitCatechesisDocument(enrollmentId, kind, asset);
      Alert.alert(
        'Documento enviado',
        'A coordenação vai conferir e dar baixa na pendência — você recebe o aviso por aqui. Depois de aceito, o documento fica guardado no prontuário da matrícula.',
      );
      await load(true);
    } catch (error: any) {
      Alert.alert('Envio', error?.message ?? 'Não foi possível enviar. Tente novamente.');
    } finally {
      setUploadingDoc(null);
    }
  };

  /** Origem do arquivo numa folha de opções (no Android o Alert mostraria só 3 botões) */
  const [docMenu, setDocMenu] = useState<{ enrollmentId: string; kind: string } | null>(null);
  const handleSendDocument = (enrollmentId: string, kind: string) => setDocMenu({ enrollmentId, kind });

  /** A conferência automática LEU dados diferentes do cadastro: oferece
   * corrigir o cadastro conforme o documento (nome e/ou nascimento). */
  const handleApplyCorrection = (
    doc: { id: string; extractedName?: string | null; extractedBirthDate?: string | null },
    memberName: string,
  ) => {
    const parts: string[] = [];
    if (doc.extractedName && doc.extractedName !== memberName) {
      parts.push(`Nome: "${memberName}" → "${doc.extractedName}"`);
    }
    if (doc.extractedBirthDate) {
      const birth = new Date(doc.extractedBirthDate).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
      parts.push(`Nascimento: ${birth} (conforme o documento)`);
    }
    Alert.alert(
      'Corrigir o cadastro?',
      `O documento traz dados diferentes do cadastro:\n\n${parts.join('\n')}\n\nConfira se enviou o documento certo. Deseja atualizar o cadastro conforme o documento? A alteração fica registrada, a equipe da catequese é avisada e o documento é conferido de novo.`,
      [
        { text: 'Manter como está', style: 'cancel' },
        {
          text: 'Corrigir cadastro',
          onPress: async () => {
            setDocAction(`fix:${doc.id}`);
            try {
              await applyCatechesisDocCorrection(doc.id);
              Alert.alert('Cadastro corrigido', 'A equipe da catequese foi avisada. O documento será conferido novamente em instantes.');
              await load(true);
            } catch (error: any) {
              Alert.alert('Correção', error?.message ?? 'Não foi possível corrigir.');
            } finally {
              setDocAction(null);
            }
          },
        },
      ],
      { cancelable: true },
    );
  };

  /** Autorizar ou retirar a leitura dos documentos por IA (a paróquia ligou a conferência). */
  const handleToggleAiDocCheck = async (enrollmentId: string, consent: boolean) => {
    setSavingAiFor(enrollmentId);
    try {
      await setCatechesisAiDocCheckConsent(enrollmentId, consent);
      setFamily((prev) =>
        prev.map((entry) => (entry.enrollmentId === enrollmentId ? { ...entry, aiDocCheckConsent: consent } : entry)),
      );
    } catch (error: any) {
      Alert.alert('Conferência por IA', error?.message ?? 'Não foi possível salvar. Tente novamente.');
    } finally {
      setSavingAiFor(null);
    }
  };

  /** A família desiste da inscrição ainda não aprovada (a equipe da turma é avisada). */
  const handleCancelApplication = (item: FamilyCatechesisItem) => {
    const who = item.member.isSelf ? 'Sua inscrição' : `A inscrição de ${item.member.fullName}`;
    Alert.alert(
      'Cancelar a inscrição?',
      `${who} na turma ${item.class.name} será cancelada e a equipe da catequese será avisada. Para participar depois, é preciso fazer uma nova inscrição.`,
      [
        { text: 'Manter inscrição', style: 'cancel' },
        {
          text: 'Cancelar inscrição',
          style: 'destructive',
          onPress: async () => {
            setCancellingId(item.enrollmentId);
            try {
              await cancelCatechesisApplication(item.enrollmentId);
              Alert.alert('Inscrição cancelada', 'A equipe da catequese foi avisada.');
              await load(true);
            } catch (error: any) {
              Alert.alert('Não foi possível cancelar', error?.message ?? 'Tente novamente.');
            } finally {
              setCancellingId(null);
            }
          },
        },
      ],
      { cancelable: true },
    );
  };

  /** "Não tenho o documento" — a coordenação aceita ou recusa a declaração. */
  const handleDeclareNotHave = (enrollmentId: string, kind: string) => {
    Alert.alert(
      `Não tem ${kind}?`,
      'A coordenação vai receber a sua declaração e pode aceitá-la ou pedir o documento mesmo assim.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Declarar que não tem',
          onPress: async () => {
            setDocAction(enrollmentId + kind);
            try {
              await submitCatechesisDeclaration(enrollmentId, kind, 'NOT_HAVE');
              Alert.alert('Declaração enviada', 'A coordenação vai analisar — você recebe o aviso por aqui.');
              await load(true);
            } catch (error: any) {
              Alert.alert('Declaração', error?.message ?? 'Não foi possível enviar.');
            } finally {
              setDocAction(null);
            }
          },
        },
      ],
      { cancelable: true },
    );
  };

  const handleSubmitDenomination = async () => {
    if (!denomView) return;
    const denomination = denomText.trim();
    if (denomination.length < 2) {
      Alert.alert('Denominação', 'Informe em qual igreja o batismo foi realizado.');
      return;
    }
    setSavingDenom(true);
    try {
      await submitCatechesisDeclaration(denomView.enrollmentId, denomView.kind, 'OTHER_DENOMINATION', denomination);
      setDenomView(null);
      setDenomText('');
      Alert.alert(
        'Declaração enviada',
        'A coordenação vai analisar o batismo de outra denominação e aceitar ou recusar — você recebe o aviso por aqui.',
      );
      await load(true);
    } catch (error: any) {
      Alert.alert('Declaração', error?.message ?? 'Não foi possível enviar.');
    } finally {
      setSavingDenom(false);
    }
  };

  const openFamilyAssessments = async (enrollmentId: string, name: string) => {
    try {
      const items = await getEnrollmentAssessments(enrollmentId);
      if (!items.length) {
        Alert.alert('Pareceres', 'Nenhum parecer registrado ainda.');
        return;
      }
      setAssessView({ name, items });
    } catch (error: any) {
      Alert.alert('Pareceres', error?.message ?? 'Não foi possível carregar.');
    }
  };

  const handleShareDocument = async (
    enrollmentId: string,
    kind: 'certificate' | 'declaration',
    memberName: string,
  ) => {
    if (downloadingId) return; // um download por vez — evita misturar arquivos
    setDownloadingId(enrollmentId);
    try {
      if (kind === 'certificate') await shareCatechesisCertificate(enrollmentId, memberName);
      else await shareCatechesisDeclaration(enrollmentId, memberName);
    } catch (error: any) {
      Alert.alert('Documento', error?.message ?? 'Não foi possível gerar o documento.');
    } finally {
      setDownloadingId(null);
    }
  };

  const load = useCallback(async (refresh = false) => {
    if (refresh) setIsRefreshing(true);
    try {
      // 403 do plano numa das rotas vira lista vazia; só bloqueia se todas
      // as chamadas da tela forem recusadas. Outra falha (rede, servidor) volta
      // null: a parte que falhou mantém o que já estava na tela e o erro
      // aparece — sem internet não pode virar "nenhuma turma por aqui".
      let planError: unknown = null;
      let failure: unknown = null;
      let allowedCalls = 0;
      const planAware = <T,>(call: Promise<T>, fallback: T): Promise<T | null> =>
        call.then(
          (value) => {
            allowedCalls += 1;
            return value;
          },
          (error) => {
            if (isPlanRequiredError(error)) {
              planError = error;
              return fallback;
            }
            allowedCalls += 1; // outro erro: não é o plano que barra
            failure = failure ?? error;
            return null;
          },
        );
      const [mine, familyItems] = await Promise.all([
        planAware(getMyCatechesisClasses(), [] as MyCatechesisClass[]),
        planAware(getMyFamilyCatechesis(), [] as FamilyCatechesisItem[]),
      ]);
      // Coordenação vê SEMPRE as turmas da comunidade (o backend já autoriza
      // aprovar/conversar por papel + escopo). Antes só carregava quando o
      // coordenador não tinha turma própria, e quem acumulava as duas funções
      // enxergava apenas a sua — ficava sem a visão do conjunto.
      const coordination = isCoordinatorRole
        ? await planAware(getCommunityCatechesisClasses(), [] as MyCatechesisClass[])
        : [];
      trackPlan(allowedCalls === 0 ? planError : null);
      setLoadError(failure);
      // A ficha da coordenação é a mais completa (vagas, mensalidades, documentos),
      // então ela é a base; da turma própria vem só o papel, para o card dizer
      // "Catequista" em vez de "Coordenação" onde o usuário dá aula.
      if (mine && coordination) {
        const coordIds = new Set(coordination.map((k) => k.classId));
        setClasses(
          coordination.length
            ? [
                ...coordination.map((k) => {
                  const own = mine.find((m) => m.classId === k.classId);
                  return own ? { ...k, role: own.role } : k;
                }),
                ...mine.filter((m) => !coordIds.has(m.classId)),
              ]
            : mine,
        );
      }
      if (!familyItems) return;
      setFamily(familyItems);
      // O que cada turma pede na inscrição — falha vira lista vazia e o card
      // cai no comportamento antigo (pendências em texto)
      const activeClassIds = [
        ...new Set(
          familyItems
            .filter((item) => item.status === 'ACTIVE' || item.status === 'PENDING_APPROVAL')
            .map((item) => item.class.id),
        ),
      ];
      const reqEntries = await Promise.all(
        activeClassIds.map(async (classId) => {
          try {
            return [classId, await getClassDocRequirements(classId)] as const;
          } catch {
            return [classId, [] as CatechesisDocRequirement[]] as const;
          }
        }),
      );
      setDocReqsByClass(Object.fromEntries(reqEntries));
    } catch (error) {
      setLoadError(error);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [isCoordinatorRole, trackPlan]);
  reloadOnRecheck.current = () => void load();

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // A tela acompanha a COMUNIDADE ATIVA (seletor do Início): matrículas e
  // turmas de outras comunidades ficam ocultas, com aviso de quantas são
  const { activeCommunityId, activeCommunityName } = useCommunity();
  const familyShown = activeCommunityId
    ? family.filter((item) => item.class.community.id === activeCommunityId)
    : family;
  const classesShown = activeCommunityId
    ? classes.filter((klass) => klass.community.id === activeCommunityId)
    : classes;
  const hiddenFamily = family.length - familyShown.length;
  const hiddenClasses = classes.length - classesShown.length;

  // ---- Visão da coordenação -------------------------------------------------
  // O painel e os filtros só aparecem quando há turma de coordenação na
  // comunidade ativa: para o catequista com duas ou três turmas a tela antiga
  // já bastava, e encher de filtro só atrapalharia.
  // O painel cobre TODAS as turmas da comunidade, inclusive aquelas em que o
  // coordenador também é catequista — ele responde por elas do mesmo jeito.
  const isCoordView = isCoordinatorRole && classesShown.length > 0;
  const coordClasses = isCoordView ? classesShown : [];
  const sum = (get: (k: MyCatechesisClass) => number) => coordClasses.reduce((acc, k) => acc + (get(k) || 0), 0);
  const totals = {
    turmas: coordClasses.length,
    catequizandos: sum((k) => k.activeEnrollments),
    encontros: sum((k) => k.sessionsCount),
    vagas: coordClasses.some((k) => k.capacity != null)
      ? sum((k) => (k.capacity == null ? 0 : k.openSpots ?? 0))
      : null,
    semTurma: coordClasses.filter((k) => k.activeEnrollments === 0).length,
    semEncontro: coordClasses.filter((k) => k.sessionsCount === 0).length,
  };
  const pendTotals = PEND_ORDER.map((kind) => ({ kind, total: sum(PEND_META[kind].get) })).filter((x) => x.total > 0);
  const pendGrandTotal = pendTotals.reduce((acc, x) => acc + x.total, 0);
  const stages = [...new Set(coordClasses.map((k) => k.stage.name))].sort((a, b) => a.localeCompare(b, 'pt-BR'));

  const query = stripAccents(search.trim());
  const visibleClasses = (() => {
    if (!isCoordView) return classesShown;
    let list = classesShown;
    if (query) {
      list = list.filter((k) =>
        [k.name, k.stage.name, k.room ?? '', String(k.year)].some((field) => stripAccents(field).includes(query)),
      );
    }
    if (stageFilter) list = list.filter((k) => k.stage.name === stageFilter);
    if (pendFilter) list = list.filter((k) => PEND_META[pendFilter].get(k) > 0);
    const byName = (a: MyCatechesisClass, b: MyCatechesisClass) => a.name.localeCompare(b.name, 'pt-BR');
    return [...list].sort((a, b) => {
      if (sortBy === 'nome') return byName(a, b);
      if (sortBy === 'etapa') return a.stage.name.localeCompare(b.stage.name, 'pt-BR') || byName(a, b);
      if (sortBy === 'dia') return (a.weekday ?? 9) - (b.weekday ?? 9) || String(a.time ?? '').localeCompare(String(b.time ?? '')) || byName(a, b);
      return coordPendingTotal(b) - coordPendingTotal(a) || byName(a, b);
    });
  })();
  const filtrosAtivos = (query ? 1 : 0) + (stageFilter ? 1 : 0) + (pendFilter ? 1 : 0);
  const limparFiltros = () => { setSearch(''); setStageFilter(null); setPendFilter(null); };

  if (planLocked) {
    return <PlanLockedScreen title="Catequese" />;
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.headerBtn}
          onPress={() => router.back()}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Voltar"
        >
          <FontAwesome5 name="arrow-left" size={17} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Catequese</Text>
        <View style={styles.headerBtn} />
      </View>
      {!!activeCommunityName && (
        <View style={styles.communityRow}>
          <FontAwesome5 name="map-marker-alt" size={11} color={colors.textSecondary} />
          <Text style={styles.communityRowText} numberOfLines={1}>
            Exibindo: {activeCommunityName}
          </Text>
        </View>
      )}

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              void refreshPlan();
              void load(true);
            }}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        {isLoading ? (
          <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 40 }} />
        ) : loadError && classes.length === 0 && family.length === 0 ? (
          <ErrorState
            error={loadError}
            title="Não foi possível carregar a catequese"
            message={loadErrorMessage(loadError)}
            onRetry={() => void load(true)}
            retrying={isRefreshing}
            compact
          />
        ) : (
          <>
          {!!loadError && (
            <Notice
              tone="warning"
              message="Não foi possível atualizar agora — o que aparece abaixo pode estar desatualizado."
              actionLabel="Tentar de novo"
              onAction={() => void load(true)}
            />
          )}
          <TouchableOpacity
            style={styles.applyBtn}
            activeOpacity={0.85}
            onPress={() => router.push('/catechesis/apply' as never)}
            accessibilityRole="button"
          >
            <FontAwesome5 name="user-plus" size={14} color={colors.onPrimary} />
            <Text style={styles.applyBtnText}>Inscrever na catequese</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.noticesBtn}
            activeOpacity={0.8}
            onPress={() => void openNotices()}
            accessibilityRole="button"
          >
            <FontAwesome5 name="bell" size={13} color={colors.primary} />
            <Text style={styles.noticesBtnText}>Histórico de avisos</Text>
          </TouchableOpacity>

          {isCoordView && (
            <View style={styles.panel}>
              <View style={styles.panelHead}>
                <FontAwesome5 name="clipboard-list" size={13} color={colors.primary} />
                <Text style={styles.panelTitle}>Coordenação da catequese</Text>
              </View>
              <View style={styles.kpiRow}>
                <View style={styles.kpi}>
                  <Text style={styles.kpiValue}>{totals.turmas}</Text>
                  <Text style={styles.kpiLabel}>turma{totals.turmas === 1 ? '' : 's'}</Text>
                </View>
                <View style={styles.kpi}>
                  <Text style={styles.kpiValue}>{totals.catequizandos}</Text>
                  <Text style={styles.kpiLabel}>catequizandos</Text>
                </View>
                <View style={styles.kpi}>
                  <Text style={styles.kpiValue}>{totals.encontros}</Text>
                  <Text style={styles.kpiLabel}>encontros</Text>
                </View>
                {totals.vagas !== null && (
                  <View style={styles.kpi}>
                    <Text style={styles.kpiValue}>{totals.vagas}</Text>
                    <Text style={styles.kpiLabel}>vagas abertas</Text>
                  </View>
                )}
              </View>

              {pendGrandTotal > 0 ? (
                <>
                  <Text style={styles.panelSub}>
                    {pendGrandTotal} pendência{pendGrandTotal === 1 ? '' : 's'} — toque para filtrar
                  </Text>
                  <View style={styles.pendGrid}>
                    {pendTotals.map(({ kind, total }) => {
                      const on = pendFilter === kind;
                      return (
                        <TouchableOpacity
                          key={kind}
                          style={[styles.pendChip, on && styles.pendChipOn]}
                          activeOpacity={0.8}
                          onPress={() => setPendFilter(on ? null : kind)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: on }}
                        >
                          <FontAwesome5
                            name={PEND_META[kind].icon as never}
                            size={11}
                            color={on ? colors.onFill : colors.warning}
                          />
                          <Text style={[styles.pendChipText, on && styles.pendChipTextOn]}>
                            {countLabel(total, PEND_META[kind].one, PEND_META[kind].label)}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </>
              ) : (
                <Text style={styles.panelOk}>Nenhuma pendência nas turmas desta comunidade.</Text>
              )}

              {(totals.semTurma > 0 || totals.semEncontro > 0) && (
                <Text style={styles.panelNote}>
                  {totals.semTurma > 0 ? `${countLabel(totals.semTurma, 'turma', 'turmas')} ainda sem catequizando` : ''}
                  {totals.semTurma > 0 && totals.semEncontro > 0 ? ' · ' : ''}
                  {totals.semEncontro > 0 ? `${totals.semEncontro} sem encontro marcado` : ''}
                </Text>
              )}
            </View>
          )}

          {isCoordView && (
            <View style={styles.filterBox}>
              <View style={styles.searchRow}>
                <FontAwesome5 name="search" size={13} color={colors.textTertiary} />
                <TextInput
                  style={styles.searchInput}
                  value={search}
                  onChangeText={setSearch}
                  placeholder="Buscar turma, etapa ou sala"
                  placeholderTextColor={colors.placeholder}
                  returnKeyType="search"
                  autoCorrect={false}
                />
                {search.length > 0 && (
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel="Limpar busca" onPress={() => setSearch('')} hitSlop={10}>
                    <FontAwesome5 name="times-circle" size={15} color={colors.textTertiary} />
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[styles.filterToggle, filtersOpen && styles.filterToggleOn]}
                  onPress={() => setFiltersOpen((v) => !v)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Filtros e ordenação"
                  accessibilityState={{ expanded: filtersOpen }}
                >
                  <FontAwesome5 name="sliders-h" size={13} color={filtersOpen ? colors.onPrimary : colors.primary} />
                </TouchableOpacity>
              </View>

              {filtersOpen && (
                <>
                  {stages.length > 1 && (
                    <>
                      <Text style={styles.filterLabel}>Etapa</Text>
                      <View style={styles.chipRow}>
                        <Chip
                          label="Todas"
                          accessibilityLabel="Etapa: todas"
                          selected={!stageFilter}
                          onPress={() => setStageFilter(null)}
                        />
                        {stages.map((name) => {
                          const on = stageFilter === name;
                          return (
                            <Chip
                              key={name}
                              label={name}
                              accessibilityLabel={`Etapa: ${name}`}
                              selected={on}
                              onPress={() => setStageFilter(on ? null : name)}
                            />
                          );
                        })}
                      </View>
                    </>
                  )}
                  <Text style={styles.filterLabel}>Ordenar por</Text>
                  <View style={styles.chipRow}>
                    {(
                      [
                        ['pendencias', 'Pendências'],
                        ['nome', 'Nome'],
                        ['etapa', 'Etapa'],
                        ['dia', 'Dia e hora'],
                      ] as Array<[SortKey, string]>
                    ).map(([key, label]) => (
                      <Chip
                        key={key}
                        label={label}
                        accessibilityLabel={`Ordenar por ${label.toLowerCase()}`}
                        selected={sortBy === key}
                        onPress={() => setSortBy(key)}
                      />
                    ))}
                  </View>
                </>
              )}

              {filtrosAtivos > 0 && (
                <View style={styles.filterActive}>
                  <Text style={styles.filterActiveText}>
                    {visibleClasses.length} de {classesShown.length} turma{classesShown.length === 1 ? '' : 's'}
                    {pendFilter ? ` · ${PEND_META[pendFilter].label}` : ''}
                    {stageFilter ? ` · ${stageFilter}` : ''}
                  </Text>
                  <TouchableOpacity
                    onPress={limparFiltros}
                    hitSlop={12}
                    accessibilityRole="button"
                    accessibilityLabel="Limpar filtros"
                  >
                    <Text style={styles.filterClear}>Limpar</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          )}

          {!loadError && classesShown.length === 0 && familyShown.length === 0 && (
            <View style={styles.empty}>
              <FontAwesome5 name="book-open" size={28} color={colors.textTertiary} />
              <Text style={styles.emptyText}>
                {hiddenFamily + hiddenClasses > 0
                  ? `Nada nesta comunidade — mas há ${countLabel(hiddenFamily + hiddenClasses, 'item', 'itens')} em outra. Troque a comunidade no Início para ver.`
                  : 'Nenhuma turma por aqui ainda — inscreva você ou seus filhos pelo botão acima, ou procure a coordenação da catequese.'}
              </Text>
            </View>
          )}
          {familyShown.length > 0 && (
            <>
              <Text style={styles.sectionLabel}>Acompanhamento da família</Text>
              {familyShown.map((item) => (
                <View key={item.enrollmentId} style={styles.card}>
                  <View style={styles.cardTop}>
                    <Text style={styles.cardTitle} numberOfLines={1}>
                      {item.member.isSelf ? 'Você' : item.member.fullName}
                    </Text>
                    <Text
                      style={[
                        styles.roleChip,
                        item.status === 'COMPLETED' && { color: colors.success, borderColor: colors.success },
                        (item.status === 'PENDING_APPROVAL' || item.status === 'WAITLISTED') && {
                          color: colors.warning,
                          borderColor: colors.warning,
                        },
                        item.status === 'REJECTED' && { color: colors.error, borderColor: colors.error },
                      ]}
                    >
                      {item.status === 'COMPLETED'
                        ? 'Concluído'
                        : item.status === 'PENDING_APPROVAL'
                          ? 'Aguardando aprovação'
                          : item.status === 'WAITLISTED'
                            ? `Fila de espera${item.waitlistPosition ? ` · nº ${item.waitlistPosition}` : ''}`
                            : item.status === 'REJECTED'
                              ? 'Não aprovada'
                              : 'Ativo'}
                    </Text>
                  </View>
                  <Text style={styles.cardStage} numberOfLines={1}>
                    {item.class.name} · {item.class.year}
                  </Text>
                  <Text style={styles.cardMeta} numberOfLines={1}>
                    {item.class.community.name}
                  </Text>
                  {/* Dia e horário numa linha própria: com fonte grande não são cortados */}
                  {(item.class.weekday !== null && item.class.weekday !== undefined) || item.class.time ? (
                    <Text style={styles.cardMeta}>
                      {item.class.weekday !== null && item.class.weekday !== undefined
                        ? `${WEEKDAYS[item.class.weekday]}${item.class.time ? ` às ${item.class.time}` : ''}`
                        : `Às ${item.class.time}`}
                    </Text>
                  ) : null}
                  {isConsentAwaitingGuardian(item) && (
                    <View style={styles.consentInfo}>
                      <FontAwesome5 name="file-signature" size={13} color={colors.textSecondary} />
                      <Text style={styles.consentInfoText}>{CATECHESIS_CONSENT_TEXT.awaitingGuardian}</Text>
                    </View>
                  )}
                  {canChangeImageConsent(item) && (
                    <TouchableOpacity
                      style={styles.imageConsentRow}
                      onPress={() =>
                        router.push(`/catechesis/consent?enrollmentId=${item.enrollmentId}` as never)
                      }
                      accessibilityRole="button"
                      accessibilityLabel={`${CATECHESIS_CONSENT_TEXT.imageStatus(item.imageConsent)}. Mudar a resposta`}
                    >
                      <FontAwesome5 name="camera" size={12} color={colors.textSecondary} />
                      <Text style={styles.imageConsentText}>
                        {CATECHESIS_CONSENT_TEXT.imageStatus(item.imageConsent)}
                      </Text>
                      <Text style={styles.imageConsentLink}>Mudar</Text>
                    </TouchableOpacity>
                  )}
                  {canAnswerAiDocCheck(item) && (
                    <View style={styles.aiConsentRow}>
                      <FontAwesome5 name="robot" size={12} color={colors.textSecondary} />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.aiConsentTitle}>{CATECHESIS_CONSENT_TEXT.aiDocSwitchLabel}</Text>
                        <Text style={styles.imageConsentText}>
                          {CATECHESIS_CONSENT_TEXT.aiDocSwitchStatus(item.aiDocCheckConsent === true)}
                        </Text>
                      </View>
                      <Switch
                        value={item.aiDocCheckConsent === true}
                        onValueChange={(value) => void handleToggleAiDocCheck(item.enrollmentId, value)}
                        disabled={savingAiFor === item.enrollmentId}
                        {...switchColors(colors)}
                        accessibilityLabel={CATECHESIS_CONSENT_TEXT.aiDocSwitchLabel}
                      />
                    </View>
                  )}
                  {isConsentPending(item) && (
                    <TouchableOpacity
                      style={styles.consentBanner}
                      activeOpacity={0.85}
                      onPress={() =>
                        router.push(`/catechesis/consent?enrollmentId=${item.enrollmentId}` as never)
                      }
                      accessibilityRole="button"
                      accessibilityLabel={`${CATECHESIS_CONSENT_TEXT.pendingBanner}: ${
                        item.member.isSelf ? 'você' : item.member.fullName
                      }`}
                    >
                      <FontAwesome5 name="file-signature" size={13} color={colors.warning} />
                      <Text style={styles.consentBannerText}>{CATECHESIS_CONSENT_TEXT.pendingBanner}</Text>
                      <FontAwesome5 name="chevron-right" size={11} color={colors.warning} />
                    </TouchableOpacity>
                  )}
                  <View style={styles.cardStats}>
                    <TouchableOpacity
                      style={styles.cardStatBtn}
                      onPress={() =>
                        void openAttendanceDetail(
                          item.enrollmentId,
                          item.member.isSelf ? 'Você' : item.member.fullName,
                        )
                      }
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityHint="Mostra a presença em cada encontro"
                    >
                      <FontAwesome5 name="check-circle" size={12} color={colors.textSecondary} />
                      <Text style={styles.cardStat}>
                        Presença: {item.attendanceRate === null ? '—' : `${item.attendanceRate}%`}
                      </Text>
                    </TouchableOpacity>
                    {item.nextSession ? (
                      <TouchableOpacity
                        style={styles.cardStatBtn}
                        disabled={!(item.upcomingSessions ?? []).length}
                        onPress={() =>
                          setAgendaView({
                            name: item.class.name,
                            items: item.upcomingSessions ?? [],
                          })
                        }
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityHint="Mostra a agenda dos próximos encontros"
                      >
                        <FontAwesome5 name="calendar-alt" size={12} color={colors.textSecondary} />
                        <Text style={styles.cardStat}>
                          Próximo encontro: {new Date(item.nextSession.date).getUTCDate().toString().padStart(2, '0')}/
                          {(new Date(item.nextSession.date).getUTCMonth() + 1).toString().padStart(2, '0')}
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                  {item.status === 'WAITLISTED' && (
                    <Text style={styles.pendingLine}>
                      O pedido está na fila de espera. A coordenação pode abrir uma vaga; você recebe o
                      aviso por aqui. Os documentos da turma serão pedidos quando a vaga for confirmada.
                    </Text>
                  )}
                  {item.status === 'REJECTED' && (
                    <>
                      {item.rejectionReason ? (
                        <Text style={styles.pendingLine} numberOfLines={3}>
                          Motivo: {item.rejectionReason}
                        </Text>
                      ) : null}
                      <TouchableOpacity
                        style={styles.docBtn}
                        onPress={() =>
                          router.push(
                            (item.member.isSelf
                              ? '/catechesis/apply'
                              : `/catechesis/apply?memberId=${item.member.id}`) as never,
                          )
                        }
                        accessibilityRole="button"
                      >
                        <Text style={styles.docBtnText}>Inscrever novamente</Text>
                      </TouchableOpacity>
                    </>
                  )}
                  {(item.status === 'ACTIVE' || item.status === 'PENDING_APPROVAL') &&
                    ((docReqsByClass[item.class.id] ?? []).length > 0 || (item.pendingDocuments ?? '').trim() !== '') && (
                    <View style={styles.docSection}>
                      <Text style={styles.docSectionTitle}>Documentos da inscrição</Text>
                    {(() => {
                      const reqs = docReqsByClass[item.class.id] ?? [];
                      // Sem os requisitos da turma (offline/erro), cai no
                      // comportamento antigo: pendências em texto
                      if (reqs.length === 0) {
                        return (item.pendingDocuments ?? '')
                          .split(/[;,]/)
                          .map((kind) => kind.trim())
                          .filter(Boolean)
                          .map((kind) => {
                            const latest = (item.documents ?? []).find(
                              (doc) => doc.kind.toLowerCase() === kind.toLowerCase(),
                            );
                            const busy = uploadingDoc === item.enrollmentId + kind;
                            if (latest?.status === 'SUBMITTED') {
                              return (
                                <Text key={kind} style={styles.pendingLine} numberOfLines={2}>
                                  {kind}: em conferência pela coordenação
                                </Text>
                              );
                            }
                            return (
                              <View key={kind}>
                                {latest?.status === 'REJECTED' && (
                                  <Text style={styles.pendingLine} numberOfLines={2}>
                                    {kind} recusado{latest.reviewNotes ? `: ${latest.reviewNotes}` : ''} — envie novamente
                                  </Text>
                                )}
                                <TouchableOpacity
                                  style={styles.docBtn}
                                  disabled={busy}
                                  onPress={() => handleSendDocument(item.enrollmentId, kind)}
                                  accessibilityRole="button"
                                >
                                  <Text style={styles.docBtnText}>
                                    {busy ? 'Enviando…' : `Enviar ${kind}`}
                                  </Text>
                                </TouchableOpacity>
                              </View>
                            );
                          });
                      }
                      // Requisitos da turma: um bloco por documento pedido
                      return reqs.map((req) => {
                        const docs = (item.documents ?? []).filter(
                          (doc) => doc.kind.toLowerCase() === req.kind.toLowerCase(),
                        );
                        const submitted = docs.find((doc) => doc.status === 'SUBMITTED');
                        const verified = docs.find((doc) => doc.status === 'VERIFIED');
                        const rejected = docs.find((doc) => doc.status === 'REJECTED');
                        const sending = uploadingDoc === item.enrollmentId + req.kind;
                        const declaring = docAction === item.enrollmentId + req.kind;
                        const busy = sending || declaring;
                        if (submitted) {
                          if (submitted.declaration) {
                            return (
                              <Text key={req.kind} style={styles.pendingLine} numberOfLines={2}>
                                {req.kind}: declaração enviada — aguardando a coordenação
                              </Text>
                            );
                          }
                          // Resultado da conferência automática JÁ para o
                          // responsável — antes de a coordenação aprovar
                          const memberName = item.member.isSelf ? '' : item.member.fullName;
                          if (submitted.autoCheckStatus === 'MATCH') {
                            return (
                              <Text key={req.kind} style={styles.okLine} numberOfLines={2}>
                                {req.kind}: documento confere — aguardando a coordenação
                              </Text>
                            );
                          }
                          if (submitted.autoCheckStatus === 'MISMATCH') {
                            // Só com dado lido do documento; a conta do próprio menor não corrige
                            // o cadastro (o servidor recusa — cabe ao responsável ou à equipe)
                            const canFix =
                              !!(submitted.extractedName || submitted.extractedBirthDate) && item.canAnswerConsent !== false;
                            return (
                              <View key={req.kind}>
                                <Text style={styles.pendingLine} numberOfLines={4}>
                                  {req.kind}: {submitted.autoCheckNotes ?? 'dados diferentes do cadastro'}
                                </Text>
                                <View style={styles.docBtnRow}>
                                  {canFix && (
                                    <TouchableOpacity
                                      style={styles.docBtn}
                                      disabled={busy || docAction === `fix:${submitted.id}`}
                                      onPress={() => handleApplyCorrection(submitted, memberName || item.member.fullName)}
                                      accessibilityRole="button"
                                      accessibilityState={{ busy: docAction === `fix:${submitted.id}` }}
                                    >
                                      <Text style={styles.docBtnText}>
                                        {docAction === `fix:${submitted.id}` ? 'Corrigindo…' : 'Corrigir cadastro pelo documento'}
                                      </Text>
                                    </TouchableOpacity>
                                  )}
                                  <TouchableOpacity
                                    style={styles.docBtn}
                                    disabled={busy}
                                    onPress={() => handleSendDocument(item.enrollmentId, req.kind)}
                                    accessibilityRole="button"
                                    accessibilityLabel={`Reenviar outro arquivo de ${req.kind}`}
                                  >
                                    <Text style={styles.docBtnText}>{sending ? 'Enviando…' : 'Reenviar outro'}</Text>
                                  </TouchableOpacity>
                                </View>
                              </View>
                            );
                          }
                          if (submitted.autoCheckStatus === 'UNREADABLE') {
                            return (
                              <View key={req.kind}>
                                <Text style={styles.pendingLine} numberOfLines={3}>
                                  {req.kind}: não foi possível ler o documento — se a foto ficou ruim, reenvie
                                </Text>
                                <TouchableOpacity
                                  style={styles.docBtn}
                                  disabled={busy}
                                  onPress={() => handleSendDocument(item.enrollmentId, req.kind)}
                                  accessibilityRole="button"
                                  accessibilityLabel={`Reenviar ${req.kind}`}
                                >
                                  <Text style={styles.docBtnText}>{sending ? 'Enviando…' : 'Reenviar'}</Text>
                                </TouchableOpacity>
                              </View>
                            );
                          }
                          return (
                            <Text key={req.kind} style={styles.pendingLine} numberOfLines={2}>
                              {req.kind}:{' '}
                              {submitted.autoCheckStatus === 'SKIPPED'
                                ? 'em conferência pela coordenação'
                                : 'enviado — lendo o documento…'}
                            </Text>
                          );
                        }
                        if (verified) {
                          return (
                            <Text key={req.kind} style={styles.okLine} numberOfLines={2}>
                              {req.kind}:{' '}
                              {verified.declaration === 'NOT_HAVE'
                                ? 'dispensado (declarou que não tem)'
                                : verified.declaration === 'OTHER_DENOMINATION'
                                  ? `batismo aceito${verified.denomination ? ` (${verified.denomination})` : ''}`
                                  : 'conferido'}
                            </Text>
                          );
                        }
                        return (
                          <View key={req.kind}>
                            {rejected ? (
                              <Text style={styles.pendingLine} numberOfLines={2}>
                                {req.kind} recusado{rejected.reviewNotes ? `: ${rejected.reviewNotes}` : ''} — envie novamente
                              </Text>
                            ) : (
                              <Text style={styles.pendingLine} numberOfLines={1}>
                                {req.kind}
                                {req.required ? ' · obrigatório' : ''}
                              </Text>
                            )}
                            <View style={styles.docBtnRow}>
                              <TouchableOpacity
                                style={styles.docBtn}
                                disabled={busy}
                                onPress={() => handleSendDocument(item.enrollmentId, req.kind)}
                                accessibilityRole="button"
                                accessibilityLabel={`Enviar ${req.kind}`}
                              >
                                <Text style={styles.docBtnText}>{sending ? 'Enviando…' : 'Enviar'}</Text>
                              </TouchableOpacity>
                              {req.allowNotHave && (
                                <TouchableOpacity
                                  style={styles.docBtn}
                                  disabled={busy}
                                  onPress={() => handleDeclareNotHave(item.enrollmentId, req.kind)}
                                  accessibilityRole="button"
                                  accessibilityLabel={`Não tenho ${req.kind}`}
                                >
                                  <Text style={styles.docBtnText}>{declaring ? 'Enviando…' : 'Não tenho'}</Text>
                                </TouchableOpacity>
                              )}
                              {req.allowOtherDenomination && (
                                <TouchableOpacity
                                  style={styles.docBtn}
                                  disabled={busy}
                                  onPress={() => {
                                    setDenomText('');
                                    setDenomView({ enrollmentId: item.enrollmentId, kind: req.kind });
                                  }}
                                  accessibilityRole="button"
                                >
                                  <Text style={styles.docBtnText}>Outra denominação</Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          </View>
                        );
                      });
                    })()}
                    </View>
                  )}
                  {(item.fees ?? [])
                    .filter((fee) => fee.status === 'PENDING')
                    .map((fee) => (
                      <Text key={fee.id} style={styles.pendingLine} numberOfLines={2}>
                        {fee.description}: {formatBRL(fee.amount)} — pendente
                        (procure a coordenação)
                      </Text>
                    ))}
                  {(item.status === 'ACTIVE' || item.status === 'PENDING_APPROVAL' || item.status === 'COMPLETED') && (
                    <View style={styles.actionRow}>
                      {(item.status === 'ACTIVE' || item.status === 'PENDING_APPROVAL') && (
                        <TouchableOpacity
                          style={styles.actionChip}
                          onPress={() => router.push(`/catechesis/chat/${item.enrollmentId}` as never)}
                          accessibilityRole="button"
                          accessibilityLabel={`Conversa com a equipe${item.unreadMessages ? `, ${countLabel(item.unreadMessages, 'mensagem não lida', 'mensagens não lidas')}` : ''}`}
                        >
                          <FontAwesome5 name="comments" size={12} color={colors.primary} />
                          <Text style={styles.actionChipText}>
                            Conversa{item.unreadMessages ? ` (${item.unreadMessages})` : ''}
                          </Text>
                        </TouchableOpacity>
                      )}
                      {(item.status === 'ACTIVE' || item.status === 'COMPLETED') && (
                        <TouchableOpacity
                          style={styles.actionChip}
                          onPress={() => void openFamilyAssessments(item.enrollmentId, item.member.isSelf ? 'Você' : item.member.fullName)}
                          accessibilityRole="button"
                        >
                          <FontAwesome5 name="clipboard" size={12} color={colors.primary} />
                          <Text style={styles.actionChipText}>Pareceres ({item.assessmentsCount ?? 0})</Text>
                        </TouchableOpacity>
                      )}
                      {item.status === 'COMPLETED' && (
                        <TouchableOpacity
                          style={styles.actionChip}
                          disabled={downloadingId === item.enrollmentId}
                          onPress={() => void handleShareDocument(item.enrollmentId, 'certificate', item.member.fullName)}
                          accessibilityRole="button"
                        >
                          <FontAwesome5 name="graduation-cap" size={12} color={colors.primary} />
                          <Text style={styles.actionChipText}>
                            {downloadingId === item.enrollmentId ? 'Gerando…' : 'Certificado'}
                          </Text>
                        </TouchableOpacity>
                      )}
                      {item.status === 'ACTIVE' && (
                        <TouchableOpacity
                          style={styles.actionChip}
                          disabled={downloadingId === item.enrollmentId}
                          onPress={() => void handleShareDocument(item.enrollmentId, 'declaration', item.member.fullName)}
                          accessibilityRole="button"
                        >
                          <FontAwesome5 name="file-alt" size={12} color={colors.primary} />
                          <Text style={styles.actionChipText}>
                            {downloadingId === item.enrollmentId ? 'Gerando…' : 'Declaração'}
                          </Text>
                        </TouchableOpacity>
                      )}
                      {(item.fees ?? [])
                        .filter((fee) => fee.status === 'PAID' && fee.paymentId)
                        .map((fee) => (
                          <TouchableOpacity
                            key={fee.id}
                            style={styles.actionChip}
                            disabled={downloadingId === fee.paymentId}
                            onPress={async () => {
                              setDownloadingId(fee.paymentId!);
                              try {
                                await shareFeeReceipt(fee.paymentId!, fee.description);
                              } catch (error: any) {
                                Alert.alert('Recibo', error?.message ?? 'Não foi possível gerar.');
                              } finally {
                                setDownloadingId(null);
                              }
                            }}
                            accessibilityRole="button"
                            accessibilityLabel={`Recibo: ${fee.description}`}
                          >
                            <FontAwesome5 name="receipt" size={12} color={colors.primary} />
                            <Text style={styles.actionChipText}>
                              {downloadingId === fee.paymentId ? 'Gerando…' : fee.description}
                            </Text>
                          </TouchableOpacity>
                        ))}
                    </View>
                  )}
                  {canCancelApplication(item) && (
                    <TouchableOpacity
                      style={styles.cancelApplyBtn}
                      disabled={cancellingId === item.enrollmentId}
                      onPress={() => handleCancelApplication(item)}
                      accessibilityRole="button"
                      accessibilityLabel={
                        item.member.isSelf ? 'Cancelar a minha inscrição' : `Cancelar a inscrição de ${item.member.fullName}`
                      }
                    >
                      <Text style={styles.cancelApplyText}>
                        {cancellingId === item.enrollmentId ? 'Cancelando…' : 'Cancelar inscrição'}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </>
          )}

          {classesShown.length > 0 && (
            <Text style={styles.sectionLabel}>
              {isCoordView
                ? 'Turmas da comunidade'
                : family.length > 0
                  ? 'Minhas turmas (catequista)'
                  : 'Suas turmas como catequista ou auxiliar'}
            </Text>
          )}
          {isCoordView && visibleClasses.length === 0 && (
            <View style={styles.empty}>
              <FontAwesome5 name="filter" size={24} color={colors.textTertiary} />
              <Text style={styles.emptyText}>Nenhuma turma com esse filtro.</Text>
              <TouchableOpacity style={styles.docBtn} onPress={limparFiltros} accessibilityRole="button">
                <Text style={styles.docBtnText}>Limpar filtros</Text>
              </TouchableOpacity>
            </View>
          )}
          {visibleClasses.length > 0 &&
            visibleClasses.map((klass) => {
              const isCoord = isCoordView;
              const pendTotal = isCoord ? coordPendingTotal(klass) : classPendingTotal(klass);
              return (
                <TouchableOpacity
                  key={klass.classId}
                  style={[styles.card, pendTotal > 0 && styles.cardPend]}
                  activeOpacity={0.85}
                  onPress={() => router.push(`/catechesis/${klass.classId}` as never)}
                  accessibilityRole="button"
                >
                  <View style={styles.cardTop}>
                    <Text style={styles.cardTitle} numberOfLines={1}>
                      {klass.name}
                    </Text>
                    {pendTotal > 0 && (
                      <View style={styles.pendBadge} accessibilityLabel={`${pendTotal} pendências`}>
                        <Text style={styles.pendBadgeText}>{pendTotal}</Text>
                      </View>
                    )}
                    <Text style={styles.roleChip}>{klass.role}</Text>
                  </View>
                  <Text style={styles.cardStage} numberOfLines={1}>
                    {klass.stage.name} · {klass.year}
                  </Text>
                  <Text style={styles.cardMeta} numberOfLines={1}>
                    {klass.community.name}
                    {klass.weekday !== null && klass.weekday !== undefined ? ` · ${WEEKDAYS[klass.weekday]}` : ''}
                    {klass.time ? ` às ${klass.time}` : ''}
                    {klass.room ? ` · ${klass.room}` : ''}
                  </Text>
                  <View style={styles.cardStats}>
                    <Text style={styles.cardStat}>
                      {klass.activeEnrollments} catequizando{klass.activeEnrollments === 1 ? '' : 's'}
                    </Text>
                    <Text style={styles.cardStat}>
                      {klass.sessionsCount} encontro{klass.sessionsCount === 1 ? '' : 's'}
                    </Text>
                    {isCoord && klass.capacity != null && (
                      <Text style={[styles.cardStat, klass.isFull && styles.cardStatFull]}>
                        {klass.isFull
                          ? 'Turma cheia'
                          : `${klass.openSpots} vaga${klass.openSpots === 1 ? '' : 's'} de ${klass.capacity}`}
                      </Text>
                    )}
                    {isCoord && (klass.completedCount ?? 0) > 0 && (
                      <Text style={styles.cardStat}>{countLabel(klass.completedCount ?? 0, 'concluído', 'concluídos')}</Text>
                    )}
                  </View>
                  {/* Coordenação: cada pendência vira etiqueta própria, para saber o que fazer
                      antes de abrir a turma. Catequista continua com a linha corrida. */}
                  {pendTotal > 0 && isCoord ? (
                    <View style={styles.tagRow}>
                      {PEND_ORDER.filter((kind) => PEND_META[kind].get(klass) > 0).map((kind) => (
                        <View key={kind} style={styles.tag}>
                          <FontAwesome5 name={PEND_META[kind].icon as never} size={9.5} color={colors.warning} />
                          <Text style={styles.tagText}>
                            {countLabel(PEND_META[kind].get(klass), PEND_META[kind].one, PEND_META[kind].label)}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : (
                    pendTotal > 0 && <Text style={styles.pendLine}>{classPendingParts(klass).join(' · ')}</Text>
                  )}
                </TouchableOpacity>
              );
            })}
          {hiddenFamily + hiddenClasses > 0 && (classesShown.length > 0 || familyShown.length > 0) && (
            <Text style={styles.otherCommunityNote}>
              {hiddenFamily > 0 ? `${countLabel(hiddenFamily, 'matrícula', 'matrículas')} da família` : ''}
              {hiddenFamily > 0 && hiddenClasses > 0 ? ' e ' : ''}
              {hiddenClasses > 0 ? hiddenClasses === 1 ? '1 turma sua' : `${hiddenClasses} turmas suas` : ''}
              {' '}em outra comunidade — troque a comunidade no Início para ver.
            </Text>
          )}
          </>
        )}
      </ScrollView>

      {/* Envio de documento: origem do arquivo */}
      <ChoiceSheet
        visible={docMenu !== null}
        onClose={() => setDocMenu(null)}
        title={docMenu ? `Enviar ${docMenu.kind}` : 'Enviar documento'}
        message={(() => {
          // Aviso da IA só onde ela pode rodar: servidor antigo (não informa) ou paróquia ligada + autorização
          const target = docMenu ? family.find((entry) => entry.enrollmentId === docMenu.enrollmentId) : undefined;
          const aiLine =
            target?.aiDocCheckAvailable === undefined
              ? ` ${CATECHESIS_CONSENT_TEXT.aiDocNote}`
              : target.aiDocCheckAvailable && target.aiDocCheckConsent
                ? ` ${CATECHESIS_CONSENT_TEXT.aiDocSwitchStatus(true)}`
                : '';
          return `Fotografe, escolha da galeria ou anexe um PDF (até 8 MB).${aiLine} Depois de aceito, o documento fica guardado no prontuário da matrícula.`;
        })()}
        options={(() => {
          const target = docMenu;
          const pick = (source: UploadSource) => () => {
            if (target) void pickAndSubmitDocument(target.enrollmentId, target.kind, source);
          };
          return [
            { label: 'Tirar foto', icon: 'camera', onPress: pick('camera') },
            { label: 'Escolher da galeria', icon: 'images', onPress: pick('gallery') },
            { label: 'Arquivo PDF', icon: 'file-pdf', onPress: pick('file') },
          ];
        })()}
      />

      {/* Histórico de avisos */}
      <Modal
        visible={!!noticeView}
        transparent
        animationType={fadeAnimation}
        onRequestClose={() => setNoticeView(null)}
      >
        <Pressable style={styles.assessOverlay} onPress={() => setNoticeView(null)}>
          <Pressable style={styles.assessSheet} onPress={() => {}}>
            <Text style={styles.assessTitle} accessibilityRole="header">Avisos da catequese</Text>
            <ScrollView style={{ maxHeight: 420 }} showsVerticalScrollIndicator={false}>
              {(noticeView ?? []).map((notice) => (
                <View key={notice.id} style={styles.assessCard}>
                  <Text style={styles.assessPeriod}>
                    {notice.title}
                    {'  '}
                    <Text style={styles.noticeDate}>
                      {new Date(notice.createdAt).toLocaleDateString('pt-BR', {
                        day: '2-digit',
                        month: '2-digit',
                      })}
                    </Text>
                  </Text>
                  <Text style={styles.assessNotes}>{notice.body}</Text>
                </View>
              ))}
            </ScrollView>
            <TouchableOpacity style={styles.assessClose} onPress={() => setNoticeView(null)}>
              <Text style={styles.assessCloseText}>Fechar</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Agenda dos próximos encontros da turma */}
      <Modal
        visible={!!agendaView}
        transparent
        animationType={fadeAnimation}
        onRequestClose={() => setAgendaView(null)}
      >
        <Pressable style={styles.assessOverlay} onPress={() => setAgendaView(null)}>
          <Pressable style={styles.assessSheet} onPress={() => {}}>
            <Text style={styles.assessTitle} accessibilityRole="header">Agenda · {agendaView?.name ?? ''}</Text>
            <ScrollView style={{ maxHeight: 420 }} showsVerticalScrollIndicator={false}>
              {(agendaView?.items ?? []).map((session, index) => (
                <View key={index} style={styles.attendanceRow}>
                  <Text style={styles.attendanceDate}>
                    {new Date(session.date).toLocaleDateString('pt-BR', {
                      timeZone: 'UTC',
                      weekday: 'short',
                      day: '2-digit',
                      month: '2-digit',
                    })}
                  </Text>
                  <Text style={styles.agendaTopic} numberOfLines={1}>
                    {session.topic || 'Tema a definir'}
                  </Text>
                </View>
              ))}
            </ScrollView>
            <TouchableOpacity style={styles.assessClose} onPress={() => setAgendaView(null)}>
              <Text style={styles.assessCloseText}>Fechar</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Frequência detalhada */}
      <Modal
        visible={!!attendanceView}
        transparent
        animationType={fadeAnimation}
        onRequestClose={() => setAttendanceView(null)}
      >
        <Pressable style={styles.assessOverlay} onPress={() => setAttendanceView(null)}>
          <Pressable style={styles.assessSheet} onPress={() => {}}>
            <Text style={styles.assessTitle} accessibilityRole="header">Frequência · {attendanceView?.name ?? ''}</Text>
            <ScrollView style={{ maxHeight: 420 }} showsVerticalScrollIndicator={false}>
              {(attendanceView?.items ?? []).map((item, index) => (
                <View key={index} style={styles.attendanceRow}>
                  <Text style={styles.attendanceDate}>
                    {new Date(item.date).toLocaleDateString('pt-BR', {
                      timeZone: 'UTC',
                      day: '2-digit',
                      month: '2-digit',
                      year: 'numeric',
                    })}
                    {item.topic ? ` · ${item.topic}` : ''}
                  </Text>
                  <Text
                    style={[
                      styles.attendanceMark,
                      { color: item.present ? (item.late ? colors.warning : colors.success) : colors.error },
                    ]}
                  >
                    {item.present ? (item.late ? 'Atrasado' : 'Presente') : 'Ausente'}
                  </Text>
                </View>
              ))}
            </ScrollView>
            <TouchableOpacity style={styles.assessClose} onPress={() => setAttendanceView(null)}>
              <Text style={styles.assessCloseText}>Fechar</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Batismo em outra denominação: informar qual (Android não tem Alert.prompt) */}
      <Modal
        visible={!!denomView}
        transparent
        animationType={fadeAnimation}
        onRequestClose={() => setDenomView(null)}
      >
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.assessOverlay} onPress={() => setDenomView(null)}>
          <Pressable style={styles.assessSheet} onPress={() => {}}>
            <Text style={styles.assessTitle} accessibilityRole="header">Batismo em outra denominação</Text>
            <Text style={styles.assessNotes}>
              Informe em qual igreja cristã o batismo foi realizado. A coordenação da catequese vai
              analisar e aceitar ou recusar — você recebe o aviso por aqui.
            </Text>
            <TextInput
              style={styles.denomInput}
              placeholder="Ex.: Assembleia de Deus"
              placeholderTextColor={colors.textTertiary}
              value={denomText}
              onChangeText={setDenomText}
              maxLength={80}
              autoFocus
            />
            <TouchableOpacity
              style={[styles.assessClose, savingDenom && { opacity: 0.6 }]}
              disabled={savingDenom}
              onPress={() => void handleSubmitDenomination()}
            >
              <Text style={styles.assessCloseText}>{savingDenom ? 'Enviando…' : 'Enviar declaração'}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.denomCancel} disabled={savingDenom} onPress={() => setDenomView(null)}>
              <Text style={styles.denomCancelText}>Cancelar</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      {/* Pareceres (leitura da família) — Modal trata o voltar do Android */}
      <Modal
        visible={!!assessView}
        transparent
        animationType={fadeAnimation}
        onRequestClose={() => setAssessView(null)}
      >
        <Pressable style={styles.assessOverlay} onPress={() => setAssessView(null)}>
          <Pressable style={styles.assessSheet} onPress={() => {}}>
            <Text style={styles.assessTitle} accessibilityRole="header">Pareceres · {assessView?.name ?? ''}</Text>
            <ScrollView style={{ maxHeight: 380 }} showsVerticalScrollIndicator={false}>
              {(assessView?.items ?? []).map((assessment) => (
                <View key={assessment.id} style={styles.assessCard}>
                  <Text style={styles.assessPeriod}>
                    {assessment.period}
                    {assessment.rating ? ` · ${RATING_LABELS[assessment.rating]}` : ''}
                  </Text>
                  <Text style={styles.assessNotes}>{assessment.notes}</Text>
                </View>
              ))}
            </ScrollView>
            <TouchableOpacity style={styles.assessClose} onPress={() => setAssessView(null)}>
              <Text style={styles.assessCloseText}>Fechar</Text>
            </TouchableOpacity>
          </Pressable>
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
    communityRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 6,
      paddingHorizontal: 14,
      backgroundColor: colors.card,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    communityRowText: { fontSize: FONT_SIZE.caption, fontWeight: '600', color: colors.textSecondary },
    otherCommunityNote: {
      fontSize: FONT_SIZE.caption,
      color: colors.textTertiary,
      textAlign: 'center',
      marginTop: 6,
      paddingHorizontal: 10,
    },
    scroll: { padding: 16, paddingBottom: 40, gap: 10 },
    subtitle: { fontSize: 13, color: colors.textSecondary, marginBottom: 4 },
    sectionLabel: {
      fontSize: 13,
      fontWeight: '800',
      color: colors.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginTop: 6,
      marginBottom: 2,
    },
    pendingLine: { fontSize: FONT_SIZE.small, color: colors.warning, marginTop: 6 },
    consentBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      borderWidth: 1.25,
      borderColor: colors.warning,
      backgroundColor: `${colors.warning}14`,
      borderRadius: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
      marginTop: 8,
    },
    consentBannerText: { flex: 1, fontSize: 13, fontWeight: '700', color: colors.warning },
    consentInfo: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
    consentInfoText: { flex: 1, fontSize: FONT_SIZE.caption, color: colors.textSecondary },
    imageConsentRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
    imageConsentText: { flex: 1, fontSize: FONT_SIZE.caption, color: colors.textSecondary },
    imageConsentLink: { fontSize: 13, fontWeight: '700', color: colors.primary },
    aiConsentRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, marginTop: 4 },
    aiConsentTitle: { fontSize: FONT_SIZE.caption, fontWeight: '700', color: colors.text },
    cancelApplyBtn: { alignSelf: 'flex-start', justifyContent: 'center', minHeight: 44, marginTop: 6 },
    cancelApplyText: { fontSize: 13, fontWeight: '700', color: colors.error },
    okLine: { fontSize: FONT_SIZE.caption, color: colors.success, marginTop: 6, fontWeight: '600' },
    docBtnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    denomInput: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 14.5,
      color: colors.text,
      backgroundColor: colors.surface,
      marginTop: 12,
    },
    denomCancel: { alignItems: 'center', paddingVertical: 10, marginTop: 2 },
    denomCancelText: { color: colors.textSecondary, fontSize: 14, fontWeight: '600' },
    applyBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 13,
    },
    applyBtnText: { color: colors.onPrimary, fontSize: 14.5, fontWeight: '800' },
    docBtn: {
      alignSelf: 'flex-start',
      justifyContent: 'center',
      borderWidth: 1.25,
      borderColor: colors.primary,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 5,
      minHeight: 36,
      marginTop: 6,
    },
    docBtnText: { color: colors.primary, fontSize: FONT_SIZE.caption, fontWeight: '700' },
    // Bloco delimitado dos documentos da inscrição (o miolo do card)
    docSection: {
      marginTop: 10,
      padding: 10,
      paddingTop: 8,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    docSectionTitle: {
      fontSize: FONT_SIZE.caption,
      fontWeight: '800',
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      color: colors.textTertiary,
      marginBottom: 2,
    },
    // Rodapé do card: ações gerais como chips numa linha (com quebra)
    actionRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      marginTop: 12,
    },
    actionChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 36,
      borderRadius: 999,
      paddingHorizontal: 12,
      paddingVertical: 7,
      backgroundColor: colors.primary + '12',
    },
    actionChipText: { color: colors.primary, fontSize: FONT_SIZE.caption, fontWeight: '700' },
    assessOverlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(0,0,0,0.45)',
      justifyContent: 'center',
      padding: 24,
    },
    assessSheet: { backgroundColor: colors.card, borderRadius: 16, padding: 18 },
    assessTitle: { fontSize: 16.5, fontWeight: '800', color: colors.text, marginBottom: 10 },
    assessCard: {
      backgroundColor: colors.surface,
      borderRadius: 12,
      borderLeftWidth: 3,
      borderLeftColor: colors.primary,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 12,
      marginBottom: 8,
    },
    assessPeriod: { fontSize: 13.5, fontWeight: '800', color: colors.text },
    assessNotes: { fontSize: 13.5, color: colors.textSecondary, marginTop: 4, lineHeight: 19 },
    assessClose: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 12,
      alignItems: 'center',
      marginTop: 10,
    },
    assessCloseText: { color: colors.onPrimary, fontSize: 14.5, fontWeight: '800' },
    noticesBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      borderWidth: 1.5,
      borderColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 11,
      marginTop: 8,
    },
    noticesBtnText: { color: colors.primary, fontSize: 14, fontWeight: '700' },
    noticeDate: { fontSize: FONT_SIZE.caption, color: colors.textTertiary, fontWeight: '600' },
    attendanceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      paddingVertical: 9,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    agendaTopic: { flex: 1, fontSize: 13, color: colors.textSecondary, textAlign: 'right' },
    attendanceDate: { flex: 1, fontSize: 13.5, color: colors.text },
    attendanceMark: { fontSize: 13, fontWeight: '800' },
    empty: { alignItems: 'center', gap: 12, marginTop: 48, paddingHorizontal: 24 },
    emptyText: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', lineHeight: 20 },
    // --- Visão da coordenação: painel de pendências, busca e filtros ---
    panel: {
      backgroundColor: colors.card,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 14,
      gap: 8,
    },
    panelHead: { flexDirection: 'row', alignItems: 'center', gap: 7 },
    panelTitle: {
      fontSize: FONT_SIZE.badge,
      fontWeight: '800',
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      color: colors.primary,
    },
    kpiRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 18, marginTop: 2 },
    kpi: { minWidth: 62 },
    kpiValue: { fontSize: 21, fontWeight: '800', color: colors.text, lineHeight: 25 },
    kpiLabel: { fontSize: FONT_SIZE.caption, color: colors.textSecondary },
    panelSub: {
      fontSize: FONT_SIZE.badge,
      fontWeight: '700',
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      color: colors.textTertiary,
      marginTop: 4,
    },
    panelOk: { fontSize: 13, color: colors.success, fontWeight: '600', marginTop: 2 },
    panelNote: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, marginTop: 2 },
    pendGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
    pendChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      borderWidth: 1,
      borderColor: colors.warning,
      borderRadius: 999,
      paddingHorizontal: 10,
      paddingVertical: 6,
      minHeight: 36,
    },
    pendChipOn: { backgroundColor: colors.warningFill, borderColor: colors.warningFill },
    pendChipText: { fontSize: FONT_SIZE.badge, fontWeight: '700', color: colors.warning },
    pendChipTextOn: { color: colors.onFill },
    filterBox: {
      backgroundColor: colors.card,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 10,
      gap: 8,
    },
    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: colors.inputBackground,
      borderRadius: 10,
      paddingHorizontal: 10,
      paddingVertical: Platform.OS === 'ios' ? 9 : 2,
    },
    searchInput: { flex: 1, fontSize: 14.5, color: colors.text, paddingVertical: 6 },
    filterToggle: {
      width: 36,
      height: 36,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1.25,
      borderColor: colors.primary,
    },
    filterToggleOn: { backgroundColor: colors.primary },
    filterLabel: {
      fontSize: FONT_SIZE.badge,
      fontWeight: '800',
      letterSpacing: 0.5,
      textTransform: 'uppercase',
      color: colors.textTertiary,
    },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    filterActive: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      paddingTop: 8,
    },
    filterActiveText: { flex: 1, fontSize: FONT_SIZE.caption, color: colors.textSecondary },
    filterClear: { fontSize: FONT_SIZE.caption, fontWeight: '800', color: colors.primary },
    cardPend: { borderColor: colors.warning },
    cardStatFull: { color: colors.error, fontWeight: '700' },
    tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
    tag: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      borderRadius: 7,
      paddingHorizontal: 8,
      paddingVertical: 4,
      backgroundColor: colors.inputBackground,
    },
    tagText: { fontSize: FONT_SIZE.badge, fontWeight: '600', color: colors.textSecondary },
    card: {
      backgroundColor: colors.card,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 14,
      gap: 3,
    },
    cardTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    cardTitle: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.text },
    roleChip: {
      fontSize: FONT_SIZE.badge,
      fontWeight: '700',
      color: colors.primary,
      borderWidth: 1,
      borderColor: colors.primary,
      borderRadius: 999,
      paddingHorizontal: 8,
      paddingVertical: 2,
      overflow: 'hidden',
    },
    cardStage: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
    cardMeta: { fontSize: FONT_SIZE.caption, color: colors.textSecondary },
    cardStats: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4, marginTop: 6 },
    cardStat: { fontSize: FONT_SIZE.caption, color: colors.textSecondary },
    cardStatBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32 },
    pendBadge: {
      minWidth: 22,
      minHeight: 22,
      borderRadius: 11,
      backgroundColor: colors.errorFill,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 6,
    },
    pendBadgeText: { color: colors.onFill, fontWeight: '800', fontSize: FONT_SIZE.badge },
    pendLine: { marginTop: 8, fontSize: FONT_SIZE.caption, fontWeight: '700', color: colors.warning },
  });
