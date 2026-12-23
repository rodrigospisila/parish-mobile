import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  Alert,
  TextInput,
  TouchableOpacity,
  Pressable,
  Modal,
  ScrollView,
  SectionList,
  RefreshControl,
  Platform,
  Linking,
} from 'react-native';
// SafeAreaView do react-native NÃO aplica a barra de status no Android — o
// da safe-area-context sim (o topo colidia com relógio/notificações)
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Calendar, DateData, LocaleConfig, Timeline } from 'react-native-calendars';
import * as ExpoCalendar from 'expo-calendar';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { usePlanLock } from '../../src/context/EntitlementsContext';
import { isPlanRequiredError } from '../../src/utils/planErrors';
import { horaDe } from '../../src/utils/aoVivo';
import { cachedFetch } from '../../src/utils/offlineCache';
import {
  parseISO,
  format,
  differenceInCalendarDays,
  addDays,
  isToday,
  isTomorrow,
  startOfDay,
  endOfMonth,
} from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { useAuth } from '../../src/context/AuthContext';
import { useCommunity } from '../../src/context/CommunityContext';
import { useColors, useTheme } from '../../src/context/ThemeContext';
import { useNotifications } from '../../src/context/NotificationContext';
import { useEventTypeColor } from '../../src/hooks/useThemedStyles';
import { textOn } from '../../src/constants/Colors';
import { useModalAnimation } from '../../src/hooks/useReduceMotion';
import {
  EmptyState,
  ErrorState,
  IconButton,
  LoadingState,
  Notice,
  FONT_SIZE,
  MIN_TOUCH,
  describeCachedData,
  hitSlopFor,
} from '../../src/components/ui';
import {
  getCommunityEvents,
  Event,
  EventType,
  addFavoriteEvent,
  removeFavoriteEvent,
  getFavoriteEvents,
  getFixedOccurrences,
  getEventTypeLabel,
  getEventWithRosters,
  ServiceRoster,
} from '../../src/services/eventService';
import { formatToBrazilianDate } from '../../src/utils/dateUtils';
import {
  countLabel,
  eventTypePluralLabels,
  massScheduleTypeLabels,
  massScheduleTypePluralLabels,
} from '../../src/types';

// Configuração do Locale para Português
LocaleConfig.locales['br'] = {
  monthNames: [
    'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
    'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
  ],
  monthNamesShort: ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'],
  dayNames: ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'],
  dayNamesShort: ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'],
  today: 'Hoje',
};
LocaleConfig.defaultLocale = 'br';

// ============================================================
// Metadados de data do evento (dia inteiro, vários dias, intervalo)
// ============================================================
interface EventDateMeta {
  start: Date;
  end: Date;
  isAllDay: boolean;
  isMultiDay: boolean;
  dayCount: number;
  rangeLabel: string; // ex.: "23–26 jul" ou "30 jul – 2 ago"
}

function getEventDateMeta(event: Event): EventDateMeta {
  const start = parseISO(event.startDate);
  const rawEnd = event.endDate ? parseISO(event.endDate) : start;
  const end = rawEnd < start ? start : rawEnd;

  const startKey = format(start, 'yyyy-MM-dd');
  const endKey = format(end, 'yyyy-MM-dd');
  const isMultiDay = startKey !== endKey;

  const startsMidnight = start.getHours() === 0 && start.getMinutes() === 0;
  const endsMidnight = end.getHours() === 0 && end.getMinutes() === 0;
  // Mesmo critério do Início e do backend (R3#47): Missa às 00:00 sem fim é a
  // Missa do Galo — tem hora, não é "Dia todo"
  const isAllDay =
    end.getTime() - start.getTime() >= 24 * 60 * 60 * 1000 ||
    (startsMidnight && (!event.endDate ? event.type !== 'MASS' : endsMidnight && isMultiDay));

  const dayCount = differenceInCalendarDays(end, start) + 1;
  const sameMonth = format(start, 'yyyy-MM') === format(end, 'yyyy-MM');
  const rangeLabel = sameMonth
    ? `${format(start, 'd', { locale: ptBR })}–${format(end, 'd MMM', { locale: ptBR })}`
    : `${format(start, 'd MMM', { locale: ptBR })} – ${format(end, 'd MMM', { locale: ptBR })}`;

  return { start, end, isAllDay, isMultiDay, dayCount, rangeLabel };
}

// Item da agenda: um evento pode ocupar vários dias (segmentos)
type AgendaItem = {
  key: string;
  event: Event;
  dayKey: string;
  segment: 'single' | 'start' | 'continuation';
  meta: EventDateMeta;
};

const DAY_KEY = (date: Date) => format(date, 'yyyy-MM-dd');

/** Janela da agenda fixa carregada ao abrir: −31 a +180 dias (cobre agenda + navegação) */
const fixedWindow = (now: Date) => ({ from: addDays(now, -31), to: addDays(now, 180) });

// Altura visível da alternância Agenda/Semana/Mês e dos chips; o hitSlop completa 44 pt
const TOGGLE_HEIGHT = 36;
const CHIP_HEIGHT = 34;

// Cor da agenda fixa: a do tipo de evento do tema com o matiz mais próximo
// (Missa = Missa; Celebração da Palavra marrom; Confissão âmbar; Adoração
// verde-azulado; Terço cinza) — legível nos dois temas
const FIXED_COLOR_TYPE: Record<string, EventType> = {
  MASS: 'MASS',
  WORD_CELEBRATION: 'VISITATION',
  CONFESSION: 'COMMUNITY_EVENT',
  ADORATION: 'RETREAT',
  ROSARY: 'OTHER',
};
/** Horário fixo suspenso ("não haverá") ou evento cancelado pela secretaria */
const isOff = (event: Event) => event.cancelled === true || event.status === 'CANCELLED';
const eventLabel = (event: Event) =>
  event.isFixed
    ? (event.fixedType && massScheduleTypeLabels[event.fixedType]) || 'Agenda fixa'
    : getEventTypeLabel(event.type);
// "3 Missas", "3 Confissões", "3 Reuniões de Pastoral" (plural explícito, nunca com "s")
const eventCountLabel = (event: Event, count: number) =>
  event.isFixed
    ? event.fixedType
      ? countLabel(count, massScheduleTypeLabels[event.fixedType], massScheduleTypePluralLabels[event.fixedType])
      : `${count} na agenda fixa`
    : countLabel(count, getEventTypeLabel(event.type), eventTypePluralLabels[event.type] ?? getEventTypeLabel(event.type));
// Chave de agrupamento: eventos fixos agrupam por tipo litúrgico próprio
const groupKeyOf = (event: Event) => (event.isFixed ? `fix-${event.fixedType}` : event.type);

// Ordena itens de um dia: dia-inteiro/vários-dias no topo, depois por horário
const sortDayItems = (items: AgendaItem[]) =>
  items.sort((a, b) => {
    const aTop = a.segment !== 'single' || a.meta.isAllDay ? 0 : 1;
    const bTop = b.segment !== 'single' || b.meta.isAllDay ? 0 : 1;
    if (aTop !== bTop) return aTop - bTop;
    return a.meta.start.getTime() - b.meta.start.getTime();
  });

// Linha da agenda: evento único OU grupo (3+ do mesmo tipo litúrgico no dia)
type AgendaRow =
  | { kind: 'event'; key: string; item: AgendaItem }
  | { kind: 'group'; key: string; groupKey: string; items: AgendaItem[] };

// Colapsa 3+ eventos do MESMO tipo (ex.: várias missas) num item expansível,
// mantendo a ordem cronológica (o grupo fica onde o 1º evento apareceria).
function buildDayRows(items: AgendaItem[], dayKey: string): AgendaRow[] {
  const countByKey = new Map<string, number>();
  items.forEach((it) => {
    if (it.segment === 'single' && !it.meta.isAllDay) {
      const k = groupKeyOf(it.event);
      countByKey.set(k, (countByKey.get(k) ?? 0) + 1);
    }
  });
  const groupable = new Set(
    [...countByKey.entries()].filter(([, count]) => count >= 3).map(([k]) => k),
  );

  const rows: AgendaRow[] = [];
  const emitted = new Set<string>();
  for (const it of items) {
    const timedSingle = it.segment === 'single' && !it.meta.isAllDay;
    const k = groupKeyOf(it.event);
    if (timedSingle && groupable.has(k)) {
      if (!emitted.has(k)) {
        emitted.add(k);
        const list = items.filter(
          (x) => x.segment === 'single' && !x.meta.isAllDay && groupKeyOf(x.event) === k,
        );
        rows.push({ kind: 'group', key: `grp-${dayKey}-${k}`, groupKey: `grp-${dayKey}-${k}`, items: list });
      }
    } else {
      rows.push({ kind: 'event', key: it.key, item: it });
    }
  }
  return rows;
}

