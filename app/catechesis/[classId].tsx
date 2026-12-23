import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  Modal,
  TextInput,
  Alert,
  Pressable,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../../src/context/ThemeContext';
import { useEntitlements, usePlanLock } from '../../src/context/EntitlementsContext';
import { PlanLockedScreen } from '../../src/components/PlanLockedState';
import {
  CatechesisClassReport,
  CatechesisSessionSummary,
  SessionAttendance,
  createCatechesisSession,
  isDuplicateSessionError,
  getCatechesisClassReport,
  getCatechesisSessions,
  getSessionAttendance,
  markSessionAttendance,
  attachAbsenceCertificate,
  notifyClassFamilies,
  approveCatechesisEnrollment,
  rejectCatechesisEnrollment,
  CatechesisAssessment,
  CatechesisRating,
  RATING_LABELS,
  getEnrollmentAssessments,
  upsertEnrollmentAssessment,
  upsertClassAssessmentsBatch,
  notifyEnrollmentFamily,
  getClassFees,
  ClassFeeSummary,
  generateClassSessions,
  updateClassSessionTopics,
  getClassSentNotices,
  SentNotice,
  shareClassRoster,
  pickUploadAsset,
  UploadSource,
} from '../../src/services/catechesisService';
import { holidayLabel, isoToBr, maskBrDate, parseBrDate } from '../../src/utils/holidays';
import { ChoiceSheet, ErrorState, FONT_SIZE, Notice, formatBRL } from '../../src/components/ui';
import { useModalAnimation } from '../../src/hooks/useReduceMotion';
import { countLabel } from '../../src/types';

const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

/** Estado cíclico da chamada: null → presente → atrasado → ausente → falta justificada → null. */
type Mark = 'present' | 'late' | 'absent' | 'justified' | null;

const nextMark = (mark: Mark): Mark => {
  if (mark === null) return 'present';
  if (mark === 'present') return 'late';
  if (mark === 'late') return 'absent';
  if (mark === 'absent') return 'justified';
  // justified → limpar (toque por engano tem volta)
  return null;
};

const markVisual = (mark: Mark): { label: string; icon: string } => {
  if (mark === 'present') return { label: 'Presente', icon: '✓' };
  if (mark === 'late') return { label: 'Atrasado', icon: '🕒' };
  if (mark === 'absent') return { label: 'Ausente', icon: '✗' };
  if (mark === 'justified') return { label: 'Falta justificada', icon: '✗' };
  return { label: 'Marcar', icon: '·' };
};

