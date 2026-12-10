import React, { useCallback, useEffect, useRef, useState } from 'react';
import { TITHE_HIDDEN } from '../../src/config/storeRules';
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  TouchableOpacity,
  Modal,
  ScrollView,
  Pressable,
  Alert,
  Linking,
  AppState,
} from 'react-native';
// SafeAreaView da safe-area-context: o do react-native só vale no iOS (no Android
// com edge-to-edge o topo ficava sob o relógio/bateria)
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { useAuth } from '../../src/context/AuthContext';
import {
  descreverRecorrencia,
  ehMensal,
  rotuloCurto,
} from '../../src/utils/recorrencia';
import { getCoordinatorOverview, CoordinatorOverview } from '../../src/services/pastoralService';
import { useCommunity } from '../../src/context/CommunityContext';
import {
  getFamilyCatechesisChangedAt,
  getMyCatechesisClasses,
  getMyFamilyCatechesis,
  isConsentPending,
} from '../../src/services/catechesisService';
import { CATECHESIS_CONSENT_TEXT } from '../../src/constants/catechesisConsent';
import { useColors } from '../../src/context/ThemeContext';
import { useNotifications } from '../../src/context/NotificationContext';
import { useEntitlements, usePlanLock } from '../../src/context/EntitlementsContext';
import {
  haveMassSuspensionsChanged,
  isForegroundRescheduleDue,
  markNotificationsRescheduled,
} from '../../src/services/notificationService';
import { useFocusedInterval } from '../../src/hooks/useFocusedInterval';
import UserAvatar from '../../src/components/UserAvatar';
import { getDisabledMobileFeatures } from '../../src/services/settingsService';
import { FontAwesome5 } from '@expo/vector-icons';
import { getUpcomingEvents, Event, getEventTypeLabel, getEventTypeColor } from '../../src/services/eventService';
import { getTodayLiturgy, LiturgyData, LiturgyReading } from '../../src/services/liturgyService';
import { track, useTrackScreen } from '../../src/services/analytics';
import {
  getMassSchedules,
  getFavoriteMassSchedules,
  addFavoriteMassSchedule,
  removeFavoriteMassSchedule,
  getFixedOccurrencesBetween,
  canManageScheduleCancellations,
  FixedOccurrence,
} from '../../src/services/massScheduleService';
import { aoVivo, horaDe, intervalo } from '../../src/utils/aoVivo';
import { MassSchedule } from '../../src/types';
import {
  chaveDaquiA,
  chaveDoDia,
  diaMes,
  juntarLista,
  motivoCurto,
  proximaOcorrenciaValida,
  suspensaoNoDia,
  suspensoesDe,
} from '../../src/utils/suspensoes';
import { formatDateBR, formatDateTimeBR } from '../../src/utils/dateUtils';
import { dataCivilComHora, formatarDataCivil } from '../../src/utils/dataCivil';
import {
  ClergyMessage,
  getClergyMessages,
  getAudienceLabel,
} from '../../src/services/clergyMessageService';

// Saudação conforme o horário
function greetingByHour(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Bom dia';
  if (h < 18) return 'Boa tarde';
  return 'Boa noite';
}

function firstNameOf(name?: string): string {
  return (name || '').trim().split(/\s+/)[0] || 'Fiel';
}

function initialsOf(name?: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase();
}

const SHORT_DAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

/**
 * Separa o texto de uma leitura em versículos, para exibir um por linha.
 * Detecta o número do versículo (início/espaço + dígitos colados na palavra).
 * Para textos sem numeração (salmos com "—"), quebra por linha/estrofe.
 */
function splitIntoVerses(text?: string): { num?: string; text: string }[] {
  const trimmed = (text || '').replace(/\r/g, '').trim();
  if (!trimmed) return [];
  const tokens = trimmed.split(/(?:^|\s)(\d{1,3})(?=[^\s\d])/);
  const verses: { num?: string; text: string }[] = [];
  if (tokens[0] && tokens[0].trim()) verses.push({ text: tokens[0].trim() });
  for (let i = 1; i < tokens.length; i += 2) {
    const t = (tokens[i + 1] || '').trim();
    if (t) verses.push({ num: tokens[i], text: t });
  }
  // Sem versículos numerados (ex.: salmo): quebra por linha ou por "—".
  if (verses.length <= 1) {
    const lines = trimmed
      .split(/\n+|(?=—\s)/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length > 1) return lines.map((t) => ({ text: t }));
  }
  return verses;
}



/**
 * Evento de dia inteiro — mesmo critério do backend (isAllDayEvent, R3#47):
 * começa à meia-noite local e termina à meia-noite de OUTRO dia, ou dura 24 h
 * ou mais; sem fim, só se não for Missa — Missa às 00:00 sem fim é a Missa do
 * Galo, que tem hora ("00:00", não "Dia todo").
 */
function isAllDayEvent(event: { type?: string | null; startDate: string; endDate?: string | null }): boolean {
  const start = new Date(event.startDate);
  if (Number.isNaN(start.getTime())) return false;
  const end = event.endDate ? new Date(event.endDate) : null;
  if (end && Number.isNaN(end.getTime())) return false;
  if (end && end.getTime() - start.getTime() >= 24 * 60 * 60 * 1000) return true;
  const startsMidnight = start.getHours() === 0 && start.getMinutes() === 0;
  if (!startsMidnight) return false;
  if (!end) return event.type !== 'MASS';
  return end.getHours() === 0 && end.getMinutes() === 0 && end.toDateString() !== start.toDateString();
}

/**
 * Ocorrência mais próxima entre os horários fixos (semanais + especiais).
 * Pula as datas suspensas ("não haverá") — mandar o fiel para uma missa que
 * não vai acontecer é pior do que mostrar a seguinte.
 */
function nextFixedOccurrence(
  schedules: MassSchedule[],
  from: Date,
): { date: Date; schedule: MassSchedule } | null {
  let best: { date: Date; schedule: MassSchedule } | null = null;
  for (const s of schedules) {
    let date: Date;
    if (s.isSpecial && s.specialDate) {
      // specialDate é só-dia (00:00Z): new Date() dela cai no dia ANTERIOR em
      // Brasília — monta a data civil + hora no horário local (A20)
      const especial = dataCivilComHora(s.specialDate, s.time);
      if (!especial) continue;
      date = especial;
      if (date.getTime() < from.getTime()) continue; // especial no passado
      if (suspensaoNoDia(s, chaveDoDia(date))) continue; // especial suspensa
    } else {
      // Respeita a recorrência: "1º e 3º sábado" não é "todo sábado", e a
      // missa de data fixa nem tem dia da semana. Null = sem ocorrência à
      // vista, e aí o horário simplesmente não concorre.
      const proxima = proximaOcorrenciaValida(s, s.time, from);
      if (!proxima) continue;
      date = proxima;
    }
    if (!best || date.getTime() < best.date.getTime()) best = { date, schedule: s };
  }
  return best;
}

/**
 * Missas de hoje que foram suspensas e o fiel precisa saber: as favoritas
 * (o dia todo) e qualquer outra que ainda não passou do horário.
 */
function suspensasDeHoje(
  schedules: MassSchedule[],
  favoritos: Set<string>,
  now: Date,
): { schedule: MassSchedule; reason: string | null }[] {
  const hoje = chaveDoDia(now);
  const agora = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return schedules
    .map((s) => ({ s, c: suspensaoNoDia(s, hoje) }))
    .filter(({ s, c }) => !!c && (favoritos.has(s.id) || (s.time || '') >= agora))
    .sort((a, b) => (a.s.time || '').localeCompare(b.s.time || ''))
    .map(({ s, c }) => ({ schedule: s, reason: c?.reason ?? null }));
}

