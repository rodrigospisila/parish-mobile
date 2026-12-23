import React, { useCallback, useMemo, useRef, useState } from 'react';
import { TITHE_HIDDEN } from '../../src/config/storeRules';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
// SafeAreaView da safe-area-context: o do react-native só vale no iOS (no Android
// com edge-to-edge o topo ficava sob o relógio/bateria)
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { useAuth } from '../../src/context/AuthContext';
import { useEntitlements, usePlanLock } from '../../src/context/EntitlementsContext';
import PlanLockedState from '../../src/components/PlanLockedState';
import { useColors } from '../../src/context/ThemeContext';
import {
  CoordinatorAssignmentSummary,
  CoordinatorScheduleSummary,
  FixedPendingItem,
  createScheduleFromFixed,
  generateAllFixedPending,
  getCoordinatorScheduleOverview,
  getFixedSchedulePending,
} from '../../src/services/coordinatorService';
import {
  scheduleDayKey,
  scheduleStartDate,
  scheduleTimeLabel,
  scheduleWhenLabel,
} from '../../src/services/scheduleService';
import { isFinancialRole } from '../../src/services/titheService';
import { canManageScheduleCancellations } from '../../src/services/massScheduleService';
import { FontAwesome5 } from '@expo/vector-icons';
import { coordinatesAnyPastoral } from '../../src/utils/pastoralCoordination';
import { Chip, ErrorState, FONT_SIZE, HIT_SLOP, MIN_TOUCH, Notice, describeLoadError } from '../../src/components/ui';
import { countLabel } from '../../src/types';

type AssignmentFilter = 'all' | 'PENDING' | 'CONFIRMED' | 'DECLINED' | 'CHECKED_IN';
type DateRange = 'next7' | 'next30' | 'next90' | 'last30';

/** Pendências da agenda fixa listadas antes do "Ver todas". */
const FIXED_PENDING_PREVIEW = 6;

const coordinatorRoles = [
  'SYSTEM_ADMIN',
  'DIOCESAN_ADMIN',
  'PARISH_ADMIN',
  'COMMUNITY_COORDINATOR',
  'PASTORAL_COORDINATOR',
];

const FIXED_TYPE_LABELS: Record<string, string> = {
  MASS: 'Missa',
  WORD_CELEBRATION: 'Celebração da Palavra',
  CONFESSION: 'Confissão',
  ADORATION: 'Adoração',
  ROSARY: 'Terço',
};

/** Selo de situação no cartão (escala aberta não leva selo). */
const SCHEDULE_STATUS_BADGE: Partial<Record<string, string>> = {
  CLOSED: 'Fechada',
  COMPLETED: 'Concluída',
  CANCELLED: 'Cancelada',
};

/** Local do evento; escala da agenda fixa não tem local próprio: vale a comunidade. */
const placeOf = (schedule: CoordinatorScheduleSummary) =>
  schedule.event.location || schedule.event.community?.name || '';

const FIXED_WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/** Formata 'YYYY-MM-DD' sem deslocar o dia por fuso. */
const fixedDateLabel = (isoDate: string) => {
  const [year, month, day] = isoDate.split('-').map(Number);
  const weekday = FIXED_WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  return `${weekday}., ${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}`;
};

// Escala da agenda fixa grava o dia à meia-noite UTC e a hora em startTime:
// ordenar e agrupar pelo início real (no fuso do aparelho viraria a véspera)
const startTimeOf = (schedule: CoordinatorScheduleSummary) => scheduleStartDate(schedule)?.getTime() ?? 0;

/**
 * Escala que já começou: só nela faz sentido falar em presença (a de hoje à noite,
 * de manhã, daria 0%). Escala só com o dia começa à meia-noite e vale o dia todo.
 */
const hasStarted = (schedule: CoordinatorScheduleSummary, now: number) => {
  const start = scheduleStartDate(schedule);
  return !!start && start.getTime() <= now;
};

