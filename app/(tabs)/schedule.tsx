import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  TextInput,
} from 'react-native';
// SafeAreaView da safe-area-context: o do react-native só vale no iOS (no Android
// com edge-to-edge o topo ficava sob o relógio/bateria)
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { FontAwesome5 } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useEntitlements, usePlanLock } from '../../src/context/EntitlementsContext';
import PlanLockedState from '../../src/components/PlanLockedState';
import { coordinatedPastoralIdsOf } from '../../src/utils/pastoralCoordination';
import { useColors } from '../../src/context/ThemeContext';
import { UserRoster, ScheduleTeamMember, getUserUpcomingRosters, getUserRosterHistory, confirmRosterPresence, declineRosterPresence, respondGroupPresence, getScheduleTeam, RosterConfirmationStatus, declineRosterPresenceWithCouple, type WriteOutcome } from '../../src/services/pastoralService';
import {
  MySwaps,
  SwapRequest,
  getMySwaps,
  requestSwap,
  acceptSwap,
  rejectSwap,
  cancelSwap,
} from '../../src/services/swapService';
import { useEventTypeColor } from '../../src/hooks/useThemedStyles';
import { scheduleStartDate, scheduleTimeLabel, scheduleWhenLabel } from '../../src/services/scheduleService';
import { useTrackScreen } from '../../src/services/analytics';
import {
  Button,
  CachedDataNotice,
  ErrorState,
  FONT_SIZE,
  HIT_SLOP,
  MIN_TOUCH,
  Notice,
  Sheet,
  describeLoadError,
} from '../../src/components/ui';

/**
 * Data e hora da escala: a da agenda fixa grava o dia à meia-noite UTC e a hora
 * em startTime (sem isso, no fuso do aparelho viraria a véspera às 21:00).
 */
const rosterWhenLabel = (roster: UserRoster): string =>
  scheduleWhenLabel({ date: roster.eventDate, startTime: roster.startTime, isStandalone: roster.isStandalone });

/**
 * Início da escala em ms, só quando a hora é conhecida: a resposta feita sem
 * internet não é enviada depois que a escala começou.
 */
const rosterStartsAt = (roster: UserRoster): number | undefined => {
  const when = { date: roster.eventDate, startTime: roster.startTime, isStandalone: roster.isStandalone };
  return scheduleTimeLabel(when) ? scheduleStartDate(when)?.getTime() : undefined;
};

/** Escala do pedido de troca: sem evento (`event: null`) a data é só o dia. */
const swapWhenLabel = (schedule: NonNullable<NonNullable<SwapRequest['assignment']>['schedule']>): string =>
  scheduleWhenLabel({
    date: schedule.date,
    startTime: schedule.startTime,
    isStandalone: schedule.event === undefined ? undefined : !schedule.event,
  });