const todayIso = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate(),
  ).padStart(2, '0')}`;
};

const dateLabel = (iso: string) => {
  const date = new Date(iso);
  return `${String(date.getUTCDate()).padStart(2, '0')}/${String(date.getUTCMonth() + 1).padStart(
    2,
    '0',
  )}/${date.getUTCFullYear()}`;
};

/** Painel da turma: encontros, chamada e acompanhamento (app do catequista). */
export default function CatechesisClassScreen() {
  // Fora do plano da comunidade DA TURMA (403 da própria chamada): estado calmo
  const { refresh: refreshPlan } = useEntitlements();
  const reloadOnRecheck = useRef<() => void>(() => undefined);
  const { locked: planLocked, track: trackPlan } = usePlanLock('catechesis', {
    onRecheck: () => reloadOnRecheck.current(),
  });
  const { classId } = useLocalSearchParams<{ classId: string }>();
  const router = useRouter();
  const colors = useColors();
  const styles = createStyles(colors);
  // Dentro de <Modal> o SafeAreaView não recebe os insets nativos (árvore
  // separada) — o header colidia com a status bar; o hook resolve.
  const insets = useSafeAreaInsets();
  // Modais respeitam "Reduzir movimento" do celular
  const slideAnimation = useModalAnimation();
  const fadeAnimation = useModalAnimation('fade');

  const [report, setReport] = useState<CatechesisClassReport | null>(null);
  const [sessions, setSessions] = useState<CatechesisSessionSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  /** Falha de rede/servidor na última carga: sem ela a tela mostraria zeros e "nenhum encontro" */
  const [loadError, setLoadError] = useState<unknown>(null);

  // Novo encontro (data digitada em dd/mm/aaaa)
  const [showNewSession, setShowNewSession] = useState(false);
  const [newDate, setNewDate] = useState(isoToBr(todayIso()));
  const [newTopic, setNewTopic] = useState('');
  const [creating, setCreating] = useState(false);

  // Ferramentas da turma (as mesmas do painel web)
  const [showAgenda, setShowAgenda] = useState(false);
  const [agendaFrom, setAgendaFrom] = useState('');
  const [agendaTo, setAgendaTo] = useState('');
  const [agendaDates, setAgendaDates] = useState<Record<string, boolean>>({});
  const [generatingAgenda, setGeneratingAgenda] = useState(false);
  const [showTopics, setShowTopics] = useState(false);
  const [topicsDraft, setTopicsDraft] = useState<Record<string, string>>({});
  const [topicsBaseline, setTopicsBaseline] = useState<Record<string, string>>({});
  const [savingTopics, setSavingTopics] = useState(false);
  const [showNotices, setShowNotices] = useState(false);
  const [notices, setNotices] = useState<SentNotice[] | null>(null);
  const [sharingRoster, setSharingRoster] = useState(false);

  // Mensagem às famílias
  const [showNotify, setShowNotify] = useState(false);
  const [notifyText, setNotifyText] = useState('');
  const [notifying, setNotifying] = useState(false);

  // Parecer por período (Fase 5)
  const [assessTarget, setAssessTarget] = useState<{ enrollmentId: string; fullName: string } | null>(null);
  const [assessList, setAssessList] = useState<CatechesisAssessment[]>([]);
  const [assessPeriod, setAssessPeriod] = useState('');
  const [assessRating, setAssessRating] = useState<CatechesisRating | null>(null);
  const [assessNotes, setAssessNotes] = useState('');
  const [savingAssess, setSavingAssess] = useState(false);

  const openAssessments = async (enrollmentId: string, fullName: string) => {
    try {
      const list = await getEnrollmentAssessments(enrollmentId);
      setAssessList(list);
      setAssessPeriod('');
      setAssessRating(null);
      setAssessNotes('');
      setAssessTarget({ enrollmentId, fullName });
    } catch (error: any) {
      Alert.alert('Pareceres', error?.message ?? 'Não foi possível carregar.');
    }
  };

  const handleSaveAssessment = async () => {
    if (!assessTarget) return;
    if (assessPeriod.trim().length < 3) {
      Alert.alert('Período', 'Informe o período (ex.: 1º semestre 2026).');
      return;
    }
    if (assessNotes.trim().length < 5) {
      Alert.alert('Parecer', 'Escreva o parecer (mínimo 5 caracteres).');
      return;
    }
    setSavingAssess(true);
    try {
      await upsertEnrollmentAssessment(assessTarget.enrollmentId, {
        period: assessPeriod.trim(),
        rating: assessRating ?? undefined,
        notes: assessNotes.trim(),
      });
      const list = await getEnrollmentAssessments(assessTarget.enrollmentId);
      setAssessList(list);
      setAssessPeriod('');
      setAssessRating(null);
      setAssessNotes('');
      Alert.alert('Parecer salvo ✓', 'A família foi avisada.');
    } catch (error: any) {
      Alert.alert('Erro', error?.message ?? 'Não foi possível salvar.');
    } finally {
      setSavingAssess(false);
    }
  };

  // Parecer em lote (mesmo texto para vários)
  const [showBatch, setShowBatch] = useState(false);
  const [batchSelected, setBatchSelected] = useState<Record<string, boolean>>({});
  const [batchPeriod, setBatchPeriod] = useState('');
  const [batchRating, setBatchRating] = useState<CatechesisRating | null>(null);
  const [batchNotes, setBatchNotes] = useState('');
  const [savingBatch, setSavingBatch] = useState(false);

  const openBatch = () => {
    const selection: Record<string, boolean> = {};
    (report?.students ?? [])
      .filter((student) => student.status === 'ACTIVE' || student.status === 'COMPLETED')
      .forEach((student) => {
        selection[student.enrollmentId] = student.status === 'ACTIVE';
      });
    setBatchSelected(selection);
    setBatchPeriod('');
    setBatchRating(null);
    setBatchNotes('');
    setShowBatch(true);
  };

  const handleSaveBatch = async () => {
    if (!classId) return;
    const enrollmentIds = Object.entries(batchSelected)
      .filter(([, checked]) => checked)
      .map(([id]) => id);
    if (!enrollmentIds.length) {
      Alert.alert('Seleção', 'Toque nos nomes para escolher os catequizandos.');
      return;
    }
    if (batchPeriod.trim().length < 3) {
      Alert.alert('Período', 'Informe o período (ex.: 1º semestre 2026).');
      return;
    }
    if (batchNotes.trim().length < 5) {
      Alert.alert('Parecer', 'Escreva o parecer (mínimo 5 caracteres).');
      return;
    }
    setSavingBatch(true);
    try {
      const result = await upsertClassAssessmentsBatch(classId, {
        period: batchPeriod.trim(),
        rating: batchRating ?? undefined,
        notes: batchNotes.trim(),
        enrollmentIds,
      });
      setShowBatch(false);
      Alert.alert('Parecer salvo ✓', `${countLabel(result.saved, 'catequizando', 'catequizandos')} — as famílias foram avisadas.`);
    } catch (error: any) {
      Alert.alert('Erro', error?.message ?? 'Não foi possível salvar.');
    } finally {
      setSavingBatch(false);
    }
  };

  // Chamada
  const [attendance, setAttendance] = useState<SessionAttendance | null>(null);
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  /** Marcação que veio do servidor — null desmarcado vira "limpar" no salvar */
  const [initialMarks, setInitialMarks] = useState<Record<string, Mark>>({});
  /** Atestado já anexado à falta (por matrícula, na chamada aberta) */
  const [certAttached, setCertAttached] = useState<Record<string, boolean>>({});
  const [savingAttendance, setSavingAttendance] = useState(false);

  const load = useCallback(
    async (refresh = false) => {
      if (!classId) return;
      if (refresh) setIsRefreshing(true);
      try {
        const [reportData, sessionsData] = await Promise.all([
          getCatechesisClassReport(classId),
          getCatechesisSessions(classId),
        ]);
        setReport(reportData);
        setSessions(sessionsData);
        setLoadError(null);
        trackPlan(null);
      } catch (error) {
        if (!trackPlan(error)) setLoadError(error);
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [classId, trackPlan],
  );
  reloadOnRecheck.current = () => void load();

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // Com agenda anual gerada a lista fica longa — colapsada mostra só o que
  // importa agora: os próximos encontros e os últimos realizados.
  const [showAllSessions, setShowAllSessions] = useState(false);
  const [studentFilter, setStudentFilter] = useState('');

  const sessionGroups = useMemo(() => {
    const now = new Date();
    const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const upcoming = sessions
      .filter((session) => new Date(session.date).getTime() >= todayUtc)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    const past = sessions
      .filter((session) => new Date(session.date).getTime() < todayUtc)
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    return { upcoming, past };
  }, [sessions]);

  const collapsedSessions = useMemo(
    () => ({
      upcoming: sessionGroups.upcoming.slice(0, 2),
      past: sessionGroups.past.slice(0, 2),
    }),
    [sessionGroups],
  );
  const hiddenCount =
    sessions.length - collapsedSessions.upcoming.length - collapsedSessions.past.length;

  const activeStudents = useMemo(
    () =>
      (report?.students ?? []).filter(
        (student) => student.status === 'ACTIVE' || student.status === 'COMPLETED',
      ),
    [report],
  );
  const pendingStudents = useMemo(
    () => (report?.students ?? []).filter((student) => student.status === 'PENDING_APPROVAL'),
    [report],
  );
  const filteredStudents = useMemo(() => {
    const query = studentFilter.trim().toLowerCase();
    if (!query) return activeStudents;
    return activeStudents.filter((student) =>
      student.member.fullName.toLowerCase().includes(query),
    );
  }, [activeStudents, studentFilter]);
  const [decidingId, setDecidingId] = useState<string | null>(null);

  const handleApprove = (enrollmentId: string, name: string) => {
    Alert.alert('Aprovar matrícula', `Confirmar a matrícula de ${name} nesta turma?`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Aprovar',
        onPress: () => {
          void (async () => {
            setDecidingId(enrollmentId);
            try {
              await approveCatechesisEnrollment(enrollmentId);
              await load(true);
            } catch (error: any) {
              Alert.alert('Erro', error?.message ?? 'Não foi possível aprovar.');
            } finally {
              setDecidingId(null);
            }
          })();
        },
      },
    ]);
  };

  // Recusa com MOTIVO direto no app (a família vê o porquê no card)
  const [rejectTarget, setRejectTarget] = useState<{ enrollmentId: string; name: string } | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const handleReject = (enrollmentId: string, name: string) => {
    setRejectReason('');
    setRejectTarget({ enrollmentId, name });
  };
  const submitReject = async () => {
    if (!rejectTarget) return;
    setRejecting(true);
    try {
      await rejectCatechesisEnrollment(rejectTarget.enrollmentId, rejectReason.trim() || undefined);
      setRejectTarget(null);
      await load(true);
    } catch (error: any) {
      Alert.alert('Erro', error?.message ?? 'Não foi possível recusar.');
    } finally {
      setRejecting(false);
    }
  };

  // Aviso direcionado a UMA família
  const [noticeTarget, setNoticeTarget] = useState<{ enrollmentId: string; name: string } | null>(null);
  const [noticeText, setNoticeText] = useState('');
  const [sendingNotice, setSendingNotice] = useState(false);
  const submitNotice = async () => {
    if (!noticeTarget || !noticeText.trim()) return;
    setSendingNotice(true);
    try {
      const result = await notifyEnrollmentFamily(noticeTarget.enrollmentId, noticeText.trim());
      setNoticeTarget(null);
      setNoticeText('');
      Alert.alert(
        result.notified > 0 ? 'Aviso enviado ✓' : 'Sem destinatários',
        result.notified > 0
          ? `Enviado para ${countLabel(result.notified, 'conta', 'contas')} da família.`
          : 'A família não tem conta no app para receber o aviso.',
      );
    } catch (error: any) {
      Alert.alert('Erro', error?.message ?? 'Não foi possível enviar.');
    } finally {
      setSendingNotice(false);
    }
  };

  // Taxas da turma — leitura para a equipe (pagamentos ficam na web)
  const [feesView, setFeesView] = useState<ClassFeeSummary[] | null>(null);
  const openFees = async () => {
    if (!classId) return;
    try {
      const fees = await getClassFees(classId);
      if (!fees.length) {
        Alert.alert('Taxas', 'Nenhuma taxa de material nesta turma.');
        return;
      }
      setFeesView(fees);
    } catch (error: any) {
      Alert.alert('Taxas', error?.message ?? 'Não foi possível carregar.');
    }
  };
  const averageAttendance = useMemo(() => {
    const rates = activeStudents
      .map((student) => student.attendanceRate)
      .filter((rate): rate is number => rate !== null);
    if (!rates.length) return null;
    return Math.round(rates.reduce((sum, rate) => sum + rate, 0) / rates.length);
  }, [activeStudents]);

  const renderSessionCard = (session: CatechesisSessionSummary) => (
    <TouchableOpacity
      key={session.id}
      style={styles.sessionCard}
      activeOpacity={0.85}
      onPress={() => void openAttendance(session.id)}
      accessibilityRole="button"
      accessibilityHint="Abre a chamada deste encontro"
    >
      <View style={{ flex: 1 }}>
        <Text style={styles.sessionDate}>
          {dateLabel(session.date)}
          {session.topic ? ` · ${session.topic}` : ''}
        </Text>
        <Text style={styles.sessionMeta}>
          {session.marked === 0
            ? 'Chamada não realizada'
            : `${session.present}/${session.marked} presentes${
                session.late ? ` · ${countLabel(session.late, 'atrasado', 'atrasados')}` : ''
              }`}
        </Text>
      </View>
      <FontAwesome5
        name={session.marked === 0 ? 'clipboard-list' : 'clipboard-check'}
        size={16}
        color={session.marked === 0 ? colors.warning : colors.success}
      />
    </TouchableOpacity>
  );

  const openAttendance = async (sessionId: string) => {
    try {
      const data = await getSessionAttendance(sessionId);
      const initial: Record<string, Mark> = {};
      const certs: Record<string, boolean> = {};
      for (const student of data.students) {
        initial[student.enrollmentId] =
          student.present === null
            ? null
            : student.late
              ? 'late'
              : student.present
                ? 'present'
                : student.justified
                  ? 'justified'
                  : 'absent';
        certs[student.enrollmentId] = !!student.hasCertificate;
      }
      setMarks(initial);
      setInitialMarks(initial);
      setCertAttached(certs);
      setAttendance(data);
    } catch (error: any) {
      Alert.alert('Erro', error?.message ?? 'Não foi possível abrir a chamada.');
    }
  };

  /** Atestado: matrícula cuja falta recebe o arquivo (abre a escolha da origem) */
  const [certFor, setCertFor] = useState<string | null>(null);
  /** Matrícula cujo atestado está sendo enviado (trava o toque duplo) */
  const [certUploading, setCertUploading] = useState<string | null>(null);

  /** Anexa o atestado à falta (grava na hora — a falta vira justificada). */
  const attachCertificate = async (enrollmentId: string, source: UploadSource) => {
    if (!attendance || certUploading) return;
    const sessionId = attendance.sessionId;
    const asset = await pickUploadAsset(source, 'atestado');
    if (!asset) return;
    setCertUploading(enrollmentId);
    try {
      await attachAbsenceCertificate(sessionId, enrollmentId, asset);
      setCertAttached((prev) => ({ ...prev, [enrollmentId]: true }));
      setMarks((prev) => ({ ...prev, [enrollmentId]: 'justified' }));
      // Já gravado no servidor: não conta como marcação por salvar
      setInitialMarks((prev) => ({ ...prev, [enrollmentId]: 'justified' }));
      Alert.alert('Atestado anexado', 'A falta ficou registrada como justificada.');
    } catch (error: any) {
      Alert.alert('Não anexado', error?.message ?? 'Tente novamente.');
    } finally {
      setCertUploading(null);
    }
  };

  /** Marcações feitas na chamada aberta e ainda não salvas */
  const attendanceDirty =
    !!attendance &&
    attendance.students.some(
      (student) => (marks[student.enrollmentId] ?? null) !== (initialMarks[student.enrollmentId] ?? null),
    );
  /** Encontro com data depois de hoje: a chamada ainda não aconteceu */
  const attendanceIsFuture = !!attendance && new Date(attendance.date).toISOString().slice(0, 10) > todayIso();

  /** Fechar a chamada (X ou voltar do Android) sem perder marcações por engano */
  const closeAttendance = () => {
    if (!attendanceDirty) {
      setAttendance(null);
      return;
    }
    Alert.alert(
      'Descartar a chamada não salva?',
      'As marcações feitas agora ainda não foram salvas.',
      [
        { text: 'Continuar marcando', style: 'cancel' },
        { text: 'Descartar', style: 'destructive', onPress: () => setAttendance(null) },
      ],
      { cancelable: true },
    );
  };

  // ===== Ferramentas da turma =====

  /** Prévia da agenda: todos os dias da semana da turma no período (feriados desmarcados). */
  const buildAgendaPreview = () => {
    const weekday = report?.class?.weekday;
    if (weekday === null || weekday === undefined) {
      Alert.alert('Agenda', 'Defina o dia da semana da turma (no painel web) para gerar a agenda.');
      return;
    }
    const from = parseBrDate(agendaFrom);
    const to = parseBrDate(agendaTo);
    if (!from || !to || from > to) {
      Alert.alert('Período inválido', 'Informe início e fim em dd/mm/aaaa, com o início antes do fim.');
      return;
    }
    const start = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    if ((end.getTime() - start.getTime()) / 86400000 > 370) {
      Alert.alert('Período muito longo', 'Gere um ano letivo por vez (máximo de 12 meses).');
      return;
    }
    const dates: Record<string, boolean> = {};
    for (let cursor = new Date(start); cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
      if (cursor.getUTCDay() !== weekday) continue;
      const iso = cursor.toISOString().slice(0, 10);
      dates[iso] = holidayLabel(iso) === null;
    }
    if (!Object.keys(dates).length) {
      Alert.alert('Agenda', `Nenhuma ${WEEKDAYS[weekday].toLowerCase()} dentro do período.`);
      return;
    }
    setAgendaDates(dates);
  };

  const handleGenerateAgenda = async () => {
    if (!classId) return;
    const dates = Object.keys(agendaDates).filter((iso) => agendaDates[iso]).sort();
    if (!dates.length) {
      Alert.alert('Agenda', 'Marque pelo menos uma data.');
      return;
    }
    setGeneratingAgenda(true);
    try {
      const result = await generateClassSessions(classId, dates);
      setShowAgenda(false);
      setAgendaDates({});
      setAgendaFrom('');
      setAgendaTo('');
      await load(true);
      Alert.alert(
        'Agenda criada',
        `${result.created === 1 ? '1 encontro criado' : `${result.created} encontros criados`}${result.skipped ? ` (${result.skipped === 1 ? '1 já existia' : `${result.skipped} já existiam`})` : ''} — as famílias receberam um único aviso-resumo.`,
      );
    } catch (error: any) {
      Alert.alert('Agenda', error?.message ?? 'Não foi possível gerar a agenda.');
    } finally {
      setGeneratingAgenda(false);
    }
  };

  /** Temas dos encontros futuros; guarda o estado inicial para enviar só o que mudou. */
  const openTopics = async () => {
    if (!classId) return;
    let list = sessions;
    try {
      list = await getCatechesisSessions(classId);
      setSessions(list);
    } catch {
      // usa a lista em memória
    }
    const now = new Date();
    const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const upcoming = list
      .filter((session) => new Date(session.date).getTime() >= todayUtc)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    if (!upcoming.length) {
      Alert.alert('Planejar temas', 'Nenhum encontro futuro — gere a agenda primeiro.');
      return;
    }
    const draft: Record<string, string> = {};
    for (const session of upcoming) draft[session.id] = session.topic ?? '';
    setTopicsBaseline(draft);
    setTopicsDraft({ ...draft });
    setShowTopics(true);
  };

  const handleSaveTopics = async () => {
    if (!classId) return;
    const items = Object.entries(topicsDraft)
      .filter(([sessionId, topic]) => (topicsBaseline[sessionId] ?? '') !== topic)
      .map(([sessionId, topic]) => ({ sessionId, topic: topic.trim() }));
    if (!items.length) {
      setShowTopics(false);
      return;
    }
    setSavingTopics(true);
    try {
      const result = await updateClassSessionTopics(classId, items);
      setShowTopics(false);
      await load(true);
      Alert.alert('Temas salvos', result.updated === 1 ? '1 encontro atualizado.' : `${result.updated} encontros atualizados.`);
    } catch (error: any) {
      Alert.alert('Planejar temas', error?.message ?? 'Não foi possível salvar os temas.');
    } finally {
      setSavingTopics(false);
    }
  };

  const openNotices = async () => {
    if (!classId) return;
    setNotices(null);
    setShowNotices(true);
    try {
      setNotices(await getClassSentNotices(classId));
    } catch (error: any) {
      setShowNotices(false);
      Alert.alert('Avisos enviados', error?.message ?? 'Não foi possível carregar o histórico.');
    }
  };

  const handleShareRoster = async () => {
    if (!classId) return;
    setSharingRoster(true);
    try {
      await shareClassRoster(classId, report?.class?.name);
    } catch (error: any) {
      Alert.alert('Lista da turma', error?.message ?? 'Não foi possível gerar a lista.');
    } finally {
      setSharingRoster(false);
    }
  };

  const NOTICE_KIND: Record<string, string> = {
    'family-message': 'aviso individual',
    agenda: 'agenda publicada',
    'session-moved': 'remarcação',
    message: 'aviso da turma',
  };

  const handleCreateSession = async () => {
    if (!classId) return;
    const isoDate = parseBrDate(newDate);
    if (!isoDate) {
      Alert.alert('Data inválida', 'Use o formato dd/mm/aaaa (ex.: 23/08/2026).');
      return;
    }
    setCreating(true);
    try {
      const created = await createCatechesisSession(classId, isoDate, newTopic.trim() || undefined);
      setShowNewSession(false);
      setNewTopic('');
      setNewDate(isoToBr(todayIso()));
      await load(true);
      // Abre a chamada do encontro recém-criado
      await openAttendance(created.id);
    } catch (error: any) {
      if (isDuplicateSessionError(error)) {
        // Já existe encontro da turma nesse dia: oferece abrir a chamada dele
        const existing = sessions.find((session) => String(session.date).slice(0, 10) === isoDate);
        Alert.alert(
          'Encontro já cadastrado',
          `A turma já tem um encontro em ${newDate}. Para registrar a presença, abra esse encontro na lista.`,
          existing
            ? [
                { text: 'Fechar', style: 'cancel' },
                {
                  text: 'Abrir chamada',
                  onPress: () => {
                    setShowNewSession(false);
                    void openAttendance(existing.id);
                  },
                },
              ]
            : [{ text: 'OK' }],
        );
        return;
      }
      Alert.alert('Erro', error?.message ?? 'Não foi possível criar o encontro.');
    } finally {
      setCreating(false);
    }
  };

  const handleNotifyFamilies = async () => {
    if (!classId) return;
    if (!notifyText.trim()) {
      Alert.alert('Mensagem vazia', 'Escreva o aviso para as famílias.');
      return;
    }
    setNotifying(true);
    try {
      const result = await notifyClassFamilies(classId, notifyText.trim());
      setShowNotify(false);
      setNotifyText('');
      Alert.alert(
        result.notified > 0 ? 'Aviso enviado ✓' : 'Sem destinatários',
        result.notified > 0
          ? `Enviado para ${countLabel(result.notified, 'conta', 'contas')} (catequizandos e responsáveis com app).`
          : 'Nenhuma família desta turma tem conta no app para receber o aviso.',
      );
    } catch (error: any) {
      Alert.alert('Erro', error?.message ?? 'Não foi possível enviar o aviso.');
    } finally {
      setNotifying(false);
    }
  };

  const handleSaveAttendance = async () => {
    if (!attendance) return;
    const entries = attendance.students
      .map((student) => ({ enrollmentId: student.enrollmentId, mark: marks[student.enrollmentId] ?? null }))
      // Desmarcado que TINHA lançamento no servidor vira "limpar"; sem histórico, sai
      .filter((item) => item.mark !== null || (initialMarks[item.enrollmentId] ?? null) !== null)
      .map((item) =>
        item.mark === null
          ? { enrollmentId: item.enrollmentId, present: false, clear: true }
          : {
              enrollmentId: item.enrollmentId,
              present: item.mark === 'present' || item.mark === 'late',
              late: item.mark === 'late',
              justified: item.mark === 'justified',
            },
      );
    if (entries.length === 0) {
      Alert.alert('Chamada vazia', 'Toque nos nomes para marcar presente, atrasado ou ausente.');
      return;
    }
    if (attendanceIsFuture) {
      const sessionDay = dateLabel(attendance.date);
      const proceed = await new Promise<boolean>((resolve) => {
        Alert.alert(
          'Este encontro ainda não aconteceu',
          `O encontro é em ${sessionDay}. Salvar a chamada agora mesmo assim?`,
          [
            { text: 'Cancelar', style: 'cancel', onPress: () => resolve(false) },
            { text: 'Salvar mesmo assim', onPress: () => resolve(true) },
          ],
        );
      });
      if (!proceed) return;
    }
    // Sair de "falta justificada" apaga o atestado anexado — confirmar antes
    const losesCertificate = attendance.students.some(
      (student) => certAttached[student.enrollmentId] && marks[student.enrollmentId] !== 'justified',
    );
    if (losesCertificate) {
      const proceed = await new Promise<boolean>((resolve) => {
        Alert.alert(
          'Atestado será removido',
          'Alguma falta com atestado anexado deixou de ser "falta justificada" — salvar assim remove o atestado. Continuar?',
          [
            { text: 'Cancelar', style: 'cancel', onPress: () => resolve(false) },
            { text: 'Salvar mesmo assim', style: 'destructive', onPress: () => resolve(true) },
          ],
        );
      });
      if (!proceed) return;
    }
    setSavingAttendance(true);
    try {
      await markSessionAttendance(attendance.sessionId, entries);
      setAttendance(null);
      await load(true);
    } catch (error: any) {
      Alert.alert('Erro', error?.message ?? 'Não foi possível salvar a chamada.');
    } finally {
      setSavingAttendance(false);
    }
  };

  if (planLocked) {
    return <PlanLockedScreen title="Turma" />;
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Voltar" style={styles.headerBtn} onPress={() => router.back()} hitSlop={10}>
          <FontAwesome5 name="arrow-left" size={17} color={colors.text} />
        </TouchableOpacity>
        <View style={{ flex: 1, alignItems: 'center' }}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {report?.class?.name ?? 'Turma'}
          </Text>
          {report?.class && (
            <Text style={styles.headerSub} numberOfLines={1}>
              {report.class.year}
              {report.class.weekday !== null && report.class.weekday !== undefined
                ? ` · ${WEEKDAYS[report.class.weekday]}`
                : ''}
              {report.class.time ? ` às ${report.class.time}` : ''}
              {report.class.room ? ` · ${report.class.room}` : ''}
            </Text>
          )}
        </View>
        <View style={styles.headerBtn} />
      </View>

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
        ) : loadError && !report ? (
          <ErrorState
            error={loadError}
            title="Não foi possível carregar a turma"
            message={loadError instanceof Error && loadError.message ? loadError.message : undefined}
            onRetry={() => void load(true)}
            retrying={isRefreshing}
            compact
          />
        ) : (
          <>
            {!!loadError && (
              <Notice
                tone="warning"
                message="Não foi possível atualizar a turma agora — o que aparece abaixo pode estar desatualizado."
                actionLabel="Tentar de novo"
                onAction={() => void load(true)}
                style={{ marginBottom: 12 }}
              />
            )}
            {/* KPIs */}
            <View style={styles.kpiRow}>
              <View style={styles.kpi}>
                <Text style={styles.kpiValue}>{report?.active ?? 0}</Text>
                <Text style={styles.kpiLabel}>Ativos</Text>
              </View>
              <View style={styles.kpi}>
                <Text style={styles.kpiValue}>
                  {averageAttendance === null ? '—' : `${averageAttendance}%`}
                </Text>
                <Text style={styles.kpiLabel}>Presença média</Text>
              </View>
              <View style={styles.kpi}>
                <Text style={styles.kpiValue}>{report?.dropouts ?? 0}</Text>
                <Text style={styles.kpiLabel}>Desistências</Text>
              </View>
            </View>

            {/* Equipe da turma */}
            {(report?.catechists ?? []).length > 0 && (
              <View style={styles.teamRow}>
                <FontAwesome5 name="hands-helping" size={13} color={colors.textSecondary} />
                <Text style={styles.teamText} numberOfLines={2}>
                  {(report?.catechists ?? [])
                    .map((catechist) => `${catechist.fullName} (${catechist.role})`)
                    .join(' · ')}
                </Text>
              </View>
            )}

            {/* Inscrições aguardando aprovação */}
            {pendingStudents.length > 0 && (
              <>
                <Text style={[styles.sectionTitle, { marginBottom: 8 }]} accessibilityRole="header">
                  Inscrições aguardando ({pendingStudents.length})
                </Text>
                {pendingStudents.map((student) => (
                  <View key={student.enrollmentId} style={styles.pendingCard}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.studentName} numberOfLines={1}>
                        {student.member.fullName}
                      </Text>
                      {student.pendingDocuments ? (
                        <Text style={styles.studentPending} numberOfLines={1}>
                          Pendente: {student.pendingDocuments}
                        </Text>
                      ) : null}
                    </View>
                    <TouchableOpacity
                      style={styles.chatBtn}
                      onPress={() => router.push(`/catechesis/chat/${student.enrollmentId}` as never)}
                      accessibilityRole="button"
                      accessibilityLabel={`Conversa com a família de ${student.member.fullName}${
                        student.unreadMessages ? `, ${countLabel(student.unreadMessages, 'mensagem não lida', 'mensagens não lidas')}` : ''
                      }`}
                    >
                      <FontAwesome5
                        name="comments"
                        size={14}
                        color={student.unreadMessages ? colors.primary : colors.textSecondary}
                      />
                      {student.unreadMessages ? (
                        <Text style={{ fontSize: FONT_SIZE.badge, fontWeight: '800', color: colors.primary }}>{student.unreadMessages}</Text>
                      ) : null}
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.decisionBtn, { backgroundColor: colors.successFill }]}
                      disabled={decidingId === student.enrollmentId}
                      onPress={() => handleApprove(student.enrollmentId, student.member.fullName)}
                      accessibilityRole="button"
                      accessibilityLabel={`Aprovar inscrição de ${student.member.fullName}`}
                    >
                      <FontAwesome5 name="check" size={14} color={colors.onFill} />
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.decisionBtn, { backgroundColor: colors.errorFill }]}
                      disabled={decidingId === student.enrollmentId}
                      onPress={() => handleReject(student.enrollmentId, student.member.fullName)}
                      accessibilityRole="button"
                      accessibilityLabel={`Recusar inscrição de ${student.member.fullName}`}
                    >
                      <FontAwesome5 name="times" size={14} color={colors.onFill} />
                    </TouchableOpacity>
                  </View>
                ))}
                <View style={{ height: 14 }} />
              </>
            )}

            {/* Encontros */}
            <View style={styles.sectionHead}>
              <Text style={styles.sectionTitle} accessibilityRole="header">Encontros</Text>
              <View style={styles.headBtns}>
                <TouchableOpacity
                  style={[styles.newBtn, { backgroundColor: colors.warningFill }]}
                  onPress={() => setShowNotify(true)}
                  accessibilityRole="button"
                >
                  <FontAwesome5 name="bullhorn" size={11} color={colors.onFill} />
                  <Text style={[styles.newBtnText, { color: colors.onFill }]}>Avisar famílias</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.newBtn} onPress={() => setShowNewSession(true)} accessibilityRole="button">
                  <FontAwesome5 name="plus" size={11} color={colors.onPrimary} />
                  <Text style={styles.newBtnText}>Novo encontro</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Ferramentas da turma — as mesmas do painel web */}
            <View style={styles.toolRow}>
              <TouchableOpacity
                style={styles.toolChip}
                onPress={() => {
                  setAgendaDates({});
                  setAgendaFrom('');
                  setAgendaTo('');
                  setShowAgenda(true);
                }}
                accessibilityRole="button"
              >
                <FontAwesome5 name="calendar-alt" size={12} color={colors.primary} />
                <Text style={styles.toolChipText}>Gerar agenda</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.toolChip} onPress={() => void openTopics()} accessibilityRole="button">
                <FontAwesome5 name="clipboard-list" size={12} color={colors.primary} />
                <Text style={styles.toolChipText}>Planejar temas</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.toolChip} onPress={() => void openNotices()} accessibilityRole="button">
                <FontAwesome5 name="envelope-open-text" size={12} color={colors.primary} />
                <Text style={styles.toolChipText}>Avisos enviados</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.toolChip, sharingRoster && { opacity: 0.6 }]}
                disabled={sharingRoster}
                onPress={() => void handleShareRoster()}
                accessibilityRole="button"
              >
                <FontAwesome5 name="print" size={12} color={colors.primary} />
                <Text style={styles.toolChipText}>{sharingRoster ? 'Gerando…' : 'Lista da turma'}</Text>
              </TouchableOpacity>
            </View>
            {sessions.length > 0 && (
              <TouchableOpacity
                style={styles.gridBtn}
                activeOpacity={0.85}
                onPress={() => router.push(`/catechesis/grid/${classId}` as never)}
              >
                <FontAwesome5 name="table" size={13} color={colors.primary} />
                <Text style={styles.gridBtnText}>Folha de presença (todos os encontros)</Text>
              </TouchableOpacity>
            )}
            {sessions.length === 0 ? (
              <Text style={styles.emptyLine}>
                Nenhum encontro registrado — crie o primeiro e faça a chamada.
              </Text>
            ) : showAllSessions ? (
              <>
                {[...sessionGroups.upcoming, ...sessionGroups.past].map((session) =>
                  renderSessionCard(session),
                )}
                <TouchableOpacity
                  style={styles.showAllBtn}
                  onPress={() => setShowAllSessions(false)}
                  accessibilityRole="button"
                >
                  <FontAwesome5 name="chevron-up" size={11} color={colors.textSecondary} />
                  <Text style={styles.showAllText}>Mostrar menos</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                {collapsedSessions.upcoming.length > 0 && (
                  <>
                    <Text style={styles.groupLabel}>Próximos</Text>
                    {collapsedSessions.upcoming.map((session) => renderSessionCard(session))}
                  </>
                )}
                {collapsedSessions.past.length > 0 && (
                  <>
                    <Text style={styles.groupLabel}>Recentes</Text>
                    {collapsedSessions.past.map((session) => renderSessionCard(session))}
                  </>
                )}
                {hiddenCount > 0 && (
                  <TouchableOpacity
                    style={styles.showAllBtn}
                    onPress={() => setShowAllSessions(true)}
                    accessibilityRole="button"
                  >
                    <FontAwesome5 name="chevron-down" size={11} color={colors.textSecondary} />
                    <Text style={styles.showAllText}>Ver todos os {sessions.length} encontros</Text>
                  </TouchableOpacity>
                )}
              </>
            )}

            {/* Catequizandos */}
            <View style={[styles.sectionHead, { marginTop: 18 }]}>
              <Text style={styles.sectionTitle} accessibilityRole="header">Catequizandos</Text>
              <View style={styles.headBtns}>
                <TouchableOpacity
                  style={[styles.newBtn, { backgroundColor: colors.warningFill }]}
                  onPress={() => void openFees()}
                  accessibilityRole="button"
                >
                  <FontAwesome5 name="coins" size={11} color={colors.onFill} />
                  <Text style={[styles.newBtnText, { color: colors.onFill }]}>Taxas</Text>
                </TouchableOpacity>
                {activeStudents.length > 0 && (
                  <TouchableOpacity style={styles.newBtn} onPress={openBatch} accessibilityRole="button">
                    <FontAwesome5 name="users" size={11} color={colors.onPrimary} />
                    <Text style={styles.newBtnText}>Parecer em lote</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
            <Text style={styles.emptyLine}>Toque no catequizando para ver/escrever o parecer.</Text>
            {activeStudents.length > 8 && (
              <TextInput
                style={[styles.input, { marginBottom: 8 }]}
                value={studentFilter}
                onChangeText={setStudentFilter}
                placeholder={`Buscar entre ${activeStudents.length} catequizandos...`}
                placeholderTextColor={colors.textTertiary}
                autoCapitalize="none"
              />
            )}
            {filteredStudents.length === 0 && studentFilter.trim() !== '' && (
              <Text style={styles.emptyLine}>Nenhum catequizando com esse nome.</Text>
            )}
            {filteredStudents.map((student) => (
              <TouchableOpacity
                key={student.enrollmentId}
                style={styles.studentRow}
                activeOpacity={0.75}
                onPress={() => void openAssessments(student.enrollmentId, student.member.fullName)}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.studentName} numberOfLines={1}>
                    {student.member.fullName}
                    {student.status === 'COMPLETED' ? ' · Concluído' : ''}
                  </Text>
                  {student.pendingDocuments ? (
                    <Text style={styles.studentPending} numberOfLines={1}>
                      Pendente: {student.pendingDocuments}
                    </Text>
                  ) : null}
                  {(student.submittedDocs ?? 0) > 0 ? (
                    <Text style={styles.studentPending} numberOfLines={1}>
                      {student.submittedDocs === 1
                        ? '1 documento aguardando conferência (no painel web)'
                        : `${student.submittedDocs} documentos aguardando conferência (no painel web)`}
                    </Text>
                  ) : null}
                </View>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Enviar aviso à família de ${student.member.fullName}`}
                  hitSlop={8}
                  onPress={() => {
                    setNoticeText('');
                    setNoticeTarget({ enrollmentId: student.enrollmentId, name: student.member.fullName });
                  }}
                >
                  <FontAwesome5 name="envelope" size={14} color={colors.textSecondary} />
                </TouchableOpacity>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Conversa com a família de ${student.member.fullName}`}
                  hitSlop={8}
                  style={{ marginLeft: 10, flexDirection: 'row', alignItems: 'center', gap: 3 }}
                  onPress={() => router.push(`/catechesis/chat/${student.enrollmentId}` as never)}
                >
                  <FontAwesome5
                    name="comments"
                    size={14}
                    color={student.unreadMessages ? colors.primary : colors.textSecondary}
                  />
                  {student.unreadMessages ? (
                    <Text style={{ fontSize: FONT_SIZE.badge, fontWeight: '800', color: colors.primary }}>{student.unreadMessages}</Text>
                  ) : null}
                </TouchableOpacity>
                <Text
                  style={[
                    styles.studentRate,
                    student.attendanceRate !== null && student.attendanceRate < 60
                      ? { color: colors.error }
                      : null,
                  ]}
                >
                  {student.attendanceRate === null ? '—' : `${student.attendanceRate}%`}
                </Text>
              </TouchableOpacity>
            ))}
          </>
        )}
      </ScrollView>

      {/* Gerar agenda */}
      <Modal visible={showAgenda} animationType={slideAnimation} onRequestClose={() => setShowAgenda(false)}>
        <View style={[styles.safe, { paddingTop: insets.top }]}>
          <View style={styles.header}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Fechar" style={styles.headerBtn} onPress={() => setShowAgenda(false)} hitSlop={10}>
              <FontAwesome5 name="times" size={18} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Gerar agenda</Text>
            <View style={styles.headerBtn} />
          </View>
          <ScrollView
            contentContainerStyle={styles.scroll}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
          >
            <Text style={styles.subtitle}>
              Cria um encontro em cada{' '}
              {report?.class?.weekday !== null && report?.class?.weekday !== undefined
                ? WEEKDAYS[report.class.weekday].toLowerCase()
                : 'dia da turma'}{' '}
              do período. Feriados já vêm desmarcados; dias que já têm encontro são pulados. As famílias recebem um
              único aviso-resumo.
            </Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>Início (dd/mm/aaaa)</Text>
                <TextInput
                  style={styles.input}
                  value={agendaFrom}
                  onChangeText={(text) => {
                    setAgendaFrom(maskBrDate(text));
                    setAgendaDates({});
                  }}
                  placeholder="01/02/2026"
                  placeholderTextColor={colors.textTertiary}
                  keyboardType="number-pad"
                  maxLength={10}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>Fim (dd/mm/aaaa)</Text>
                <TextInput
                  style={styles.input}
                  value={agendaTo}
                  onChangeText={(text) => {
                    setAgendaTo(maskBrDate(text));
                    setAgendaDates({});
                  }}
                  placeholder="30/11/2026"
                  placeholderTextColor={colors.textTertiary}
                  keyboardType="number-pad"
                  maxLength={10}
                />
              </View>
            </View>
            <TouchableOpacity style={styles.gridBtn} onPress={buildAgendaPreview}>
              <FontAwesome5 name="search" size={12} color={colors.primary} />
              <Text style={styles.gridBtnText}>Gerar prévia</Text>
            </TouchableOpacity>
            {Object.keys(agendaDates).length > 0 && (
              <>
                <Text style={styles.groupLabel}>
                  {Object.values(agendaDates).filter(Boolean).length} de {Object.keys(agendaDates).length} datas
                  marcadas · toque para marcar/desmarcar
                </Text>
                {Object.keys(agendaDates)
                  .sort()
                  .map((iso) => {
                    const checked = agendaDates[iso];
                    const holiday = holidayLabel(iso);
                    return (
                      <TouchableOpacity
                        key={iso}
                        style={[styles.callRow, checked && styles.callPresent]}
                        activeOpacity={0.8}
                        accessibilityRole="button"
                        accessibilityState={{ selected: checked }}
                        onPress={() => setAgendaDates((prev) => ({ ...prev, [iso]: !prev[iso] }))}
                      >
                        <Text style={styles.callName} numberOfLines={1}>
                          {isoToBr(iso)}
                          {holiday ? `  🎉 ${holiday}` : ''}
                        </Text>
                        <Text style={styles.callMark}>{checked ? '✓' : '·'}</Text>
                      </TouchableOpacity>
                    );
                  })}
                <TouchableOpacity
                  style={[styles.primaryBtn, generatingAgenda && { opacity: 0.6 }]}
                  disabled={generatingAgenda}
                  onPress={() => void handleGenerateAgenda()}
                >
                  <Text style={styles.primaryBtnText}>
                    {generatingAgenda
                      ? 'Criando...'
                      : `Criar ${countLabel(Object.values(agendaDates).filter(Boolean).length, 'encontro', 'encontros')}`}
                  </Text>
                </TouchableOpacity>
              </>
            )}
            <View style={{ height: insets.bottom + 24 }} />
          </ScrollView>
        </View>
      </Modal>

      {/* Planejar temas */}
      <Modal visible={showTopics} animationType={slideAnimation} onRequestClose={() => setShowTopics(false)}>
        <View style={[styles.safe, { paddingTop: insets.top }]}>
          <View style={styles.header}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Fechar" style={styles.headerBtn} onPress={() => setShowTopics(false)} hitSlop={10}>
              <FontAwesome5 name="times" size={18} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Planejar temas</Text>
            <View style={styles.headerBtn} />
          </View>
          <ScrollView
            contentContainerStyle={styles.scroll}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
          >
            <Text style={styles.subtitle}>
              {Object.values(topicsDraft).filter((topic) => topic.trim()).length} de {Object.keys(topicsDraft).length}{' '}
              encontros futuros com tema. Só o que você alterar é salvo.
            </Text>
            {sessionGroups.upcoming
              .filter((session) => session.id in topicsDraft)
              .map((session, index) => (
                <View key={session.id} style={[styles.topicRow, index === 0 && styles.topicRowNext]}>
                  <Text style={styles.topicDate}>
                    {dateLabel(session.date)}
                    {index === 0 ? ' · próximo' : ''}
                  </Text>
                  <TextInput
                    style={styles.topicInput}
                    value={topicsDraft[session.id] ?? ''}
                    onChangeText={(text) => setTopicsDraft((prev) => ({ ...prev, [session.id]: text }))}
                    placeholder="Tema do encontro"
                    placeholderTextColor={colors.textTertiary}
                    maxLength={120}
                  />
                </View>
              ))}
            <TouchableOpacity
              style={[styles.primaryBtn, savingTopics && { opacity: 0.6 }]}
              disabled={savingTopics}
              onPress={() => void handleSaveTopics()}
            >
              <Text style={styles.primaryBtnText}>{savingTopics ? 'Salvando...' : 'Salvar temas'}</Text>
            </TouchableOpacity>
            <View style={{ height: insets.bottom + 24 }} />
          </ScrollView>
        </View>
      </Modal>

      {/* Avisos enviados */}
      <Modal visible={showNotices} animationType={slideAnimation} onRequestClose={() => setShowNotices(false)}>
        <View style={[styles.safe, { paddingTop: insets.top }]}>
          <View style={styles.header}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Fechar" style={styles.headerBtn} onPress={() => setShowNotices(false)} hitSlop={10}>
              <FontAwesome5 name="times" size={18} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Avisos enviados</Text>
            <View style={styles.headerBtn} />
          </View>
          <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
            {notices === null ? (
              <ActivityIndicator color={colors.primary} style={{ marginTop: 24 }} />
            ) : notices.length === 0 ? (
              <Text style={styles.emptyLine}>Nenhum aviso enviado às famílias ainda.</Text>
            ) : (
              notices.map((notice, index) => (
                <View key={`${notice.sentAt}-${index}`} style={styles.noticeCard}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                    <Text style={styles.noticeTitle} numberOfLines={2}>
                      {notice.title}
                    </Text>
                    <Text style={styles.noticeMeta}>
                      {new Date(notice.sentAt).toLocaleString('pt-BR', {
                        day: '2-digit',
                        month: '2-digit',
                        year: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </Text>
                  </View>
                  <Text style={styles.noticeBody}>{notice.body}</Text>
                  <Text style={styles.noticeKind}>{NOTICE_KIND[notice.kind] ?? 'aviso da turma'}</Text>
                </View>
              ))
            )}
            <View style={{ height: insets.bottom + 24 }} />
          </ScrollView>
        </View>
      </Modal>

      {/* Novo encontro */}
      <Modal visible={showNewSession} transparent animationType={fadeAnimation} onRequestClose={() => setShowNewSession(false)}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Pressable style={styles.modalOverlay} onPress={() => setShowNewSession(false)}>
            <Pressable style={styles.modalCard} onPress={() => {}}>
              <Text style={styles.modalTitle} accessibilityRole="header">Novo encontro</Text>
              <Text style={styles.fieldLabel}>Data (dd/mm/aaaa)</Text>
              <TextInput
                style={styles.input}
                value={newDate}
                onChangeText={(text) => setNewDate(maskBrDate(text))}
                placeholder="23/08/2026"
                placeholderTextColor={colors.textTertiary}
                keyboardType="number-pad"
                maxLength={10}
              />
              <Text style={styles.fieldLabel}>Tema (opcional)</Text>
              <TextInput
                style={styles.input}
                value={newTopic}
                onChangeText={setNewTopic}
                placeholder="Ex.: Parábolas de Jesus"
                placeholderTextColor={colors.textTertiary}
              />
              <TouchableOpacity
                style={[styles.primaryBtn, creating && { opacity: 0.6 }]}
                disabled={creating}
                onPress={() => void handleCreateSession()}
              >
                <Text style={styles.primaryBtnText}>
                  {creating ? 'Criando...' : 'Criar e fazer a chamada'}
                </Text>
              </TouchableOpacity>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      {/* Aviso às famílias */}
      <Modal visible={showNotify} transparent animationType={fadeAnimation} onRequestClose={() => setShowNotify(false)}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Pressable style={styles.modalOverlay} onPress={() => setShowNotify(false)}>
            <Pressable style={styles.modalCard} onPress={() => {}}>
              <Text style={styles.modalTitle} accessibilityRole="header">Avisar as famílias</Text>
              <Text style={styles.fieldLabel}>
                A mensagem chega por notificação aos catequizandos e responsáveis da turma.
              </Text>
              <TextInput
                style={[styles.input, { minHeight: 90, textAlignVertical: 'top' }]}
                value={notifyText}
                onChangeText={setNotifyText}
                placeholder="Ex.: Domingo o encontro será na capela. Trazer a Bíblia!"
                placeholderTextColor={colors.textTertiary}
                multiline
                maxLength={500}
              />
              <TouchableOpacity
                style={[styles.primaryBtn, notifying && { opacity: 0.6 }]}
                disabled={notifying}
                onPress={() => void handleNotifyFamilies()}
              >
                <Text style={styles.primaryBtnText}>{notifying ? 'Enviando...' : 'Enviar aviso'}</Text>
              </TouchableOpacity>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      {/* Recusar com motivo */}
      <Modal visible={!!rejectTarget} transparent animationType={fadeAnimation} onRequestClose={() => setRejectTarget(null)}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Pressable style={styles.modalOverlay} onPress={() => setRejectTarget(null)}>
            <Pressable style={styles.modalCard} onPress={() => {}}>
              <Text style={styles.modalTitle} accessibilityRole="header">
                Recusar inscrição · {rejectTarget?.name ?? ''}
              </Text>
              <Text style={styles.fieldLabel}>
                Motivo (opcional — a família vê no card e no aviso)
              </Text>
              <TextInput
                style={[styles.input, { minHeight: 80, textAlignVertical: 'top' }]}
                value={rejectReason}
                onChangeText={setRejectReason}
                placeholder="Ex.: turma incompatível com a idade — procure a turma infantil"
                placeholderTextColor={colors.textTertiary}
                multiline
                maxLength={300}
              />
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: colors.errorFill }, rejecting && { opacity: 0.6 }]}
                disabled={rejecting}
                onPress={() => void submitReject()}
                accessibilityRole="button"
              >
                <Text style={[styles.primaryBtnText, { color: colors.onFill }]}>
                  {rejecting ? 'Recusando...' : 'Recusar inscrição'}
                </Text>
              </TouchableOpacity>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      {/* Aviso a UMA família */}
      <Modal visible={!!noticeTarget} transparent animationType={fadeAnimation} onRequestClose={() => setNoticeTarget(null)}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Pressable style={styles.modalOverlay} onPress={() => setNoticeTarget(null)}>
            <Pressable style={styles.modalCard} onPress={() => {}}>
              <Text style={styles.modalTitle} accessibilityRole="header">
                Avisar a família · {noticeTarget?.name ?? ''}
              </Text>
              <TextInput
                style={[styles.input, { minHeight: 90, textAlignVertical: 'top' }]}
                value={noticeText}
                onChangeText={setNoticeText}
                placeholder="Ex.: Notamos as faltas do João — está tudo bem? Podemos ajudar?"
                placeholderTextColor={colors.textTertiary}
                multiline
                maxLength={500}
              />
              <TouchableOpacity
                style={[styles.primaryBtn, sendingNotice && { opacity: 0.6 }]}
                disabled={sendingNotice}
                onPress={() => void submitNotice()}
              >
                <Text style={styles.primaryBtnText}>{sendingNotice ? 'Enviando...' : 'Enviar aviso'}</Text>
              </TouchableOpacity>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      {/* Taxas (leitura) */}
      <Modal visible={!!feesView} transparent animationType={fadeAnimation} onRequestClose={() => setFeesView(null)}>
        <Pressable style={styles.modalOverlay} onPress={() => setFeesView(null)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <Text style={styles.modalTitle} accessibilityRole="header">Taxas da turma</Text>
            <ScrollView style={{ maxHeight: 420 }} showsVerticalScrollIndicator={false}>
              {(feesView ?? []).map((fee) => (
                <View key={fee.id} style={{ marginBottom: 14 }}>
                  <Text style={styles.sessionDate}>
                    {fee.description} · {formatBRL(fee.amount)}
                  </Text>
                  <Text style={styles.sessionMeta}>
                    Arrecadado {formatBRL(fee.collected)} · {countLabel(fee.paidCount, 'pago', 'pagos')} ·{' '}
                    {countLabel(fee.waivedCount, 'isento', 'isentos')} · {countLabel(fee.pendingCount, 'pendente', 'pendentes')}
                    {(fee.othersCount ?? 0) > 0
                      ? ` · +${formatBRL(fee.othersCollected ?? 0)} de quem saiu da turma`
                      : ''}
                  </Text>
                  {fee.students.map((student) => (
                    <View key={student.enrollmentId} style={styles.attendanceRowLike}>
                      <Text style={styles.attendanceDateLike}>{student.fullName}</Text>
                      <Text
                        style={{
                          fontSize: FONT_SIZE.caption,
                          fontWeight: '800',
                          color:
                            student.status === 'PAID'
                              ? colors.success
                              : student.status === 'WAIVED'
                                ? colors.textTertiary
                                : colors.warning,
                        }}
                      >
                        {student.status === 'PAID' ? 'Pago' : student.status === 'WAIVED' ? 'Isento' : 'Pendente'}
                      </Text>
                    </View>
                  ))}
                </View>
              ))}
              <Text style={styles.sessionMeta}>Registrar pagamento/isenção é na área da coordenação (web).</Text>
            </ScrollView>
            <TouchableOpacity style={[styles.primaryBtn, { marginTop: 10 }]} onPress={() => setFeesView(null)}>
              <Text style={styles.primaryBtnText}>Fechar</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Parecer em lote */}
      <Modal visible={showBatch} animationType={slideAnimation} onRequestClose={() => setShowBatch(false)}>
        <View style={[styles.safe, { paddingTop: insets.top }]}>
          <View style={styles.header}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Fechar" style={styles.headerBtn} onPress={() => setShowBatch(false)} hitSlop={10}>
              <FontAwesome5 name="times" size={18} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Parecer em lote</Text>
            <View style={styles.headerBtn} />
          </View>
          <ScrollView
            contentContainerStyle={styles.scroll}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
          >
            <Text style={styles.subtitle}>
              O mesmo período, conceito e texto valem para todos os selecionados — quem já tem
              parecer no período terá o texto substituído. Toque nos nomes para marcar/desmarcar.
            </Text>
            {activeStudents.map((student) => {
              const selected = !!batchSelected[student.enrollmentId];
              return (
                <TouchableOpacity
                  key={student.enrollmentId}
                  style={[styles.callRow, selected && styles.callPresent]}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() =>
                    setBatchSelected((prev) => ({ ...prev, [student.enrollmentId]: !prev[student.enrollmentId] }))
                  }
                >
                  <Text style={styles.callName} numberOfLines={1}>
                    {student.member.fullName}
                    {student.status === 'COMPLETED' ? ' · Concluído' : ''}
                  </Text>
                  <Text style={styles.callMark}>{selected ? '✓ Incluído' : '·'}</Text>
                </TouchableOpacity>
              );
            })}

            <Text style={styles.fieldLabel}>Período *</Text>
            <TextInput
              style={styles.input}
              value={batchPeriod}
              onChangeText={setBatchPeriod}
              placeholder="1º semestre 2026"
              placeholderTextColor={colors.textTertiary}
            />
            <Text style={styles.fieldLabel}>Conceito (opcional)</Text>
            <View style={styles.ratingRow}>
              {(Object.keys(RATING_LABELS) as CatechesisRating[]).map((value) => (
                <TouchableOpacity
                  key={value}
                  style={[styles.ratingChip, batchRating === value && styles.ratingChipSelected]}
                  onPress={() => setBatchRating(batchRating === value ? null : value)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: batchRating === value }}
                  accessibilityLabel={`Conceito ${RATING_LABELS[value]}`}
                >
                  <Text
                    style={[styles.ratingChipText, batchRating === value && { color: colors.onPrimary }]}
                    numberOfLines={1}
                  >
                    {RATING_LABELS[value]}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={styles.fieldLabel}>Parecer * (as famílias veem no app)</Text>
            <TextInput
              style={[styles.input, { minHeight: 110, textAlignVertical: 'top' }]}
              value={batchNotes}
              onChangeText={setBatchNotes}
              placeholder="Como a turma caminhou neste período..."
              placeholderTextColor={colors.textTertiary}
              multiline
              maxLength={2000}
            />
            <TouchableOpacity
              style={[styles.primaryBtn, savingBatch && { opacity: 0.6 }]}
              disabled={savingBatch}
              onPress={() => void handleSaveBatch()}
              accessibilityRole="button"
            >
              <Text style={styles.primaryBtnText}>
                {savingBatch
                  ? 'Salvando...'
                  : `Salvar para ${countLabel(Object.values(batchSelected).filter(Boolean).length, 'catequizando', 'catequizandos')}`}
              </Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      </Modal>

      {/* Parecer por período */}
      <Modal
        visible={!!assessTarget}
        animationType={slideAnimation}
        onRequestClose={() => setAssessTarget(null)}
      >
        <View style={[styles.safe, { paddingTop: insets.top }]}>
          <View style={styles.header}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Fechar" style={styles.headerBtn} onPress={() => setAssessTarget(null)} hitSlop={10}>
              <FontAwesome5 name="times" size={18} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle} numberOfLines={1}>
              Parecer · {assessTarget?.fullName ?? ''}
            </Text>
            <View style={styles.headerBtn} />
          </View>
          <ScrollView
            contentContainerStyle={styles.scroll}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
          >
            {assessList.length === 0 ? (
              <Text style={styles.emptyLine}>Nenhum parecer registrado ainda.</Text>
            ) : (
              assessList.map((assessment) => (
                <View key={assessment.id} style={styles.assessCard}>
                  <Text style={styles.assessPeriod}>
                    {assessment.period}
                    {assessment.rating ? ` · ${RATING_LABELS[assessment.rating]}` : ''}
                  </Text>
                  <Text style={styles.assessNotes}>{assessment.notes}</Text>
                </View>
              ))
            )}

            <Text style={[styles.sectionTitle, { marginTop: 16, marginBottom: 8 }]} accessibilityRole="header">
              Novo parecer
            </Text>
            <Text style={styles.fieldLabel}>Período *</Text>
            <TextInput
              style={styles.input}
              value={assessPeriod}
              onChangeText={setAssessPeriod}
              placeholder="1º semestre 2026"
              placeholderTextColor={colors.textTertiary}
            />
            <Text style={styles.fieldLabel}>Conceito (opcional)</Text>
            <View style={styles.ratingRow}>
              {(Object.keys(RATING_LABELS) as CatechesisRating[]).map((value) => (
                <TouchableOpacity
                  key={value}
                  style={[styles.ratingChip, assessRating === value && styles.ratingChipSelected]}
                  onPress={() => setAssessRating(assessRating === value ? null : value)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: assessRating === value }}
                  accessibilityLabel={`Conceito ${RATING_LABELS[value]}`}
                >
                  <Text
                    style={[styles.ratingChipText, assessRating === value && { color: colors.onPrimary }]}
                    numberOfLines={1}
                  >
                    {RATING_LABELS[value]}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={styles.fieldLabel}>Parecer * (a família vê no app)</Text>
            <TextInput
              style={[styles.input, { minHeight: 110, textAlignVertical: 'top' }]}
              value={assessNotes}
              onChangeText={setAssessNotes}
              placeholder="Como o catequizando caminhou neste período..."
              placeholderTextColor={colors.textTertiary}
              multiline
              maxLength={2000}
            />
            <TouchableOpacity
              style={[styles.primaryBtn, savingAssess && { opacity: 0.6 }]}
              disabled={savingAssess}
              onPress={() => void handleSaveAssessment()}
              accessibilityRole="button"
            >
              <Text style={styles.primaryBtnText}>{savingAssess ? 'Salvando...' : 'Salvar parecer'}</Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      </Modal>

      {/* Chamada */}
      <Modal
        visible={!!attendance}
        animationType={slideAnimation}
        onRequestClose={closeAttendance}
      >
        <View style={[styles.safe, { paddingTop: insets.top }]}>
          <View style={styles.header}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Fechar" style={styles.headerBtn} onPress={closeAttendance} hitSlop={10}>
              <FontAwesome5 name="times" size={18} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle} accessibilityRole="header">
              Chamada · {attendance ? dateLabel(attendance.date) : ''}
            </Text>
            <View style={styles.headerBtn} />
          </View>
          <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
            {attendanceIsFuture && attendance && (
              <Notice
                tone="warning"
                message={`Este encontro ainda não aconteceu (${dateLabel(attendance.date)}). Faça a chamada no dia do encontro.`}
                style={{ marginBottom: 12 }}
              />
            )}
            <Text
              style={styles.subtitle}
              accessibilityLabel="Toque no nome para mudar: presente, atrasado, ausente, falta justificada ou sem marcação."
            >
              Toque no nome para alternar: presente ✓ → atrasado 🕒 → ausente ✗ → falta justificada → limpar
            </Text>
            {(attendance?.students ?? []).map((student) => {
              const mark = marks[student.enrollmentId] ?? null;
              const visual = markVisual(mark);
              const hasCert = !!certAttached[student.enrollmentId];
              const unsaved = mark !== (initialMarks[student.enrollmentId] ?? null);
              const name = student.member.fullName;
              return (
                <View
                  key={student.enrollmentId}
                  style={[
                    styles.callRow,
                    styles.callRowSplit,
                    mark === 'present' && styles.callPresent,
                    mark === 'late' && styles.callLate,
                    mark === 'absent' && styles.callAbsent,
                    mark === 'justified' && styles.callJustified,
                  ]}
                >
                  <TouchableOpacity
                    style={styles.callToggle}
                    activeOpacity={0.8}
                    onPress={() =>
                      setMarks((prev) => ({
                        ...prev,
                        [student.enrollmentId]: nextMark(prev[student.enrollmentId] ?? null),
                      }))
                    }
                    accessibilityRole="button"
                    accessibilityLabel={`${name}: ${mark === null ? 'sem marcação' : visual.label}${unsaved ? ', não salvo' : ''}`}
                    accessibilityHint="Toque para mudar"
                  >
                    <Text style={styles.callName} numberOfLines={1}>
                      {name}
                    </Text>
                    <Text style={styles.callMark}>
                      {visual.icon} {visual.label}
                    </Text>
                  </TouchableOpacity>
                  {mark === 'justified' && (
                    <TouchableOpacity
                      style={[styles.callClip, !!certUploading && certUploading !== student.enrollmentId && { opacity: 0.5 }]}
                      hitSlop={8}
                      disabled={!!certUploading}
                      onPress={() => setCertFor(student.enrollmentId)}
                      accessibilityRole="button"
                      accessibilityState={{ busy: certUploading === student.enrollmentId, disabled: !!certUploading }}
                      accessibilityLabel={
                        certUploading === student.enrollmentId
                          ? `Enviando o atestado de ${name}`
                          : hasCert
                            ? `Atestado de ${name} anexado. Trocar o arquivo`
                            : `Anexar atestado de ${name}`
                      }
                    >
                      {certUploading === student.enrollmentId ? (
                        <ActivityIndicator size="small" color={colors.primary} />
                      ) : (
                        <FontAwesome5 name="paperclip" size={13} color={hasCert ? colors.primary : colors.textSecondary} />
                      )}
                      <Text style={[styles.callClipText, hasCert && { color: colors.primary }]}>
                        {certUploading === student.enrollmentId ? 'Enviando…' : hasCert ? 'atestado anexado' : 'atestado'}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              );
            })}
            <TouchableOpacity
              style={[styles.primaryBtn, savingAttendance && { opacity: 0.6 }, { marginTop: 14 }]}
              disabled={savingAttendance}
              onPress={() => void handleSaveAttendance()}
              accessibilityRole="button"
            >
              <Text style={styles.primaryBtnText}>
                {savingAttendance ? 'Salvando...' : 'Salvar chamada'}
              </Text>
            </TouchableOpacity>
          </ScrollView>
          {/* Dentro do Modal da chamada: no iOS um Modal só abre por cima do que está visível */}
          <ChoiceSheet
            visible={certFor !== null}
            onClose={() => setCertFor(null)}
            title="Anexar atestado"
            message="Fotografe, escolha da galeria ou anexe um PDF (até 8 MB)."
            options={(() => {
              const enrollmentId = certFor;
              const pick = (source: UploadSource) => () => {
                if (enrollmentId) void attachCertificate(enrollmentId, source);
              };
              return [
                { label: 'Tirar foto', icon: 'camera', onPress: pick('camera') },
                { label: 'Escolher da galeria', icon: 'images', onPress: pick('gallery') },
                { label: 'Arquivo PDF', icon: 'file-pdf', onPress: pick('file') },
              ];
            })()}
          />
        </View>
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
    headerSub: { fontSize: FONT_SIZE.caption, color: colors.textSecondary },
    scroll: { padding: 16, paddingBottom: 40 },
    subtitle: { fontSize: 13, color: colors.textSecondary, marginBottom: 12 },

    kpiRow: { flexDirection: 'row', gap: 10, marginBottom: 18 },
    kpi: {
      flex: 1,
      backgroundColor: colors.card,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 12,
      alignItems: 'center',
    },
    kpiValue: { fontSize: 20, fontWeight: '800', color: colors.text },
    teamRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      backgroundColor: colors.card,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 12,
      paddingVertical: 9,
      marginTop: -8,
      marginBottom: 16,
    },
    teamText: { flex: 1, fontSize: FONT_SIZE.caption, color: colors.textSecondary, lineHeight: 18 },
    kpiLabel: { fontSize: FONT_SIZE.badge, color: colors.textSecondary, marginTop: 2, textTransform: 'uppercase' },

    sectionHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 8,
    },
    sectionTitle: { fontSize: 16, fontWeight: '800', color: colors.text },
    headBtns: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, flexShrink: 1 },
    newBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.primary,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 7,
      minHeight: 44,
    },
    newBtnText: { color: colors.onPrimary, fontSize: FONT_SIZE.caption, fontWeight: '700' },
    emptyLine: { fontSize: 13, color: colors.textSecondary, fontStyle: 'italic', marginBottom: 8 },

    sessionCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      backgroundColor: colors.card,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 12,
      marginBottom: 8,
    },
    sessionDate: { fontSize: 14, fontWeight: '700', color: colors.text },
    groupLabel: {
      fontSize: FONT_SIZE.badge,
      fontWeight: '800',
      color: colors.textTertiary,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
      marginBottom: 6,
      marginTop: 2,
    },
    showAllBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      minHeight: 44,
      paddingVertical: 10,
      borderWidth: 1.5,
      borderColor: colors.border,
      borderStyle: 'dashed',
      borderRadius: 12,
      marginTop: 2,
    },
    showAllText: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
    sessionMeta: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, marginTop: 2 },

    pendingCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: colors.card,
      borderRadius: 12,
      borderWidth: 1.5,
      borderColor: colors.warning,
      paddingHorizontal: 12,
      paddingVertical: 10,
      marginBottom: 8,
    },
    decisionBtn: {
      width: 44,
      height: 44,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    chatBtn: {
      minWidth: 44,
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
    },
    studentRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 9,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    studentName: { fontSize: 14.5, color: colors.text, fontWeight: '600' },
    studentPending: { fontSize: FONT_SIZE.caption, color: colors.warning, marginTop: 1 },
    studentRate: { fontSize: 14, fontWeight: '700', color: colors.textSecondary },

    modalOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.45)',
      justifyContent: 'center',
      padding: 24,
    },
    modalCard: {
      backgroundColor: colors.card,
      borderRadius: 16,
      padding: 18,
      gap: 6,
    },
    modalTitle: { fontSize: 17, fontWeight: '800', color: colors.text, marginBottom: 6 },
    fieldLabel: { fontSize: FONT_SIZE.caption, fontWeight: '700', color: colors.textSecondary, marginTop: 6 },
    input: {
      borderWidth: 1,
      borderColor: colors.inputBorder,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: colors.text,
      fontSize: 15,
      backgroundColor: colors.surface,
    },
    primaryBtn: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 13,
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 12,
    },
    primaryBtnText: { color: colors.onPrimary, fontSize: 15, fontWeight: '800' },

    attendanceRowLike: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      paddingVertical: 7,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    attendanceDateLike: { flex: 1, fontSize: 13.5, color: colors.text },
    assessCard: {
      backgroundColor: colors.card,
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
    ratingRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4, marginBottom: 4 },
    ratingChip: {
      borderWidth: 1.5,
      borderColor: colors.inputBorder,
      borderRadius: 999,
      paddingHorizontal: 11,
      paddingVertical: 6,
      minHeight: 40,
      justifyContent: 'center',
    },
    ratingChipSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
    ratingChipText: { fontSize: FONT_SIZE.caption, fontWeight: '700', color: colors.textSecondary },

    callRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      backgroundColor: colors.card,
      borderRadius: 12,
      borderWidth: 1.5,
      borderColor: colors.border,
      paddingHorizontal: 14,
      paddingVertical: 13,
      marginBottom: 8,
    },
    callPresent: { borderColor: colors.success },
    callLate: { borderColor: colors.warning },
    callAbsent: { borderColor: colors.error },
    // Falta justificada: âmbar tracejado — diferente da falta "seca"
    callJustified: { borderColor: colors.warning, borderStyle: 'dashed' },
    callName: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
    callMark: { fontSize: 13.5, fontWeight: '700', color: colors.textSecondary },
    // Chamada: a linha tem dois toques (mudar a marcação e anexar atestado)
    callRowSplit: { paddingVertical: 0 },
    callToggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 13 },
    callClip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 4, minHeight: 44 },
    callClipText: { fontSize: FONT_SIZE.badge, fontWeight: '700', color: colors.textSecondary },
    gridBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      borderWidth: 1.5,
      borderColor: colors.primary,
      borderRadius: 10,
      paddingVertical: 9,
      marginBottom: 10,
    },
    gridBtnText: { fontSize: 13.5, fontWeight: '700', color: colors.primary },

    // Ferramentas da turma (chips)
    toolRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
    toolChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      borderRadius: 999,
      paddingHorizontal: 12,
      paddingVertical: 7,
      minHeight: 44,
    },
    toolChipText: { fontSize: FONT_SIZE.caption, fontWeight: '700', color: colors.text },
    topicRow: {
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      padding: 10,
      marginBottom: 8,
      gap: 6,
    },
    topicRowNext: { borderColor: colors.primary, borderWidth: 1.5 },
    topicDate: { fontSize: FONT_SIZE.caption, fontWeight: '800', color: colors.textSecondary },
    topicInput: {
      borderWidth: 1,
      borderColor: colors.inputBorder,
      borderRadius: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
      color: colors.text,
      fontSize: 14.5,
      backgroundColor: colors.surface,
    },
    noticeCard: {
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      padding: 12,
      marginBottom: 8,
      gap: 4,
    },
    noticeTitle: { flex: 1, fontSize: 14, fontWeight: '800', color: colors.text },
    noticeMeta: { fontSize: FONT_SIZE.caption, color: colors.textTertiary, fontWeight: '600' },
    noticeBody: { fontSize: 13.5, color: colors.textSecondary, lineHeight: 19 },
    noticeKind: { alignSelf: 'flex-start', fontSize: FONT_SIZE.badge, fontWeight: '700', color: colors.primary, marginTop: 2 },
  });