export default function CoordinationScreen() {
  const colors = useColors();
  const router = useRouter();
  const { user } = useAuth();
  // Escalas fora do plano: o atalho grátis ("Horários da semana") continua; o
  // do dízimo some se o dízimo também não estiver ativo; o painel vira estado calmo
  // O painel (coordinator-overview) é decidido pelo usuário, sem comunidade na
  // rota: vale a principal (403 dela ou o /me/entitlements) e o 403 da chamada
  const { refresh: refreshPlan, isLockedFor } = useEntitlements();
  const reloadOnRecheck = useRef<() => void>(() => undefined);
  const { locked: schedulesLocked, track: trackPlan } = usePlanLock('schedules', {
    communityId: user?.communityId,
    onRecheck: () => reloadOnRecheck.current(),
  });
  const [schedules, setSchedules] = useState<CoordinatorScheduleSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  // Falha ao carregar o painel: erro com "Tentar de novo" (sem zerar a lista)
  const [loadError, setLoadError] = useState<unknown>(null);
  const [assignmentFilter, setAssignmentFilter] = useState<AssignmentFilter>('all');
  const [dateRange, setDateRange] = useState<DateRange>('next30');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  // Visão do painel: lista (padrão) ou calendário mensal
  const [view, setView] = useState<'list' | 'calendar'>('list');
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [calSelectedDay, setCalSelectedDay] = useState<string | null>(null);
  // Agenda fixa sem escala (pendencias dos proximos 30 dias)
  const [fixedPending, setFixedPending] = useState<FixedPendingItem[]>([]);
  const [creatingFixedKey, setCreatingFixedKey] = useState<string | null>(null);
  const [showAllFixed, setShowAllFixed] = useState(false);

  // Mesma regra da tab e do backend: papel gestor OU coordenação de alguma
  // pastoral (vice-coordenação não conta — as ações dariam 403)
  const isCoordinator = (!!user?.role && coordinatorRoles.includes(user.role)) || coordinatesAnyPastoral(user);
  const styles = createStyles(colors);
  // Tesouraria/coordenação de comunidade: atalho para o modo agente do Dízimo
  const isFinancial = isFinancialRole(user?.role);
  // Padre/secretaria/coordenação da comunidade: avisar que um horário fixo não vai acontecer
  const canSuspendSchedules = canManageScheduleCancellations(user?.role);

  const getDateRangeParams = useCallback(() => {
    // Calendário: carrega o mês exibido inteiro
    if (view === 'calendar') {
      const from = new Date(calMonth.getFullYear(), calMonth.getMonth(), 1, 0, 0, 0);
      const to = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 0, 23, 59, 59);
      return { from: from.toISOString(), to: to.toISOString() };
    }
    const now = new Date();
    // Período passado com limite: sem from/to viriam todas as escalas de meses atrás
    if (dateRange === 'last30') {
      const from = new Date(now);
      from.setDate(from.getDate() - 30);
      from.setHours(0, 0, 0, 0);
      const to = new Date(now);
      to.setHours(23, 59, 59, 999);
      return { from: from.toISOString(), to: to.toISOString() };
    }
    const from = new Date(now);
    from.setHours(0, 0, 0, 0);
    const to = new Date(now);
    if (dateRange === 'next7') to.setDate(to.getDate() + 7);
    else if (dateRange === 'next30') to.setDate(to.getDate() + 30);
    else if (dateRange === 'next90') to.setDate(to.getDate() + 90);
    to.setHours(23, 59, 59, 999);
    return { from: from.toISOString(), to: to.toISOString() };
  }, [calMonth, dateRange, view]);

  const loadOverview = useCallback(
    async (refresh = false) => {
      if (!isCoordinator) {
        setSchedules([]);
        setIsLoading(false);
        return;
      }

      if (refresh) {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }

      try {
        const [data, pending] = await Promise.all([
          getCoordinatorScheduleOverview(getDateRangeParams()),
          getFixedSchedulePending(30).catch(() => [] as FixedPendingItem[]),
        ]);
        setSchedules(data);
        setFixedPending(pending);
        setLoadError(null);
        trackPlan(null);
      } catch (error) {
        // Falha de rede/servidor não vira "Nenhuma escala encontrada": a tela
        // mostra o erro e mantém o que já estava carregado
        if (!trackPlan(error)) {
          console.error('Erro ao carregar painel de coordenação:', error);
          setLoadError(error);
        }
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [isCoordinator, getDateRangeParams, trackPlan],
  );
  reloadOnRecheck.current = () => void loadOverview();

  useFocusEffect(
    useCallback(() => {
      loadOverview();
    }, [loadOverview]),
  );

  // Coordenador de pastoral ve apenas pendencias que envolvem suas pastorais
  const visibleFixedPending = useMemo(() => {
    const myIds = new Set((user?.pastorals ?? []).map((pastoral) => pastoral.id));
    if (user?.role !== 'PASTORAL_COORDINATOR' || myIds.size === 0) return fixedPending;
    return fixedPending.filter((item) => item.pastorals.some((p) => myIds.has(p.id)));
  }, [fixedPending, user]);

  const handleGenerateAllFixed = () => {
    if (visibleFixedPending.length === 0 || creatingFixedKey) return;
    const pendingCount = visibleFixedPending.length;
    Alert.alert(
      'Gerar todas as escalas',
      `${pendingCount === 1 ? 'Criar a escala pendente' : `Criar as ${pendingCount} escalas pendentes`} da agenda fixa dos próximos 30 dias? As pastorais de cada horário serão copiadas.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: `Gerar ${visibleFixedPending.length}`,
          onPress: async () => {
            setCreatingFixedKey('__all__');
            try {
              const myIds = (user?.pastorals ?? []).map((pastoral) => pastoral.id);
              const result = await generateAllFixedPending(
                30,
                user?.role === 'PASTORAL_COORDINATOR' ? myIds : undefined,
              );
              await loadOverview(true);
              Alert.alert(
                'Escalas criadas',
                result.failed > 0
                  ? `${countLabel(result.created, 'escala criada', 'escalas criadas')}; ${
                      result.failed === 1 ? '1 não pôde ser criada' : `${result.failed} não puderam ser criadas`
                    }.`
                  : `${countLabel(result.created, 'escala criada', 'escalas criadas')}. Agora escale os membros de cada uma.`,
              );
            } catch (error: any) {
              Alert.alert('Erro', error?.message ?? 'Erro ao gerar as escalas');
            } finally {
              setCreatingFixedKey(null);
            }
          },
        },
      ],
    );
  };

  const handleCreateFixedSchedule = (item: FixedPendingItem) => {
    // Uma criação por vez (inclusive enquanto "Gerar todas" roda)
    if (creatingFixedKey) return;
    const key = `${item.massScheduleId}-${item.date}`;
    const label = FIXED_TYPE_LABELS[item.type] ?? item.type;
    Alert.alert(
      'Criar escala',
      `Criar a escala de ${label} de ${fixedDateLabel(item.date)} às ${item.time}? As pastorais do horário fixo serão copiadas.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Criar escala',
          onPress: async () => {
            setCreatingFixedKey(key);
            try {
              const created = await createScheduleFromFixed(item.massScheduleId, item.date);
              await loadOverview(true);
              Alert.alert('Escala criada', 'Deseja abrir a escala para escalar os membros?', [
                { text: 'Depois', style: 'cancel' },
                {
                  text: 'Abrir escala',
                  onPress: () => router.push(`/coordination/${created.id}` as never),
                },
              ]);
            } catch (error: any) {
              Alert.alert('Erro', error?.message ?? 'Erro ao criar a escala');
            } finally {
              setCreatingFixedKey(null);
            }
          },
        },
      ],
    );
  };

  // Arredondado ao minuto: o resumo não precisa ser recalculado a cada renderização
  const nowMinute = Math.floor(Date.now() / 60_000) * 60_000;

  const summary = useMemo(
    () =>
      // Escala cancelada não conta nos indicadores (continua na lista com o selo)
      schedules.filter((s) => s.status !== 'CANCELLED').reduce(
        (acc, s) => {
          acc.total += s.counts.total;
          acc.pending += s.counts.pending;
          acc.confirmed += s.counts.confirmed;
          acc.declined += s.counts.declined;
          acc.checkedIn += s.counts.checkedIn;
          // Presença só se mede em escala que já começou: a que ainda não começou sempre daria 0%
          if (hasStarted(s, nowMinute)) acc.startedTotal += s.counts.total;
          return acc;
        },
        { total: 0, pending: 0, confirmed: 0, declined: 0, checkedIn: 0, startedTotal: 0 },
      ),
    [schedules, nowMinute],
  );

  const attendanceRate =
    summary.startedTotal > 0 ? Math.round((summary.checkedIn / summary.startedTotal) * 100) : 0;

  // Próximos dias: a mais perto primeiro; últimos 30 dias: a mais recente primeiro
  const sortedSchedules = useMemo(
    () =>
      schedules
        .slice()
        .sort((a, b) => (dateRange === 'last30' ? startTimeOf(b) - startTimeOf(a) : startTimeOf(a) - startTimeOf(b))),
    [schedules, dateRange],
  );

  // ===== Calendário =====
  const toDayKey = (date: Date) => {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
      date.getDate(),
    ).padStart(2, '0')}`;
  };

  const schedulesByDay = useMemo(() => {
    const map = new Map<string, CoordinatorScheduleSummary[]>();
    for (const schedule of schedules) {
      const key = scheduleDayKey(schedule);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(schedule);
    }
    for (const list of map.values()) {
      list.sort((a, b) => startTimeOf(a) - startTimeOf(b));
    }
    return map;
  }, [schedules]);

  const calCells = useMemo(() => {
    const first = new Date(calMonth.getFullYear(), calMonth.getMonth(), 1);
    const start = new Date(first);
    start.setDate(first.getDate() - first.getDay());
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return { date, key: toDayKey(date), inMonth: date.getMonth() === calMonth.getMonth() };
    });
  }, [calMonth]);

  /** Dias do mês exibido que têm escalas (para a agenda com nomes). */
  const agendaDays = useMemo(
    () =>
      Array.from(schedulesByDay.keys())
        .filter((key) => {
          const [year, month] = key.split('-').map(Number);
          return year === calMonth.getFullYear() && month === calMonth.getMonth() + 1;
        })
        .sort(),
    [calMonth, schedulesByDay],
  );

  const agendaDayLabel = (dayKey: string) => {
    const [year, month, day] = dayKey.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    const weekdays = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
    return `${weekdays[date.getDay()]}, ${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}`;
  };

  const monthLabel = calMonth.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });

  const getFilteredAssignments = (assignments: CoordinatorAssignmentSummary[]) => {
    if (assignmentFilter === 'all') return assignments;
    if (assignmentFilter === 'CHECKED_IN') return assignments.filter((a) => a.checkedIn);
    return assignments.filter((a) => a.status === assignmentFilter);
  };

  const toggleExpand = (scheduleId: string) => {
    setExpandedIds((prev) => ({ ...prev, [scheduleId]: !prev[scheduleId] }));
  };

  const getStatusColor = (assignment: CoordinatorAssignmentSummary) => {
    if (assignment.checkedIn) return colors.success;
    if (assignment.status === 'CONFIRMED') return colors.success;
    if (assignment.status === 'DECLINED') return colors.error;
    return colors.warning;
  };

  const getStatusLabel = (assignment: CoordinatorAssignmentSummary) => {
    if (assignment.checkedIn) return 'Presente';
    if (assignment.status === 'CONFIRMED') return 'Confirmado';
    if (assignment.status === 'DECLINED') return 'Recusou';
    return 'Pendente';
  };

  if (!isCoordinator) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
        <View style={styles.centerState}>
          <Text style={styles.centerTitle}>Coordenação indisponível</Text>
          <Text style={styles.centerText}>
            Este painel aparece apenas para perfis com gestão de escalas.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <ScrollView
        style={styles.scrollView}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              void refreshPlan();
              void loadOverview(true);
            }}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Text style={styles.eyebrow}>Painel da coordenação</Text>
          <Text style={styles.title} accessibilityRole="header">Coordenação de escalas</Text>
          <Text style={styles.subtitle}>Pendências, confirmações e presenças da sua pastoral.</Text>
        </View>

        {/* Horários da semana: marcar "não haverá" num horário fixo */}
        {canSuspendSchedules && (
          <TouchableOpacity
            style={styles.weekCard}
            activeOpacity={0.85}
            onPress={() => router.push('/horarios-da-semana' as never)}
            accessibilityRole="button"
            accessibilityLabel="Horários da semana. Avise quando um horário não vai acontecer"
          >
            <View style={styles.weekIcon}>
              <FontAwesome5 name="calendar-times" size={18} color={colors.primary} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.weekTitle}>Horários da semana</Text>
              <Text style={styles.weekHint}>Avise quando uma missa ou um atendimento não vai acontecer</Text>
            </View>
            <FontAwesome5 name="chevron-right" size={14} color={colors.textTertiary} />
          </TouchableOpacity>
        )}

        {/* Modo agente do Dízimo (papéis financeiros) */}
        {isFinancial && !TITHE_HIDDEN && !isLockedFor('tithe', user?.communityId) && (
          <TouchableOpacity
            style={styles.agentCard}
            activeOpacity={0.85}
            onPress={() => router.push('/tithe-agent' as never)}
            accessibilityRole="button"
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.agentTitle}>Modo agente — registrar contribuição presencial</Text>
              <Text style={styles.agentHint}>
                Envelope, dinheiro, maquininha, Pix visto no extrato, transferência ou cheque — em nome do fiel.
              </Text>
            </View>
            <FontAwesome5 name="chevron-right" size={14} color={colors.textTertiary} />
          </TouchableOpacity>
        )}

        {schedulesLocked ? (
          <PlanLockedState title="Coordenação de escalas" />
        ) : (
        <>
        {/* Alternância Lista | Calendário */}
        <View style={styles.filterRow} accessibilityRole="tablist">
          {([
            { label: 'Lista', icon: 'list', value: 'list' },
            { label: 'Calendário', icon: 'calendar-alt', value: 'calendar' },
          ] as { label: string; icon: string; value: 'list' | 'calendar' }[]).map((item) => (
            <Chip
              key={item.value}
              role="tab"
              label={item.label}
              icon={item.icon}
              selected={view === item.value}
              onPress={() => {
                setView(item.value);
                setCalSelectedDay(null);
              }}
            />
          ))}
        </View>

        {/* Filtro de período */}
        {view === 'list' && (
        <View style={styles.filterRow}>
          {([
            { label: 'Próximos 7 dias', value: 'next7' },
            { label: 'Próximos 30 dias', value: 'next30' },
            { label: 'Próximos 90 dias', value: 'next90' },
            { label: 'Últimos 30 dias', value: 'last30' },
          ] as { label: string; value: DateRange }[]).map((item) => (
            <Chip
              key={item.value}
              label={item.label}
              selected={dateRange === item.value}
              onPress={() => setDateRange(item.value)}
            />
          ))}
        </View>
        )}

        {loadError && schedules.length > 0 ? (
          <Notice
            tone="warning"
            message={`${describeLoadError(loadError).title}. Mostrando as escalas carregadas antes.`}
            actionLabel="Tentar de novo"
            onAction={() => void loadOverview(true)}
            style={styles.noticeSpacing}
          />
        ) : null}

        {/* KPI cards */}
        <View style={styles.kpiGrid}>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiValue}>{summary.total}</Text>
            <Text style={styles.kpiLabel}>Membros{'\n'}escalados</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiValue}>{summary.pending}</Text>
            <Text style={styles.kpiLabel}>Pendentes</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiValue}>{summary.confirmed}</Text>
            <Text style={styles.kpiLabel}>Confirmados</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiValue}>{summary.declined}</Text>
            <Text style={styles.kpiLabel}>Recusas</Text>
          </View>
        </View>

        {/* Presença só aparece quando o período tem escala de hoje ou passada */}
        {summary.startedTotal > 0 ? (
          <View style={styles.kpiRowSingle}>
            <View style={[styles.kpiCardAccent, { borderLeftColor: colors.success }]}>
              <Text style={styles.kpiValue}>{summary.checkedIn}</Text>
              <Text style={styles.kpiLabel}>Presenças</Text>
            </View>
            <View style={[styles.kpiCardAccent, { borderLeftColor: colors.highlight }]}>
              <Text style={styles.kpiValue}>{attendanceRate}%</Text>
              <Text style={styles.kpiLabel}>Taxa de presença</Text>
            </View>
          </View>
        ) : null}

        {/* Agenda fixa sem escala */}
        {view === 'list' && visibleFixedPending.length > 0 && (
          <View style={styles.fixedPendingCard}>
            <View style={styles.fixedPendingHeader}>
              <Text
                style={[styles.fixedPendingTitle, { flex: 1 }]}
                accessibilityRole="header"
                accessibilityLabel={`Agenda fixa sem escala: ${visibleFixedPending.length}`}
              >
                📌 Agenda fixa sem escala ({visibleFixedPending.length})
              </Text>
              <TouchableOpacity
                style={[
                  styles.fixedPendingButton,
                  creatingFixedKey !== null && styles.fixedPendingButtonDisabled,
                ]}
                disabled={creatingFixedKey !== null}
                onPress={handleGenerateAllFixed}
                accessibilityRole="button"
                accessibilityLabel="Gerar todas as escalas pendentes"
                accessibilityState={{ disabled: creatingFixedKey !== null, busy: creatingFixedKey === '__all__' }}
              >
                <Text style={styles.fixedPendingButtonText}>
                  {creatingFixedKey === '__all__' ? 'Gerando...' : '⚡ Gerar todas'}
                </Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.fixedPendingHint}>
              Horários fixos dos próximos 30 dias que ainda não receberam escala.
            </Text>
            {(showAllFixed ? visibleFixedPending : visibleFixedPending.slice(0, FIXED_PENDING_PREVIEW)).map((item) => {
              const key = `${item.massScheduleId}-${item.date}`;
              const label = FIXED_TYPE_LABELS[item.type] ?? item.type;
              return (
                <View key={key} style={styles.fixedPendingRow}>
                  <View style={styles.fixedPendingInfo}>
                    <Text style={styles.fixedPendingWhen}>
                      {label} · {fixedDateLabel(item.date)} às {item.time}
                      {item.notes ? ` — ${item.notes}` : ''}
                    </Text>
                    <Text style={styles.fixedPendingPastorals} numberOfLines={1}>
                      {item.pastorals.map((p) => p.name).join(' · ')}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={[
                      styles.fixedPendingButton,
                      creatingFixedKey !== null && styles.fixedPendingButtonDisabled,
                    ]}
                    disabled={creatingFixedKey !== null}
                    onPress={() => handleCreateFixedSchedule(item)}
                    accessibilityRole="button"
                    accessibilityLabel={`Criar escala de ${label}, ${fixedDateLabel(item.date)} às ${item.time}`}
                    accessibilityState={{ disabled: creatingFixedKey !== null, busy: creatingFixedKey === key }}
                  >
                    <Text style={styles.fixedPendingButtonText}>
                      {creatingFixedKey === key ? 'Criando…' : 'Criar escala'}
                    </Text>
                  </TouchableOpacity>
                </View>
              );
            })}
            {visibleFixedPending.length > FIXED_PENDING_PREVIEW && (
              <TouchableOpacity
                style={styles.expandButton}
                onPress={() => setShowAllFixed((prev) => !prev)}
                accessibilityRole="button"
                accessibilityState={{ expanded: showAllFixed }}
              >
                <Text style={styles.expandButtonText}>
                  {showAllFixed ? 'Ver menos' : `Ver todas (${visibleFixedPending.length})`}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Filtro de status dos membros */}
        {view === 'list' && (
        <View style={[styles.filterRow, styles.filterRowSpaced]}>
          {([
            { label: 'Todos', value: 'all' },
            { label: 'Pendentes', value: 'PENDING' },
            { label: 'Confirmados', value: 'CONFIRMED' },
            { label: 'Recusas', value: 'DECLINED' },
            { label: 'Presenças', value: 'CHECKED_IN' },
          ] as { label: string; value: AssignmentFilter }[]).map((item) => (
            <Chip
              key={item.value}
              label={item.label}
              selected={assignmentFilter === item.value}
              onPress={() => setAssignmentFilter(item.value)}
            />
          ))}
        </View>
        )}

        {/* Calendário mensal: grade compacta + agenda com os nomes */}
        {view === 'calendar' && (
          <View style={styles.calWrap}>
            <View style={styles.calToolbar}>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Mês anterior"
                style={styles.calNavButton}
                onPress={() => {
                  setCalMonth(new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1));
                  setCalSelectedDay(null);
                }}
              >
                <Text style={styles.calNavButtonText}>‹</Text>
              </TouchableOpacity>
              <Text style={styles.calMonthLabel}>{monthLabel}</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Próximo mês"
                style={styles.calNavButton}
                onPress={() => {
                  setCalMonth(new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1));
                  setCalSelectedDay(null);
                }}
              >
                <Text style={styles.calNavButtonText}>›</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.calTodayButton}
                accessibilityRole="button"
                accessibilityLabel="Ir para o mês atual"
                onPress={() => {
                  const now = new Date();
                  setCalMonth(new Date(now.getFullYear(), now.getMonth(), 1));
                  setCalSelectedDay(null);
                }}
              >
                <Text style={styles.calTodayButtonText}>Hoje</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.calWeekHead}>
              {['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((weekday, index) => (
                <Text key={index} style={styles.calWeekday}>
                  {weekday}
                </Text>
              ))}
            </View>

            {isLoading ? (
              <View style={styles.centerState}>
                <ActivityIndicator size="small" color={colors.primary} />
              </View>
            ) : loadError && schedules.length === 0 ? (
              <ErrorState compact error={loadError} onRetry={() => void loadOverview()} />
            ) : (
              <View style={styles.calGrid}>
                {calCells.map((cell) => {
                  const daySchedules = schedulesByDay.get(cell.key) ?? [];
                  const isToday = cell.key === toDayKey(new Date());
                  const isSelected = calSelectedDay === cell.key;
                  const swapsOfDay = daySchedules.reduce((sum, s) => sum + (s.counts.swapsPending ?? 0), 0);
                  return (
                    <TouchableOpacity
                      key={cell.key}
                      disabled={daySchedules.length === 0}
                      onPress={() => setCalSelectedDay(isSelected ? null : cell.key)}
                      accessibilityRole="button"
                      accessibilityLabel={[
                        `${agendaDayLabel(cell.key)}${isToday ? ', hoje' : ''}`,
                        daySchedules.length === 0
                          ? 'sem escalas'
                          : daySchedules.length === 1
                            ? '1 escala'
                            : `${daySchedules.length} escalas`,
                        swapsOfDay > 0 ? `${swapsOfDay} ${swapsOfDay === 1 ? 'pedido de troca' : 'pedidos de troca'}` : '',
                      ]
                        .filter(Boolean)
                        .join(', ')}
                      accessibilityState={{ selected: isSelected, disabled: daySchedules.length === 0 }}
                      style={[
                        styles.calCell,
                        !cell.inMonth && styles.calCellOut,
                        isToday && styles.calCellToday,
                        isSelected && styles.calCellSelected,
                      ]}
                    >
                      <Text style={[styles.calDayNum, !cell.inMonth && styles.calDayNumOut]}>
                        {cell.date.getDate()}
                      </Text>
                      {daySchedules.map((schedule) => (
                        <View
                          key={schedule.scheduleId}
                          style={[
                            styles.calPill,
                            schedule.counts.total === 0 && styles.calPillEmpty,
                          ]}
                        >
                          <Text
                            style={[
                              styles.calPillText,
                              schedule.counts.total === 0 && styles.calPillTextEmpty,
                            ]}
                            numberOfLines={1}
                          >
                            {schedule.counts.total === 0 ? '⚠' : schedule.counts.total}
                            {(schedule.counts.swapsPending ?? 0) > 0 ? ' 🔁' : ''}
                          </Text>
                        </View>
                      ))}
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            {/* Agenda do mês: nomes dos escalados dia a dia */}
            {!isLoading && !(loadError && schedules.length === 0) && agendaDays.length === 0 ? (
              <Text style={styles.calHint}>Nenhuma escala neste mês.</Text>
            ) : null}
            {!isLoading &&
              (calSelectedDay ? [calSelectedDay] : agendaDays).map((dayKey) => {
                const dayList = schedulesByDay.get(dayKey) ?? [];
                if (dayList.length === 0) return null;
                return (
                  <View key={dayKey} style={styles.agendaDay}>
                    <View style={styles.agendaDayHeader}>
                      <Text style={styles.agendaDayTitle} accessibilityRole="header">{agendaDayLabel(dayKey)}</Text>
                      {calSelectedDay === dayKey ? (
                        <TouchableOpacity
                          onPress={() => setCalSelectedDay(null)}
                          style={styles.linkButton}
                          hitSlop={HIT_SLOP}
                          accessibilityRole="button"
                        >
                          <Text style={styles.agendaShowAll}>Ver mês inteiro</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                    {dayList.map((schedule) => (
                      <View key={schedule.scheduleId} style={styles.agendaCard}>
                        <View style={styles.agendaCardHeader}>
                          <View style={styles.agendaCardHeaderText}>
                            <Text style={styles.agendaCardTitle}>{schedule.title}</Text>
                            {schedule.status && SCHEDULE_STATUS_BADGE[schedule.status] ? (
                              <Text style={[styles.statusSeal, schedule.status === 'CANCELLED' && styles.statusSealCancelled]}>
                                {SCHEDULE_STATUS_BADGE[schedule.status]}
                              </Text>
                            ) : null}
                            <Text style={styles.agendaCardMeta}>
                              {[scheduleTimeLabel(schedule), placeOf(schedule)]
                                .filter(Boolean)
                                .join(' • ')}
                            </Text>
                          </View>
                          {(schedule.counts.swapsPending ?? 0) > 0 ? (
                            <View style={[styles.alertChip, styles.alertChipSwap]}>
                              <Text
                                style={styles.alertChipSwapText}
                                accessibilityLabel={`Pedidos de troca: ${schedule.counts.swapsPending}`}
                              >
                                🔁 {schedule.counts.swapsPending}
                              </Text>
                            </View>
                          ) : null}
                        </View>

                        {schedule.assignments.length === 0 ? (
                          <View style={[styles.alertChip, styles.alertChipWarn, styles.agendaEmptyChip]}>
                            <Text style={styles.alertChipWarnText} accessibilityLabel="Nenhum membro escalado">
                              ⚠ Nenhum membro escalado
                            </Text>
                          </View>
                        ) : (
                          <View style={styles.agendaMemberList}>
                            {schedule.assignments.map((a) => (
                              <View key={a.id} style={styles.agendaMemberRow}>
                                <View style={styles.assignmentInfo}>
                                  <Text style={styles.agendaMemberName}>
                                    {a.memberName}
                                    {a.spouseId &&
                                    schedule.assignments.some((x) => x.memberId === a.spouseId)
                                      ? ' 💍'
                                      : ''}
                                    {a.hasPendingSwap ? ' 🔁' : ''}
                                  </Text>
                                  <Text style={styles.assignmentRole}>{a.role}</Text>
                                </View>
                                <View style={styles.statusBadge}>
                                  <View
                                    style={[styles.statusDot, { backgroundColor: getStatusColor(a) }]}
                                  />
                                  <Text style={[styles.statusText, { color: getStatusColor(a) }]}>
                                    {getStatusLabel(a)}
                                  </Text>
                                </View>
                              </View>
                            ))}
                          </View>
                        )}

                        <TouchableOpacity
                          style={styles.agendaOpenAction}
                          activeOpacity={0.85}
                          accessibilityRole="button"
                          accessibilityLabel={`Abrir escala ${schedule.title}`}
                          onPress={() =>
                            router.push({
                              pathname: '/coordination/[scheduleId]',
                              params: { scheduleId: schedule.scheduleId },
                            })
                          }
                        >
                          <Text style={styles.agendaOpenActionText}>Abrir escala</Text>
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                );
              })}
          </View>
        )}

        {/* Lista de escalas */}
        {view === 'list' &&
          (isLoading ? (
          <View style={styles.centerState}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={styles.centerText}>Carregando escalas...</Text>
          </View>
        ) : loadError && sortedSchedules.length === 0 ? (
          <View style={styles.emptyCard}>
            <ErrorState compact error={loadError} onRetry={() => void loadOverview()} />
          </View>
        ) : sortedSchedules.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>Nenhuma escala encontrada</Text>
            <Text style={styles.centerText}>
              Ajuste o período ou aguarde novas movimentações.
            </Text>
          </View>
        ) : (
          <View style={styles.list}>
            {sortedSchedules.map((schedule) => {
              const isExpanded = expandedIds[schedule.scheduleId];
              const filtered = getFilteredAssignments(schedule.assignments);
              const shown = isExpanded ? filtered : filtered.slice(0, 3);

              return (
                <View key={schedule.scheduleId} style={styles.scheduleCard}>
                  <View style={styles.scheduleHeader}>
                    <View style={styles.scheduleHeaderText}>
                      <Text style={styles.scheduleTitle}>{schedule.title}</Text>
                      {schedule.status && SCHEDULE_STATUS_BADGE[schedule.status] ? (
                        <Text style={[styles.statusSeal, schedule.status === 'CANCELLED' && styles.statusSealCancelled]}>
                          {SCHEDULE_STATUS_BADGE[schedule.status]}
                        </Text>
                      ) : null}
                      {/* Escala sem evento repete o próprio título no evento: só mostra se diferente */}
                      {schedule.event.title && schedule.event.title !== schedule.title ? (
                        <Text style={styles.scheduleEvent}>{schedule.event.title}</Text>
                      ) : null}
                      <Text style={styles.scheduleMeta}>
                        {scheduleWhenLabel(schedule)}
                      </Text>
                      {placeOf(schedule) ? <Text style={styles.scheduleMeta}>{placeOf(schedule)}</Text> : null}
                      {(schedule.counts.total === 0 || (schedule.counts.swapsPending ?? 0) > 0) && (
                        <View style={styles.alertChipsRow}>
                          {schedule.counts.total === 0 && (
                            <View style={[styles.alertChip, styles.alertChipWarn]}>
                              <Text style={styles.alertChipWarnText} accessibilityLabel="Nenhum membro escalado">
                                ⚠ Nenhum membro escalado
                              </Text>
                            </View>
                          )}
                          {(schedule.counts.swapsPending ?? 0) > 0 && (
                            <View style={[styles.alertChip, styles.alertChipSwap]}>
                              <Text
                                style={styles.alertChipSwapText}
                                accessibilityLabel={`Pedidos de troca: ${schedule.counts.swapsPending}`}
                              >
                                🔁 {schedule.counts.swapsPending} {schedule.counts.swapsPending === 1 ? 'troca' : 'trocas'}
                              </Text>
                            </View>
                          )}
                        </View>
                      )}
                    </View>
                    {/* Escala que ainda não começou: confirmações no lugar da presença (sempre 0%) */}
                    {hasStarted(schedule, nowMinute) ? (
                      <View style={styles.rateBadge}>
                        <Text style={styles.rateBadgeValue}>
                          {Math.round(schedule.attendanceRate)}%
                        </Text>
                        <Text style={styles.rateBadgeLabel}>presença</Text>
                      </View>
                    ) : schedule.counts.total > 0 ? (
                      <View
                        style={styles.rateBadge}
                        accessible
                        accessibilityLabel={`${schedule.counts.confirmed} de ${schedule.counts.total} confirmados`}
                      >
                        <Text style={styles.rateBadgeValue}>
                          {schedule.counts.confirmed} de {schedule.counts.total}
                        </Text>
                        <Text style={styles.rateBadgeLabel}>confirmados</Text>
                      </View>
                    ) : null}
                  </View>

                  {/* Mini KPIs por escala */}
                  <View style={styles.scheduleKpiRow}>
                    <View style={styles.scheduleKpiItem}>
                      <Text style={styles.scheduleKpiValue}>{schedule.counts.total}</Text>
                      <Text style={styles.scheduleKpiLabel}>Escalados</Text>
                    </View>
                    <View style={styles.scheduleKpiItem}>
                      <Text style={styles.scheduleKpiValue}>{schedule.counts.confirmed}</Text>
                      <Text style={styles.scheduleKpiLabel}>Confirmados</Text>
                    </View>
                    <View style={styles.scheduleKpiItem}>
                      <Text style={styles.scheduleKpiValue}>{schedule.counts.declined}</Text>
                      <Text style={styles.scheduleKpiLabel}>Recusas</Text>
                    </View>
                    <View style={styles.scheduleKpiItem}>
                      <Text style={styles.scheduleKpiValue}>{schedule.counts.checkedIn}</Text>
                      <Text style={styles.scheduleKpiLabel}>Presenças</Text>
                    </View>
                  </View>

                  {/* Membros */}
                  {filtered.length > 0 ? (
                    <View style={styles.assignmentList}>
                      {shown.map((a) => (
                        <View key={a.id} style={styles.assignmentRow}>
                          <View style={styles.assignmentInfo}>
                            <Text style={styles.assignmentName}>
                              {a.memberName}
                              {a.spouseId &&
                              schedule.assignments.some((x) => x.memberId === a.spouseId)
                                ? ' 💍'
                                : ''}
                            </Text>
                            <Text style={styles.assignmentRole}>{a.role}</Text>
                          </View>
                          {a.hasPendingSwap && (
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Ver pedido de troca de ${a.memberName}`}
                              hitSlop={HIT_SLOP}
                              onPress={() =>
                                Alert.alert(
                                  'Pedido de troca',
                                  a.pendingSwapMessage
                                    ? `“${a.pendingSwapMessage}”`
                                    : `${a.memberName} pediu troca desta escala (sem mensagem).`,
                                )
                              }
                            >
                              <Text style={styles.swapMini}>🔁</Text>
                            </TouchableOpacity>
                          )}
                          <View style={styles.statusBadge}>
                            <View
                              style={[styles.statusDot, { backgroundColor: getStatusColor(a) }]}
                            />
                            <Text style={[styles.statusText, { color: getStatusColor(a) }]}>
                              {getStatusLabel(a)}
                            </Text>
                          </View>
                        </View>
                      ))}
                      {filtered.length > 3 && (
                        <TouchableOpacity
                          style={styles.expandButton}
                          onPress={() => toggleExpand(schedule.scheduleId)}
                          accessibilityRole="button"
                          accessibilityState={{ expanded: !!isExpanded }}
                        >
                          <Text style={styles.expandButtonText}>
                            {isExpanded
                              ? 'Ver menos'
                              : `Ver mais ${filtered.length - 3}`}
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  ) : (
                    <Text style={styles.noAssignments}>Nenhum membro com esse filtro.</Text>
                  )}

                  {/* Botão de operação */}
                  <TouchableOpacity
                    style={styles.openAction}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    accessibilityLabel={`Abrir escala ${schedule.title}`}
                    onPress={() =>
                      router.push({
                        pathname: '/coordination/[scheduleId]',
                        params: { scheduleId: schedule.scheduleId },
                      })
                    }
                  >
                    <Text style={styles.openActionText}>Abrir escala</Text>
                  </TouchableOpacity>
                </View>
              );
            })}
          </View>
        ))}
        </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: colors.background },
    // Modo agente do Dízimo
    agentCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      marginHorizontal: 18,
      marginBottom: 12,
      backgroundColor: colors.card,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.primary,
      borderLeftWidth: 4,
      padding: 14,
    },
    agentTitle: { fontSize: 14, fontWeight: '800', color: colors.primary },
    weekCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      marginHorizontal: 18,
      marginBottom: 12,
      minHeight: 64,
      paddingHorizontal: 14,
      paddingVertical: 12,
      backgroundColor: colors.card,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
    },
    weekIcon: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.highlightLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    weekTitle: { fontSize: 16, fontWeight: '800', color: colors.text },
    weekHint: { fontSize: 14, color: colors.textSecondary, lineHeight: 19 },
    agentHint: { fontSize: 12, color: colors.textSecondary, lineHeight: 17 },
    scrollView: { flex: 1 },
    header: {
      paddingHorizontal: 18,
      paddingTop: 18,
      paddingBottom: 12,
      gap: 4,
    },
    eyebrow: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.primary,
      textTransform: 'uppercase',
      letterSpacing: 0.6,
    },
    title: { fontSize: 26, fontWeight: '700', color: colors.text },
    subtitle: { fontSize: 14, color: colors.textSecondary, lineHeight: 20 },
    filterRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      paddingHorizontal: 18,
      marginBottom: 12,
    },
    filterRowSpaced: { marginTop: 4 },
    fixedPendingCard: {
      marginHorizontal: 18,
      marginBottom: 12,
      backgroundColor: colors.card,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.warning,
      borderLeftWidth: 4,
      padding: 14,
      gap: 8,
    },
    fixedPendingHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    fixedPendingTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
    fixedPendingHint: { fontSize: 12, color: colors.textSecondary, marginBottom: 2 },
    fixedPendingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      paddingTop: 10,
    },
    fixedPendingInfo: { flex: 1, gap: 2 },
    fixedPendingWhen: { fontSize: 13, fontWeight: '600', color: colors.text },
    fixedPendingPastorals: { fontSize: 12, color: colors.textSecondary },
    fixedPendingButton: {
      backgroundColor: colors.primary,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 8,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
    },
    fixedPendingButtonDisabled: { opacity: 0.5 },
    fixedPendingButtonText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700' },
    noticeSpacing: { marginHorizontal: 18, marginBottom: 10 },
    kpiGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 10,
      paddingHorizontal: 18,
      marginBottom: 10,
    },
    // Grade 2 × 2: em 4 colunas o rótulo ("Confirmados") quebrava no meio da palavra
    kpiCard: {
      flex: 1,
      minWidth: '45%',
      backgroundColor: colors.card,
      borderRadius: 14,
      padding: 14,
      borderWidth: 1,
      borderColor: colors.border,
    },
    kpiValue: { fontSize: 22, fontWeight: '700', color: colors.text },
    kpiLabel: {
      fontSize: 11,
      color: colors.textSecondary,
      marginTop: 4,
      textTransform: 'uppercase',
    },
    kpiRowSingle: {
      flexDirection: 'row',
      gap: 10,
      paddingHorizontal: 18,
      marginBottom: 14,
    },
    kpiCardAccent: {
      flex: 1,
      backgroundColor: colors.card,
      borderRadius: 14,
      padding: 14,
      borderLeftWidth: 4,
      borderWidth: 1,
      borderColor: colors.border,
    },
    list: { paddingHorizontal: 18, paddingBottom: 24, gap: 14 },
    scheduleCard: {
      backgroundColor: colors.card,
      borderRadius: 18,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 12,
    },
    scheduleHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
    scheduleHeaderText: { flex: 1, gap: 2 },
    scheduleTitle: { fontSize: 17, fontWeight: '700', color: colors.text },
    scheduleEvent: { fontSize: 14, color: colors.primary, fontWeight: '600' },
    scheduleMeta: { fontSize: 13, color: colors.textSecondary },
    rateBadge: {
      minWidth: 68,
      paddingHorizontal: 10,
      paddingVertical: 10,
      borderRadius: 14,
      backgroundColor: colors.highlightLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    rateBadgeValue: { fontSize: 17, fontWeight: '700', color: colors.highlight },
    rateBadgeLabel: { fontSize: FONT_SIZE.badge, color: colors.highlight, textTransform: 'uppercase' },
    scheduleKpiRow: {
      flexDirection: 'row',
      gap: 8,
    },
    scheduleKpiItem: {
      flex: 1,
      alignItems: 'center',
      backgroundColor: colors.background,
      borderRadius: 10,
      padding: 8,
    },
    scheduleKpiValue: { fontSize: 15, fontWeight: '700', color: colors.text },
    scheduleKpiLabel: {
      fontSize: 10,
      color: colors.textSecondary,
      marginTop: 2,
      textAlign: 'center',
    },
    assignmentList: { gap: 8 },
    assignmentRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.background,
      borderRadius: 10,
      padding: 10,
    },
    assignmentInfo: { flex: 1, marginRight: 8 },
    assignmentName: { fontSize: 14, fontWeight: '600', color: colors.text },
    assignmentRole: { fontSize: 12, color: colors.textSecondary, marginTop: 1 },
    statusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    swapMini: {
      fontSize: 14,
      marginRight: 8,
    },
    alertChipsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginTop: 6,
    },
    alertChip: {
      borderRadius: 999,
      borderWidth: 1,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    alertChipWarn: {
      backgroundColor: `${colors.warning}18`,
      borderColor: colors.warning,
    },
    alertChipWarnText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.warning,
    },
    alertChipSwap: {
      backgroundColor: `${colors.swap}1F`,
      borderColor: colors.swap,
    },
    alertChipSwapText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.swap,
    },
    statusDot: { width: 6, height: 6, borderRadius: 3 },
    statusSeal: {
      alignSelf: 'flex-start',
      overflow: 'hidden',
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 999,
      fontSize: 12,
      fontWeight: '700',
      color: colors.textSecondary,
      backgroundColor: `${colors.textSecondary}1F`,
    },
    statusSealCancelled: {
      color: colors.error,
      backgroundColor: `${colors.error}1F`,
    },
    linkButton: { minHeight: MIN_TOUCH, justifyContent: 'center' },
    statusText: { fontSize: 12, fontWeight: '700' },
    expandButton: {
      paddingVertical: 8,
      paddingHorizontal: 12,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
      alignSelf: 'flex-start',
      backgroundColor: colors.highlightLight,
      borderRadius: 8,
    },
    expandButtonText: { color: colors.highlight, fontSize: 12, fontWeight: '600' },
    noAssignments: {
      color: colors.textSecondary,
      fontSize: 13,
      textAlign: 'center',
      paddingVertical: 4,
    },
    openAction: {
      backgroundColor: colors.primary,
      paddingVertical: 12,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
      borderRadius: 12,
      alignItems: 'center',
    },
    openActionText: { fontSize: 14, fontWeight: '700', color: colors.onPrimary },
    centerState: {
      padding: 24,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
    },
    centerTitle: {
      fontSize: 18,
      fontWeight: '700',
      color: colors.text,
      textAlign: 'center',
    },
    centerText: {
      fontSize: 14,
      color: colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
    calWrap: {
      paddingHorizontal: 18,
      paddingBottom: 24,
    },
    calToolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginBottom: 8,
    },
    calNavButton: {
      width: MIN_TOUCH,
      height: MIN_TOUCH,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      alignItems: 'center',
      justifyContent: 'center',
    },
    calNavButtonText: {
      fontSize: 18,
      fontWeight: '700',
      color: colors.text,
    },
    calMonthLabel: {
      flex: 1,
      textAlign: 'center',
      fontSize: 15,
      fontWeight: '700',
      color: colors.text,
      textTransform: 'capitalize',
    },
    calTodayButton: {
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.primary,
      backgroundColor: `${colors.primary}18`,
      paddingHorizontal: 12,
      paddingVertical: 8,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
    },
    calTodayButtonText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.primary,
    },
    calWeekHead: {
      flexDirection: 'row',
      marginBottom: 4,
    },
    calWeekday: {
      flex: 1,
      textAlign: 'center',
      fontSize: 11,
      fontWeight: '700',
      color: colors.textTertiary,
    },
    calGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
    },
    calCell: {
      width: `${100 / 7}%`,
      minHeight: 58,
      padding: 2,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.borderLight,
      backgroundColor: colors.card,
    },
    calCellOut: {
      backgroundColor: colors.background,
    },
    calCellToday: {
      borderColor: colors.primary,
      borderWidth: 1.5,
    },
    calDayNum: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textSecondary,
      marginBottom: 2,
    },
    calDayNumOut: {
      color: colors.textTertiary,
    },
    calPill: {
      backgroundColor: colors.highlightLight,
      borderRadius: 6,
      paddingHorizontal: 3,
      paddingVertical: 2,
      marginBottom: 2,
    },
    calPillEmpty: {
      backgroundColor: `${colors.warning}22`,
    },
    calPillActive: {
      backgroundColor: colors.primary,
    },
    calPillText: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.highlight,
      textAlign: 'center',
    },
    calPillTextEmpty: {
      color: colors.warning,
    },
    calPillTextActive: {
      color: colors.textInverse,
    },
    calCellSelected: {
      borderColor: colors.primary,
      borderWidth: 2,
      backgroundColor: `${colors.primary}10`,
    },
    agendaDay: {
      marginTop: 14,
      gap: 8,
    },
    agendaDayHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    agendaDayTitle: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
    },
    agendaShowAll: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.primary,
    },
    agendaCard: {
      backgroundColor: colors.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 12,
      gap: 10,
    },
    agendaCardHeader: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 8,
    },
    agendaCardHeaderText: {
      flex: 1,
      gap: 2,
    },
    agendaCardTitle: {
      fontSize: 15,
      fontWeight: '700',
      color: colors.text,
    },
    agendaCardMeta: {
      fontSize: 12.5,
      color: colors.textSecondary,
    },
    agendaEmptyChip: {
      alignSelf: 'flex-start',
    },
    agendaMemberList: {
      gap: 6,
    },
    agendaMemberRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.background,
      borderRadius: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    agendaMemberName: {
      fontSize: 14,
      fontWeight: '600',
      color: colors.text,
    },
    agendaOpenAction: {
      backgroundColor: `${colors.primary}18`,
      borderWidth: 1,
      borderColor: colors.primary,
      borderRadius: 10,
      paddingVertical: 9,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
      alignItems: 'center',
    },
    agendaOpenActionText: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.primary,
    },
    calHint: {
      marginTop: 12,
      fontSize: 13,
      color: colors.textSecondary,
      textAlign: 'center',
    },
    emptyCard: {
      marginHorizontal: 18,
      backgroundColor: colors.card,
      borderRadius: 18,
      padding: 20,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      gap: 8,
    },
    emptyTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  });