export default function ScheduleScreen() {
  useTrackScreen('screen_schedule');
  const { user } = useAuth();
  const router = useRouter();
  const colors = useColors();
  const eventTypeColor = useEventTypeColor();
  // Rota "minhas" (my-assignments): o servidor decide pela comunidade das
  // escalas da pessoa — só o 403 da própria chamada bloqueia a tela
  const { refresh: refreshPlan } = useEntitlements();
  const reloadOnRecheck = useRef<() => void>(() => undefined);
  const { locked: schedulesLocked, track: trackPlan } = usePlanLock('schedules', {
    onRecheck: () => reloadOnRecheck.current(),
  });
  // Push de escala (atribuição/lembrete/cobrança) chega com o assignmentId:
  // o card dele fica destacado e a tela rola até ele (ux-app-01)
  // Convite de troca (swap-requested) chega com o swapId: rola até as trocas
  // `n`: marca do toque (NotificationResponseRouter) — o mesmo push tocado de novo recarrega
  const { assignmentId: focusAssignmentId, swapId: focusSwapId, n: focusNonce } = useLocalSearchParams<{
    assignmentId?: string;
    swapId?: string;
    n?: string;
  }>();
  const swapsSectionY = useRef<number | null>(null);
  const scrolledForSwap = useRef<string | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const sectionY = useRef(0);
  const cardY = useRef<Record<string, number>>({});
  const scrolledFor = useRef<string | null>(null);
  const [userRosters, setUserRosters] = useState<UserRoster[]>([]);
  const [historyRosters, setHistoryRosters] = useState<UserRoster[]>([]);
  const [isLoadingRosters, setIsLoadingRosters] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  // Falha ao carregar: erro (sem nada para mostrar) ou aviso de dado salvo antes
  const [rostersError, setRostersError] = useState<unknown>(null);
  const [cacheInfo, setCacheInfo] = useState<{ cachedAt: number; error?: unknown } | null>(null);
  const [historyError, setHistoryError] = useState<unknown>(null);
  const [processingRosterId, setProcessingRosterId] = useState<string | null>(null);
  const [teamModal, setTeamModal] = useState<{
    roster: UserRoster;
    team: ScheduleTeamMember[];
    loading: boolean;
    error?: unknown;
  } | null>(null);

  // Troca de escala (4.6)
  const [swaps, setSwaps] = useState<MySwaps | null>(null);
  const [processingSwapId, setProcessingSwapId] = useState<string | null>(null);
  const [swapModalRoster, setSwapModalRoster] = useState<UserRoster | null>(null);
  const [swapMessage, setSwapMessage] = useState('');
  const [swapSubmitting, setSwapSubmitting] = useState(false);

  const loadSwaps = useCallback(() => {
    getMySwaps()
      .then(setSwaps)
      .catch(() => setSwaps(null));
  }, []);

  const loadUserRosters = useCallback(
    /** `silent`: recarga por toque em push — mantém a lista na tela enquanto busca */
    async (refresh = false, silent = false) => {
      if (!user?.id) {
        setIsLoadingRosters(false);
        return;
      }

      if (refresh) {
        setIsRefreshing(true);
        setHistoryLoaded(false);
        setHistoryRosters([]);
        setHistoryError(null);
      } else if (!silent) {
        setIsLoadingRosters(true);
      }

      try {
        const result = await getUserUpcomingRosters(user.id);
        setUserRosters(result.rosters);
        setCacheInfo(
          result.fromCache && result.cachedAt ? { cachedAt: result.cachedAt, error: result.error } : null,
        );
        setRostersError(null);
        trackPlan(null);
      } catch (error) {
        // Sem cache: a tela mostra o erro com "Tentar de novo" (a lista que já
        // estava na tela continua, com aviso) — nunca "não está escalado"
        if (!trackPlan(error)) {
          console.error('Erro ao carregar escalas:', error);
          setRostersError(error);
        }
      } finally {
        setIsLoadingRosters(false);
        setIsRefreshing(false);
      }
      loadSwaps();
    },
    [user?.id, loadSwaps, trackPlan],
  );
  reloadOnRecheck.current = () => void loadUserRosters();

  const loadHistory = useCallback(async () => {
    if (!user?.id || historyLoaded || isLoadingHistory) return;
    setIsLoadingHistory(true);
    setHistoryError(null);
    try {
      const history = await getUserRosterHistory(user.id);
      setHistoryRosters(history);
      setHistoryLoaded(true);
    } catch (error) {
      console.error('Erro ao carregar histórico:', error);
      setHistoryError(error);
    } finally {
      setIsLoadingHistory(false);
    }
  }, [user?.id, historyLoaded, isLoadingHistory]);

  useFocusEffect(
    useCallback(() => {
      loadUserRosters();
    }, [loadUserRosters]),
  );

  // Toque no push com a aba JÁ aberta: o expo-router só troca os parâmetros
  // (a tela continua focada e o useFocusEffect não roda). Escala nova ou
  // convite de troca ainda não estão na lista: recarrega sem o spinner da
  // tela inteira; o card/convite fica destacado e a tela rola até ele quando
  // aparecer. `n` (marca do toque) faz o mesmo id tocado de novo recarregar.
  const lastFocusParams = useRef(`${focusAssignmentId ?? ''}|${focusSwapId ?? ''}|${focusNonce ?? ''}`);
  useEffect(() => {
    const key = `${focusAssignmentId ?? ''}|${focusSwapId ?? ''}|${focusNonce ?? ''}`;
    if (key === lastFocusParams.current) return; // montagem: o foco já carrega
    lastFocusParams.current = key;
    if (!focusAssignmentId && !focusSwapId && !focusNonce) return;
    // Mesmo id de antes (novo toque): libera a rolagem de novo
    scrolledFor.current = null;
    scrolledForSwap.current = null;
    void loadUserRosters(false, true);
  }, [focusAssignmentId, focusSwapId, focusNonce, loadUserRosters]);

  // Rola até o card destacado quando a lista (e o layout dele) estiver pronta
  const scrollToFocus = useCallback(() => {
    if (!focusAssignmentId || scrolledFor.current === focusAssignmentId) return;
    const y = cardY.current[focusAssignmentId];
    if (y === undefined) return;
    scrolledFor.current = focusAssignmentId;
    scrollRef.current?.scrollTo({ y: Math.max(0, sectionY.current + y - 12), animated: true });
  }, [focusAssignmentId]);

  const scrollToSwaps = useCallback(() => {
    if (!focusSwapId || scrolledForSwap.current === focusSwapId || swapsSectionY.current === null) return;
    scrolledForSwap.current = focusSwapId;
    scrollRef.current?.scrollTo({ y: Math.max(0, swapsSectionY.current - 12), animated: true });
  }, [focusSwapId]);

  useEffect(() => {
    if (focusSwapId !== scrolledForSwap.current) scrolledForSwap.current = null;
    scrollToSwaps();
  }, [focusSwapId, swaps, scrollToSwaps]);

  useEffect(() => {
    // Outro push (outro assignmentId): libera nova rolagem
    if (focusAssignmentId !== scrolledFor.current) scrolledFor.current = null;
    scrollToFocus();
  }, [focusAssignmentId, userRosters, scrollToFocus]);

  /**
   * Recusa do servidor ao responder a escala: mostra a mensagem dele (ex.: a
   * coordenação tirou a pessoa da escala) e recarrega a lista, que pode ter mudado.
   */
  const showRosterWriteError = (title: string, error: unknown) => {
    Alert.alert(title, error instanceof Error ? error.message : 'Tente de novo em instantes.');
    void loadUserRosters(false, true);
  };

  const handleConfirmPresence = async (roster: UserRoster) => {
    setProcessingRosterId(roster.id);
    try {
      const outcome = await confirmRosterPresence(roster.id, roster.eventTitle, rosterStartsAt(roster));
      setUserRosters((prev) =>
        prev.map((r) =>
          r.id === roster.id
            ? { ...r, confirmationStatus: 'confirmed' as RosterConfirmationStatus, confirmedAt: new Date().toISOString() }
            : r
        )
      );
      if (outcome === 'queued') {
        Alert.alert(
          'Sem conexão',
          `Sua confirmação em "${roster.eventTitle}" foi salva no aparelho e será enviada quando você abrir o app com internet.`,
        );
      } else {
        Alert.alert('Presença confirmada', `Você confirmou presença em "${roster.eventTitle}".`);
      }
    } catch (error) {
      showRosterWriteError('Não foi possível confirmar', error);
    } finally {
      setProcessingRosterId(null);
    }
  };

  /** 🎵 Líder do grupo: responde a escala em nome de toda a equipe. */
  const handleGroupRespond = (roster: UserRoster, action: 'confirm' | 'decline') => {
    if (!roster.pastoralGroupId) return;
    const groupLabel = roster.pastoralGroupName ? ` "${roster.pastoralGroupName}"` : '';
    const doRespond = async () => {
      setProcessingRosterId(roster.id);
      try {
        await respondGroupPresence(roster.scheduleId, roster.pastoralGroupId!, action);
        setUserRosters((prev) =>
          prev.map((r) =>
            r.scheduleId === roster.scheduleId && r.pastoralGroupId === roster.pastoralGroupId
              ? {
                  ...r,
                  confirmationStatus:
                    action === 'confirm'
                      ? ('confirmed' as RosterConfirmationStatus)
                      : ('declined' as RosterConfirmationStatus),
                }
              : r,
          ),
        );
        Alert.alert(
          action === 'confirm' ? 'Grupo confirmado' : 'Resposta registrada',
          action === 'confirm'
            ? `Presença confirmada para toda a equipe${groupLabel}.`
            : `Avisamos a coordenação que a equipe${groupLabel} não pode ir.`,
        );
      } catch (error) {
        Alert.alert('Erro', error instanceof Error ? error.message : 'Tente novamente.');
      } finally {
        setProcessingRosterId(null);
      }
    };

    // As duas respostas valem para a equipe inteira: pergunta antes, para não
    // responder pelo grupo querendo responder só por si
    Alert.alert(
      action === 'confirm' ? 'Confirmar o grupo' : 'O grupo não pode ir',
      action === 'confirm'
        ? `Confirmar a presença de toda a equipe${groupLabel} em "${roster.eventTitle}"?`
        : `Avisar que toda a equipe${groupLabel} não pode ir em "${roster.eventTitle}"?`,
      [
        { text: 'Voltar', style: 'cancel' },
        action === 'confirm'
          ? { text: 'Confirmar grupo', onPress: () => void doRespond() }
          : { text: 'Grupo não pode ir', style: 'destructive', onPress: () => void doRespond() },
      ],
      { cancelable: true },
    );
  };

  const handleDeclinePresence = (roster: UserRoster) => {
    const wasConfirmed = roster.confirmationStatus === 'confirmed';
    const doDecline = async (declineCouple: boolean) => {
      setProcessingRosterId(roster.id);
      try {
        let coupleDeclined: string | null = null;
        let outcome: WriteOutcome;
        if (declineCouple) {
          const result = await declineRosterPresenceWithCouple(roster.id, roster.eventTitle, rosterStartsAt(roster));
          outcome = result.outcome;
          coupleDeclined = result.coupleDeclined;
        } else {
          outcome = await declineRosterPresence(roster.id, undefined, false, roster.eventTitle, rosterStartsAt(roster));
        }
        setUserRosters((prev) =>
          prev.map((r) =>
            r.id === roster.id ? { ...r, confirmationStatus: 'declined' as RosterConfirmationStatus } : r,
          ),
        );
        if (outcome === 'queued') {
          Alert.alert(
            'Sem conexão',
            'Sua resposta foi salva no aparelho e será enviada quando você abrir o app com internet.',
          );
        } else if (declineCouple) {
          // Só confirma o par quando o backend de fato recusou o cônjuge
          Alert.alert(
            'Resposta do casal',
            coupleDeclined
              ? `Registramos que você e ${coupleDeclined} não podem ir. O coordenador foi avisado.`
              : `Registramos só a sua resposta — ${roster.coupleWith} continua na escala.`,
          );
        }
      } catch (error) {
        showRosterWriteError('Não foi possível registrar sua resposta', error);
      } finally {
        setProcessingRosterId(null);
      }
    };
    const title = wasConfirmed ? 'Cancelar presença' : 'Não posso ir';
    // Pastoral "casais servem juntos": oferece recusar o par completo
    if (roster.coupleWith) {
      Alert.alert(
        title,
        `Vocês servem em casal nesta escala. Só você não pode ir, ou ${roster.coupleWith} também não?\n\nO coordenador da pastoral será avisado.`,
        [
          { text: 'Voltar', style: 'cancel' },
          { text: 'Só eu', onPress: () => void doDecline(false) },
          { text: 'Nós dois', style: 'destructive', onPress: () => void doDecline(true) },
        ],
        { cancelable: true },
      );
      return;
    }
    Alert.alert(
      title,
      wasConfirmed
        ? `Tem certeza que deseja cancelar sua presença confirmada em "${roster.eventTitle}"?\n\nO coordenador da pastoral será avisado.`
        : `Avisar que você não pode ir em "${roster.eventTitle}"?\n\nO coordenador da pastoral será avisado.`,
      [
        { text: 'Voltar', style: 'cancel' },
        { text: wasConfirmed ? 'Cancelar presença' : 'Não posso ir', style: 'destructive', onPress: () => void doDecline(false) },
      ],
    );
  };

  const openTeamModal = async (roster: UserRoster) => {
    setTeamModal({ roster, team: [], loading: true });
    // Só atualiza a folha se ela ainda estiver aberta para a mesma escala
    const settle = (next: { team: ScheduleTeamMember[]; error?: unknown }) =>
      setTeamModal((prev) => (prev && prev.roster.id === roster.id ? { roster, loading: false, ...next } : prev));
    try {
      settle({ team: await getScheduleTeam(roster.scheduleId) });
    } catch (error) {
      settle({ team: [], error });
    }
  };

  // ===== Troca de escala (4.6) =====

  const handleRequestSwap = async () => {
    if (!swapModalRoster) return;
    setSwapSubmitting(true);
    try {
      await requestSwap(swapModalRoster.id, { message: swapMessage.trim() || undefined });
      Alert.alert(
        'Pedido enviado',
        'Avisamos os colegas da pastoral. Até alguém assumir, a escala continua sendo sua.',
      );
      setSwapModalRoster(null);
      setSwapMessage('');
      // Recarrega para o cartão trocar "Pedir troca" por "Troca pedida"
      void loadUserRosters(false, true);
    } catch (error: any) {
      // Ex.: 409 "Você já pediu troca desta escala..." — o cartão passa a mostrar o pedido aberto
      Alert.alert('Erro', error?.message || 'Não foi possível pedir a troca.');
      void loadUserRosters(false, true);
    } finally {
      setSwapSubmitting(false);
    }
  };

  /** Cartão com pedido de troca aberto: "Troca pedida — cancelar pedido". */
  const handleCancelPendingSwap = (swapId: string, roster: UserRoster) => {
    Alert.alert(
      'Cancelar o pedido de troca?',
      `A escala "${roster.eventTitle}" continua sendo sua.`,
      [
        { text: 'Voltar', style: 'cancel' },
        {
          text: 'Cancelar pedido',
          style: 'destructive',
          onPress: async () => {
            setProcessingSwapId(swapId);
            try {
              await cancelSwap(swapId);
              await loadUserRosters(false, true);
              Alert.alert('Pedido cancelado', `A escala "${roster.eventTitle}" continua sendo sua.`);
            } catch (error: any) {
              Alert.alert('Erro', error?.message || 'Não foi possível cancelar o pedido.');
            } finally {
              setProcessingSwapId(null);
            }
          },
        },
      ],
      { cancelable: true },
    );
  };

  /**
   * Toque em "Assumir escala", "Recusar"/"Encerrar pedido" ou "Cancelar pedido":
   * pergunta antes (assumir troca a escala de dono na hora) e só então executa.
   */
  const handleSwapAction = (swap: SwapRequest, action: 'accept' | 'reject' | 'cancel') => {
    const scheduleInfo = swap.assignment?.schedule;
    const title = scheduleInfo?.title ?? 'esta escala';
    const when = scheduleInfo?.date ? ` de ${swapWhenLabel(scheduleInfo)}` : '';
    const role = swap.assignment?.role ? ` (${swap.assignment.role})` : '';
    const prompt =
      action === 'accept'
        ? {
            title: 'Assumir escala',
            message: `Assumir a escala "${title}"${role}${when}?\n\nEla passa a ser sua e ${swap.requesterName ?? 'quem pediu a troca'} deixa a escala.`,
            confirm: 'Assumir escala',
          }
        : action === 'reject'
          ? swap.targetId
            ? { title: 'Recusar convite', message: `Recusar o convite para assumir "${title}"${when}?`, confirm: 'Recusar' }
            : {
                title: 'Encerrar pedido',
                message: `Encerrar o pedido de troca de "${title}"${when}? Ninguém mais poderá assumir por este pedido; a escala continua com quem pediu.`,
                confirm: 'Encerrar pedido',
              }
          : {
              title: 'Cancelar o pedido de troca?',
              message: `A escala "${title}" continua sendo sua.`,
              confirm: 'Cancelar pedido',
            };
    Alert.alert(
      prompt.title,
      prompt.message,
      [
        { text: 'Voltar', style: 'cancel' },
        {
          text: prompt.confirm,
          style: action === 'accept' ? 'default' : 'destructive',
          onPress: () => void runSwapAction(swap, action),
        },
      ],
      { cancelable: true },
    );
  };

  const runSwapAction = async (swap: SwapRequest, action: 'accept' | 'reject' | 'cancel') => {
    setProcessingSwapId(swap.id);
    try {
      if (action === 'accept') {
        try {
          await acceptSwap(swap.id);
        } catch (error: any) {
          // Conflito global: já escalado no mesmo dia/horário em outra escala
          if (error?.isGlobalConflict) {
            const proceed = await new Promise<boolean>((resolve) => {
              Alert.alert(
                'Você já está escalado neste dia',
                `${error.message}\n\nAceitar a troca mesmo assim?`,
                [
                  { text: 'Cancelar', style: 'cancel', onPress: () => resolve(false) },
                  { text: 'Aceitar mesmo assim', style: 'destructive', onPress: () => resolve(true) },
                ],
                { cancelable: true, onDismiss: () => resolve(false) },
              );
            });
            if (!proceed) {
              setProcessingSwapId(null);
              return;
            }
            await acceptSwap(swap.id, true);
          } else {
            throw error;
          }
        }
        Alert.alert('Troca aceita', 'A escala agora é sua — ela já aparece nas suas próximas participações.');
      } else if (action === 'reject') {
        await rejectSwap(swap.id);
        Alert.alert(
          swap.targetId ? 'Convite recusado' : 'Pedido encerrado',
          swap.targetId ? 'A escala continua com quem pediu a troca.' : 'O pedido de troca foi encerrado.',
        );
      } else {
        await cancelSwap(swap.id);
        Alert.alert('Pedido cancelado', 'A escala continua sendo sua.');
      }
      loadSwaps();
      loadUserRosters(true);
    } catch (error: any) {
      // Ex.: 409 "Esta escala já mudou de dono" — a lista some/atualiza ao recarregar
      Alert.alert('Erro', error?.message || 'Não foi possível concluir a ação.');
      void loadUserRosters(false, true);
    } finally {
      setProcessingSwapId(null);
    }
  };

  const pendingInvites = (swaps?.invited ?? []).filter((s) => s.status === 'PENDING');
  const myPendingRequests = (swaps?.requested ?? []).filter((s) => s.status === 'PENDING');

  const getStatusColor = (status: RosterConfirmationStatus) => {
    if (status === 'checked_in') return colors.success;
    if (status === 'confirmed') return colors.primary;
    if (status === 'declined') return colors.error;
    return colors.warning;
  };

  const getStatusText = (status: RosterConfirmationStatus) => {
    if (status === 'checked_in') return 'Presente';
    if (status === 'confirmed') return 'Confirmado';
    if (status === 'declined') return 'Recusou';
    return 'Pendente';
  };

  const styles = createStyles(colors);

  const renderRosterCard = (roster: UserRoster, isHistory = false) => {
    const isProcessing = processingRosterId === roster.id;
    // Escala cancelada pela coordenação: faixa "Cancelada" e nenhuma resposta
    // (a API recusa confirmar/recusar/trocar escala cancelada)
    const isCancelled = roster.scheduleStatus === 'CANCELLED';
    const canRespond = !isHistory && !isCancelled;
    const statusColor = isCancelled ? colors.error : getStatusColor(roster.confirmationStatus);
    const isFocused = !isHistory && !!focusAssignmentId && roster.id === focusAssignmentId;
    // Pedido de troca aberto desta escala (API nova manda no cartão; a antiga, só em /swaps/mine)
    const pendingSwapId =
      roster.pendingSwapId ?? myPendingRequests.find((swap) => swap.assignmentId === roster.id)?.id ?? null;

    return (
      <View
        key={roster.id}
        style={[styles.rosterCard, isFocused && { borderWidth: 2, borderColor: colors.primary }]}
        onLayout={
          isHistory
            ? undefined
            : (event) => {
                cardY.current[roster.id] = event.nativeEvent.layout.y;
                if (isFocused) scrollToFocus();
              }
        }
      >
        <View
          style={[styles.rosterTypeIndicator, { backgroundColor: eventTypeColor(roster.eventType) }]}
        />
        <View style={styles.rosterContent}>
          {isFocused && canRespond && roster.confirmationStatus === 'pending' ? (
            <Text style={{ fontSize: 12, fontWeight: '700', color: colors.primary, marginBottom: 4 }}>
              Responda aqui: confirme ou avise que não pode ir
            </Text>
          ) : null}
          <View style={styles.rosterHeader}>
            <Text style={styles.rosterEventTitle} numberOfLines={1}>
              {roster.eventTitle}
            </Text>
            <View style={[styles.statusBadge, { backgroundColor: statusColor + '20' }]}>
              <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
              <Text style={[styles.statusText, { color: statusColor }]}>
                {isCancelled ? 'Cancelada' : getStatusText(roster.confirmationStatus)}
              </Text>
            </View>
          </View>
          {roster.coupleWith ? (
            <Text
              style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}
              accessibilityLabel={`Servindo em casal com ${roster.coupleWith}`}
            >
              💍 Servindo em casal com {roster.coupleWith}
            </Text>
          ) : null}

          <Text style={[styles.rosterDate, !roster.eventLocation && styles.rosterDateLast]}>
            {rosterWhenLabel(roster)}
          </Text>
          {/* Sem local gravado (escala ou evento): a linha some e a comunidade aparece abaixo */}
          {roster.eventLocation ? <Text style={styles.rosterLocation}>{roster.eventLocation}</Text> : null}

          <View style={styles.rosterPastoralContainer}>
            <Text style={styles.rosterPastoralName}>
              {roster.communityName ?? roster.pastoralName}
              {roster.parishName ? ` · ${roster.parishName}` : ''}
            </Text>
            <Text style={styles.rosterResponsibilities}>{roster.responsibilities}</Text>
            {roster.pastoralGroupName ? (
              <Text
                style={styles.rosterGroupLine}
                accessibilityLabel={`Grupo: ${roster.pastoralGroupName}${roster.isGroupLeader ? ', você é o líder' : ''}`}
              >
                🎵 Grupo: {roster.pastoralGroupName}
                {roster.isGroupLeader ? ' — você é o líder' : ''}
              </Text>
            ) : null}
          </View>

          {isCancelled && (
            <View style={styles.declinedMessage}>
              <Text style={styles.declinedMessageText}>
                {isHistory
                  ? 'A coordenação cancelou esta escala.'
                  : 'A coordenação cancelou esta escala. Não precisa responder.'}
              </Text>
            </View>
          )}

          {/* Ações: apenas em escalas futuras, não canceladas e não finalizadas */}
          {canRespond && roster.confirmationStatus === 'pending' && (
            <View style={styles.actionButtons}>
              <TouchableOpacity
                style={[styles.actionButton, styles.confirmButton]}
                onPress={() => handleConfirmPresence(roster)}
                disabled={isProcessing}
                accessibilityRole="button"
                accessibilityLabel={`Confirmar presença em ${roster.eventTitle}`}
                accessibilityState={{ disabled: isProcessing, busy: isProcessing }}
              >
                {isProcessing ? (
                  <ActivityIndicator size="small" color={colors.onFill} />
                ) : (
                  <Text style={styles.confirmButtonText}>Confirmar</Text>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.actionButton, styles.declineButton]}
                onPress={() => handleDeclinePresence(roster)}
                disabled={isProcessing}
                accessibilityRole="button"
                accessibilityLabel={`Não posso ir em ${roster.eventTitle}`}
                accessibilityState={{ disabled: isProcessing }}
              >
                <Text style={styles.declineButtonText}>Não posso ir</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Líder: resposta pela equipe inteira, separada da resposta individual */}
          {canRespond &&
            roster.confirmationStatus === 'pending' &&
            roster.isGroupLeader &&
            roster.pastoralGroupId ? (
            <>
              <Text style={styles.groupRespondLabel} accessibilityRole="header">
                Responder pelo grupo
              </Text>
              <View style={styles.actionButtons}>
                <TouchableOpacity
                  style={[styles.actionButton, styles.groupRespondButton]}
                  onPress={() => handleGroupRespond(roster, 'confirm')}
                  disabled={isProcessing}
                  accessibilityRole="button"
                  accessibilityLabel={`Confirmar a presença de todo o grupo em ${roster.eventTitle}`}
                >
                  <Text style={styles.groupRespondButtonText}>Confirmar grupo</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.actionButton, styles.groupDeclineButton]}
                  onPress={() => handleGroupRespond(roster, 'decline')}
                  disabled={isProcessing}
                  accessibilityRole="button"
                  accessibilityLabel={`Avisar que o grupo não pode ir em ${roster.eventTitle}`}
                >
                  <Text style={styles.groupDeclineButtonText}>Grupo não pode ir</Text>
                </TouchableOpacity>
              </View>
            </>
          ) : null}

          {canRespond && roster.confirmationStatus === 'confirmed' && (
            <>
              <View style={styles.confirmedMessage}>
                <Text style={styles.confirmedMessageText} accessibilityLabel="Presença confirmada">
                  ✓ Presença confirmada
                </Text>
              </View>
              <TouchableOpacity
                style={[styles.actionButton, styles.declineButton, styles.cancelConfirmedButton]}
                onPress={() => handleDeclinePresence(roster)}
                disabled={isProcessing}
                accessibilityRole="button"
                accessibilityLabel={`Cancelar presença em ${roster.eventTitle}`}
              >
                {isProcessing ? (
                  <ActivityIndicator size="small" color={colors.error} />
                ) : (
                  <Text style={styles.declineButtonText}>Cancelar presença</Text>
                )}
              </TouchableOpacity>
            </>
          )}

          {!isCancelled && roster.confirmationStatus === 'checked_in' && (
            <View style={[styles.confirmedMessage, { backgroundColor: colors.success + '15' }]}>
              <Text
                style={[styles.confirmedMessageText, { color: colors.success }]}
                accessibilityLabel="Presença registrada pelo coordenador"
              >
                ✓ Presença registrada pelo coordenador
              </Text>
            </View>
          )}

          {!isCancelled && roster.confirmationStatus === 'declined' && (
            <View style={styles.declinedMessage}>
              <Text style={styles.declinedMessageText}>Você avisou que não pode ir</Text>
            </View>
          )}

          {/* Mudou de ideia: a API nova aceita confirmar depois de recusar (409 se a vaga já foi
              preenchida) e avisa a coordenação; com a API antiga o botão fica escondido */}
          {canRespond && roster.confirmationStatus === 'declined' && roster.canReconfirm && (
            <TouchableOpacity
              style={[styles.actionButton, styles.reconfirmButton]}
              onPress={() => handleConfirmPresence(roster)}
              disabled={isProcessing}
              accessibilityRole="button"
              accessibilityLabel={`Posso ir: confirmar presença em ${roster.eventTitle}`}
              accessibilityState={{ disabled: isProcessing, busy: isProcessing }}
            >
              {isProcessing ? (
                <ActivityIndicator size="small" color={colors.success} />
              ) : (
                <Text style={styles.reconfirmButtonText}>Posso ir — confirmar presença</Text>
              )}
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={styles.teamButton}
            onPress={() => openTeamModal(roster)}
            accessibilityRole="button"
            accessibilityLabel={`Ver equipe escalada em ${roster.eventTitle}`}
          >
            <Text style={styles.teamButtonText}>Ver equipe escalada</Text>
          </TouchableOpacity>

          {/* Troca de escala (4.6): apenas escalas futuras não recusadas; com pedido aberto, cancelar */}
          {canRespond &&
            roster.confirmationStatus !== 'declined' &&
            roster.confirmationStatus !== 'checked_in' &&
            (pendingSwapId ? (
              <TouchableOpacity
                style={styles.swapButton}
                onPress={() => handleCancelPendingSwap(pendingSwapId, roster)}
                disabled={processingSwapId === pendingSwapId}
                accessibilityRole="button"
                accessibilityLabel={`Troca pedida para ${roster.eventTitle}. Cancelar o pedido`}
                accessibilityState={{ busy: processingSwapId === pendingSwapId }}
              >
                {processingSwapId === pendingSwapId ? (
                  <ActivityIndicator size="small" color={colors.warning} />
                ) : (
                  <Text style={styles.swapButtonText}>Troca pedida — cancelar pedido</Text>
                )}
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={styles.swapButton}
                onPress={() => { setSwapModalRoster(roster); setSwapMessage(''); }}
                accessibilityRole="button"
                accessibilityLabel={`Pedir troca da escala em ${roster.eventTitle}`}
              >
                <Text style={styles.swapButtonText}>Pedir troca</Text>
              </TouchableOpacity>
            ))}
        </View>
      </View>
    );
  };

  /**
   * Recusar (regra do backend): o CONVIDADO da troca direcionada ou a
   * coordenação com escopo. Troca ABERTA recusada por fiel dá 403 — para ele
   * basta não assumir a escala.
   */
  const canRejectSwap = (swap: SwapRequest) => {
    if (swap.targetId) return true; // convite direcionado listado aqui = convite para mim
    if (['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR'].includes(user?.role ?? '')) {
      return true;
    }
    const pastoralId = swap.assignment?.communityPastoralId;
    return user?.role === 'PASTORAL_COORDINATOR' && !!pastoralId && coordinatedPastoralIdsOf(user).includes(pastoralId);
  };

  const renderSwapRow = (swap: SwapRequest, kind: 'invite' | 'mine') => {
    const isProcessing = processingSwapId === swap.id;
    const scheduleInfo = swap.assignment?.schedule;
    return (
      <View
        key={swap.id}
        style={[styles.swapCard, focusSwapId === swap.id && { borderWidth: 2, borderColor: colors.primary }]}
      >
        <Text style={styles.swapCardTitle} numberOfLines={1}>
          {scheduleInfo?.title ?? 'Escala'}
          {swap.assignment?.role ? ` · ${swap.assignment.role}` : ''}
        </Text>
        {scheduleInfo?.date && (
          <Text style={styles.swapCardDate}>{swapWhenLabel(scheduleInfo)}</Text>
        )}
        {kind === 'invite' && (
          <Text style={styles.swapCardMeta}>Pedido por {swap.requesterName ?? 'membro da pastoral'}</Text>
        )}
        {swap.message ? <Text style={styles.swapCardMessage}>"{swap.message}"</Text> : null}
        <View style={styles.actionButtons}>
          {kind === 'invite' ? (
            <>
              <TouchableOpacity
                style={[styles.actionButton, styles.confirmButton]}
                disabled={isProcessing}
                onPress={() => handleSwapAction(swap, 'accept')}
                accessibilityRole="button"
              >
                {isProcessing ? <ActivityIndicator size="small" color={colors.onFill} /> : <Text style={styles.confirmButtonText}>Assumir escala</Text>}
              </TouchableOpacity>
              {canRejectSwap(swap) && (
                <TouchableOpacity
                  style={[styles.actionButton, styles.declineButton]}
                  disabled={isProcessing}
                  onPress={() => handleSwapAction(swap, 'reject')}
                  accessibilityRole="button"
                >
                  <Text style={styles.declineButtonText}>{swap.targetId ? 'Recusar' : 'Encerrar pedido'}</Text>
                </TouchableOpacity>
              )}
            </>
          ) : (
            <TouchableOpacity
              style={[styles.actionButton, styles.declineButton]}
              disabled={isProcessing}
              onPress={() => handleSwapAction(swap, 'cancel')}
              accessibilityRole="button"
            >
              {isProcessing ? <ActivityIndicator size="small" color={colors.error} /> : <Text style={styles.declineButtonText}>Cancelar pedido</Text>}
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  };

  // Escalas fora do plano da comunidade: estado calmo (sem "não está escalado")
  if (schedulesLocked) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
        <PlanLockedState title="Minha Escala" refreshable />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <ScrollView
        ref={scrollRef}
        style={styles.scrollView}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              void refreshPlan();
              void loadUserRosters(true);
            }}
          />
        }
      >
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">Minha Escala</Text>
          <Text style={styles.subtitle}>Suas próximas participações nas pastorais</Text>
          {/* Viagem, plantão etc.: o coordenador deixa de escalar nesses dias */}
          <TouchableOpacity
            style={styles.availabilityLink}
            onPress={() => router.push('/member-availability')}
            accessibilityRole="button"
            accessibilityHint="Abre Minha disponibilidade"
          >
            <FontAwesome5 name="calendar-times" size={14} color={colors.primary} />
            <Text style={styles.availabilityLinkText}>Informar quando não posso servir</Text>
          </TouchableOpacity>
        </View>

        {/* Próximas escalas */}
        <View
          style={styles.section}
          onLayout={(event) => {
            sectionY.current = event.nativeEvent.layout.y;
            scrollToFocus();
          }}
        >
          {isLoadingRosters ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="small" color={colors.primary} />
              <Text style={styles.loadingText}>Carregando escalas...</Text>
            </View>
          ) : rostersError && userRosters.length === 0 ? (
            <View style={styles.stateCard}>
              <ErrorState compact error={rostersError} onRetry={() => void loadUserRosters()} />
            </View>
          ) : (
            <>
              {cacheInfo ? (
                <CachedDataNotice
                  cachedAt={cacheInfo.cachedAt}
                  error={cacheInfo.error}
                  onRetry={() => void loadUserRosters(false, true)}
                  style={styles.noticeSpacing}
                />
              ) : rostersError ? (
                <Notice
                  tone="warning"
                  message={`${describeLoadError(rostersError).title}. Mostrando as escalas carregadas antes.`}
                  actionLabel="Tentar de novo"
                  onAction={() => void loadUserRosters(false, true)}
                  style={styles.noticeSpacing}
                />
              ) : null}
              {userRosters.length > 0 ? (
                <View style={styles.rostersContainer}>{userRosters.map((r) => renderRosterCard(r, false))}</View>
              ) : (
                <View style={styles.emptyRostersCard}>
                  <Text style={styles.emptyRostersText}>
                    Você não está escalado(a) para nenhum evento próximo.
                  </Text>
                </View>
              )}
            </>
          )}
        </View>

        {/* Trocas de escala (4.6) */}
        {(pendingInvites.length > 0 || myPendingRequests.length > 0) && (
          <View
            style={styles.section}
            onLayout={(event) => {
              swapsSectionY.current = event.nativeEvent.layout.y;
              scrollToSwaps();
            }}
          >
            <View style={styles.historySectionHeader}>
              <Text style={styles.historySectionTitle}>Trocas de escala</Text>
            </View>
            {pendingInvites.length > 0 && (
              <View style={styles.rostersContainer}>
                <Text style={styles.swapGroupLabel}>Pedidos abertos na sua pastoral</Text>
                {pendingInvites.map((swap) => renderSwapRow(swap, 'invite'))}
              </View>
            )}
            {myPendingRequests.length > 0 && (
              <View style={[styles.rostersContainer, pendingInvites.length > 0 && { marginTop: 12 }]}>
                <Text style={styles.swapGroupLabel}>Meus pedidos aguardando</Text>
                {myPendingRequests.map((swap) => renderSwapRow(swap, 'mine'))}
              </View>
            )}
          </View>
        )}

        {/* Histórico */}
        <View style={styles.section}>
          <View style={styles.historySectionHeader}>
            <Text style={styles.historySectionTitle} accessibilityRole="header">Histórico</Text>
            {!historyLoaded && !isLoadingHistory && !historyError && (
              <TouchableOpacity
                onPress={loadHistory}
                style={styles.historyLoadButton}
                hitSlop={HIT_SLOP}
                accessibilityRole="button"
                accessibilityLabel="Carregar o histórico de escalas"
              >
                <Text style={styles.historyLoadLink}>Carregar</Text>
              </TouchableOpacity>
            )}
          </View>

          {isLoadingHistory && (
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="small" color={colors.primary} />
              <Text style={styles.loadingText}>Carregando histórico...</Text>
            </View>
          )}

          {historyError && !isLoadingHistory ? (
            <View style={styles.stateCard}>
              <ErrorState compact error={historyError} onRetry={() => void loadHistory()} />
            </View>
          ) : null}

          {historyLoaded && historyRosters.length === 0 && (
            <View style={styles.emptyRostersCard}>
              <Text style={styles.emptyRostersText}>Nenhuma participação registrada nos últimos 30 dias.</Text>
            </View>
          )}

          {historyLoaded && historyRosters.length > 0 && (
            <View style={styles.rostersContainer}>{historyRosters.map((r) => renderRosterCard(r, true))}</View>
          )}
        </View>

        <View style={{ height: 24 }} />
      </ScrollView>

      {/* Equipe escalada */}
      <Sheet visible={!!teamModal} onClose={() => setTeamModal(null)} title="Equipe escalada">
        <Text style={styles.modalSubtitle}>{teamModal?.roster.eventTitle}</Text>
        {teamModal?.loading ? (
          /* Skeleton loader */
          <View style={styles.skeletonContainer}>
            {[1, 2, 3].map((i) => (
              <View key={i} style={styles.skeletonRow}>
                <View style={styles.skeletonAvatar} />
                <View style={styles.skeletonLines}>
                  <View style={[styles.skeletonLine, { width: '60%' }]} />
                  <View style={[styles.skeletonLine, { width: '40%', opacity: 0.5 }]} />
                </View>
                <View style={styles.skeletonBadge} />
              </View>
            ))}
          </View>
        ) : teamModal?.error ? (
          <ErrorState compact error={teamModal.error} onRetry={() => void openTeamModal(teamModal.roster)} />
        ) : teamModal?.team.length === 0 ? (
          <View style={styles.modalLoading}>
            <Text style={styles.emptyRostersText}>Ninguém escalado nesta escala ainda.</Text>
          </View>
        ) : (
          <View style={styles.teamList}>
            {teamModal?.team.map((item) => {
              const memberStatusColor =
                item.checkedIn
                  ? colors.success
                  : item.status === 'CONFIRMED'
                    ? colors.primary
                    : item.status === 'DECLINED'
                      ? colors.error
                      : colors.warning;
              const memberStatusLabel =
                item.checkedIn
                  ? 'Presente'
                  : item.status === 'CONFIRMED'
                    ? 'Confirmado'
                    : item.status === 'DECLINED'
                      ? 'Recusou'
                      : 'Pendente';
              return (
                <View key={item.assignmentId} style={styles.teamMemberRow}>
                  <View style={styles.teamMemberAvatar}>
                    <Text style={styles.teamMemberAvatarText}>
                      {item.memberName.charAt(0).toUpperCase()}
                    </Text>
                  </View>
                  <View style={styles.teamMemberInfo}>
                    <Text style={styles.teamMemberName}>{item.memberName}</Text>
                    <Text style={styles.teamMemberRole}>{item.role}</Text>
                  </View>
                  <View style={[styles.statusBadge, { backgroundColor: memberStatusColor + '20' }]}>
                    <View style={[styles.statusDot, { backgroundColor: memberStatusColor }]} />
                    <Text style={[styles.statusText, { color: memberStatusColor }]}>
                      {memberStatusLabel}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </Sheet>

      {/* Pedido de troca (4.6) */}
      <Sheet
        visible={!!swapModalRoster}
        onClose={() => setSwapModalRoster(null)}
        title="Pedir troca"
        dismissable={!swapSubmitting}
        footer={
          <Button
            label="Enviar pedido de troca"
            busyLabel="Enviando…"
            loading={swapSubmitting}
            onPress={handleRequestSwap}
          />
        }
      >
        <Text style={styles.modalSubtitle}>
          {swapModalRoster ? `${swapModalRoster.eventTitle} · ${rosterWhenLabel(swapModalRoster)}` : ''}
        </Text>
        <Text style={styles.swapModalHint}>
          O pedido vai para os colegas da sua pastoral, que recebem um aviso. Até alguém assumir, a
          escala continua sendo sua. Quem assumir passa pela conferência automática de conflito de
          horário.
        </Text>
        <TextInput
          style={styles.swapModalInput}
          placeholder="Mensagem (opcional) — ex.: Preciso viajar neste domingo, alguém cobre?"
          placeholderTextColor={colors.placeholder}
          accessibilityLabel="Mensagem para os colegas (opcional)"
          multiline
          numberOfLines={3}
          value={swapMessage}
          onChangeText={setSwapMessage}
        />
      </Sheet>
    </SafeAreaView>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: colors.background },
    scrollView: { flex: 1 },
    header: {
      padding: 20,
      paddingBottom: 10,
      backgroundColor: colors.surface,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    title: { fontSize: 28, fontWeight: 'bold', color: colors.text },
    subtitle: { fontSize: 14, color: colors.textSecondary, marginTop: 4 },
    availabilityLink: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      gap: 8,
      minHeight: MIN_TOUCH,
    },
    availabilityLinkText: { fontSize: 14, color: colors.primary, fontWeight: '700' },
    section: { marginTop: 20, paddingHorizontal: 16 },
    loadingContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.card,
      borderRadius: 12,
      padding: 20,
    },
    loadingText: { marginLeft: 10, color: colors.textSecondary },
    rostersContainer: { gap: 12, paddingBottom: 4 },
    rosterCard: { flexDirection: 'row', backgroundColor: colors.card, borderRadius: 12, overflow: 'hidden' },
    rosterTypeIndicator: { width: 4 },
    rosterContent: { flex: 1, padding: 15 },
    rosterHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 4,
    },
    rosterEventTitle: {
      fontSize: 16,
      fontWeight: 'bold',
      color: colors.text,
      flex: 1,
      marginRight: 8,
    },
    statusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 12,
    },
    statusDot: { width: 6, height: 6, borderRadius: 3, marginRight: 4 },
    statusText: { fontSize: 11, fontWeight: '600' },
    rosterDate: { fontSize: 14, color: colors.highlight, fontWeight: '500', marginBottom: 2 },
    rosterDateLast: { marginBottom: 8 },
    rosterLocation: { fontSize: 13, color: colors.textSecondary, marginBottom: 8 },
    rosterPastoralContainer: {
      backgroundColor: colors.highlightLight,
      borderRadius: 8,
      padding: 10,
      borderLeftWidth: 3,
      borderLeftColor: colors.primary,
      marginBottom: 12,
    },
    rosterPastoralName: { fontSize: 13, fontWeight: '600', color: colors.text },
    rosterResponsibilities: { fontSize: 12, color: colors.textSecondary, marginTop: 2, fontStyle: 'italic' },
    actionButtons: { flexDirection: 'row', gap: 10 },
    actionButton: {
      flex: 1,
      minHeight: MIN_TOUCH,
      paddingVertical: 10,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
    },
    confirmButton: { backgroundColor: colors.successFill },
    confirmButtonText: { color: colors.onFill, fontWeight: '600', fontSize: 14 },
    declineButton: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.error },
    declineButtonText: { color: colors.error, fontWeight: '600', fontSize: 14 },
    rosterGroupLine: {
      fontSize: 12,
      color: colors.warning,
      fontWeight: '700',
      marginTop: 4,
    },
    groupRespondLabel: {
      fontSize: FONT_SIZE.caption,
      fontWeight: '700',
      color: colors.textSecondary,
      marginTop: 12,
      marginBottom: 6,
    },
    groupRespondButton: {
      backgroundColor: colors.warningFill,
    },
    groupRespondButtonText: {
      color: colors.onFill,
      fontSize: 14,
      fontWeight: '700',
    },
    groupDeclineButton: {
      backgroundColor: 'transparent',
      borderWidth: 1,
      borderColor: colors.error,
    },
    groupDeclineButtonText: {
      color: colors.error,
      fontSize: 14,
      fontWeight: '700',
    },
    cancelConfirmedButton: { marginTop: 8 },
    confirmedMessage: {
      backgroundColor: colors.primary + '15',
      borderRadius: 8,
      padding: 10,
      alignItems: 'center',
    },
    confirmedMessageText: { color: colors.primary, fontWeight: '500', fontSize: 13 },
    declinedMessage: {
      backgroundColor: colors.error + '15',
      borderRadius: 8,
      padding: 10,
      alignItems: 'center',
    },
    declinedMessageText: { color: colors.error, fontWeight: '500', fontSize: 13 },
    reconfirmButton: { marginTop: 8, borderWidth: 1, borderColor: colors.success },
    reconfirmButtonText: { color: colors.success, fontWeight: '600', fontSize: 14 },
    teamButton: {
      marginTop: 10,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
      paddingVertical: 8,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.primary,
      alignItems: 'center',
    },
    teamButtonText: { fontSize: 13, color: colors.primary, fontWeight: '600' },
    // Troca de escala (4.6)
    swapButton: {
      marginTop: 8,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
      paddingVertical: 8,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.warning,
      alignItems: 'center',
    },
    swapButtonText: { fontSize: 13, color: colors.warning, fontWeight: '600' },
    swapGroupLabel: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textSecondary,
      marginBottom: 4,
    },
    swapCard: {
      backgroundColor: colors.card,
      borderRadius: 12,
      padding: 14,
      borderLeftWidth: 3,
      borderLeftColor: colors.warning,
    },
    swapCardTitle: { fontSize: 15, fontWeight: 'bold', color: colors.text },
    swapCardDate: { fontSize: 13, color: colors.highlight, marginTop: 2 },
    swapCardMeta: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    swapCardMessage: { fontSize: 13, color: colors.textSecondary, fontStyle: 'italic', marginTop: 6 },
    swapModalHint: { fontSize: 13, color: colors.textSecondary, marginBottom: 12, lineHeight: 19 },
    swapModalInput: {
      borderWidth: 1,
      borderColor: colors.inputBorder,
      borderRadius: 10,
      padding: 12,
      minHeight: 80,
      textAlignVertical: 'top',
      color: colors.text,
      backgroundColor: colors.background,
    },
    emptyRostersCard: { backgroundColor: colors.card, borderRadius: 12, padding: 20, alignItems: 'center' },
    emptyRostersText: { fontSize: 14, color: colors.textSecondary, textAlign: 'center' },
    stateCard: { backgroundColor: colors.card, borderRadius: 12 },
    noticeSpacing: { marginBottom: 12 },
    historySectionHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 12,
    },
    historySectionTitle: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
    },
    historyLoadButton: { minHeight: MIN_TOUCH, justifyContent: 'center', paddingHorizontal: 4 },
    historyLoadLink: { fontSize: 13, color: colors.primary, fontWeight: '700' },
    // Folhas (Sheet)
    modalSubtitle: { fontSize: 13, color: colors.textSecondary, marginBottom: 12 },
    modalLoading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 },
    // Skeleton
    skeletonContainer: { paddingVertical: 8, gap: 16 },
    skeletonRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    skeletonAvatar: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.border,
    },
    skeletonLines: { flex: 1, gap: 8 },
    skeletonLine: {
      height: 12,
      borderRadius: 6,
      backgroundColor: colors.border,
    },
    skeletonBadge: {
      width: 64,
      height: 24,
      borderRadius: 12,
      backgroundColor: colors.border,
    },
    // Team list
    teamList: { paddingTop: 4 },
    teamMemberRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      gap: 12,
    },
    teamMemberAvatar: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.primary,
      justifyContent: 'center',
      alignItems: 'center',
    },
    teamMemberAvatarText: { color: colors.onPrimary, fontWeight: 'bold', fontSize: 16 },
    teamMemberInfo: { flex: 1 },
    teamMemberName: { fontSize: 15, fontWeight: '600', color: colors.text },
    teamMemberRole: { fontSize: 12, color: colors.textSecondary, marginTop: 2, fontStyle: 'italic' },
  });