export default function CalendarScreen() {
  const { user } = useAuth();
  const colors = useColors();
  const { isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const typeColor = useEventTypeColor();
  const eventColor = useCallback(
    (event: Event) => typeColor(event.isFixed ? FIXED_COLOR_TYPE[event.fixedType ?? ''] ?? 'OTHER' : event.type),
    [typeColor],
  );
  const { rescheduleEventNotifications } = useNotifications();
  const [events, setEvents] = useState<Event[]>([]);
  const [fixedEvents, setFixedEvents] = useState<Event[]>([]);
  // Agenda fixa vinda do cache (a consulta falhou): quando foi salva e o erro
  const [fixedCache, setFixedCache] = useState<{ cachedAt: number; error: unknown } | null>(null);
  // Agenda fixa falhou e não havia nada salvo
  const [fixedError, setFixedError] = useState<unknown>(null);
  const [showFixed, setShowFixed] = useState(true);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string>(() => DAY_KEY(new Date()));
  const [viewMode, setViewMode] = useState<'agenda' | 'week' | 'calendar'>('agenda');
  // Modo Mês: ao rolar a lista de eventos, o calendário encolhe para a faixa
  // da semana do dia selecionado (a lista ganha a tela); "Mês" expande de novo
  const [monthCollapsed, setMonthCollapsed] = useState(false);
  // Mês exibido no grid (permite botão "Hoje" e swipe entre meses)
  const [visibleMonth, setVisibleMonth] = useState<string>(() => DAY_KEY(new Date()));
  // Grupos de eventos repetidos expandidos na agenda
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [addingToCalendar, setAddingToCalendar] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState<EventType | 'ALL'>('ALL');
  const [onlyMyPastorals, setOnlyMyPastorals] = useState(false);
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<Event | null>(null);
  const [isModalVisible, setIsModalVisible] = useState(false);
  const [serviceRosters, setServiceRosters] = useState<ServiceRoster[]>([]);
  const [isLoadingRosters, setIsLoadingRosters] = useState(false);
  // Escalas do evento não carregaram (rede/servidor): erro com "Tentar de novo"
  const [rostersError, setRostersError] = useState<unknown>(null);

  const { activeCommunityId } = useCommunity();
  const communityId = activeCommunityId ?? user?.communityId;

  // Eventos são do plano da comunidade; a agenda fixa (missa, confissão…) é
  // grátis e aparece sempre. Bloqueado = aviso discreto, sem Alert de erro.
  const reloadOnRecheck = React.useRef<() => void>(() => undefined);
  const { locked: eventsLocked, track: trackEventsPlan } = usePlanLock('events', {
    communityId,
    onRecheck: () => reloadOnRecheck.current(),
  });
  // Falha (rede/servidor) só dos eventos: a agenda fixa continua na tela
  const [eventsError, setEventsError] = useState(false);
  // Comunidade cuja lista já foi carregada (as próximas cargas são silenciosas)
  const loadedForRef = React.useRef<string | null>(null);
  // Agenda fixa de um mês fora da janela inicial, buscada quando a pessoa
  // navega até ele no Mês/Semana (ex.: festa do padroeiro daqui a 8 meses)
  const [monthFixed, setMonthFixed] = useState<{
    communityId: string;
    events: Event[];
    loading: boolean;
    error: unknown;
  } | null>(null);
  const [monthFixedAttempt, setMonthFixedAttempt] = useState(0);
  const modalAnimation = useModalAnimation();

  // 1. Carregar Eventos
  const loadEvents = useCallback(
    async (refresh = false) => {
      if (!communityId) {
        setIsLoading(false);
        return;
      }

      // Tela cheia de "Carregando" só na primeira carga da comunidade: voltar à
      // aba ou trocar "Minhas pastorais" atualiza em silêncio, sem perder a
      // rolagem nem o dia que a pessoa estava olhando
      if (refresh || loadedForRef.current === communityId) {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }

      try {
        const { from, to } = fixedWindow(new Date());
        // Eventos: janela mais larga (−90 a +400 dias, a mesma do servidor para o
        // fiel) — festa marcada com antecedência e evento longo já começado
        // continuam no calendário
        const eventsFrom = new Date();
        eventsFrom.setDate(eventsFrom.getDate() - 90);
        const eventsTo = new Date();
        eventsTo.setDate(eventsTo.getDate() + 400);

        // Cada consulta por conta própria: eventos fora do plano (ou com
        // erro) não escondem a missa e a confissão da agenda fixa. A agenda
        // fixa fica salva no aparelho: sem sinal (dentro da igreja, zona
        // rural) o fiel ainda vê os horários, com o aviso de que são de antes
        const [eventsResult, fixedResult] = await Promise.allSettled([
          getCommunityEvents(communityId, { onlyMyPastorals, from: eventsFrom, to: eventsTo }),
          cachedFetch(`calendar-fixed:${communityId}`, () => getFixedOccurrences(communityId, from, to)),
        ]);
        if (fixedResult.status === 'fulfilled') {
          const { data, fromCache, cachedAt, error } = fixedResult.value;
          // "Acontecendo agora" salvo era da hora em que foi salvo
          setFixedEvents(fromCache ? data.map((event) => ({ ...event, happeningNow: false })) : data);
          setFixedCache(fromCache && cachedAt ? { cachedAt, error } : null);
          setFixedError(null);
        } else {
          // Sem nada salvo desta comunidade: não deixa na tela a de outra
          setFixedEvents([]);
          setFixedCache(null);
          setFixedError(fixedResult.reason ?? new Error('Falha ao carregar a agenda fixa'));
        }
        if (eventsResult.status === 'fulfilled') {
          setEvents(eventsResult.value);
          setEventsError(false);
          trackEventsPlan(null);
        } else if (trackEventsPlan(eventsResult.reason)) {
          setEvents([]);
          setEventsError(false);
        } else {
          console.error(eventsResult.reason);
          setEventsError(true);
        }
      } catch (error) {
        console.error(error);
        setEventsError(true);
      } finally {
        loadedForRef.current = communityId;
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [communityId, onlyMyPastorals, trackEventsPlan],
  );
  reloadOnRecheck.current = () => void loadEvents(true);

  useFocusEffect(
    useCallback(() => {
      loadEvents();
    }, [loadEvents]),
  );

  useEffect(() => {
    if (!communityId) {
      return;
    }

    const loadFavorites = async () => {
      try {
        const favorites = await getFavoriteEvents();
        setFavoriteIds(favorites.map((event) => event.id));
      } catch (error) {
        if (isPlanRequiredError(error)) setFavoriteIds([]);
        else console.error('Erro ao carregar favoritos:', error);
      }
    };

    loadFavorites();
  }, [communityId]);

  // Mês olhado no Mês (ou o da semana do dia escolhido): fora da janela
  // carregada, busca a agenda fixa dele — senão o dia aparecia sem Missa
  const focusMonth = (viewMode === 'calendar' && !monthCollapsed ? visibleMonth : selectedDate).slice(0, 7);
  useEffect(() => {
    if (!communityId || viewMode === 'agenda') return;
    const monthStart = parseISO(`${focusMonth}-01T00:00:00`);
    const monthEnd = endOfMonth(monthStart);
    const loaded = fixedWindow(new Date());
    if (monthStart >= loaded.from && monthEnd <= loaded.to) {
      setMonthFixed(null);
      return;
    }
    let active = true;
    setMonthFixed({ communityId, events: [], loading: true, error: null });
    // Uma semana de folga nas pontas: a faixa da semana atravessa o mês
    getFixedOccurrences(communityId, addDays(monthStart, -7), addDays(monthEnd, 7))
      .then((events) => {
        if (active) setMonthFixed({ communityId, events, loading: false, error: null });
      })
      .catch((error) => {
        if (active) setMonthFixed({ communityId, events: [], loading: false, error });
      });
    return () => {
      active = false;
    };
  }, [communityId, focusMonth, viewMode, monthFixedAttempt]);
  const monthFixedFor = monthFixed?.communityId === communityId ? monthFixed : null;

  const normalizeText = (value: string) => {
    return value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  };

  const favoriteIdSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);

  const typeOptions = useMemo(() => {
    const types = Array.from(new Set(events.map((event) => event.type))).sort();
    return ['ALL', ...types];
  }, [events]);

  const filteredEvents = useMemo(() => {
    const query = normalizeText(searchQuery.trim());
    const loadedIds = new Set(fixedEvents.map((event) => event.id));
    // Mês distante só no Mês/Semana (a Agenda segue a lista contínua a partir de hoje)
    const extraFixed =
      viewMode !== 'agenda' && monthFixedFor ? monthFixedFor.events.filter((event) => !loadedIds.has(event.id)) : [];
    const all = showFixed ? [...events, ...fixedEvents, ...extraFixed] : events;

    return all.filter((event) => {
      // A agenda fixa não é um EventType: sob "Missa" entram as Missas fixas
      // (achar o horário da Missa é o uso mais comum do filtro); sob os
      // demais tipos, só os eventos
      if (selectedType !== 'ALL') {
        const matches = event.isFixed
          ? selectedType === 'MASS' && event.fixedType === 'MASS'
          : event.type === selectedType;
        if (!matches) return false;
      }

      if (!query) {
        return true;
      }

      const haystack = normalizeText(
        `${event.title} ${event.description || ''} ${event.location || ''} ${event.notes || ''}`
      );
      return haystack.includes(query);
    });
  }, [events, fixedEvents, monthFixedFor, viewMode, showFixed, searchQuery, selectedType]);

  const filtersActive =
    selectedType !== 'ALL' || searchQuery.trim() !== '' || onlyMyPastorals || !showFixed;
  const clearFilters = () => {
    setSelectedType('ALL');
    setSearchQuery('');
    setOnlyMyPastorals(false);
    setShowFixed(true);
  };

  // 1. Agenda: expande eventos de vários dias em todos os dias que ocupam,
  // inclui os que já começaram e ainda não terminaram, e mantém eventos
  // "dia inteiro"/multi-dia no topo de cada dia.
  const agendaSections = useMemo(() => {
    const today = startOfDay(new Date());
    const MAX_SPAN = 31; // trava de segurança para eventos muito longos
    const grouped = new Map<string, AgendaItem[]>();

    filteredEvents.forEach((event) => {
      const meta = getEventDateMeta(event);
      if (meta.end < today) return; // já encerrado

      const firstShown = meta.start < today ? today : meta.start;
      const totalDays = Math.min(differenceInCalendarDays(meta.end, firstShown) + 1, MAX_SPAN);
      const startKey = DAY_KEY(meta.start);

      for (let i = 0; i < totalDays; i++) {
        const dayKey = DAY_KEY(addDays(firstShown, i));
        const segment: AgendaItem['segment'] = !meta.isMultiDay
          ? 'single'
          : dayKey === startKey
            ? 'start'
            : 'continuation';
        if (!grouped.has(dayKey)) grouped.set(dayKey, []);
        grouped.get(dayKey)!.push({ key: `${event.id}-${dayKey}`, event, dayKey, segment, meta });
      }
    });

    return Array.from(grouped.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([dayKey, items]) => ({
        dayKey,
        title: dayKey,
        count: items.length,
        data: buildDayRows(sortDayItems(items), dayKey),
      }));
  }, [filteredEvents]);

  // 2. Marcações no calendário: BARRAS contínuas (multi-period). Eventos de
  // vários dias atravessam o mês numa faixa colorida (como Google/Outlook);
  // eventos de um dia viram uma faixinha curta. Máx. 3 faixas por dia.
  const markedDates = useMemo(() => {
    const marked: { [key: string]: any } = {};
    const pushPeriod = (dayKey: string, period: any) => {
      if (!marked[dayKey]) marked[dayKey] = { periods: [] };
      if (!marked[dayKey].periods) marked[dayKey].periods = [];
      if (marked[dayKey].periods.length < 3) marked[dayKey].periods.push(period);
    };

    // Multi-dia primeiro (faixas mais relevantes ocupam a primeira linha)
    const ordered = [...filteredEvents].sort((a, b) => {
      const am = getEventDateMeta(a).isMultiDay ? 0 : 1;
      const bm = getEventDateMeta(b).isMultiDay ? 0 : 1;
      return am - bm;
    });

    ordered.forEach((event) => {
      const meta = getEventDateMeta(event);
      const color = eventColor(event);
      const span = Math.min(differenceInCalendarDays(meta.end, meta.start) + 1, 60);
      for (let i = 0; i < span; i++) {
        const dayKey = DAY_KEY(addDays(meta.start, i));
        pushPeriod(dayKey, { color, startingDay: i === 0, endingDay: i === span - 1 });
      }
    });

    if (!marked[selectedDate]) marked[selectedDate] = { periods: [] };
    marked[selectedDate].selected = true;
    marked[selectedDate].selectedColor = colors.highlight;

    return marked;
  }, [filteredEvents, selectedDate, colors, eventColor]);

  // Dias da semana exibida (visão Semana) — 7 dias a partir do domingo
  const weekDays = useMemo(() => {
    const base = parseISO(`${selectedDate}T00:00:00`);
    const sunday = addDays(base, -base.getDay());
    return Array.from({ length: 7 }, (_, i) => addDays(sunday, i));
  }, [selectedDate]);

  // 3. Eventos que ocupam a data selecionada (inclui multi-dia em andamento)
  const eventsForSelectedDate = useMemo(() => {
    const items: AgendaItem[] = [];
    filteredEvents.forEach((event) => {
      const meta = getEventDateMeta(event);
      const startKey = DAY_KEY(meta.start);
      const endKey = DAY_KEY(meta.end);
      if (selectedDate >= startKey && selectedDate <= endKey) {
        const segment: AgendaItem['segment'] = !meta.isMultiDay
          ? 'single'
          : selectedDate === startKey
            ? 'start'
            : 'continuation';
        items.push({ key: `${event.id}-${selectedDate}`, event, dayKey: selectedDate, segment, meta });
      }
    });
    return sortDayItems(items);
  }, [filteredEvents, selectedDate]);

  // Eventos com horário (para a timeline da visão Semana)
  const timelineEvents = useMemo(() => {
    return eventsForSelectedDate
      .filter((item) => item.segment !== 'continuation' && !item.meta.isAllDay)
      .map((item) => {
        // Garante ao menos 1h de bloco quando não há horário de término
        const endDate =
          item.meta.end.getTime() > item.meta.start.getTime()
            ? item.meta.end
            : new Date(item.meta.start.getTime() + 60 * 60 * 1000);
        const off = isOff(item.event) ? (item.event.isFixed ? ' (não haverá)' : ' (cancelado)') : '';
        return {
          id: item.event.id,
          start: format(item.meta.start, 'yyyy-MM-dd HH:mm:ss'),
          end: format(endDate, 'yyyy-MM-dd HH:mm:ss'),
          title: `${item.event.title}${off}`,
          summary: item.event.location || '',
          color: eventColor(item.event),
        };
      });
  }, [eventsForSelectedDate, eventColor]);

  // Eventos "dia todo" / multi-dia da data selecionada (banner acima da timeline)
  const allDayForSelected = useMemo(
    () => eventsForSelectedDate.filter((item) => item.segment === 'continuation' || item.meta.isAllDay),
    [eventsForSelectedDate],
  );

  const onDayPress = (day: DateData) => {
    setSelectedDate(day.dateString);
  };

  // Volta para hoje (mês/semana/agenda)
  const goToToday = () => {
    const todayKey = DAY_KEY(new Date());
    setSelectedDate(todayKey);
    setVisibleMonth(todayKey);
  };

  const shiftWeek = (deltaDays: number) => {
    const base = parseISO(`${selectedDate}T00:00:00`);
    setSelectedDate(DAY_KEY(addDays(base, deltaDays)));
  };

  const toggleGroup = (groupKey: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      next.has(groupKey) ? next.delete(groupKey) : next.add(groupKey);
      return next;
    });
  };

  // Adiciona um evento à agenda do celular pela tela de "novo evento" do
  // próprio sistema, já preenchida: a pessoa escolhe o calendário e confirma.
  // No iOS 17+ e no Android isso não pede acesso ao calendário inteiro; só o
  // iOS anterior ao 17 ainda exige a permissão para abrir essa tela.
  const handleAddToDeviceCalendar = async (event: Event) => {
    setAddingToCalendar(true);
    try {
      if (Platform.OS === 'ios' && parseInt(String(Platform.Version), 10) < 17) {
        const { status } = await ExpoCalendar.requestCalendarPermissionsAsync();
        if (status !== 'granted') {
          Alert.alert(
            'Permissão necessária',
            'Para salvar o evento, permita o acesso ao calendário nos Ajustes do iPhone.',
            [
              { text: 'Agora não', style: 'cancel' },
              { text: 'Abrir Ajustes', onPress: () => void Linking.openSettings() },
            ],
            { cancelable: true },
          );
          return;
        }
      }
      const meta = getEventDateMeta(event);
      const endDate =
        meta.end.getTime() > meta.start.getTime()
          ? meta.end
          : new Date(meta.start.getTime() + 60 * 60 * 1000);

      const result = await ExpoCalendar.createEventInCalendarAsync({
        title: event.title,
        startDate: meta.start,
        endDate,
        location: event.location || undefined,
        notes: event.description || undefined,
        allDay: meta.isAllDay,
      });
      // Só o iOS diz se salvou; no Android a tela do sistema avisa por conta própria
      if (result.action === ExpoCalendar.CalendarDialogResultActions.saved) {
        Alert.alert('Adicionado', `"${event.title}" foi salvo na agenda do seu celular.`);
      }
    } catch (error) {
      console.error('Erro ao adicionar à agenda:', error);
      Alert.alert('Erro', 'Não foi possível adicionar o evento à agenda do celular.');
    } finally {
      setAddingToCalendar(false);
    }
  };

  const loadRosters = async (event: Event) => {
    setRostersError(null);
    setIsLoadingRosters(true);
    try {
      const eventWithRosters = await getEventWithRosters(event);
      setServiceRosters(eventWithRosters.serviceRosters);
    } catch (error) {
      setRostersError(error);
    } finally {
      setIsLoadingRosters(false);
    }
  };

  const openEventDetails = async (event: Event) => {
    setSelectedEvent(event);
    setServiceRosters([]);
    setRostersError(null);
    setIsModalVisible(true);

    // Ocorrência da agenda fixa é virtual: não tem escalas nem detalhes remotos
    if (event.isFixed) {
      setIsLoadingRosters(false);
      return;
    }

    await loadRosters(event);
  };

  const closeEventDetails = () => {
    setIsModalVisible(false);
    setSelectedEvent(null);
    setServiceRosters([]);
    setRostersError(null);
  };

  const handleToggleFavorite = async (event: Event) => {
    const isFavorite = favoriteIdSet.has(event.id);
    setFavoriteIds((prev) =>
      isFavorite ? prev.filter((id) => id !== event.id) : [...prev, event.id]
    );

    try {
      if (isFavorite) {
        await removeFavoriteEvent(event.id);
      } else {
        await addFavoriteEvent(event.id);
      }
      await rescheduleEventNotifications();
    } catch (error) {
      setFavoriteIds((prev) =>
        isFavorite ? [...prev, event.id] : prev.filter((id) => id !== event.id)
      );
      Alert.alert('Erro', 'Não foi possível atualizar os favoritos.');
    }
  };

  const renderEventRow = (item: AgendaItem) => {
    const { event, segment, meta } = item;
    const isFavorite = favoriteIdSet.has(event.id);
    const color = eventColor(event);

    // Coluna de horário
    const continuation = segment === 'continuation';
    const timeMain = continuation ? '' : meta.isAllDay ? 'Dia' : format(meta.start, 'HH:mm');
    const timeSub = continuation ? '' : meta.isAllDay ? 'todo' : '';
    const off = isOff(event);
    const favoriteLabel = isFavorite ? `Tirar ${event.title} dos favoritos` : `Favoritar ${event.title}`;
    // O que o leitor de tela fala da linha (ex.: "Missa, 19:00, Matriz")
    const spokenTime = continuation
      ? `em andamento até ${format(meta.end, "EEEE, d 'de' MMMM", { locale: ptBR })}`
      : meta.isAllDay
        ? 'dia todo'
        : format(meta.start, 'HH:mm');
    const spokenStatus = off
      ? event.isFixed
        ? `não haverá${event.cancelReason ? `: ${event.cancelReason}` : ''}`
        : 'cancelado'
      : event.isFixed
        ? 'agenda fixa'
        : event.location || 'local a definir';
    const rowLabel = [
      event.title,
      spokenTime,
      !continuation && meta.isMultiDay ? `${meta.dayCount} dias` : '',
      spokenStatus,
      event.isFixed && event.happeningNow && !event.cancelled ? 'acontecendo agora' : '',
      isFavorite ? 'favorito' : '',
    ]
      .filter(Boolean)
      .join(', ');

    return (
      <TouchableOpacity
        style={styles.eventItem}
        onPress={() => openEventDetails(event)}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel={rowLabel}
        accessibilityHint="Abre os detalhes"
        // A estrela fica dentro da linha: o leitor de tela a oferece como ação
        accessibilityActions={event.isFixed ? undefined : [{ name: 'favorite', label: favoriteLabel }]}
        onAccessibilityAction={(action) => {
          if (action.nativeEvent.actionName === 'favorite') handleToggleFavorite(event);
        }}
      >
        <View style={[styles.eventTypeIndicator, { backgroundColor: color }]} />
        <View style={styles.eventTimeCol}>
          {continuation ? (
            <Ionicons name="ellipsis-horizontal" size={16} color={colors.textTertiary} />
          ) : (
            <>
              <Text style={styles.eventTime}>{timeMain}</Text>
              {timeSub ? <Text style={styles.eventTimeSub}>{timeSub}</Text> : null}
            </>
          )}
        </View>
        <View style={styles.eventDetails}>
          <View style={styles.eventTitleRow}>
            {event.isFixed && <Ionicons name="repeat" size={13} color={color} style={{ marginRight: 4 }} />}
            <Text style={[styles.eventTitle, off && styles.eventTitleOff]}>{event.title}</Text>
          </View>
          {meta.isMultiDay && (
            <View style={styles.rangeChip}>
              <Ionicons name="calendar-outline" size={11} color={colors.highlight} />
              <Text style={styles.rangeChipText}>
                {continuation
                  ? `Em andamento · até ${format(meta.end, "EEE, d/MM", { locale: ptBR })}`
                  : `${meta.rangeLabel} · ${meta.dayCount} dias`}
              </Text>
            </View>
          )}
          {off ? (
            <Text style={[styles.eventLocation, styles.eventOffText]} numberOfLines={2}>
              {event.isFixed
                ? `Não haverá${event.cancelReason ? ` — ${event.cancelReason}` : ''}`
                : 'Cancelado'}
            </Text>
          ) : (
            <Text style={styles.eventLocation}>
              {event.isFixed ? 'Agenda fixa' : event.location || 'A definir'}
            </Text>
          )}
          {event.isFixed && event.happeningNow && !event.cancelled ? (
            <View style={styles.liveBadge} accessible accessibilityLabel="Acontecendo agora">
              <View style={styles.liveDot} />
              <Text style={styles.liveBadgeText}>
                Acontecendo agora{horaDe(event.endDate) ? ` · até ${horaDe(event.endDate)}` : ''}
              </Text>
            </View>
          ) : null}
        </View>
        {!event.isFixed && (
          <IconButton
            icon="star"
            solid={isFavorite}
            selected={isFavorite}
            label={favoriteLabel}
            onPress={() => handleToggleFavorite(event)}
            color={isFavorite ? colors.highlight : colors.textTertiary}
            style={styles.favoriteButton}
          />
        )}
        <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />
      </TouchableOpacity>
    );
  };

  // Linha de grupo (ex.: "3 Missas") expansível
  const renderGroupRow = (row: Extract<AgendaRow, { kind: 'group' }>) => {
    const sample = row.items[0].event;
    const color = eventColor(sample);
    const expanded = expandedGroups.has(row.groupKey);
    const times = row.items.map((it) => format(it.meta.start, 'HH:mm'));
    const title = eventCountLabel(sample, row.items.length);

    return (
      <View>
        <TouchableOpacity
          style={styles.groupRow}
          onPress={() => toggleGroup(row.groupKey)}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={`${title}: ${times.join(', ')}`}
          accessibilityState={{ expanded }}
          accessibilityHint={expanded ? 'Recolhe os horários' : 'Mostra cada horário'}
        >
          <View style={[styles.eventTypeIndicator, { backgroundColor: color }]} />
          <View style={styles.groupBadge}>
            <Text style={[styles.groupBadgeText, { color }]}>{row.items.length}</Text>
          </View>
          <View style={styles.eventDetails}>
            <View style={styles.eventTitleRow}>
              {sample.isFixed && <Ionicons name="repeat" size={13} color={color} style={{ marginRight: 4 }} />}
              <Text style={styles.eventTitle}>{title}</Text>
            </View>
            <Text style={styles.eventLocation} numberOfLines={1}>{times.join(' · ')}</Text>
          </View>
          <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textTertiary} />
        </TouchableOpacity>
        {expanded && (
          <View style={styles.groupChildren}>
            {row.items.map((it) => (
              <React.Fragment key={it.key}>{renderEventRow(it)}</React.Fragment>
            ))}
          </View>
        )}
      </View>
    );
  };

  const renderAgendaItem = ({ item }: { item: AgendaRow }) =>
    item.kind === 'group' ? renderGroupRow(item) : renderEventRow(item.item);

  // Cabeçalho relativo (HOJE/AMANHÃ) + dia da semana + contagem
  const renderSectionHeader = ({ section }: { section: { dayKey: string; count: number } }) => {
    const date = parseISO(`${section.dayKey}T00:00:00`);
    const relative = isToday(date) ? 'HOJE' : isTomorrow(date) ? 'AMANHÃ' : '';
    const weekday = format(date, 'EEE', { locale: ptBR }).replace('.', '');
    const dayLabel = format(date, "d 'de' MMMM", { locale: ptBR });
    const countText = `${section.count} ${section.count === 1 ? 'evento' : 'eventos'}`;
    const spoken = `${relative ? `${relative === 'HOJE' ? 'Hoje' : 'Amanhã'}, ` : ''}${format(date, 'EEEE', { locale: ptBR })}, ${dayLabel}, ${countText}`;

    return (
      <View style={styles.sectionHeader} accessible accessibilityRole="header" accessibilityLabel={spoken}>
        <View style={styles.sectionHeaderLeft}>
          {relative ? <Text style={styles.sectionHeaderRelative}>{relative}</Text> : null}
          <Text style={styles.sectionHeaderText}>
            {weekday.charAt(0).toUpperCase() + weekday.slice(1)}, {dayLabel}
          </Text>
        </View>
        <Text style={styles.sectionHeaderCount}>{countText}</Text>
      </View>
    );
  };

  const getRosterMembers = (roster: ServiceRoster) => roster.membersOnDuty ?? roster.members;

  const getRosterStatusSummary = (roster: ServiceRoster) => {
    const members = getRosterMembers(roster);
    let pending = 0;
    let confirmed = 0;
    let declined = 0;
    let checkedIn = 0;

    for (const member of members) {
      if (member.checkedIn) {
        checkedIn += 1;
      }

      if (member.status === 'CONFIRMED') {
        confirmed += 1;
      } else if (member.status === 'DECLINED') {
        declined += 1;
      } else {
        pending += 1;
      }
    }

    return {
      total: members.length,
      pending,
      confirmed,
      declined,
      checkedIn,
    };
  };

  const getMemberStatusLabel = (member: { status?: 'PENDING' | 'CONFIRMED' | 'DECLINED'; checkedIn?: boolean; checkedInAt?: string }) => {
    if (member.checkedIn) {
      return member.checkedInAt
        ? `Presente às ${formatToBrazilianDate(member.checkedInAt, 'HH:mm')}`
        : 'Presente';
    }

    if (member.status === 'CONFIRMED') {
      return 'Confirmado';
    }

    if (member.status === 'DECLINED') {
      return 'Recusou';
    }

    return 'Pendente';
  };

  const getMemberStatusStyle = (member: { status?: 'PENDING' | 'CONFIRMED' | 'DECLINED'; checkedIn?: boolean }) => {
    if (member.checkedIn) {
      return styles.statusCheckedIn;
    }

    if (member.status === 'CONFIRMED') {
      return styles.statusConfirmed;
    }

    if (member.status === 'DECLINED') {
      return styles.statusDeclined;
    }

    return styles.statusPending;
  };

  const styles = createStyles(colors);

  // Tema do calendário
  const calendarTheme = useMemo(
    () => ({
      backgroundColor: colors.surface,
      calendarBackground: colors.surface,
      textSectionTitleColor: colors.textSecondary,
      selectedDayBackgroundColor: colors.highlight,
      selectedDayTextColor: colors.onPrimary,
      todayTextColor: colors.highlight,
      dayTextColor: colors.text,
      textDisabledColor: colors.disabled,
      dotColor: colors.highlight,
      selectedDotColor: colors.onPrimary,
      arrowColor: colors.primary,
      monthTextColor: colors.text,
      textDayFontWeight: '300' as const,
      textMonthFontWeight: 'bold' as const,
      textDayHeaderFontWeight: '500' as const,
      textDayFontSize: 16,
      textMonthFontSize: 18,
      textDayHeaderFontSize: 14,
    }),
    [colors]
  );

  if (!communityId) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <View style={styles.centered}>
          <Text style={styles.message}>Selecione sua comunidade para ver o calendário.</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <LoadingState label="Carregando calendário…" />
      </SafeAreaView>
    );
  }

  const retryLoad = () => {
    if (!isRefreshing) void loadEvents(true);
    if (monthFixedFor?.error) setMonthFixedAttempt((n) => n + 1);
  };

  // Nada veio (sem rede e nada salvo deste aparelho): erro com "Tentar de novo"
  // no lugar da lista — nunca "Nenhum evento" para uma falha
  const nothingLoaded =
    !!fixedError && fixedEvents.length === 0 && (eventsLocked || (eventsError && events.length === 0));
  // Parte não carregou: a faixa diz o quê, sem prometer o que não veio
  const loadNotice: { tone: 'warning' | 'error'; message: string } | null = nothingLoaded
    ? null
    : fixedCache
      ? {
          tone: 'warning',
          message: `${describeCachedData(fixedCache.cachedAt, fixedCache.error)}${
            eventsError ? ' Os eventos não puderam ser carregados.' : ''
          }`,
        }
      : fixedError
        ? {
            tone: 'error',
            message: eventsError
              ? 'Não foi possível atualizar o calendário.'
              : 'Não foi possível carregar os horários fixos (Missas, Confissões e outros).',
          }
        : eventsError
          ? { tone: 'error', message: 'Não foi possível carregar os eventos.' }
          : monthFixedFor?.error && viewMode !== 'agenda' && showFixed
            ? { tone: 'error', message: 'Não foi possível carregar as Missas e os outros horários fixos deste mês.' }
            : null;
  // Agenda fixa do mês distante ainda chegando: não dizer "Nenhum evento"
  const monthFixedLoading = !!monthFixedFor?.loading && viewMode !== 'agenda' && showFixed;

  /** Faixa com os 7 dias da semana do dia selecionado (modo Semana e modo Mês recolhido). */
  const renderWeekStrip = () => (
    <View style={styles.weekStrip}>
      <IconButton icon="chevron-left" label="Semana anterior" iconSize={16} color={colors.textSecondary} onPress={() => shiftWeek(-7)} />
      {weekDays.map((day) => {
        const dayKey = DAY_KEY(day);
        const isSel = dayKey === selectedDate;
        const today = DAY_KEY(new Date()) === dayKey;
        const hasEvents = !!markedDates[dayKey]?.periods?.length;
        const spoken = `${format(day, "EEEE, d 'de' MMMM", { locale: ptBR })}${today ? ', hoje' : ''}${hasEvents ? ', tem eventos' : ''}`;
        return (
          <Pressable
            key={dayKey}
            style={[styles.weekDay, isSel && styles.weekDaySelected]}
            onPress={() => setSelectedDate(dayKey)}
            accessibilityRole="button"
            accessibilityLabel={spoken}
            accessibilityState={{ selected: isSel }}
          >
            <Text style={[styles.weekDayName, isSel && styles.weekDayTextSel]}>
              {format(day, 'EEEEEE', { locale: ptBR })}
            </Text>
            <Text style={[styles.weekDayNum, isSel && styles.weekDayTextSel, today && !isSel && styles.weekDayToday]}>
              {format(day, 'd')}
            </Text>
            {hasEvents && <View style={[styles.weekDot, isSel && { backgroundColor: colors.onPrimary }]} />}
          </Pressable>
        );
      })}
      <IconButton icon="chevron-right" label="Próxima semana" iconSize={16} color={colors.textSecondary} onPress={() => shiftWeek(7)} />
    </View>
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.container}>
        <View style={styles.toolbar}>
          <View style={styles.toolbarTopRow}>
            <View style={styles.viewToggle} accessibilityRole="tablist">
              {([
                { mode: 'agenda', icon: 'list', label: 'Agenda' },
                { mode: 'week', icon: 'time-outline', label: 'Semana' },
                { mode: 'calendar', icon: 'calendar', label: 'Mês' },
              ] as const).map((option) => {
                const active = viewMode === option.mode;
                return (
                  <Pressable
                    key={option.mode}
                    style={[styles.viewToggleButton, active && styles.viewToggleButtonActive]}
                    onPress={() => {
                      // Entrar no Mês sempre mostra o mês inteiro
                      if (option.mode === 'calendar') setMonthCollapsed(false);
                      setViewMode(option.mode);
                    }}
                    hitSlop={hitSlopFor(MIN_TOUCH, TOGGLE_HEIGHT)}
                    accessibilityRole="tab"
                    accessibilityLabel={option.label}
                    accessibilityState={{ selected: active }}
                  >
                    <Ionicons
                      name={option.icon}
                      size={15}
                      color={active ? colors.onPrimary : colors.textSecondary}
                    />
                    <Text style={[styles.viewToggleText, active && styles.viewToggleTextActive]}>
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              style={styles.refreshButton}
              onPress={retryLoad}
              disabled={isRefreshing}
              accessibilityLabel="Atualizar eventos"
              accessibilityRole="button"
            >
              {isRefreshing ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Ionicons name="refresh" size={18} color={colors.primary} />
              )}
            </Pressable>
          </View>

          <View style={styles.searchBar}>
            <Ionicons name="search" size={16} color={colors.textTertiary} />
            <TextInput
              style={styles.searchInput}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Buscar por nome ou local"
              placeholderTextColor={colors.placeholder}
              returnKeyType="search"
              accessibilityLabel="Buscar evento por nome ou local"
            />
            {searchQuery.length > 0 && (
              <Pressable
                style={styles.clearButton}
                onPress={() => setSearchQuery('')}
                hitSlop={hitSlopFor(18)}
                accessibilityRole="button"
                accessibilityLabel="Limpar busca"
              >
                <Ionicons name="close-circle" size={18} color={colors.textTertiary} />
              </Pressable>
            )}
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.typeFilters}
          >
            {!eventsLocked && (
            <Pressable
              onPress={() => setOnlyMyPastorals((prev) => !prev)}
              style={[styles.typeChip, onlyMyPastorals && styles.typeChipActive]}
              hitSlop={hitSlopFor(MIN_TOUCH, CHIP_HEIGHT)}
              accessibilityRole="button"
              accessibilityLabel="Só eventos das minhas pastorais"
              accessibilityState={{ selected: onlyMyPastorals }}
            >
              <Ionicons
                name="people"
                size={12}
                color={onlyMyPastorals ? colors.onPrimary : colors.textSecondary}
                style={styles.typeChipIcon}
              />
              <Text style={[styles.typeChipText, onlyMyPastorals && styles.typeChipTextActive]}>
                Minhas pastorais
              </Text>
            </Pressable>
            )}

            {/* Toggle da agenda fixa (Missa/Confissão/Adoração/Terço) */}
            <Pressable
              onPress={() => setShowFixed((prev) => !prev)}
              style={[styles.typeChip, showFixed && styles.typeChipActive]}
              hitSlop={hitSlopFor(MIN_TOUCH, CHIP_HEIGHT)}
              accessibilityRole="button"
              accessibilityLabel="Mostrar a agenda fixa: Missas, Confissões e outros horários"
              accessibilityState={{ selected: showFixed }}
            >
              <Ionicons
                name="repeat"
                size={12}
                color={showFixed ? colors.onPrimary : colors.textSecondary}
                style={styles.typeChipIcon}
              />
              <Text style={[styles.typeChipText, showFixed && styles.typeChipTextActive]}>
                Agenda fixa
              </Text>
            </Pressable>

            {typeOptions.map((type) => {
              const isActive = selectedType === type;
              const label = type === 'ALL' ? 'Todos' : getEventTypeLabel(type as EventType);

              return (
                <Pressable
                  key={type}
                  onPress={() => setSelectedType(type as EventType | 'ALL')}
                  style={[styles.typeChip, isActive && styles.typeChipActive]}
                  hitSlop={hitSlopFor(MIN_TOUCH, CHIP_HEIGHT)}
                  accessibilityRole="button"
                  accessibilityLabel={type === 'ALL' ? 'Todos os tipos' : label}
                  accessibilityState={{ selected: isActive }}
                >
                  {type !== 'ALL' && (
                    <View
                      style={[
                        styles.typeDot,
                        { backgroundColor: typeColor(type) },
                        isActive && styles.typeDotOnActive,
                      ]}
                    />
                  )}
                  <Text style={[styles.typeChipText, isActive && styles.typeChipTextActive]}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        {eventsLocked ? (
          <View style={styles.planNotice} accessible accessibilityRole="text">
            <Ionicons name="leaf-outline" size={15} color={colors.textSecondary} />
            <Text style={styles.planNoticeText}>
              Os eventos não estão ativos nesta comunidade. Missas, confissões e os demais horários fixos aparecem
              normalmente.
            </Text>
          </View>
        ) : null}
        {loadNotice ? (
          <Notice
            tone={loadNotice.tone}
            message={loadNotice.message}
            actionLabel="Tentar de novo"
            onAction={retryLoad}
            style={styles.loadNotice}
          />
        ) : null}

        {nothingLoaded ? (
          <ErrorState
            error={fixedError}
            title="Não foi possível carregar o calendário"
            onRetry={retryLoad}
            retrying={isRefreshing}
          />
        ) : viewMode === 'calendar' ? (
          <>
            <View style={styles.calBar}>
              <Pressable
                style={styles.todayButton}
                onPress={goToToday}
                hitSlop={hitSlopFor(MIN_TOUCH, CHIP_HEIGHT)}
                accessibilityRole="button"
                accessibilityLabel="Ir para hoje"
              >
                <Ionicons name="today-outline" size={14} color={colors.highlight} />
                <Text style={styles.todayButtonText}>Hoje</Text>
              </Pressable>
              {monthCollapsed && (
                <Pressable
                  style={styles.todayButton}
                  onPress={() => setMonthCollapsed(false)}
                  hitSlop={hitSlopFor(MIN_TOUCH, CHIP_HEIGHT)}
                  accessibilityRole="button"
                  accessibilityLabel="Mostrar o mês inteiro"
                >
                  <Ionicons name="chevron-up" size={14} color={colors.highlight} />
                  <Text style={styles.todayButtonText}>Mês inteiro</Text>
                </Pressable>
              )}
            </View>
            {monthCollapsed ? (
              renderWeekStrip()
            ) : (
              <Calendar
                key={isDark ? 'dark' : 'light'}
                current={visibleMonth}
                onDayPress={onDayPress}
                onMonthChange={(month) => setVisibleMonth(month.dateString)}
                enableSwipeMonths
                markedDates={markedDates}
                markingType={'multi-period'}
                theme={calendarTheme}
              />
            )}

            <View style={styles.eventsContainer}>
              <Text style={styles.eventsTitle} accessibilityRole="header">
                Eventos em {formatToBrazilianDate(selectedDate, 'dd/MM/yyyy')}
              </Text>
              <ScrollView
                style={styles.eventsList}
                contentContainerStyle={styles.eventsListContent}
                scrollEventThrottle={16}
                onScroll={(e) => {
                  // Rolou a lista: o mês recolhe para a semana (não volta sozinho —
                  // "Mês inteiro" expande, evitando o sobe-e-desce a cada toque)
                  if (!monthCollapsed && e.nativeEvent.contentOffset.y > 24) setMonthCollapsed(true);
                }}
                refreshControl={
                  <RefreshControl refreshing={isRefreshing} onRefresh={() => loadEvents(true)} />
                }
              >
                {eventsForSelectedDate.length > 0 ? (
                  buildDayRows(eventsForSelectedDate, selectedDate).map((row) => (
                    <React.Fragment key={row.key}>{renderAgendaItem({ item: row })}</React.Fragment>
                  ))
                ) : monthFixedLoading ? (
                  <Text style={styles.noEvents}>Carregando os horários deste mês…</Text>
                ) : (
                  <Text style={styles.noEvents}>Nenhum evento agendado para esta data.</Text>
                )}
              </ScrollView>
            </View>
          </>
        ) : viewMode === 'week' ? (
          <View style={styles.weekContainer}>
            {/* Faixa de dias da semana */}
            {renderWeekStrip()}

            {/* Eventos "dia todo" / vários dias */}
            {allDayForSelected.length > 0 && (
              <View style={styles.allDayBanner}>
                {allDayForSelected.map((item) => (
                  <Pressable
                    key={item.key}
                    style={[styles.allDayChip, { borderLeftColor: eventColor(item.event) }]}
                    onPress={() => openEventDetails(item.event)}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.event.title}, ${
                      item.meta.isMultiDay ? item.meta.rangeLabel : 'dia todo'
                    }${isOff(item.event) ? ', cancelado' : ''}`}
                    accessibilityHint="Abre os detalhes"
                  >
                    <Ionicons name="calendar-outline" size={12} color={colors.highlight} />
                    <Text style={[styles.allDayChipText, isOff(item.event) && styles.eventTitleOff]} numberOfLines={1}>
                      {item.event.title}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}

            {/* Timeline por horas do dia selecionado */}
            <View style={styles.timelineWrap}>
              {timelineEvents.length > 0 ? (
                <Timeline
                  key={`${selectedDate}-${isDark ? 'd' : 'l'}`}
                  date={selectedDate}
                  events={timelineEvents}
                  showNowIndicator
                  scrollToFirst
                  format24h
                  onEventPress={(e: any) => {
                    // Inclui a agenda fixa (missas, confissões): os blocos mais comuns da Semana
                    const found = filteredEvents.find((ev) => ev.id === e.id);
                    if (found) openEventDetails(found);
                  }}
                  theme={calendarTheme}
                />
              ) : (
                <View style={styles.timelineEmpty}>
                  <Ionicons name="time-outline" size={28} color={colors.textTertiary} />
                  <Text style={styles.noEvents}>
                    {monthFixedLoading ? 'Carregando os horários deste mês…' : 'Sem eventos com horário neste dia.'}
                  </Text>
                </View>
              )}
            </View>
          </View>
        ) : (
          <View style={styles.agendaContainer}>
            <SectionList
              sections={agendaSections}
              style={styles.agendaList}
              keyExtractor={(item) => item.key}
              renderItem={renderAgendaItem}
              renderSectionHeader={renderSectionHeader}
              stickySectionHeadersEnabled={true}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.agendaContent}
              refreshing={isRefreshing}
              onRefresh={() => loadEvents(true)}
              ListEmptyComponent={
                filtersActive ? (
                  <EmptyState
                    compact
                    icon="filter"
                    title="Nenhum evento com esses filtros"
                    message="Tente outro tipo ou limpe a busca."
                    actionLabel="Limpar filtros"
                    onAction={clearFilters}
                  />
                ) : (
                  <Text style={styles.noEvents}>Nenhum evento futuro encontrado.</Text>
                )
              }
            />
          </View>
        )}

        {/* Modal de Detalhes do Evento */}
        <Modal
          visible={isModalVisible}
          animationType={modalAnimation}
          transparent={true}
          onRequestClose={closeEventDetails}
        >
          <View style={styles.modalOverlay}>
            {/* Android edge-to-edge: a folha desenha sob a barra de navegação */}
            <View
              style={[styles.modalContent, { paddingBottom: 20 + insets.bottom, marginTop: insets.top + 24 }]}
              accessibilityViewIsModal
            >
              <ScrollView showsVerticalScrollIndicator={false}>
                {selectedEvent && (
                  <>
                    <View style={styles.modalHeader}>
                      <View
                        style={[
                          styles.modalTypeTag,
                          { backgroundColor: eventColor(selectedEvent) },
                        ]}
                      >
                        {selectedEvent.isFixed && (
                          <Ionicons name="repeat" size={12} color={textOn(eventColor(selectedEvent))} />
                        )}
                        <Text style={[styles.modalTypeText, { color: textOn(eventColor(selectedEvent)) }]}>
                          {eventLabel(selectedEvent)}
                        </Text>
                      </View>
                      <IconButton icon="times" label="Fechar" color={colors.textSecondary} onPress={closeEventDetails} />
                    </View>

                    <Text style={styles.modalTitle} accessibilityRole="header">{selectedEvent.title}</Text>
                    {isOff(selectedEvent) && (
                      <Text style={[styles.eventOffText, styles.modalOffText]}>
                        {selectedEvent.isFixed
                          ? `Não haverá nesta data${selectedEvent.cancelReason ? ` — ${selectedEvent.cancelReason}` : ''}`
                          : 'Este evento foi cancelado.'}
                      </Text>
                    )}

                    <View style={styles.modalInfoRow}>
                      <Text style={styles.modalLabel}>Data e hora</Text>
                      <Text style={styles.modalValue}>
                        {(() => {
                          const meta = getEventDateMeta(selectedEvent);
                          if (meta.isMultiDay) {
                            const startPart = meta.isAllDay
                              ? formatToBrazilianDate(selectedEvent.startDate, 'dd/MM/yyyy')
                              : `${formatToBrazilianDate(selectedEvent.startDate, 'dd/MM/yyyy')} às ${formatToBrazilianDate(selectedEvent.startDate, 'HH:mm')}`;
                            const endPart = meta.isAllDay
                              ? format(meta.end, 'dd/MM/yyyy', { locale: ptBR })
                              : `${format(meta.end, 'dd/MM/yyyy', { locale: ptBR })} às ${format(meta.end, 'HH:mm', { locale: ptBR })}`;
                            return `${startPart}  →  ${endPart}  (${meta.dayCount} dias)`;
                          }
                          if (meta.isAllDay) {
                            return `${formatToBrazilianDate(selectedEvent.startDate, 'dd/MM/yyyy')} · Dia todo`;
                          }
                          return `${formatToBrazilianDate(selectedEvent.startDate, 'dd/MM/yyyy')} às ${formatToBrazilianDate(selectedEvent.startDate, 'HH:mm')}`;
                        })()}
                      </Text>
                    </View>

                    <View style={styles.modalInfoRow}>
                      <Text style={styles.modalLabel}>Local</Text>
                      <Text style={styles.modalValue}>{selectedEvent.location || 'A definir'}</Text>
                    </View>

                    {selectedEvent.description && (
                      <View style={styles.modalDescriptionContainer}>
                        <Text style={styles.modalLabel}>Descrição</Text>
                        <Text style={styles.modalDescription}>{selectedEvent.description}</Text>
                      </View>
                    )}

                    {/* Adicionar à agenda nativa do celular (não para o que não vai acontecer) */}
                    {!isOff(selectedEvent) && (
                    <TouchableOpacity
                      style={styles.addToCalendarButton}
                      onPress={() => handleAddToDeviceCalendar(selectedEvent)}
                      disabled={addingToCalendar}
                      accessibilityRole="button"
                      accessibilityState={{ busy: addingToCalendar }}
                    >
                      {addingToCalendar ? (
                        <ActivityIndicator size="small" color={colors.highlight} />
                      ) : (
                        <>
                          <Ionicons name="calendar" size={16} color={colors.highlight} />
                          <Text style={styles.addToCalendarText}>Adicionar à minha agenda</Text>
                        </>
                      )}
                    </TouchableOpacity>
                    )}

                    {/* Escalas de Serviço (não se aplica à agenda fixa) */}
                    {!selectedEvent.isFixed && (
                    <View style={styles.serviceRosterSection}>
                      <Text style={styles.serviceRosterSectionTitle} accessibilityRole="header">Escalas de serviço</Text>

                      {isLoadingRosters ? (
                        <View style={styles.rostersLoading}>
                          <ActivityIndicator size="small" color={colors.primary} />
                          <Text style={styles.rostersLoadingText}>Carregando escalas…</Text>
                        </View>
                      ) : serviceRosters.length > 0 ? (
                        serviceRosters.map((roster) => (
                          (() => {
                            const members = getRosterMembers(roster);
                            const summary = getRosterStatusSummary(roster);

                            return (
                          <View key={roster.id} style={styles.rosterCard}>
                            <View style={styles.rosterHeader}>
                              <Text style={styles.rosterPastoralName}>{roster.pastoralName}</Text>
                            </View>
                            <Text style={styles.rosterResponsibilities}>{roster.responsibilities}</Text>
                            <View style={styles.rosterSummary}>
                              <Text style={styles.rosterSummaryText}>
                                Escalados: {summary.total} • Confirmados: {summary.confirmed} •
                                Pendentes: {summary.pending} • Presenças: {summary.checkedIn}
                              </Text>
                            </View>
                            <View style={styles.rosterMembers}>
                              <Text style={styles.rosterMembersLabel}>Escalados:</Text>
                              {members.map((member) => (
                                <View key={member.id} style={styles.memberItem}>
                                  <View style={styles.memberAvatar}>
                                    <Text style={styles.memberAvatarText}>
                                      {member.name.charAt(0).toUpperCase()}
                                    </Text>
                                  </View>
                                  <View style={styles.memberInfo}>
                                    <Text style={styles.memberName}>{member.name}</Text>
                                    {member.role && (
                                      <Text style={styles.memberRole}>{member.role}</Text>
                                    )}
                                    <Text style={[styles.memberStatus, getMemberStatusStyle(member)]}>
                                      {getMemberStatusLabel(member)}
                                    </Text>
                                  </View>
                                </View>
                              ))}
                            </View>
                          </View>
                            );
                          })()
                        ))
                      ) : rostersError ? (
                        <ErrorState
                          compact
                          error={rostersError}
                          title="Não foi possível carregar as escalas"
                          onRetry={() => loadRosters(selectedEvent)}
                        />
                      ) : (
                        <View style={styles.noRosters}>
                          <Text style={styles.noRostersText}>
                            Nenhuma escala de serviço cadastrada para este evento.
                          </Text>
                        </View>
                      )}
                    </View>
                    )}

                    <TouchableOpacity style={styles.modalCloseButton} onPress={closeEventDetails} accessibilityRole="button">
                      <Text style={styles.modalCloseButtonText}>Fechar</Text>
                    </TouchableOpacity>
                  </>
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>
      </View>
    </SafeAreaView>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: colors.background,
    },
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    centered: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: colors.background,
    },
    message: {
      fontSize: 16,
      color: colors.textSecondary,
    },
    toolbar: {
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 8,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    toolbarTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 10,
    },
    viewToggle: {
      flexDirection: 'row',
      backgroundColor: colors.surface,
      borderRadius: 999,
      padding: 4,
      alignSelf: 'flex-start',
    },
    refreshButton: {
      width: MIN_TOUCH,
      height: MIN_TOUCH,
      borderRadius: MIN_TOUCH / 2,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    viewToggleButton: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: TOGGLE_HEIGHT,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 999,
      gap: 6,
    },
    viewToggleButtonActive: {
      backgroundColor: colors.highlight,
    },
    viewToggleText: {
      fontSize: FONT_SIZE.badge,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    viewToggleTextActive: {
      color: colors.onPrimary,
    },
    searchBar: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.card,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.inputBorder,
      paddingHorizontal: 12,
      paddingVertical: 8,
      marginBottom: 10,
    },
    searchInput: {
      flex: 1,
      marginLeft: 8,
      color: colors.text,
    },
    clearButton: {
      marginLeft: 6,
    },
    typeFilters: {
      paddingRight: 8,
      // Espaço para o hitSlop dos chips (o Android não aceita toque fora da rolagem)
      paddingVertical: (MIN_TOUCH - CHIP_HEIGHT) / 2,
    },
    typeChip: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: CHIP_HEIGHT,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.inputBorder,
      marginRight: 8,
    },
    // Selecionado = cheio na cor de ação (mesmo padrão do Chip do app)
    typeChipActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    typeChipText: {
      fontSize: FONT_SIZE.badge,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    typeChipTextActive: {
      color: colors.onPrimary,
    },
    typeDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      marginRight: 6,
    },
    typeDotOnActive: {
      borderWidth: 1,
      borderColor: colors.onPrimary,
    },
    typeChipIcon: {
      marginRight: 6,
    },
    agendaContainer: {
      flex: 1,
      paddingHorizontal: 16,
      paddingTop: 8,
    },
    agendaList: {
      flex: 1,
    },
    agendaContent: {
      paddingBottom: 24,
    },
    sectionHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: 8,
      paddingHorizontal: 2,
      backgroundColor: colors.background,
    },
    sectionHeaderLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flex: 1,
    },
    sectionHeaderRelative: {
      fontSize: FONT_SIZE.badge,
      fontWeight: '800',
      color: colors.highlight,
      backgroundColor: colors.highlightLight,
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 8,
      overflow: 'hidden',
      letterSpacing: 0.5,
    },
    sectionHeaderText: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.text,
    },
    sectionHeaderCount: {
      fontSize: FONT_SIZE.caption,
      color: colors.textTertiary,
      fontWeight: '600',
    },
    eventsContainer: {
      flex: 1,
      padding: 15,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    eventsTitle: {
      fontSize: 18,
      fontWeight: 'bold',
      marginBottom: 10,
      color: colors.text,
    },
    eventsList: {
      flex: 1,
    },
    eventsListContent: {
      paddingBottom: 20,
    },
    eventItem: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 10,
      padding: 12,
      backgroundColor: colors.card,
      borderRadius: 8,
    },
    eventTypeIndicator: {
      width: 4,
      height: '100%',
      borderRadius: 2,
      marginRight: 10,
      minHeight: 40,
    },
    eventTimeCol: {
      minWidth: 52,
      marginRight: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    eventTime: {
      fontSize: 16,
      fontWeight: 'bold',
      color: colors.highlight,
      textAlign: 'center',
    },
    eventTimeSub: {
      fontSize: FONT_SIZE.caption,
      fontWeight: '600',
      color: colors.highlight,
      textAlign: 'center',
      marginTop: -2,
    },
    eventDetails: {
      flex: 1,
    },
    eventTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    eventTitle: {
      fontSize: 16,
      fontWeight: '500',
      color: colors.text,
      flexShrink: 1,
    },
    rangeChip: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      gap: 4,
      marginTop: 3,
      marginBottom: 1,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 6,
      backgroundColor: colors.highlightLight,
    },
    rangeChipText: {
      fontSize: FONT_SIZE.caption,
      fontWeight: '600',
      color: colors.highlight,
    },
    eventTitleOff: { textDecorationLine: 'line-through', color: colors.textTertiary },
    eventOffText: { color: colors.error, fontWeight: '700' },
    // "Acontecendo agora": verde + texto (nunca só a cor)
    liveBadge: {
      alignSelf: 'flex-start',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginTop: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 6,
      backgroundColor: colors.success + '1F',
    },
    liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.success },
    liveBadgeText: { fontSize: FONT_SIZE.caption, fontWeight: '800', color: colors.success },
    // Aviso discreto: eventos fora do plano da comunidade (ou sem conexão)
    planNotice: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      marginHorizontal: 16,
      marginTop: 8,
      marginBottom: 4,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: 10,
      backgroundColor: colors.card,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    planNoticeText: { flex: 1, fontSize: 13, lineHeight: 18, color: colors.textSecondary },
    loadNotice: { marginHorizontal: 16, marginTop: 8, marginBottom: 4 },
    eventLocation: {
      fontSize: 14,
      color: colors.textSecondary,
    },
    favoriteButton: {
      marginRight: 2,
    },
    noEvents: {
      fontSize: 16,
      color: colors.textSecondary,
      textAlign: 'center',
      marginTop: 20,
    },
    // Botão "Hoje" acima do mês
    calBar: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: 8,
      paddingHorizontal: 16,
      paddingTop: 6,
    },
    todayButton: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: CHIP_HEIGHT,
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.highlight,
    },
    todayButtonText: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.highlight,
    },
    // Grupo de eventos repetidos (ex.: várias missas)
    groupRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 10,
      padding: 12,
      backgroundColor: colors.card,
      borderRadius: 8,
    },
    groupBadge: {
      width: 34,
      height: 34,
      borderRadius: 17,
      backgroundColor: colors.highlightLight,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 12,
    },
    groupBadgeText: {
      fontSize: 15,
      fontWeight: '800',
    },
    groupChildren: {
      paddingLeft: 14,
      marginBottom: 6,
    },
    // Visão Semana
    weekContainer: {
      flex: 1,
    },
    weekStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 6,
      paddingVertical: 8,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    weekDay: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 6,
      borderRadius: 10,
      marginHorizontal: 1,
    },
    weekDaySelected: {
      backgroundColor: colors.highlight,
    },
    // Dia da semana: o mínimo do app (7 colunas + setas cabem em 360 pt)
    weekDayName: {
      fontSize: FONT_SIZE.badge,
      color: colors.textTertiary,
      textTransform: 'uppercase',
      fontWeight: '600',
    },
    weekDayNum: {
      fontSize: 16,
      fontWeight: '700',
      color: colors.text,
      marginTop: 2,
    },
    weekDayTextSel: {
      color: colors.onPrimary,
    },
    weekDayToday: {
      color: colors.highlight,
    },
    weekDot: {
      width: 5,
      height: 5,
      borderRadius: 3,
      backgroundColor: colors.highlight,
      marginTop: 3,
    },
    allDayBanner: {
      paddingHorizontal: 12,
      paddingVertical: 8,
      gap: 6,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    allDayChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.card,
      borderLeftWidth: 3,
      borderRadius: 6,
      paddingHorizontal: 10,
      paddingVertical: 7,
    },
    allDayChipText: {
      flex: 1,
      fontSize: 13,
      fontWeight: '600',
      color: colors.text,
    },
    timelineWrap: {
      flex: 1,
    },
    timelineEmpty: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingTop: 60,
      gap: 8,
    },
    // Botão adicionar à agenda (modal)
    addToCalendarButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      marginTop: 14,
      paddingVertical: 12,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.highlight,
      backgroundColor: colors.highlightLight,
    },
    addToCalendarText: {
      fontSize: 15,
      fontWeight: '700',
      color: colors.highlight,
    },
    // Modal Styles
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
      marginBottom: 15,
    },
    modalTypeTag: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 15,
    },
    modalTypeText: {
      fontWeight: '600',
      fontSize: FONT_SIZE.badge,
    },
    modalOffText: {
      fontSize: 15,
      marginBottom: 10,
    },
    modalTitle: {
      fontSize: 22,
      fontWeight: 'bold',
      marginBottom: 20,
      color: colors.text,
    },
    modalInfoRow: {
      marginBottom: 15,
    },
    modalLabel: {
      fontSize: 14,
      fontWeight: '600',
      color: colors.textSecondary,
      marginBottom: 4,
    },
    modalValue: {
      fontSize: 16,
      color: colors.text,
    },
    modalDescriptionContainer: {
      marginBottom: 15,
    },
    modalDescription: {
      fontSize: 16,
      color: colors.text,
      lineHeight: 22,
    },
    // Service Roster Styles
    serviceRosterSection: {
      marginTop: 10,
      marginBottom: 20,
    },
    serviceRosterSectionTitle: {
      fontSize: 18,
      fontWeight: 'bold',
      color: colors.text,
      marginBottom: 15,
    },
    rostersLoading: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 20,
    },
    rostersLoadingText: {
      marginLeft: 10,
      color: colors.textSecondary,
    },
    rosterCard: {
      backgroundColor: colors.card,
      borderRadius: 12,
      padding: 15,
      marginBottom: 12,
      borderLeftWidth: 4,
      borderLeftColor: colors.primary,
    },
    rosterHeader: {
      marginBottom: 8,
    },
    rosterPastoralName: {
      fontSize: 16,
      fontWeight: 'bold',
      color: colors.text,
    },
    rosterResponsibilities: {
      fontSize: 14,
      color: colors.textSecondary,
      marginBottom: 12,
      fontStyle: 'italic',
    },
    rosterSummary: {
      borderTopWidth: 1,
      borderTopColor: colors.border,
      paddingTop: 8,
      marginBottom: 10,
    },
    rosterSummaryText: {
      fontSize: FONT_SIZE.caption,
      color: colors.textSecondary,
      fontWeight: '500',
    },
    rosterMembers: {
      borderTopWidth: 1,
      borderTopColor: colors.border,
      paddingTop: 10,
    },
    rosterMembersLabel: {
      fontSize: FONT_SIZE.caption,
      fontWeight: '600',
      color: colors.textTertiary,
      marginBottom: 8,
      textTransform: 'uppercase',
    },
    memberItem: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 8,
    },
    memberAvatar: {
      width: 32,
      height: 32,
      borderRadius: 16,
      backgroundColor: colors.primary,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: 10,
    },
    memberAvatarText: {
      color: colors.onPrimary,
      fontWeight: 'bold',
      fontSize: 14,
    },
    memberInfo: {
      flex: 1,
    },
    memberName: {
      fontSize: 14,
      color: colors.text,
      fontWeight: '500',
    },
    memberRole: {
      fontSize: FONT_SIZE.caption,
      color: colors.textTertiary,
    },
    memberStatus: {
      fontSize: FONT_SIZE.caption,
      marginTop: 2,
      fontWeight: '600',
    },
    statusPending: {
      color: colors.warning,
    },
    statusConfirmed: {
      color: colors.primary,
    },
    statusDeclined: {
      color: colors.error,
    },
    statusCheckedIn: {
      color: colors.success,
    },
    noRosters: {
      backgroundColor: colors.highlightLight,
      padding: 15,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.highlight,
    },
    noRostersText: {
      fontSize: 14,
      color: colors.textSecondary,
      textAlign: 'center',
    },
    modalCloseButton: {
      backgroundColor: colors.primary,
      padding: 15,
      borderRadius: 10,
      alignItems: 'center',
      marginTop: 10,
    },
    modalCloseButtonText: {
      color: colors.onPrimary,
      fontSize: 16,
      fontWeight: '600',
    },
  });