export default function HomeScreen() {
  const { user } = useAuth();

  // Pendências da coordenação (Onda 4) — só para quem coordena
  const isCoordinatorRole = ['PASTORAL_COORDINATOR', 'COMMUNITY_COORDINATOR', 'PARISH_ADMIN', 'DIOCESAN_ADMIN', 'SYSTEM_ADMIN'].includes(
    String(user?.role ?? ''),
  );
  const { activeCommunityId, activeCommunityName, isSecondaryActive, links, setActiveCommunity } =
    useCommunity();
  useTrackScreen('screen_home');

  const [overview, setOverview] = useState<CoordinatorOverview | null>(null);
  useEffect(() => {
    if (!isCoordinatorRole) {
      setOverview(null);
      return;
    }
    let cancelled = false;
    getCoordinatorOverview(activeCommunityId).then((data) => {
      if (!cancelled) setOverview(data);
    });
    return () => {
      cancelled = true;
    };
  }, [isCoordinatorRole, activeCommunityId]);
  const colors = useColors();
  const router = useRouter();
  const { rescheduleEventNotifications } = useNotifications();
  // Lembretes dos favoritos ao voltar ao primeiro plano (R3#55): suspensões
  // novas ("não haverá") e a janela de avisos avulsos se renovam sem precisar
  // fechar o app — no máximo 1 vez a cada 6 h. A abertura já reagenda (contexto).
  const rescheduleRef = useRef(rescheduleEventNotifications);
  rescheduleRef.current = rescheduleEventNotifications;
  useEffect(() => {
    markNotificationsRescheduled();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || !isForegroundRescheduleDue()) return;
      markNotificationsRescheduled();
      rescheduleRef.current().catch(() => undefined);
    });
    return () => subscription.remove();
  }, []);
  // "Não haverá" marcado (ou desfeito) no dia: se as suspensões dos favoritos
  // mudaram desde o último agendamento, refaz os lembretes NA HORA — as 6 h
  // acima deixariam o aviso de uma missa suspensa hoje disparar.
  const rescheduleIfSuspensionsChanged = useCallback((favorites: MassSchedule[]) => {
    if (!haveMassSuspensionsChanged(favorites)) return;
    markNotificationsRescheduled();
    rescheduleRef.current().catch(() => undefined);
  }, []);
  const [nextMass, setNextMass] = useState<Event | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [upcomingEvents, setUpcomingEvents] = useState<Event[]>([]);
  const [isLoadingUpcoming, setIsLoadingUpcoming] = useState(true);
  const [liturgy, setLiturgy] = useState<LiturgyData | null>(null);
  const [isLoadingLiturgy, setIsLoadingLiturgy] = useState(true);
  const [expandedReadings, setExpandedReadings] = useState<Record<string, boolean>>({});
  const [isLiturgyModalVisible, setIsLiturgyModalVisible] = useState(false);
  // Telemetria: a liturgia completa abre num modal do Início
  useEffect(() => {
    if (isLiturgyModalVisible) track('screen_liturgy', { communityId: activeCommunityId ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLiturgyModalVisible]);
  const [showCommunityPicker, setShowCommunityPicker] = useState(false);
  const [catechesisClassCount, setCatechesisClassCount] = useState(0);
  // Matrículas da família com o termo da catequese ainda sem resposta (M8)
  const [consentPendingCount, setConsentPendingCount] = useState(0);
  const [massSchedules, setMassSchedules] = useState<MassSchedule[]>([]);
  const [favoriteMassScheduleIds, setFavoriteMassScheduleIds] = useState<string[]>([]);
  const [isLoadingMassSchedules, setIsLoadingMassSchedules] = useState(true);
  const [upcomingEventsError, setUpcomingEventsError] = useState(false);
  // Tocar em "tentar de novo" (B30) incrementa e refaz a busca
  const [upcomingReloadKey, setUpcomingReloadKey] = useState(0);
  const [massSchedulesError, setMassSchedulesError] = useState(false);
  const [liturgyError, setLiturgyError] = useState(false);

  // Palavra do Pastor (mensagens do clero)
  const [clergyMessages, setClergyMessages] = useState<ClergyMessage[]>([]);
  const [isLoadingClergy, setIsLoadingClergy] = useState(true);
  const [clergyFromCache, setClergyFromCache] = useState(false);
  const [clergyError, setClergyError] = useState(false);
  const [clergyReloadKey, setClergyReloadKey] = useState(0);

  // Confissão (horário fixo, grátis): ao lado das missas, com filtro próprio
  const [confessionSchedules, setConfessionSchedules] = useState<MassSchedule[]>([]);
  const [fixedTab, setFixedTab] = useState<'MASS' | 'CONFESSION'>('MASS');
  // Ocorrências de HOJE em andamento (servidor novo: `happeningNow`), por horário
  const [liveToday, setLiveToday] = useState<Record<string, FixedOccurrence>>({});
  // A consulta do "agora" já respondeu para a comunidade em foco: passa a ser
  // ela (renovada a cada 60 s) quem diz o que está em andamento — o campo
  // `happeningNow` da lista de horários fica velho com a tela aberta
  const [liveLoaded, setLiveLoaded] = useState(false);
  const [massReloadKey, setMassReloadKey] = useState(0);

  /**
   * Recursos que dependem do plano da comunidade. Bloqueado = o bloco SOME do
   * Início (ou vira estado calmo) — nunca "verifique sua conexão". Horários
   * fixos (missa, confissão), mapa e liturgia não passam por aqui: são grátis.
   * Servidor atual (sem bloqueio) nunca responde PLAN_REQUIRED: nada muda.
   */
  const { isLockedFor } = useEntitlements();
  const { locked: eventsLocked, track: trackEventsPlan } = usePlanLock('events', {
    communityId: activeCommunityId,
    onRecheck: () => setUpcomingReloadKey((key) => key + 1),
  });
  const { locked: clergyLocked, track: trackClergyPlan } = usePlanLock('clergy-messages', {
    communityId: activeCommunityId,
    onRecheck: () => setClergyReloadKey((key) => key + 1),
  });
  // Dízimo é de nível PARÓQUIA (libera se qualquer comunidade da paróquia tem
  // plano): isLockedFor nunca o esconde antes da hora — quem decide é o 403 da
  // própria tela do dízimo (estado calmo lá)
  // No iOS o dízimo fica escondido (src/config/storeRules.ts)
  const titheLocked = TITHE_HIDDEN || isLockedFor('tithe', activeCommunityId);
  const prayerLocked = isLockedFor('prayer-requests', activeCommunityId);
  const catechesisLocked = isLockedFor('catechesis', activeCommunityId);
  const dashboardLocked = isLockedFor('dashboard', activeCommunityId);

  useEffect(() => {
    const loadClergyMessages = async () => {
      setIsLoadingClergy(true);
      setClergyError(false);
      try {
        const { messages, fromCache } = await getClergyMessages(5, activeCommunityId);
        setClergyMessages(messages.slice(0, 3));
        setClergyFromCache(fromCache);
        trackClergyPlan(null);
      } catch (error) {
        setClergyMessages([]);
        // Palavra Pastoral fora do plano da comunidade: o bloco some, sem erro
        if (!trackClergyPlan(error)) {
          console.error('Erro ao carregar Palavra do Pastor:', error);
          setClergyError(true);
        }
      } finally {
        setIsLoadingClergy(false);
      }
    };
    loadClergyMessages();
    // Recarrega ao logar (user.id) E ao trocar de comunidade (communityId),
    // senão a Palavra Pastoral fica presa na comunidade anterior.
  }, [user?.id, user?.communityId, activeCommunityId, clergyReloadKey]);

  useEffect(() => {
    if (!activeCommunityId) {
      setIsLoading(false);
      setIsLoadingUpcoming(false);
      setIsLoadingMassSchedules(false);
      return;
    }

    const loadUpcomingEvents = async () => {
      setIsLoading(true);
      setIsLoadingUpcoming(true);
      setUpcomingEventsError(false);
      try {
        const events = await getUpcomingEvents(activeCommunityId, 10);
        setUpcomingEvents(events.slice(0, 3));
        setNextMass(events.find((event) => event.type === 'MASS') || null);
        trackEventsPlan(null);
      } catch (error) {
        // Sem dados novos, nada de evento antigo (de outra comunidade) na tela
        setUpcomingEvents([]);
        setNextMass(null);
        // Eventos fora do plano da comunidade: "Próxima celebração" segue só
        // com os horários fixos e o bloco "Próximos eventos" some — sem erro
        if (!trackEventsPlan(error)) {
          console.error('Erro ao carregar próximos eventos:', error);
          setUpcomingEventsError(true);
        }
      } finally {
        setIsLoading(false);
        setIsLoadingUpcoming(false);
      }
    };

    loadUpcomingEvents();
  }, [activeCommunityId, upcomingReloadKey]);

  // Horários fixos (grátis): missas + confissões, favoritos e o que está
  // acontecendo agora. Cada consulta por conta própria — favoritos ou "agora"
  // com erro não derrubam a lista.
  const fixedCommunityRef = useRef<string | null>(null);
  fixedCommunityRef.current = activeCommunityId ?? null;
  const fixedLoadedAt = useRef(0);

  const loadLiveToday = useCallback(async (communityId: string) => {
    try {
      // O backend exige `to` DEPOIS de `from` (from = to dava 400 "Período
      // inválido" a cada carga): pede hoje→amanhã e fica só com o que está em
      // andamento — `happeningNow` (decidido no fuso da comunidade) só vale
      // para a ocorrência de hoje.
      const occurrences = await getFixedOccurrencesBetween(communityId, chaveDaquiA(0), chaveDaquiA(1));
      if (fixedCommunityRef.current !== communityId) return;
      const live: Record<string, FixedOccurrence> = {};
      occurrences.filter(aoVivo).forEach((occurrence) => {
        live[occurrence.massScheduleId] = occurrence;
      });
      setLiveToday(live);
      setLiveLoaded(true);
    } catch {
      // sem a consulta, só não aparece o selo "Acontecendo agora"
    }
  }, []);

  const loadMassSchedules = useCallback(
    async (communityId: string, silent = false) => {
      fixedLoadedAt.current = Date.now();
      if (!silent) {
        setIsLoadingMassSchedules(true);
        setMassSchedulesError(false);
      }
      void loadLiveToday(communityId);
      try {
        const schedules = await getMassSchedules(communityId);
        if (fixedCommunityRef.current !== communityId) return;
        setMassSchedules(schedules.filter((schedule) => schedule.type === 'MASS'));
        setConfessionSchedules(schedules.filter((schedule) => schedule.type === 'CONFESSION'));
        setMassSchedulesError(false);
        try {
          const favorites = await getFavoriteMassSchedules();
          if (fixedCommunityRef.current === communityId) {
            setFavoriteMassScheduleIds(favorites.map((favorite) => favorite.id));
          }
          rescheduleIfSuspensionsChanged(favorites);
        } catch (error) {
          console.error('Erro ao carregar favoritos dos horários fixos:', error);
        }
      } catch (error) {
        console.error('Erro ao carregar horários fixos:', error);
        // Atualização silenciosa com erro: fica o que já estava na tela
        if (!silent && fixedCommunityRef.current === communityId) setMassSchedulesError(true);
      } finally {
        if (!silent && fixedCommunityRef.current === communityId) setIsLoadingMassSchedules(false);
      }
    },
    [loadLiveToday, rescheduleIfSuspensionsChanged],
  );

  useEffect(() => {
    setLiveToday({});
    setLiveLoaded(false);
    if (!activeCommunityId) {
      return;
    }
    void loadMassSchedules(activeCommunityId);
  }, [activeCommunityId, massReloadKey, loadMassSchedules]);

  // De volta ao Início (ou ao app): renova o "Acontecendo agora" e as
  // suspensões sem piscar a tela — no máximo 1 vez por minuto
  const refreshFixedIfStale = useCallback(() => {
    if (Date.now() - fixedLoadedAt.current < 60_000) return;
    const communityId = fixedCommunityRef.current;
    if (!communityId) {
      // Sem comunidade (favoritos vindos do mapa): só confere se alguma
      // suspensão dos favoritos mudou, para refazer os lembretes
      fixedLoadedAt.current = Date.now();
      getFavoriteMassSchedules().then(rescheduleIfSuspensionsChanged).catch(() => undefined);
      return;
    }
    void loadMassSchedules(communityId, true);
  }, [loadMassSchedules, rescheduleIfSuspensionsChanged]);
  useFocusEffect(
    useCallback(() => {
      refreshFixedIfStale();
    }, [refreshFixedIfStale]),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshFixedIfStale();
    });
    return () => subscription.remove();
  }, [refreshFixedIfStale]);
  // Com o Início aberto: a cada 60 s refaz só a consulta leve do "agora" (a
  // confissão que começou ou terminou aparece sem sair da tela). Para ao
  // perder o foco e em segundo plano.
  useFocusedInterval(() => {
    const communityId = fixedCommunityRef.current;
    if (communityId) void loadLiveToday(communityId);
  }, 60_000);

  useEffect(() => {
    const loadLiturgy = async () => {
      setIsLoadingLiturgy(true);
      setLiturgyError(false);
      try {
        const data = await getTodayLiturgy();
        setLiturgy(data);
        setExpandedReadings({});
        setIsLiturgyModalVisible(false);
      } catch (error) {
        console.error('Erro ao carregar liturgia do dia:', error);
        setLiturgyError(true);
      } finally {
        setIsLoadingLiturgy(false);
      }
    };

    loadLiturgy();
  }, []);


  const styles = createStyles(colors);
  const normalizeText = (value?: string) => {
    if (!value) {
      return '';
    }

    return value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  };

  const getLiturgicalColor = (colorName?: string) => {
    if (!colorName) {
      return colors.border;
    }

    const colorMap: { [key: string]: string } = {
      verde: '#2ecc71',
      vermelho: '#e74c3c',
      roxo: '#8e44ad',
      branco: '#ecf0f1',
      rosa: '#fd79a8',
      preto: '#2d3436',
    };

    const key = colorName.trim().toLowerCase();
    return colorMap[key] || colors.border;
  };

  const dayLabels = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

  const getDayLabel = (dayOfWeek: number) => {
    return dayLabels[dayOfWeek] || 'Dia';
  };

  const favoriteMassScheduleSet = new Set(favoriteMassScheduleIds);
  // Aba em uso: sem missa cadastrada, a comunidade que só tem confissão abre nela
  const activeFixedTab: 'MASS' | 'CONFESSION' =
    confessionSchedules.length === 0 ? 'MASS' : massSchedules.length === 0 ? 'CONFESSION' : fixedTab;
  const visibleFixedSchedules = activeFixedTab === 'CONFESSION' ? confessionSchedules : massSchedules;
  const allMassSchedulesFavorited =
    visibleFixedSchedules.length > 0 &&
    visibleFixedSchedules.every((schedule) => favoriteMassScheduleSet.has(schedule.id));

  /** Acontecendo agora? O servidor decide (campo do horário ou da ocorrência de hoje). */
  const isLiveNow = (schedule: MassSchedule) =>
    liveLoaded ? !!liveToday[schedule.id] : schedule.happeningNow === true;
  /** Fim conhecido do horário: o informado pela equipe ou, em andamento, o da ocorrência. */
  const liveEndOf = (schedule: MassSchedule) =>
    intervalo(schedule.time, schedule.endTime) !== schedule.time
      ? String(schedule.endTime).slice(0, 5)
      : horaDe(liveToday[schedule.id]?.end);
  const fixedTitleOf = (schedule: MassSchedule) =>
    schedule.notes || (schedule.type === 'CONFESSION' ? 'Confissão' : 'Santa Missa');

  const handleToggleMassScheduleFavorite = async (schedule: MassSchedule) => {
    const isFavorite = favoriteMassScheduleSet.has(schedule.id);
    setFavoriteMassScheduleIds((prev) =>
      isFavorite ? prev.filter((id) => id !== schedule.id) : [...prev, schedule.id]
    );

    try {
      if (isFavorite) {
        await removeFavoriteMassSchedule(schedule.id);
      } else {
        await addFavoriteMassSchedule(schedule.id);
      }
      await rescheduleEventNotifications();
    } catch (error) {
      setFavoriteMassScheduleIds((prev) =>
        isFavorite ? [...prev, schedule.id] : prev.filter((id) => id !== schedule.id)
      );
      Alert.alert('Erro', 'Não foi possível atualizar seus favoritos.');
    }
  };

  const handleToggleAllMassSchedules = async () => {
    if (visibleFixedSchedules.length === 0) {
      return;
    }

    const previousFavorites = favoriteMassScheduleIds;

    if (allMassSchedulesFavorited) {
      const idsToRemove = new Set(visibleFixedSchedules.map((schedule) => schedule.id));
      setFavoriteMassScheduleIds(previousFavorites.filter((id) => !idsToRemove.has(id)));

      try {
        await Promise.all(
          Array.from(idsToRemove).map((id) => removeFavoriteMassSchedule(id))
        );
        await rescheduleEventNotifications();
      } catch (error) {
        setFavoriteMassScheduleIds(previousFavorites);
        Alert.alert('Erro', 'Não foi possível remover os favoritos.');
      }
      return;
    }

    const idsToAdd = visibleFixedSchedules
      .filter((schedule) => !favoriteMassScheduleSet.has(schedule.id))
      .map((schedule) => schedule.id);

    setFavoriteMassScheduleIds(Array.from(new Set([...previousFavorites, ...idsToAdd])));

    try {
      await Promise.all(idsToAdd.map((id) => addFavoriteMassSchedule(id)));
      await rescheduleEventNotifications();
    } catch (error) {
      setFavoriteMassScheduleIds(previousFavorites);
      Alert.alert('Erro', 'Não foi possível favoritar todos os horários.');
    }
  };


  // Próxima celebração = a mais próxima entre o próximo evento-missa e a próxima
  // ocorrência das missas fixas (agenda semanal).
  const nextCelebration = (() => {
    const now = new Date();
    const candidates: { start: Date; title: string; location?: string; isFixed: boolean; isAllDay?: boolean }[] = [];
    if (nextMass) {
      const d = new Date(nextMass.startDate);
      if (!Number.isNaN(d.getTime())) {
        candidates.push({
          start: d,
          title: nextMass.title,
          location: nextMass.location,
          isFixed: false,
          isAllDay: isAllDayEvent(nextMass),
        });
      }
    }
    const fixed = nextFixedOccurrence(massSchedules, now);
    if (fixed) {
      candidates.push({
        start: fixed.date,
        title: fixed.schedule.notes || 'Santa Missa',
        location: activeCommunityName ?? user?.community?.name,
        isFixed: true,
      });
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.start.getTime() - b.start.getTime());
    return candidates[0];
  })();

  // Missa fixa de hoje suspensa ("não haverá"): aviso bem visível na Próxima celebração
  const todaySuspended = suspensasDeHoje(
    [...massSchedules, ...confessionSchedules],
    favoriteMassScheduleSet,
    new Date(),
  );

  // Missa/confissão em andamento agora (servidor novo): destaque no topo
  const liveNow = [...massSchedules, ...confessionSchedules].filter(isLiveNow);

  const renderLiveNow = () => {
    if (liveNow.length === 0) return null;
    return (
      <View style={styles.liveBox} accessible accessibilityRole="text">
        <FontAwesome5 name="dot-circle" size={15} color={colors.success} style={{ marginTop: 3 }} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={styles.liveBoxKicker}>Acontecendo agora</Text>
          {liveNow.map((schedule) => {
            const fim = liveEndOf(schedule);
            return (
              <Text key={schedule.id} style={styles.liveBoxText}>
                {fixedTitleOf(schedule)} · {fim ? `${schedule.time}–${fim}` : `desde ${schedule.time}`}
              </Text>
            );
          })}
        </View>
      </View>
    );
  };

  const renderSuspendedToday = () => {
    if (todaySuspended.length === 0) return null;
    return (
      <View style={styles.suspendedBox} accessibilityRole="alert">
        <FontAwesome5 name="exclamation-circle" size={17} color={colors.error} style={{ marginTop: 2 }} />
        <View style={{ flex: 1, gap: 4 }}>
          {todaySuspended.map(({ schedule, reason }) => {
            const motivo = motivoCurto(reason);
            return (
              <Text key={schedule.id} style={styles.suspendedText}>
                {schedule.type === 'CONFESSION'
                  ? 'Hoje não haverá o atendimento de Confissão das '
                  : 'Hoje não haverá a Missa das '}
                {schedule.time}
                {schedule.notes ? ` (${schedule.notes})` : ''}
                {motivo ? ` — ${motivo}` : ''}
              </Text>
            );
          })}
        </View>
      </View>
    );
  };

  const renderNextMass = () => {
    if ((isLoading || isLoadingMassSchedules) && !nextCelebration) {
      return <ActivityIndicator size="small" color={colors.primary} />;
    }

    if (!nextCelebration) {
      // Só falha DOS HORÁRIOS vira aviso aqui (com "tentar de novo"). Eventos
      // fora do plano ou com erro não tiram a próxima celebração do fiel.
      if (massSchedulesError) {
        return (
          <TouchableOpacity
            onPress={() => setMassReloadKey((key) => key + 1)}
            accessibilityRole="button"
            accessibilityLabel="Tentar carregar os horários de novo"
          >
            <Text style={styles.errorText}>Não foi possível carregar os horários — toque para tentar de novo.</Text>
          </TouchableOpacity>
        );
      }
      return (
        <>
          {renderLiveNow()}
          {renderSuspendedToday()}
          <Text style={styles.infoText}>Nenhuma missa programada para sua comunidade.</Text>
        </>
      );
    }

    const { start, title, location, isFixed, isAllDay } = nextCelebration;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const diffDays = Math.round((new Date(start).setHours(0, 0, 0, 0) - startOfToday.getTime()) / 86400000);
    const relative = diffDays === 0 ? 'Hoje' : diffDays === 1 ? 'Amanhã' : `Em ${diffDays} dias`;

    return (
      <>
      {renderLiveNow()}
      {renderSuspendedToday()}
      <TouchableOpacity
        style={styles.nextMassCard}
        activeOpacity={0.85}
        onPress={() => router.push('/(tabs)/calendar' as never)}
      >
        <View style={styles.nextMassDateBox}>
          <Text style={styles.nextMassDay}>{format(start, 'dd')}</Text>
          <Text style={styles.nextMassMonth}>{format(start, 'MMM', { locale: ptBR }).toUpperCase()}</Text>
        </View>
        <View style={styles.nextMassInfo}>
          <View style={styles.nextMassBadge}>
            <FontAwesome5 name="clock" size={10} color={colors.primary} />
            <Text style={styles.nextMassBadgeText}>{relative} · {isAllDay ? 'Dia todo' : format(start, 'HH:mm')}</Text>
          </View>
          <Text style={styles.nextMassTitle} numberOfLines={2}>{title}</Text>
          <View style={styles.nextMassMetaRow}>
            <FontAwesome5 name={isFixed ? 'church' : 'map-marker-alt'} size={11} color={colors.textTertiary} />
            <Text style={styles.nextMassMeta} numberOfLines={1}>
              {isFixed ? `Missa fixa${location ? ` · ${location}` : ''}` : location || 'A definir'}
            </Text>
          </View>
        </View>
        <FontAwesome5 name="chevron-right" size={14} color={colors.textTertiary} />
      </TouchableOpacity>
      </>
    );
  };

  /** Linha de suspensão de um horário: "Hoje não haverá…" / "Suspensa em 02/10 e 09/10". */
  const suspensionLine = (schedule: MassSchedule): { text: string; strong: boolean } | null => {
    const lista = suspensoesDe(schedule);
    if (lista.length === 0) return null;
    const hoje = chaveDaquiA(0);
    const amanha = chaveDaquiA(1);
    const perto = lista.find((c) => c.date === hoje) || lista.find((c) => c.date === amanha);
    if (perto) {
      const motivo = motivoCurto(perto.reason);
      return {
        text: `${perto.date === hoje ? 'Hoje' : 'Amanhã'} não haverá${motivo ? ` — ${motivo}` : ''}`,
        strong: true,
      };
    }
    const datas = lista.map((c) => diaMes(c.date));
    const texto = datas.length > 4 ? `${datas.slice(0, 4).join(', ')} e mais ${datas.length - 4}` : juntarLista(datas);
    return { text: `Suspensa em ${texto}`, strong: false };
  };

  const renderMassSchedules = () => {
    if (isLoadingMassSchedules) {
      return <ActivityIndicator size="small" color={colors.primary} />;
    }

    if (massSchedulesError) {
      return (
        <TouchableOpacity
          onPress={() => setMassReloadKey((key) => key + 1)}
          accessibilityRole="button"
          accessibilityLabel="Tentar carregar os horários de novo"
        >
          <Text style={styles.errorText}>Não foi possível carregar os horários — toque para tentar de novo.</Text>
        </TouchableOpacity>
      );
    }

    if (massSchedules.length === 0 && confessionSchedules.length === 0) {
      return <Text style={styles.infoText}>Nenhum horário fixo cadastrado.</Text>;
    }

    return (
      <View style={styles.massScheduleList}>
        {confessionSchedules.length > 0 && massSchedules.length > 0 ? (
          <View style={styles.fixedTabs} accessibilityRole="tablist">
            {([
              { key: 'MASS', label: 'Missas' },
              { key: 'CONFESSION', label: 'Confissões' },
            ] as const).map((tab) => {
              const active = activeFixedTab === tab.key;
              const hasLive = (tab.key === 'CONFESSION' ? confessionSchedules : massSchedules).some(isLiveNow);
              return (
                <Pressable
                  key={tab.key}
                  style={[styles.fixedTab, active && styles.fixedTabActive]}
                  onPress={() => setFixedTab(tab.key)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={hasLive ? `${tab.label}, acontecendo agora` : tab.label}
                >
                  {hasLive ? <View style={styles.fixedTabDot} /> : null}
                  <Text style={[styles.fixedTabText, active && styles.fixedTabTextActive]}>{tab.label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {visibleFixedSchedules.map((schedule) => {
          const isFavorite = favoriteMassScheduleSet.has(schedule.id);
          const live = isLiveNow(schedule);
          return (
            <View key={schedule.id} style={[styles.massItem, isFavorite && styles.massItemFav]}>
              <View style={styles.massTimeBlock}>
                <Text style={styles.massTimeDay}>{rotuloCurto(schedule)}</Text>
                <Text style={styles.massTimeHour}>{schedule.time}</Text>
              </View>
              <View style={styles.massItemInfo}>
                <Text style={styles.massItemTitle} numberOfLines={2}>
                  {fixedTitleOf(schedule)}
                </Text>
                <Text style={styles.massItemDay}>
                  {descreverRecorrencia(schedule)}
                  {intervalo(schedule.time, schedule.endTime) !== schedule.time
                    ? ` · ${intervalo(schedule.time, schedule.endTime)}`
                    : ''}
                  {ehMensal(schedule) ? ' · uma vez por mês' : ''}
                </Text>
                {live ? (
                  <View style={styles.liveBadge} accessible accessibilityLabel="Acontecendo agora">
                    <View style={styles.liveDot} />
                    <Text style={styles.liveBadgeText}>
                      Acontecendo agora{liveEndOf(schedule) ? ` · até ${liveEndOf(schedule)}` : ''}
                    </Text>
                  </View>
                ) : null}
                {schedule.isSpecial && schedule.specialDate ? (
                  <Text style={styles.massScheduleSpecial}>
                    Especial: {formatarDataCivil(schedule.specialDate)}
                  </Text>
                ) : null}
                {(() => {
                  const linha = suspensionLine(schedule);
                  if (!linha) return null;
                  return linha.strong ? (
                    <View style={styles.massSuspendedBadge}>
                      <Text style={styles.massSuspendedBadgeText} numberOfLines={2}>
                        {linha.text}
                      </Text>
                    </View>
                  ) : (
                    <Text style={styles.massSuspendedLine}>{linha.text}</Text>
                  );
                })()}
              </View>
              <Pressable
                style={styles.massScheduleFavoriteButton}
                onPress={() => handleToggleMassScheduleFavorite(schedule)}
                accessibilityRole="button"
                accessibilityLabel={isFavorite ? 'Remover favorito' : 'Adicionar favorito'}
                hitSlop={8}
              >
                <FontAwesome5
                  name="star"
                  size={17}
                  solid={isFavorite}
                  color={isFavorite ? colors.highlight : colors.textTertiary}
                />
              </Pressable>
            </View>
          );
        })}
      </View>
    );
  };

  const renderLiturgy = () => {
    if (isLoadingLiturgy) {
      return <ActivityIndicator size="small" color={colors.primary} />;
    }

    if (liturgyError) {
      return <Text style={styles.errorText}>Não foi possível carregar a liturgia. Verifique sua conexão.</Text>;
    }

    if (!liturgy) {
      return <Text style={styles.infoText}>Liturgia não disponível no momento.</Text>;
    }

    const liturgicalColor = getLiturgicalColor(liturgy.liturgicalColor);
    const gospelText = liturgy.gospel?.text?.trim() || '';
    const isFallback = normalizeText(gospelText).includes('liturgia nao disponivel');

    const readingItems: { key: string; label: string; reading?: LiturgyReading }[] = [
      { key: 'first', label: '1a Leitura', reading: liturgy.firstReading },
      { key: 'psalm', label: 'Salmo', reading: liturgy.psalm },
      { key: 'second', label: '2a Leitura', reading: liturgy.secondReading },
      { key: 'gospel', label: 'Evangelho', reading: liturgy.gospel },
    ];

    const availableReadings = readingItems.filter((item) => {
      const reference = item.reading?.reference?.trim();
      const text = item.reading?.text?.trim();
      return Boolean(reference || text);
    });

    const hasAnyText = availableReadings.some((item) => Boolean(item.reading?.text?.trim()));
    const canOpenModal = hasAnyText && !isFallback;

    const toggleReading = (key: string) => {
      setExpandedReadings((prev) => ({
        ...prev,
        [key]: !prev[key],
      }));
    };

    const renderReadingCard = (item: { key: string; label: string; reading?: LiturgyReading }) => {
      if (!item.reading) {
        return null;
      }

      const reference = item.reading.reference?.trim();
      const text = item.reading.text?.trim();

      if (!reference && !text) {
        return null;
      }

      const isExpanded = Boolean(expandedReadings[item.key]);
      const canExpand = Boolean(text);

      const headerContent = (
        <>
          <View style={styles.liturgyReadingTitleGroup}>
            <Text style={styles.liturgyReadingTitle}>{item.label}</Text>
            {reference ? (
              <Text style={styles.liturgyReadingReference}>{reference}</Text>
            ) : null}
          </View>
          {canExpand ? (
            <FontAwesome5
              name={isExpanded ? 'chevron-up' : 'chevron-down'}
              size={12}
              color={colors.textSecondary}
            />
          ) : (
            <Text style={styles.liturgyReadingMuted}>Sem texto</Text>
          )}
        </>
      );

      return (
        <View key={item.key} style={styles.liturgyReadingCard}>
          {canExpand ? (
            <Pressable
              style={styles.liturgyReadingHeader}
              onPress={(event) => {
                event.stopPropagation();
                toggleReading(item.key);
              }}
              accessibilityRole="button"
              accessibilityLabel={`Alternar ${item.label}`}
            >
              {headerContent}
            </Pressable>
          ) : (
            <View style={styles.liturgyReadingHeader}>{headerContent}</View>
          )}
          {isExpanded && text ? (
            <Text style={styles.liturgyReadingText} numberOfLines={4}>
              {text}
            </Text>
          ) : null}
        </View>
      );
    };

    const renderModalReading = (item: { key: string; label: string; reading?: LiturgyReading }) => {
      if (!item.reading) {
        return null;
      }

      const reference = item.reading.reference?.trim();
      const text = item.reading.text?.trim();

      if (!reference && !text) {
        return null;
      }

      const verses = splitIntoVerses(text);

      return (
        <View key={item.key} style={styles.modalReadingSection}>
          <Text style={styles.modalReadingTitle}>
            {item.label}{reference ? ` · ${reference}` : ''}
          </Text>
          {verses.length > 0 ? (
            verses.map((v, i) => (
              <Text key={i} style={styles.modalVerse}>
                {v.num ? <Text style={styles.modalVerseNum}>{v.num} </Text> : null}
                {v.text}
              </Text>
            ))
          ) : (
            <Text style={styles.modalReadingMuted}>Texto não disponível.</Text>
          )}
        </View>
      );
    };

    return (
      <Pressable
        style={styles.liturgyCard}
        onPress={() => setIsLiturgyModalVisible(true)}
        disabled={!canOpenModal}
        accessibilityRole={canOpenModal ? 'button' : undefined}
        accessibilityLabel={canOpenModal ? 'Abrir liturgia completa' : undefined}
      >
        <View style={styles.liturgyHeader}>
          <View style={styles.liturgyTitleRow}>
            <View style={[styles.liturgyColorDot, { backgroundColor: liturgicalColor }]} />
            <Text style={styles.liturgyTitle}>{liturgy.liturgy}</Text>
          </View>
          {isFallback && (
            <View style={styles.liturgyFallbackBadge}>
              <Text style={styles.liturgyFallbackText}>Indisponível</Text>
            </View>
          )}
        </View>
        <Text style={styles.liturgyMeta}>
          {formatDateBR(liturgy.date)} - Cor: {liturgy.liturgicalColor}
        </Text>

        {isFallback && gospelText ? (
          <Text style={styles.liturgyFallbackMessage}>{gospelText}</Text>
        ) : (
          <>
            {availableReadings.length > 0 ? (
              <View style={styles.liturgyReadings}>
                {availableReadings.map(renderReadingCard)}
              </View>
            ) : (
              <Text style={styles.liturgyFallbackMessage}>Leituras não disponíveis.</Text>
            )}
            {canOpenModal && (
              <View style={styles.liturgyCta}>
                <FontAwesome5 name="book-open" size={13} color={colors.primary} />
                <Text style={styles.liturgyCtaText}>Ler liturgia completa</Text>
                <FontAwesome5 name="chevron-right" size={11} color={colors.primary} />
              </View>
            )}
          </>
        )}

        <Modal
          visible={isLiturgyModalVisible}
          transparent={true}
          animationType="slide"
          onRequestClose={() => setIsLiturgyModalVisible(false)}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.modalContent}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>Liturgia do Dia</Text>
                <TouchableOpacity
                  onPress={() => setIsLiturgyModalVisible(false)}
                  accessibilityLabel="Fechar modal"
                >
                  <FontAwesome5 name="times" size={16} color={colors.text} />
                </TouchableOpacity>
              </View>
              <Text style={styles.modalSubtitle}>{liturgy.liturgy}</Text>
              <Text style={styles.modalMeta}>
                {formatDateBR(liturgy.date)} - Cor: {liturgy.liturgicalColor}
              </Text>
              <ScrollView showsVerticalScrollIndicator={false}>
                {availableReadings.map(renderModalReading)}
              </ScrollView>
            </View>
          </View>
        </Modal>
      </Pressable>
    );
  };

  const renderUpcomingEvents = () => {
    if (isLoadingUpcoming) {
      return <ActivityIndicator size="small" color={colors.primary} />;
    }

    // Falha de rede/API não é "não há eventos" (B30)
    if (upcomingEventsError) {
      return (
        <TouchableOpacity
          onPress={() => setUpcomingReloadKey((key) => key + 1)}
          accessibilityRole="button"
          accessibilityLabel="Tentar carregar os eventos de novo"
        >
          <Text style={styles.errorText}>Não foi possível carregar os eventos — toque para tentar de novo.</Text>
        </TouchableOpacity>
      );
    }

    if (upcomingEvents.length === 0) {
      return <Text style={styles.infoText}>Nenhum evento próximo para sua comunidade.</Text>;
    }

    return (
      <View style={styles.upcomingList}>
        {upcomingEvents.map((event) => {
          const start = new Date(event.startDate);
          const color = getEventTypeColor(event.type);
          return (
            <TouchableOpacity
              key={event.id}
              style={styles.upcomingItem}
              activeOpacity={0.8}
              onPress={() => router.push('/(tabs)/calendar' as never)}
            >
              <View style={[styles.upcomingDateBlock, { backgroundColor: color + '1A' }]}>
                <Text style={[styles.upcomingDateDay, { color }]}>{format(start, 'dd')}</Text>
                <Text style={[styles.upcomingDateMonth, { color }]}>
                  {format(start, 'MMM', { locale: ptBR }).toUpperCase()}
                </Text>
              </View>
              <View style={styles.upcomingInfo}>
                <Text style={styles.upcomingTitle} numberOfLines={2}>{event.title}</Text>
                <Text style={styles.upcomingMeta} numberOfLines={1}>
                  {isAllDayEvent(event) ? 'Dia todo' : format(start, 'HH:mm')}
                  {event.location ? ` · ${event.location}` : ''}
                </Text>
              </View>
              <View style={[styles.upcomingTypePill, { backgroundColor: color }]}>
                <Text style={styles.upcomingTypePillText}>{getEventTypeLabel(event.type)}</Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </View>
    );
  };

  const renderClergyMessages = () => {
    if (isLoadingClergy) {
      return <ActivityIndicator size="small" color={colors.primary} />;
    }
    if (clergyError) {
      return (
        <TouchableOpacity
          onPress={() => setClergyReloadKey((key) => key + 1)}
          accessibilityRole="button"
          accessibilityLabel="Tentar carregar a Palavra Pastoral de novo"
        >
          <Text style={styles.errorText}>Não foi possível carregar as mensagens — toque para tentar de novo.</Text>
        </TouchableOpacity>
      );
    }
    if (clergyMessages.length === 0) {
      return <Text style={styles.clergyEmpty}>Nenhuma mensagem do clero por enquanto.</Text>;
    }
    return (
      <View>
        {clergyFromCache && (
          <Text style={styles.clergyCacheNote}>Sem conexão — mostrando as últimas mensagens salvas.</Text>
        )}
        {clergyMessages.map((message) => (
          <View key={message.id} style={styles.clergyItem}>
            <View style={styles.clergyHeader}>
              <View style={styles.clergyLabelPill}>
                <Text style={styles.clergyLabelText}>📜 {message.senderLabel || 'Palavra Pastoral'}</Text>
              </View>
              <View style={styles.clergyBadge}>
                <Text style={styles.clergyBadgeText}>{getAudienceLabel(message)}</Text>
              </View>
            </View>
            <Text style={styles.clergyTitle} numberOfLines={2}>{message.title}</Text>
            <Text style={styles.clergyMeta}>
              {message.senderTitle || message.sender?.name || 'Clero'} · {formatDateBR(message.publishedAt)}
            </Text>
            {message.body ? (
              <Text style={styles.clergyBody} numberOfLines={4}>{message.body}</Text>
            ) : null}
            {message.videoUrl ? (
              <TouchableOpacity
                style={styles.clergyVideoButton}
                onPress={() => Linking.openURL(message.videoUrl!).catch(() => undefined)}
              >
                <FontAwesome5 name="play-circle" size={14} color={colors.primary} />
                <Text style={styles.clergyVideoText}>Assistir vídeo</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ))}
      </View>
    );
  };

  // Recarrega ao voltar para o Início no máximo a cada 30 s (não repete a
  // consulta a cada toque) — ou logo após o termo da catequese ser respondido
  const catechesisLoadedAt = useRef<{ userId: string | null; at: number }>({ userId: null, at: 0 });
  useFocusEffect(
    useCallback(() => {
      if (!user?.id) {
        setCatechesisClassCount(0);
        setConsentPendingCount(0);
        catechesisLoadedAt.current = { userId: null, at: 0 };
        return;
      }
      const last = catechesisLoadedAt.current;
      const fresh = Date.now() - last.at < 30_000 && getFamilyCatechesisChangedAt() < last.at;
      if (last.userId === user.id && fresh) return;
      catechesisLoadedAt.current = { userId: user.id, at: Date.now() };
      Promise.all([
        getMyCatechesisClasses().catch(() => []),
        getMyFamilyCatechesis().catch(() => []),
      ])
        .then(([classes, family]) => {
          setCatechesisClassCount(classes.length + family.length);
          setConsentPendingCount(family.filter(isConsentPending).length);
        })
        .catch(() => {
          setCatechesisClassCount(0);
          setConsentPendingCount(0);
        });
    }, [user?.id]),
  );

  // Recursos desligados pelo administrador do sistema (Configurações → Aplicativo)
  const [hiddenFeatures, setHiddenFeatures] = useState<Set<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    void getDisabledMobileFeatures().then((set) => {
      if (!cancelled) setHiddenFeatures(set);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);
  const feat = (key: string) => !hiddenFeatures.has(key);

  type QuickAction = { key: string; icon: string; label: string; route?: string; kind?: 'liturgy' };
  const allQuickActions: QuickAction[] = [
    { key: 'calendar', icon: 'calendar-alt', label: 'Calendário', route: '/(tabs)/calendar' },
    { key: 'my-schedule', icon: 'clipboard-list', label: 'Minha Escala', route: '/(tabs)/schedule' },
    { key: 'pastorals', icon: 'users', label: 'Pastorais', route: '/(tabs)/pastorals' },
    { key: 'liturgy', icon: 'book-open', label: 'Liturgia', kind: 'liturgy' },
  ];
  const quickActions = allQuickActions.filter((action) => feat(action.key));

  const liturgyDot = getLiturgicalColor(liturgy?.liturgicalColor);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* HERO */}
        <LinearGradient
          colors={[colors.primary, colors.primaryDark]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.hero}
        >
          <View style={styles.heroTopRow}>
            <View style={styles.heroTextGroup}>
              <Text style={styles.heroGreeting}>{greetingByHour()},</Text>
              <Text style={styles.heroName} numberOfLines={1}>{firstNameOf(user?.name)}</Text>
              <Text style={styles.heroSub} numberOfLines={1}>
                {format(new Date(), "EEE, d 'de' MMMM", { locale: ptBR })}
              </Text>
            </View>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Avisos"
              style={styles.heroBell}
              activeOpacity={0.8}
              onPress={() => router.push('/notifications' as never)}
              hitSlop={6}
            >
              <FontAwesome5 name="bell" size={16} color="#fff" />
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Meu perfil"
              activeOpacity={0.8}
              onPress={() => router.push('/(tabs)/profile' as never)}
            >
              <UserAvatar userId={user?.id} name={user?.name} size={52} />
            </TouchableOpacity>
          </View>

          {liturgy && (
            <View style={styles.heroLiturgy}>
              <View style={[styles.heroLiturgyDot, { backgroundColor: liturgyDot }]} />
              <Text style={styles.heroLiturgyText} numberOfLines={1}>
                {liturgy.liturgy}
              </Text>
            </View>
          )}

          {/* Comunidade ATIVA (toque para alternar entre as vinculadas) */}
          <TouchableOpacity
            style={styles.heroCommunity}
            activeOpacity={0.8}
            onPress={() => {
              if (links.length <= 1) {
                router.push('/change-community' as never);
                return;
              }
              setShowCommunityPicker(true);
            }}
          >
            <FontAwesome5 name="map-marker-alt" size={12} color="#fff" />
            <Text style={styles.heroCommunityText} numberOfLines={1}>
              {activeCommunityName
                ? `${activeCommunityName}${isSecondaryActive ? ' · secundária' : ''}`
                : [user?.parish?.name, user?.community?.name].filter(Boolean).join(' · ') ||
                  'Definir minha comunidade'}
            </Text>
            <FontAwesome5
              name={links.length > 1 ? 'exchange-alt' : 'chevron-right'}
              size={11}
              color="rgba(255,255,255,0.85)"
            />
          </TouchableOpacity>
        </LinearGradient>

        {/* Seletor da comunidade em foco (multi-comunidade) */}
        <Modal
          visible={showCommunityPicker}
          transparent
          animationType="fade"
          onRequestClose={() => setShowCommunityPicker(false)}
        >
          <Pressable
            style={{
              flex: 1,
              backgroundColor: 'rgba(0,0,0,0.45)',
              justifyContent: 'flex-end',
            }}
            onPress={() => setShowCommunityPicker(false)}
          >
            <Pressable
              style={{
                backgroundColor: colors.card,
                borderTopLeftRadius: 18,
                borderTopRightRadius: 18,
                padding: 18,
                paddingBottom: 30,
                gap: 8,
              }}
              onPress={() => {}}
            >
              <Text style={{ fontSize: 16, fontWeight: '800', color: colors.text }}>
                Comunidade em foco
              </Text>
              <Text style={{ fontSize: 13, color: colors.textSecondary, marginBottom: 6 }}>
                Escolha a comunidade para ver eventos, agenda e pastorais.
              </Text>
              {links.map((link) => (
                <TouchableOpacity
                  key={link.id}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    paddingVertical: 12,
                    paddingHorizontal: 12,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor:
                      link.communityId === activeCommunityId ? colors.primary : colors.border,
                    backgroundColor:
                      link.communityId === activeCommunityId
                        ? `${colors.primary}14`
                        : 'transparent',
                  }}
                  onPress={() => {
                    void setActiveCommunity(link.communityId);
                    setShowCommunityPicker(false);
                  }}
                >
                  <FontAwesome5
                    name={link.isPrimary ? 'star' : 'link'}
                    size={13}
                    color={
                      link.communityId === activeCommunityId ? colors.primary : colors.textSecondary
                    }
                  />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={{ fontSize: 15, fontWeight: '600', color: colors.text }}
                      numberOfLines={1}
                    >
                      {link.community.name}
                      {link.isPrimary ? ' (principal)' : ''}
                    </Text>
                    {link.community.parish?.name ? (
                      <Text style={{ fontSize: 12, color: colors.textSecondary }} numberOfLines={1}>
                        {link.community.parish.name}
                      </Text>
                    ) : null}
                  </View>
                  {link.communityId === activeCommunityId && (
                    <FontAwesome5 name="check" size={13} color={colors.primary} />
                  )}
                </TouchableOpacity>
              ))}
              <TouchableOpacity
                style={{ paddingVertical: 12, alignItems: 'center' }}
                onPress={() => {
                  setShowCommunityPicker(false);
                  router.push('/(tabs)/profile' as never);
                }}
              >
                <Text style={{ color: colors.primary, fontWeight: '700' }}>
                  Gerenciar comunidades
                </Text>
              </TouchableOpacity>
            </Pressable>
          </Pressable>
        </Modal>

        {/* ATALHOS */}
        <View style={styles.quickRow}>
          {quickActions.map((action) => (
            <TouchableOpacity
              key={action.label}
              style={styles.quickAction}
              activeOpacity={0.8}
              onPress={() => {
                if (action.kind === 'liturgy') {
                  if (liturgy) setIsLiturgyModalVisible(true);
                } else if (action.route) {
                  router.push(action.route as never);
                }
              }}
            >
              <View style={styles.quickIcon}>
                <FontAwesome5 name={action.icon as never} size={18} color={colors.primary} />
              </View>
              <Text style={styles.quickLabel} numberOfLines={1}>{action.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* MISSAS POR PERTO */}
        {feat('nearby-masses') && (
        <TouchableOpacity
          style={styles.nearbyBanner}
          activeOpacity={0.9}
          onPress={() => router.push('/nearby-masses' as never)}
        >
          <View style={styles.nearbyIcon}>
            <FontAwesome5 name="map-marked-alt" size={18} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.nearbyTitle}>Missas por perto</Text>
            <Text style={styles.nearbySub} numberOfLines={1}>
              Encontre missas próximas de onde você está
            </Text>
          </View>
          <FontAwesome5 name="chevron-right" size={14} color={colors.textTertiary} />
        </TouchableOpacity>
        )}

        {/* HORÁRIOS DA SEMANA — grátis: a equipe avisa que um horário (missa, confissão) não vai acontecer */}
        {canManageScheduleCancellations(user?.role) && (
          <TouchableOpacity
            style={styles.nearbyBanner}
            activeOpacity={0.9}
            onPress={() => router.push('/horarios-da-semana' as never)}
            accessibilityRole="button"
            accessibilityLabel="Horários da semana. Avise quando uma missa ou um atendimento não vai acontecer"
          >
            <View style={styles.nearbyIcon}>
              <FontAwesome5 name="calendar-times" size={18} color={colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.nearbyTitle}>Horários da semana</Text>
              <Text style={styles.nearbySub} numberOfLines={1}>
                Avise quando uma missa ou confissão não vai acontecer
              </Text>
            </View>
            <FontAwesome5 name="chevron-right" size={14} color={colors.textTertiary} />
          </TouchableOpacity>
        )}

        {/* PENDÊNCIAS DA COORDENAÇÃO (Onda 4) */}
        {overview && overview.total > 0 && !dashboardLocked && (
          <View style={styles.pendCard}>
            <View style={styles.pendHead}>
              <Text style={styles.pendTitle}>Pendências da coordenação</Text>
              <View style={styles.pendBadge}><Text style={styles.pendBadgeText}>{overview.total}</Text></View>
            </View>
            {overview.catechesis.pendingApprovals + overview.catechesis.documentsToReview + overview.catechesis.unreadFamilyMessages + overview.catechesis.sessionsWithoutAttendance > 0 && (
              <TouchableOpacity style={styles.pendRow} onPress={() => router.push('/catechesis' as never)}>
                <Text style={styles.pendRowText}>
                  📖 Catequese: {[
                    overview.catechesis.pendingApprovals ? `${overview.catechesis.pendingApprovals} inscrição(ões)` : '',
                    overview.catechesis.documentsToReview ? `${overview.catechesis.documentsToReview} documento(s)` : '',
                    overview.catechesis.unreadFamilyMessages ? `${overview.catechesis.unreadFamilyMessages} mensagem(ns)` : '',
                    overview.catechesis.sessionsWithoutAttendance ? `${overview.catechesis.sessionsWithoutAttendance} chamada(s) em aberto` : '',
                  ].filter(Boolean).join(' · ')}
                </Text>
                <FontAwesome5 name="chevron-right" size={12} color={colors.textTertiary} />
              </TouchableOpacity>
            )}
            {overview.schedules.pendingResponses + overview.schedules.declinedToReplace + overview.swaps.pending > 0 && (
              <TouchableOpacity style={styles.pendRow} onPress={() => router.push('/(tabs)/coordination' as never)}>
                <Text style={styles.pendRowText}>
                  📋 Escalas: {[
                    overview.schedules.pendingResponses ? `${overview.schedules.pendingResponses} sem resposta` : '',
                    overview.schedules.declinedToReplace ? `${overview.schedules.declinedToReplace} recusa(s) a substituir` : '',
                    overview.swaps.pending ? `${overview.swaps.pending} troca(s)` : '',
                  ].filter(Boolean).join(' · ')}
                </Text>
                <FontAwesome5 name="chevron-right" size={12} color={colors.textTertiary} />
              </TouchableOpacity>
            )}
            {overview.pastorals.joinRequests + (overview.canModeratePrayers === false ? 0 : overview.prayers.pendingModeration) > 0 && (
              <TouchableOpacity style={styles.pendRow} onPress={() => router.push('/(tabs)/pastorals' as never)}>
                <Text style={styles.pendRowText}>
                  🙋 Comunidade: {[
                    overview.pastorals.joinRequests ? `${overview.pastorals.joinRequests} pedido(s) para entrar em pastoral (aprovar na web)` : '',
                    overview.canModeratePrayers !== false && overview.prayers.pendingModeration ? `${overview.prayers.pendingModeration} oração(ões) para moderar (web)` : '',
                  ].filter(Boolean).join(' · ')}
                </Text>
                <FontAwesome5 name="chevron-right" size={12} color={colors.textTertiary} />
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* DÍZIMO E OFERTAS */}
        {feat('tithe') && !titheLocked && (
        <TouchableOpacity
          style={styles.nearbyBanner}
          activeOpacity={0.9}
          onPress={() => router.push('/tithe' as never)}
        >
          <View style={styles.nearbyIcon}>
            <FontAwesome5 name="hand-holding-heart" size={18} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.nearbyTitle}>Dízimo e ofertas</Text>
            <Text style={styles.nearbySub} numberOfLines={1}>
              Contribua pelo Pix da paróquia direto do app
            </Text>
          </View>
          <FontAwesome5 name="chevron-right" size={14} color={colors.textTertiary} />
        </TouchableOpacity>
        )}

        {/* MURAL DE ORAÇÃO */}
        {feat('prayer-wall') && !prayerLocked && (
        <TouchableOpacity
          style={styles.nearbyBanner}
          activeOpacity={0.9}
          onPress={() => router.push('/prayer-requests' as never)}
        >
          <View style={styles.nearbyIcon}>
            <FontAwesome5 name="praying-hands" size={18} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.nearbyTitle}>Mural de oração</Text>
            <Text style={styles.nearbySub} numberOfLines={1}>
              Reze pelas intenções da comunidade e faça seu pedido
            </Text>
          </View>
          <FontAwesome5 name="chevron-right" size={14} color={colors.textTertiary} />
        </TouchableOpacity>
        )}

        {/* CATEQUESE — inscrição aberta a todos; turmas/chamada para catequistas */}
        {feat('catechesis') && (!catechesisLocked || catechesisClassCount > 0 || consentPendingCount > 0) && (
          <TouchableOpacity
            style={styles.nearbyBanner}
            activeOpacity={0.9}
            onPress={() => router.push('/catechesis' as never)}
          >
            <View style={styles.nearbyIcon}>
              <FontAwesome5 name="book-open" size={18} color={colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.nearbyTitle}>Catequese</Text>
              {consentPendingCount > 0 ? (
                <Text style={[styles.nearbySub, { color: colors.warning, fontWeight: '700' }]} numberOfLines={2}>
                  {CATECHESIS_CONSENT_TEXT.pendingBannerShort}
                  {consentPendingCount > 1 ? ` (${consentPendingCount})` : ''} — toque para responder
                </Text>
              ) : (
                <Text style={styles.nearbySub} numberOfLines={1}>
                  {catechesisClassCount > 0
                    ? 'Turmas, encontros, chamada e acompanhamento da família'
                    : 'Inscrições e acompanhamento da família'}
                </Text>
              )}
            </View>
            <FontAwesome5 name="chevron-right" size={14} color={colors.textTertiary} />
          </TouchableOpacity>
        )}

        {/* PRÓXIMA MISSA */}
        {feat('next-celebration') && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Próxima celebração</Text>
          {renderNextMass()}
        </View>
        )}

        {/* PALAVRA PASTORAL */}
        {feat('pastoral-word') && !clergyLocked && (
        <View style={styles.section}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={styles.sectionTitle}>📜 Palavra Pastoral</Text>
            <TouchableOpacity onPress={() => router.push('/clergy-messages' as never)} hitSlop={8}>
              <Text style={{ color: colors.primary, fontWeight: '700', fontSize: 13 }}>Ver histórico ›</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.sectionCard}>{renderClergyMessages()}</View>
        </View>
        )}

        {/* PRÓXIMOS EVENTOS */}
        {feat('upcoming-events') && !eventsLocked && (
        <View style={styles.section}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionTitle}>Próximos eventos</Text>
            <TouchableOpacity onPress={() => router.push('/(tabs)/calendar' as never)}>
              <Text style={styles.sectionLink}>Ver todos</Text>
            </TouchableOpacity>
          </View>
          {renderUpcomingEvents()}
        </View>
        )}

        {/* MISSAS FIXAS */}
        {feat('mass-schedules') && (
        <View style={styles.section}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionTitle}>
              {confessionSchedules.length > 0
                ? massSchedules.length > 0
                  ? 'Missas e confissões'
                  : 'Confissões'
                : 'Missas fixas'}
            </Text>
            {visibleFixedSchedules.length > 0 ? (
              <TouchableOpacity onPress={handleToggleAllMassSchedules}>
                <Text style={styles.sectionLink}>
                  {allMassSchedulesFavorited ? 'Remover todas' : '★ Favoritar todas'}
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
          <View style={styles.sectionCard}>{renderMassSchedules()}</View>
        </View>
        )}

        {/* LITURGIA DO DIA */}
        {feat('liturgy') && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Liturgia do dia</Text>
          <View style={styles.sectionCard}>{renderLiturgy()}</View>
        </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: colors.background,
    },
    scrollView: {
      flex: 1,
      backgroundColor: colors.background,
    },
    scrollContent: {
      flexGrow: 1,
      paddingBottom: 32,
      backgroundColor: colors.background,
    },
    // ===== HERO =====
    hero: {
      backgroundColor: colors.primary,
      paddingTop: 18,
      paddingBottom: 22,
      paddingHorizontal: 20,
      borderBottomLeftRadius: 24,
      borderBottomRightRadius: 24,
    },
    heroTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    heroTextGroup: {
      flex: 1,
      marginRight: 12,
    },
    heroGreeting: {
      fontSize: 14,
      color: 'rgba(255,255,255,0.85)',
      fontWeight: '500',
    },
    heroName: {
      fontSize: 26,
      color: '#fff',
      fontWeight: '800',
      marginTop: 1,
    },
    heroSub: {
      fontSize: 13,
      color: 'rgba(255,255,255,0.8)',
      marginTop: 3,
      textTransform: 'capitalize',
    },
    heroBell: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: 'rgba(255,255,255,0.18)',
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 10,
    },
    heroAvatar: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: 'rgba(255,255,255,0.22)',
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 2,
      borderColor: 'rgba(255,255,255,0.4)',
    },
    heroAvatarText: {
      fontSize: 18,
      fontWeight: '800',
      color: '#fff',
    },
    heroLiturgy: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 16,
      backgroundColor: 'rgba(255,255,255,0.15)',
      alignSelf: 'flex-start',
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 999,
    },
    heroLiturgyDot: {
      width: 10,
      height: 10,
      borderRadius: 5,
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.6)',
    },
    heroLiturgyText: {
      fontSize: 12.5,
      fontWeight: '600',
      color: '#fff',
      flexShrink: 1,
    },
    heroCommunity: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 10,
      backgroundColor: 'rgba(255,255,255,0.15)',
      alignSelf: 'flex-start',
      maxWidth: '100%',
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.25)',
    },
    heroCommunityText: {
      fontSize: 12.5,
      fontWeight: '700',
      color: '#fff',
      flexShrink: 1,
    },
    // ===== ATALHOS =====
    quickRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      marginTop: -14,
      marginBottom: 8,
    },
    quickAction: {
      flex: 1,
      alignItems: 'center',
    },
    quickIcon: {
      width: 54,
      height: 54,
      borderRadius: 16,
      backgroundColor: colors.card,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.12,
      shadowRadius: 6,
      elevation: 3,
      marginBottom: 6,
    },
    quickLabel: {
      fontSize: 11.5,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    // ===== PENDÊNCIAS DA COORDENAÇÃO (Onda 4) =====
    pendCard: {
      marginHorizontal: 16,
      marginBottom: 12,
      backgroundColor: colors.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 14,
      gap: 8,
    },
    pendHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    pendTitle: { fontSize: 15, fontWeight: '800', color: colors.text },
    pendBadge: {
      minWidth: 26,
      height: 26,
      borderRadius: 13,
      backgroundColor: colors.error,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 8,
    },
    pendBadgeText: { color: '#fff', fontWeight: '800', fontSize: 12.5 },
    pendRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingVertical: 6,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
    },
    pendRowText: { flex: 1, fontSize: 13, color: colors.text, lineHeight: 18 },

    // ===== MISSAS POR PERTO (banner) =====
    nearbyBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      marginHorizontal: 16,
      marginTop: 16,
      padding: 14,
      borderRadius: 16,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.borderLight,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.1,
      shadowRadius: 6,
      elevation: 3,
    },
    nearbyIcon: {
      width: 44,
      height: 44,
      borderRadius: 12,
      backgroundColor: colors.highlightLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    nearbyTitle: { fontSize: 15.5, fontWeight: '800', color: colors.text },
    nearbySub: { fontSize: 12.5, color: colors.textSecondary, marginTop: 2 },
    // ===== SEÇÕES =====
    section: {
      paddingHorizontal: 16,
      marginTop: 18,
    },
    sectionHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    sectionTitle: {
      fontSize: 17,
      fontWeight: '800',
      color: colors.text,
      marginBottom: 10,
    },
    sectionLink: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.primary,
      marginBottom: 10,
    },
    sectionCard: {
      backgroundColor: colors.card,
      borderRadius: 16,
      padding: 14,
    },
    // ===== PRÓXIMA MISSA =====
    nextMassCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.card,
      borderRadius: 16,
      padding: 14,
      gap: 14,
      borderLeftWidth: 4,
      borderLeftColor: colors.primary,
    },
    nextMassDateBox: {
      width: 58,
      height: 62,
      borderRadius: 12,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    nextMassDay: {
      fontSize: 24,
      fontWeight: '800',
      color: '#fff',
      lineHeight: 26,
    },
    nextMassMonth: {
      fontSize: 11,
      fontWeight: '700',
      color: 'rgba(255,255,255,0.9)',
    },
    nextMassInfo: {
      flex: 1,
    },
    nextMassBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      gap: 5,
      backgroundColor: colors.highlightLight,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 8,
      marginBottom: 5,
    },
    nextMassBadgeText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.primary,
    },
    nextMassTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: colors.text,
    },
    nextMassMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      marginTop: 3,
    },
    nextMassMeta: {
      fontSize: 13,
      color: colors.textSecondary,
      flexShrink: 1,
    },
    card: {
      width: '100%',
      padding: 15,
      borderRadius: 12,
      backgroundColor: colors.card,
      marginBottom: 20,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.1,
      shadowRadius: 4,
      elevation: 2,
    },
    cardTitle: {
      fontSize: 18,
      fontWeight: 'bold',
      marginBottom: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.borderLight,
      paddingBottom: 8,
      color: colors.text,
    },
    cardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.borderLight,
      paddingBottom: 8,
    },
    cardHeaderTitle: {
      fontSize: 18,
      fontWeight: 'bold',
      color: colors.text,
    },
    cardHeaderAction: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 12,
      backgroundColor: colors.highlightLight,
    },
    cardHeaderActionText: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.highlight,
    },
    // Palavra do Pastor
    clergyItem: {
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.borderLight,
    },
    clergyHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: 8,
      marginBottom: 5,
    },
    clergyLabelPill: {
      backgroundColor: colors.primary,
      borderRadius: 999,
      paddingHorizontal: 9,
      paddingVertical: 3,
    },
    clergyLabelText: {
      fontSize: 11,
      fontWeight: '800',
      color: '#fff',
    },
    clergyTitle: {
      fontSize: 15,
      fontWeight: 'bold',
      color: colors.text,
      marginBottom: 2,
    },
    clergyBadge: {
      backgroundColor: colors.highlightLight,
      borderRadius: 10,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    clergyBadgeText: {
      fontSize: 10,
      fontWeight: '600',
      color: colors.highlight,
    },
    clergyMeta: {
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 2,
    },
    clergyBody: {
      fontSize: 13,
      color: colors.text,
      marginTop: 6,
      lineHeight: 19,
    },
    clergyVideoButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginTop: 8,
      alignSelf: 'flex-start',
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.primary,
    },
    clergyVideoText: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.primary,
    },
    clergyEmpty: {
      fontSize: 13,
      color: colors.textTertiary,
    },
    clergyCacheNote: {
      fontSize: 11,
      color: colors.textTertiary,
      fontStyle: 'italic',
      marginBottom: 6,
    },
    massCard: {
      marginTop: 5,
    },
    massTitle: {
      fontSize: 16,
      fontWeight: 'bold',
      marginBottom: 8,
      color: colors.text,
    },
    massDetail: {
      fontSize: 14,
      color: colors.textSecondary,
      marginBottom: 4,
    },
    massScheduleList: {
      marginTop: 5,
      gap: 10,
    },
    massItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      padding: 10,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.borderLight,
      backgroundColor: colors.background,
    },
    massItemFav: {
      borderColor: colors.primary,
    },
    massTimeBlock: {
      width: 62,
      paddingVertical: 8,
      borderRadius: 10,
      alignItems: 'center',
      backgroundColor: colors.highlightLight,
    },
    massTimeDay: {
      fontSize: 11,
      fontWeight: '800',
      color: colors.primary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
    },
    massTimeHour: {
      fontSize: 17,
      fontWeight: '800',
      color: colors.primary,
      marginTop: 1,
    },
    massItemInfo: { flex: 1 },
    massItemTitle: { fontSize: 14.5, fontWeight: '600', color: colors.text },
    massItemDay: { fontSize: 12.5, color: colors.textTertiary, marginTop: 2 },
    massSuspendedLine: { fontSize: 12.5, color: colors.error, marginTop: 3, fontWeight: '600' },
    massSuspendedBadge: {
      alignSelf: 'flex-start',
      marginTop: 5,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 6,
      backgroundColor: colors.error + '1F',
    },
    massSuspendedBadgeText: { fontSize: 12.5, fontWeight: '800', color: colors.error },
    suspendedBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
      padding: 12,
      marginBottom: 10,
      borderRadius: 12,
      backgroundColor: colors.error + '14',
      borderWidth: 1,
      borderColor: colors.error + '55',
    },
    suspendedText: { fontSize: 15, fontWeight: '700', color: colors.text, lineHeight: 21 },
    // ===== ACONTECENDO AGORA (verde + texto) =====
    liveBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
      padding: 12,
      marginBottom: 10,
      borderRadius: 12,
      backgroundColor: colors.success + '14',
      borderWidth: 1,
      borderColor: colors.success + '55',
    },
    liveBoxKicker: { fontSize: 12.5, fontWeight: '800', color: colors.success, textTransform: 'uppercase' },
    liveBoxText: { fontSize: 15, fontWeight: '700', color: colors.text, lineHeight: 21 },
    liveBadge: {
      alignSelf: 'flex-start',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginTop: 5,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 6,
      backgroundColor: colors.success + '1F',
    },
    liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.success },
    liveBadgeText: { fontSize: 12.5, fontWeight: '800', color: colors.success },
    fixedTabs: { flexDirection: 'row', gap: 8, marginBottom: 10 },
    fixedTab: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 14,
      paddingVertical: 7,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
    },
    fixedTabActive: { backgroundColor: colors.primary, borderColor: colors.primary },
    fixedTabDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.success },
    fixedTabText: { fontSize: 13.5, fontWeight: '700', color: colors.textSecondary },
    fixedTabTextActive: { color: '#fff' },
    massScheduleItem: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: 10,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.borderLight,
      backgroundColor: colors.background,
      marginBottom: 10,
    },
    massScheduleInfo: {
      flex: 1,
    },
    massScheduleDay: {
      fontSize: 14,
      fontWeight: '600',
      color: colors.text,
    },
    massScheduleTime: {
      fontSize: 14,
      color: colors.textSecondary,
      marginTop: 2,
    },
    massScheduleNotes: {
      fontSize: 12,
      color: colors.textTertiary,
      marginTop: 4,
    },
    massScheduleSpecial: {
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 4,
    },
    massScheduleFavoriteButton: {
      padding: 6,
    },
    typeBadge: {
      alignSelf: 'flex-start',
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 12,
      marginTop: 8,
    },
    typeBadgeText: {
      color: '#FFFFFF',
      fontSize: 12,
      fontWeight: '600',
    },
    errorText: {
      fontSize: 14,
      color: colors.error,
      textAlign: 'center',
      paddingVertical: 8,
    },
    infoText: {
      fontSize: 16,
      color: colors.textTertiary,
      textAlign: 'center',
      paddingVertical: 10,
    },
    liturgyCard: {
      marginTop: 5,
    },
    liturgyHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 6,
    },
    liturgyTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      marginRight: 8,
    },
    liturgyColorDot: {
      width: 10,
      height: 10,
      borderRadius: 5,
      marginRight: 8,
      borderWidth: 1,
      borderColor: colors.borderLight,
    },
    liturgyTitle: {
      fontSize: 16,
      fontWeight: 'bold',
      color: colors.text,
      flex: 1,
    },
    liturgyMeta: {
      fontSize: 13,
      color: colors.textSecondary,
      marginBottom: 10,
    },
    liturgyReadings: {
      gap: 10,
    },
    liturgyReadingCard: {
      backgroundColor: colors.background,
      borderRadius: 10,
      padding: 10,
      borderWidth: 1,
      borderColor: colors.borderLight,
    },
    liturgyReadingHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    liturgyReadingTitleGroup: {
      flex: 1,
      marginRight: 10,
    },
    liturgyReadingTitle: {
      fontSize: 13,
      color: colors.text,
      fontWeight: '600',
    },
    liturgyReadingReference: {
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 2,
    },
    liturgyReadingText: {
      fontSize: 12,
      color: colors.textSecondary,
      lineHeight: 18,
      marginTop: 8,
    },
    liturgyReadingMuted: {
      fontSize: 11,
      color: colors.textTertiary,
    },
    liturgyFallbackBadge: {
      marginLeft: 8,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.highlight,
      backgroundColor: colors.highlightLight,
    },
    liturgyFallbackText: {
      fontSize: 10,
      color: colors.highlight,
      fontWeight: '600',
    },
    liturgyFallbackMessage: {
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 8,
    },
    liturgyHint: {
      fontSize: 12,
      color: colors.textTertiary,
      marginTop: 8,
    },
    liturgyCta: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 12,
      paddingVertical: 11,
      paddingHorizontal: 12,
      borderRadius: 10,
      backgroundColor: colors.highlightLight,
    },
    liturgyCtaText: { flex: 1, fontSize: 14, fontWeight: '700', color: colors.primary },
    modalOverlay: {
      flex: 1,
      backgroundColor: colors.overlay,
      justifyContent: 'flex-end',
    },
    modalContent: {
      backgroundColor: colors.modalBackground,
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      padding: 20,
      maxHeight: '85%',
    },
    modalHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 10,
    },
    modalTitle: {
      fontSize: 18,
      fontWeight: 'bold',
      color: colors.text,
    },
    modalSubtitle: {
      fontSize: 16,
      fontWeight: '600',
      color: colors.text,
      marginBottom: 6,
    },
    modalMeta: {
      fontSize: 12,
      color: colors.textSecondary,
      marginBottom: 12,
    },
    modalReadingSection: {
      marginBottom: 16,
    },
    modalReadingTitle: {
      fontSize: 14,
      fontWeight: '600',
      color: colors.text,
      marginBottom: 6,
    },
    modalReadingText: {
      fontSize: 13,
      color: colors.textSecondary,
      lineHeight: 20,
    },
    modalVerse: {
      fontSize: 14.5,
      color: colors.text,
      lineHeight: 23,
      marginBottom: 9,
    },
    modalVerseNum: {
      fontSize: 11,
      fontWeight: '800',
      color: colors.primary,
    },
    modalReadingMuted: {
      fontSize: 13,
      color: colors.textTertiary,
    },
    upcomingList: {
      gap: 10,
    },
    upcomingItem: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.card,
      borderRadius: 14,
      padding: 12,
      gap: 12,
    },
    upcomingDateBlock: {
      width: 50,
      height: 52,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    upcomingDateDay: {
      fontSize: 20,
      fontWeight: '800',
      lineHeight: 22,
    },
    upcomingDateMonth: {
      fontSize: 10,
      fontWeight: '700',
    },
    upcomingInfo: {
      flex: 1,
    },
    upcomingTitle: {
      fontSize: 14.5,
      fontWeight: '700',
      color: colors.text,
      marginBottom: 2,
    },
    upcomingMeta: {
      fontSize: 12.5,
      color: colors.textSecondary,
    },
    upcomingTypePill: {
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 999,
    },
    upcomingTypePillText: {
      color: '#FFFFFF',
      fontSize: 10,
      fontWeight: '700',
    },
  });
