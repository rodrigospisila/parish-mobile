import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Linking,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
// SafeAreaView da safe-area-context: o do react-native só vale no iOS (no Android
// com edge-to-edge o topo ficava sob o relógio/bateria)
import { SafeAreaView } from 'react-native-safe-area-context';
import axios from 'axios';
import { useLocalSearchParams } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { useColors } from '../../src/context/ThemeContext';
import { usePlanLock } from '../../src/context/EntitlementsContext';
import { PlanLockedScreen } from '../../src/components/PlanLockedState';
import {
  Button,
  Checkbox,
  Chip,
  ErrorState,
  HIT_SLOP,
  MIN_TOUCH,
  Notice,
  ScreenHeader,
  Sheet,
  describeLoadError,
} from '../../src/components/ui';
import {
  CandidateRecommendationLevel,
  CoordinatorScheduleAssignment,
  CoordinatorScheduleDetail,
  RotationResponse,
  ScheduleCandidateMember,
  ScheduleCandidatesResponse,
  ScheduleStatus,
  checkInCoordinatorAssignment,
  confirmCoordinatorAssignment,
  createScheduleAssignment,
  generateScheduleRotation,
  getCoordinatorScheduleDetail,
  getScheduleCandidates,
  notifyScheduleTeam,
  removeCoordinatorAssignment,
  replaceCoordinatorAssignment,
  undoCheckInCoordinatorAssignment,
  updateSchedulePastorals,
  updateScheduleStatus,
} from '../../src/services/coordinatorService';
import { scheduleStartDate, scheduleWhenLabel } from '../../src/services/scheduleService';
import { formatToBrazilianDate } from '../../src/utils/dateUtils';

type CandidateFilter = 'all' | CandidateRecommendationLevel;
type PickerMode = 'replace' | 'add';

const STATUS_OPTIONS: { value: ScheduleStatus; label: string }[] = [
  { value: 'OPEN', label: 'Aberta' },
  { value: 'CLOSED', label: 'Fechada' },
  { value: 'COMPLETED', label: 'Concluída' },
  { value: 'CANCELLED', label: 'Cancelada' },
];

/** Link do WhatsApp a partir de um telefone BR (adiciona 55 quando faltar DDI). */
const whatsappUrl = (phone: string) => {
  const digits = phone.replace(/\D/g, '');
  const full = digits.startsWith('55') && digits.length >= 12 ? digits : `55${digits}`;
  return `https://wa.me/${full}`;
};

/** Busca por nome sem diferenciar acento nem maiúscula. */
const normalizeName = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Confirma conflito global ("já escalado em outra escala") via Alert. */
const confirmGlobalConflict = (error: unknown): Promise<boolean> =>
  new Promise((resolve) => {
    Alert.alert(
      '⚠ Já escalado em outra escala',
      `${error instanceof Error ? error.message : 'Conflito de agenda detectado.'}\n\nEscalar mesmo assim?`,
      [
        { text: 'Cancelar', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Escalar mesmo assim', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });

export default function CoordinationScheduleDetailScreen() {
  // Fora do plano da comunidade DA ESCALA (403 da própria chamada): estado calmo
  const reloadOnRecheck = useRef<() => void>(() => undefined);
  const { locked: planLocked, track: trackPlan } = usePlanLock('schedules', {
    onRecheck: () => reloadOnRecheck.current(),
  });
  const colors = useColors();
  const params = useLocalSearchParams<{ scheduleId: string | string[] }>();
  const scheduleId = Array.isArray(params.scheduleId) ? params.scheduleId[0] : params.scheduleId;
  const [schedule, setSchedule] = useState<CoordinatorScheduleDetail | null>(null);
  const [candidates, setCandidates] = useState<ScheduleCandidatesResponse | null>(null);
  const [selectedAssignment, setSelectedAssignment] = useState<CoordinatorScheduleAssignment | null>(null);
  const [pickerMode, setPickerMode] = useState<PickerMode>('replace');
  const [addPastoralId, setAddPastoralId] = useState<string | null>(null);
  const [addRole, setAddRole] = useState('');
  const [isPickerVisible, setIsPickerVisible] = useState(false);
  const [candidateFilter, setCandidateFilter] = useState<CandidateFilter>('RECOMMENDED');
  const [candidateSearch, setCandidateSearch] = useState('');
  // Ao abrir o seletor: se não houver ninguém "Pronto", mostra "Todos"
  const autoFilterPending = useRef(false);
  // Retorno na própria folha depois de escalar (ela continua aberta)
  const [addedNote, setAddedNote] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isCandidatesLoading, setIsCandidatesLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [candidatesError, setCandidatesError] = useState<unknown>(null);
  const [actionAssignmentId, setActionAssignmentId] = useState<string | null>(null);
  const [pickingMemberId, setPickingMemberId] = useState<string | null>(null);
  const [isNotifyModalVisible, setIsNotifyModalVisible] = useState(false);
  const [notifyMessage, setNotifyMessage] = useState('');
  const [isSendingNotify, setIsSendingNotify] = useState(false);
  // ⚡ Preencher automático (rodízio da escala)
  const [isRotationVisible, setIsRotationVisible] = useState(false);
  const [rotationPreview, setRotationPreview] = useState<RotationResponse | null>(null);
  const [rotationCouples, setRotationCouples] = useState(true);
  const [isRotationLoading, setIsRotationLoading] = useState(false);
  // ✏️ Vagas por pastoral
  const [isSlotsVisible, setIsSlotsVisible] = useState(false);
  const [slotsDraft, setSlotsDraft] = useState<
    Array<{ communityPastoralId: string; name: string; requiredPeople: number }>
  >([]);
  const [isSavingSlots, setIsSavingSlots] = useState(false);
  const [isSavingStatus, setIsSavingStatus] = useState(false);
  const styles = createStyles(colors);

  const loadSchedule = useCallback(async (refresh = false) => {
    if (!scheduleId) {
      setIsLoading(false);
      return;
    }

    if (refresh) {
      setIsRefreshing(true);
    } else {
      setIsLoading(true);
    }

    try {
      const data = await getCoordinatorScheduleDetail(scheduleId);
      setSchedule(data);
      setLoadError(null);
      trackPlan(null);
    } catch (error) {
      // Mantém a escala já carregada; a tela mostra o aviso de falha
      if (!trackPlan(error)) {
        console.error('Erro ao carregar detalhe da escala:', error);
        setLoadError(error);
      }
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [scheduleId, trackPlan]);
  reloadOnRecheck.current = () => void loadSchedule();

  useFocusEffect(
    useCallback(() => {
      loadSchedule();
    }, [loadSchedule]),
  );

  const loadCandidates = useCallback(async (silent = false) => {
    if (!scheduleId) return;
    if (!silent) {
      setIsCandidatesLoading(true);
      setCandidatesError(null);
    }
    try {
      const data = await getScheduleCandidates(scheduleId);
      setCandidates(data);
      setCandidatesError(null);
    } catch (error) {
      console.error('Erro ao carregar candidatos:', error);
      if (!silent) {
        setCandidates(null);
        setCandidatesError(error);
      }
    } finally {
      if (!silent) setIsCandidatesLoading(false);
    }
  }, [scheduleId]);

  const openReplacement = useCallback(
    (assignment: CoordinatorScheduleAssignment) => {
      setPickerMode('replace');
      setSelectedAssignment(assignment);
      setAddPastoralId(null);
      setCandidateFilter('RECOMMENDED');
      setCandidateSearch('');
      setAddedNote(null);
      autoFilterPending.current = true;
      setIsPickerVisible(true);
      void loadCandidates();
    },
    [loadCandidates],
  );

  const openAddMember = useCallback(
    (pastoralId: string | null, defaultRole?: string) => {
      setPickerMode('add');
      setSelectedAssignment(null);
      setAddPastoralId(pastoralId);
      setAddRole(defaultRole || '');
      setCandidateFilter('RECOMMENDED');
      setCandidateSearch('');
      setAddedNote(null);
      autoFilterPending.current = true;
      setIsPickerVisible(true);
      void loadCandidates();
    },
    [loadCandidates],
  );

  const closePicker = useCallback(() => {
    setIsPickerVisible(false);
    setSelectedAssignment(null);
    setCandidates(null);
    setCandidatesError(null);
    setAddPastoralId(null);
    setAddRole('');
    setCandidateSearch('');
    setAddedNote(null);
  }, []);

  /** Atualiza só a linha da atribuição, sem recarregar a escala inteira. */
  const patchAssignment = useCallback(
    (assignmentId: string, patch: Partial<CoordinatorScheduleAssignment>) => {
      setSchedule((prev) =>
        prev
          ? {
              ...prev,
              assignments: prev.assignments.map((a) => (a.id === assignmentId ? { ...a, ...patch } : a)),
            }
          : prev,
      );
    },
    [],
  );

  const handleCheckIn = useCallback(
    async (assignment: CoordinatorScheduleAssignment, undo = false) => {
      setActionAssignmentId(assignment.id);
      try {
        if (undo) {
          await undoCheckInCoordinatorAssignment(assignment.id);
          patchAssignment(assignment.id, { checkedIn: false, checkedInAt: undefined });
          AccessibilityInfo.announceForAccessibility(`Presença de ${assignment.member.fullName} desfeita.`);
        } else {
          // Quem não respondeu pelo app (Pendente): a coordenação confirma por
          // ele(a) e registra a presença — sem isso o dia conta como falta
          if (assignment.status === 'PENDING') {
            await confirmCoordinatorAssignment(assignment.id);
            patchAssignment(assignment.id, { status: 'CONFIRMED' });
          }
          await checkInCoordinatorAssignment(assignment.id);
          patchAssignment(assignment.id, {
            status: 'CONFIRMED',
            checkedIn: true,
            checkedInAt: new Date().toISOString(),
          });
          AccessibilityInfo.announceForAccessibility(`Presença de ${assignment.member.fullName} registrada.`);
        }
      } catch (error) {
        Alert.alert(
          'Erro',
          error instanceof Error ? error.message : 'Não foi possível atualizar a presença. Tente novamente.',
        );
      } finally {
        setActionAssignmentId(null);
      }
    },
    [patchAssignment],
  );

  /** O servidor avisa quem sai da escala, menos quem recusou e em escala cancelada ou passada. */
  const willNotifyRemoved = useCallback(
    (assignment: CoordinatorScheduleAssignment) => {
      if (!schedule || assignment.status === 'DECLINED' || schedule.status === 'CANCELLED') return false;
      const start = scheduleStartDate(schedule);
      return !start || start.getTime() >= Date.now();
    },
    [schedule],
  );

  const handleRemove = useCallback(
    (assignment: CoordinatorScheduleAssignment) => {
      Alert.alert(
        'Remover da escala',
        `Remover ${assignment.member.fullName} desta escala?` +
          (willNotifyRemoved(assignment)
            ? '\n\nA pessoa vai receber um aviso de que não está mais nesta escala.'
            : ''),
        [
          { text: 'Cancelar', style: 'cancel' },
          {
            text: 'Remover',
            style: 'destructive',
            onPress: async () => {
              setActionAssignmentId(assignment.id);
              try {
                await removeCoordinatorAssignment(assignment.id);
                await loadSchedule(true);
              } catch (error) {
                Alert.alert('Erro', error instanceof Error ? error.message : 'Tente novamente.');
              } finally {
                setActionAssignmentId(null);
              }
            },
          },
        ],
      );
    },
    [loadSchedule, willNotifyRemoved],
  );

  const handleReplace = useCallback(
    async (memberId: string) => {
      if (!selectedAssignment) {
        return;
      }

      const previousName = selectedAssignment.member.fullName;
      const notifiedText = willNotifyRemoved(selectedAssignment)
        ? `\n\n${previousName} vai receber um aviso de que não está mais nesta escala.`
        : '';
      setPickingMemberId(memberId);
      const doReplace = async (override: boolean) => {
        const result = await replaceCoordinatorAssignment(selectedAssignment.id, memberId, override);
        const newName = (result as any)?.member?.fullName || 'novo membro';
        closePicker();
        await loadSchedule(true);
        Alert.alert('Substituição realizada', `${previousName} foi substituído(a) por ${newName}.${notifiedText}`);
      };
      try {
        await doReplace(false);
      } catch (error) {
        if ((error as any)?.isGlobalConflict && (await confirmGlobalConflict(error))) {
          try {
            await doReplace(true);
          } catch (retryError) {
            Alert.alert('Erro', retryError instanceof Error ? retryError.message : 'Tente novamente.');
          }
        } else {
          console.error('Erro ao substituir membro da escala:', error);
          Alert.alert(
            'Erro',
            error instanceof Error && (error as any)?.isGlobalConflict
              ? error.message
              : 'Não foi possível realizar a substituição. Tente novamente.',
          );
        }
      } finally {
        setPickingMemberId(null);
      }
    },
    [closePicker, loadSchedule, selectedAssignment, willNotifyRemoved],
  );

  /** Regra "casais servem juntos" da pastoral (fonte: pastorais da escala). */
  const coupleRuleFor = useCallback(
    (pastoralId?: string | null) => {
      if (!pastoralId) return false;
      const source = schedule?.pastorals?.length ? schedule.pastorals : schedule?.event.eventPastorals;
      return Boolean(
        source?.find((p) => p.communityPastoralId === pastoralId)?.communityPastoral
          ?.scheduleCouplesTogether,
      );
    },
    [schedule],
  );

  const assignMember = useCallback(
    async (member: ScheduleCandidateMember, role: string, pastoralId: string | null) => {
      if (!scheduleId) return;
      const payload = {
        scheduleId,
        memberId: member.id,
        role,
        communityPastoralId: pastoralId || undefined,
      };
      try {
        await createScheduleAssignment(payload);
      } catch (error) {
        // Conflito global: oferece escalar mesmo assim (registrado em auditoria)
        if ((error as any)?.isGlobalConflict && (await confirmGlobalConflict(error))) {
          await createScheduleAssignment({ ...payload, overrideConflict: true });
          return;
        }
        throw error;
      }
    },
    [scheduleId],
  );

  const handleAdd = useCallback(
    async (member: ScheduleCandidateMember) => {
      if (!scheduleId || !schedule) return;
      const role = addRole.trim();
      if (!role) {
        Alert.alert('Função obrigatória', 'Informe a função para esta vaga (ex.: Leitor, Cantor).');
        return;
      }

      // 💍 Cônjuge candidato da MESMA pastoral, ainda não escalado, com a regra ativa
      const spouse = member.spouseId
        ? candidates?.members.find((m) => m.id === member.spouseId)
        : null;
      const spouseSamePastoral =
        spouse && addPastoralId
          ? spouse.pastorals.some((p) => p.communityPastoralId === addPastoralId)
          : false;
      const spouseAssigned = spouse
        ? schedule.assignments.some((a) => a.member.id === spouse.id)
        : false;
      const pastoralInfo = candidates?.pastorals.find(
        (p) => p.communityPastoralId === addPastoralId,
      );
      const remaining =
        pastoralInfo && pastoralInfo.requiredPeople > 0
          ? Math.max(0, pastoralInfo.requiredPeople - pastoralInfo.assignedCount)
          : null;
      const ruleOn = coupleRuleFor(addPastoralId);

      // A folha continua aberta (com a função preenchida) para escalar a próxima pessoa
      const finish = async () => {
        await Promise.all([loadSchedule(true), loadCandidates(true)]);
      };
      const showAdded = (text: string) => {
        setAddedNote(text);
        AccessibilityInfo.announceForAccessibility(text);
      };

      setPickingMemberId(member.id);
      try {
        if (ruleOn && spouse && spouseSamePastoral && !spouseAssigned) {
          if (remaining === null || remaining >= 2) {
            // Oferece escalar o casal junto
            Alert.alert(
              '💍 Escalar o casal junto?',
              `${member.fullName} é casado(a) com ${spouse.fullName}, também candidato(a) desta pastoral. Há vagas para os dois.`,
              [
                {
                  text: 'Só este membro',
                  onPress: async () => {
                    try {
                      await assignMember(member, role, addPastoralId);
                      Alert.alert(
                        '💍 Atenção',
                        `${member.fullName} ficou escalado(a) sem o cônjuge (${spouse.fullName}).`,
                      );
                      await finish();
                    } catch (error) {
                      Alert.alert('Erro', error instanceof Error ? error.message : 'Tente novamente.');
                      // Recarrega o estado real (o titular pode ter sido escalado)
                      await finish();
                    } finally {
                      setPickingMemberId(null);
                    }
                  },
                },
                {
                  text: '💍 Escalar casal (2)',
                  onPress: async () => {
                    try {
                      await assignMember(member, role, addPastoralId);
                      await assignMember(spouse, role, addPastoralId);
                      showAdded(`${member.fullName} e ${spouse.fullName} entraram juntos como ${role}.`);
                      await finish();
                    } catch (error) {
                      Alert.alert('Erro', error instanceof Error ? error.message : 'Tente novamente.');
                      // Recarrega o estado real (o titular pode ter sido escalado)
                      await finish();
                    } finally {
                      setPickingMemberId(null);
                    }
                  },
                },
                { text: 'Cancelar', style: 'cancel', onPress: () => setPickingMemberId(null) },
              ],
            );
            return;
          }
          // Só 1 vaga: escala e avisa
          await assignMember(member, role, addPastoralId);
          Alert.alert(
            '💍 Sem vaga para o casal',
            `${member.fullName} foi escalado(a), mas só havia 1 vaga — o cônjuge (${spouse.fullName}) ficou de fora.`,
          );
          await finish();
          return;
        }

        await assignMember(member, role, addPastoralId);
        showAdded(`${member.fullName} entrou na escala como ${role}.`);
        await finish();
      } catch (error) {
        Alert.alert('Erro', error instanceof Error ? error.message : 'Tente novamente.');
      } finally {
        setPickingMemberId(null);
      }
    },
    [addPastoralId, addRole, assignMember, candidates, coupleRuleFor, loadCandidates, loadSchedule, schedule, scheduleId],
  );

  /** 💍 Escala o cônjuge do membro em 1 toque (mesma pastoral e função). */
  const handleQuickAssignSpouse = useCallback(
    async (assignment: CoordinatorScheduleAssignment) => {
      if (!scheduleId || !assignment.member.spouseId) return;
      setActionAssignmentId(assignment.id);
      const spousePayload = {
        scheduleId,
        memberId: assignment.member.spouseId,
        role: assignment.role,
        communityPastoralId: assignment.communityPastoral?.id || undefined,
      };
      try {
        try {
          await createScheduleAssignment(spousePayload);
        } catch (error) {
          if ((error as any)?.isGlobalConflict && (await confirmGlobalConflict(error))) {
            await createScheduleAssignment({ ...spousePayload, overrideConflict: true });
          } else {
            throw error;
          }
        }
        Alert.alert(
          'Casal completo',
          `💍 ${assignment.member.spouse?.fullName || 'Cônjuge'} escalado(a) junto de ${assignment.member.fullName}.`,
        );
        await loadSchedule(true);
      } catch (error) {
        Alert.alert('Erro', error instanceof Error ? error.message : 'Tente novamente.');
      } finally {
        setActionAssignmentId(null);
      }
    },
    [loadSchedule, scheduleId],
  );

  const handleStatusChange = useCallback(
    (status: ScheduleStatus) => {
      if (!scheduleId || !schedule || schedule.status === status) return;
      const label = STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status;
      const wasCancelled = schedule.status === 'CANCELLED';
      // Cancelar e reabrir mandam aviso à equipe (menos a quem recusou)
      const team = schedule.assignments.filter((a) => a.status !== 'DECLINED').length;
      const teamText =
        team === 0 ? '' : team === 1 ? 'A pessoa escalada' : `As ${team} pessoas escaladas`;

      const save = async () => {
        setIsSavingStatus(true);
        try {
          await updateScheduleStatus(scheduleId, status);
          await loadSchedule(true);
          if (status === 'CANCELLED') {
            Alert.alert('Escala cancelada', team > 0 ? 'A equipe recebeu o aviso de cancelamento.' : undefined);
          } else if (wasCancelled) {
            Alert.alert('Escala reaberta', team > 0 ? 'A equipe recebeu o aviso de que a escala vale de novo.' : undefined);
          } else {
            AccessibilityInfo.announceForAccessibility(`Situação da escala: ${label}.`);
          }
        } catch (error) {
          Alert.alert('Erro', error instanceof Error ? error.message : 'Tente novamente.');
        } finally {
          setIsSavingStatus(false);
        }
      };

      if (status === 'CANCELLED') {
        Alert.alert(
          'Cancelar esta escala?',
          team > 0
            ? `${teamText} ${team === 1 ? 'vai receber' : 'vão receber'} um aviso de que a escala foi cancelada.`
            : 'Ninguém está escalado ainda.',
          [
            { text: 'Voltar', style: 'cancel' },
            { text: 'Cancelar escala', style: 'destructive', onPress: () => void save() },
          ],
          { cancelable: true },
        );
        return;
      }
      if (wasCancelled) {
        Alert.alert(
          `Reabrir a escala como "${label}"?`,
          team > 0
            ? `${teamText} ${team === 1 ? 'vai receber' : 'vão receber'} um aviso de que a escala vale de novo.`
            : 'A escala deixa de estar cancelada.',
          [
            { text: 'Voltar', style: 'cancel' },
            { text: 'Reabrir escala', onPress: () => void save() },
          ],
          { cancelable: true },
        );
        return;
      }
      void save();
    },
    [loadSchedule, schedule, scheduleId],
  );

  // ===== ⚡ Preencher automático =====
  const openRotation = useCallback(() => {
    setRotationPreview(null);
    setRotationCouples(true);
    setIsRotationVisible(true);
  }, []);

  const runRotation = useCallback(
    async (dryRun: boolean) => {
      if (!scheduleId) return;
      setIsRotationLoading(true);
      try {
        const response = await generateScheduleRotation({
          scheduleIds: [scheduleId],
          dryRun,
          couplesTogether: rotationCouples,
        });
        setRotationPreview(response);
        if (!dryRun) {
          const warnings = response.preview.flatMap((item) => item.coupleWarnings ?? []);
          setIsRotationVisible(false);
          setRotationPreview(null);
          await loadSchedule(true);
          Alert.alert(
            'Rodízio publicado',
            `${(response.created ?? 0) === 1 ? '1 pessoa foi escalada' : `${response.created ?? 0} pessoas foram escaladas`}, aguardando resposta.` +
              (warnings.length > 0 ? `\n\n💍 ${warnings.join('\n💍 ')}` : ''),
          );
        }
      } catch (error) {
        Alert.alert('Erro', error instanceof Error ? error.message : 'Tente novamente.');
      } finally {
        setIsRotationLoading(false);
      }
    },
    [loadSchedule, rotationCouples, scheduleId],
  );

  // ===== ✏️ Vagas =====
  const openSlots = useCallback(() => {
    const source = schedule?.pastorals?.length ? schedule.pastorals : schedule?.event.eventPastorals;
    setSlotsDraft(
      (source ?? []).map((pastoral) => ({
        communityPastoralId: pastoral.communityPastoralId,
        name: pastoral.communityPastoral.globalPastoral?.name || 'Pastoral',
        requiredPeople: Number(pastoral.requiredPeople || 0),
      })),
    );
    setIsSlotsVisible(true);
  }, [schedule]);

  const handleSaveSlots = useCallback(async () => {
    if (!scheduleId) return;
    setIsSavingSlots(true);
    try {
      await updateSchedulePastorals(
        scheduleId,
        slotsDraft.map((item) => ({
          communityPastoralId: item.communityPastoralId,
          requiredPeople: item.requiredPeople,
        })),
      );
      setIsSlotsVisible(false);
      await loadSchedule(true);
      Alert.alert('Vagas atualizadas', 'As vagas por pastoral foram salvas nesta escala.');
    } catch (error) {
      Alert.alert('Erro', error instanceof Error ? error.message : 'Tente novamente.');
    } finally {
      setIsSavingSlots(false);
    }
  }, [loadSchedule, scheduleId, slotsDraft]);

  const handleSendNotifyTeam = useCallback(async () => {
    if (!scheduleId) {
      return;
    }
    if (!notifyMessage.trim()) {
      Alert.alert('Escreva o aviso', 'Digite a mensagem que a equipe vai receber.');
      return;
    }

    setIsSendingNotify(true);
    try {
      const result = await notifyScheduleTeam(scheduleId, notifyMessage.trim());
      setIsNotifyModalVisible(false);
      setNotifyMessage('');
      Alert.alert(
        'Aviso enviado',
        result.notified > 0
          ? result.notified === 1
            ? '1 pessoa da equipe foi avisada.'
            : `${result.notified} pessoas da equipe foram avisadas.`
          : 'Nenhum membro escalado possui notificações habilitadas.',
      );
    } catch (error) {
      Alert.alert('Erro ao enviar aviso', error instanceof Error ? error.message : 'Tente novamente.');
    } finally {
      setIsSendingNotify(false);
    }
  }, [notifyMessage, scheduleId]);

  const assignmentSections = useMemo(() => {
    if (!schedule) {
      return [];
    }

    // Fonte preferida: pastorais da PRÓPRIA escala (vagas/regra por escala)
    const source = schedule.pastorals?.length ? schedule.pastorals : schedule.event.eventPastorals;

    const sections = (source ?? []).map((pastoral) => {
      const assignments = schedule.assignments.filter(
        (assignment) => assignment.communityPastoral?.id === pastoral.communityPastoralId,
      );

      return {
        key: pastoral.communityPastoralId,
        title: pastoral.communityPastoral.globalPastoral?.name || 'Pastoral',
        subtitle: pastoral.role || 'Equipe vinculada à escala',
        requiredPeople: pastoral.requiredPeople,
        defaultRole: pastoral.role || '',
        couplesTogether: Boolean(pastoral.communityPastoral.scheduleCouplesTogether),
        assignments,
      };
    });

    const unscopedAssignments = schedule.assignments.filter((assignment) => !assignment.communityPastoral?.id);
    if (unscopedAssignments.length > 0 || sections.length === 0) {
      sections.push({
        key: 'general',
        title: sections.length === 0 ? 'Equipe da escala' : 'Sem pastoral definida',
        subtitle: 'Atribuições sem pastoral vinculada',
        requiredPeople: 0,
        defaultRole: '',
        couplesTogether: false,
        assignments: unscopedAssignments,
      });
    }

    return sections;
  }, [schedule]);

  const kpis = useMemo(() => {
    const assignments = schedule?.assignments ?? [];
    return {
      total: assignments.length,
      pending: assignments.filter((a) => a.status === 'PENDING').length,
      confirmed: assignments.filter((a) => a.status === 'CONFIRMED').length,
      checkedIn: assignments.filter((a) => a.checkedIn).length,
      swaps: assignments.filter((a) => (a.swapRequests?.length ?? 0) > 0).length,
    };
  }, [schedule]);

  /** Candidatos da vaga (sem o filtro de nível nem a busca). */
  const scopedCandidates = useMemo(() => {
    if (!candidates) {
      return [];
    }

    const pastoralScope =
      pickerMode === 'replace' ? selectedAssignment?.communityPastoral?.id : addPastoralId;

    return candidates.members.filter((candidate) => {
      if (pickerMode === 'replace' && candidate.id === selectedAssignment?.member.id) {
        return false;
      }

      // No modo adicionar, esconde quem já está na escala
      if (pickerMode === 'add' && schedule?.assignments.some((a) => a.member.id === candidate.id)) {
        return false;
      }

      if (
        pastoralScope &&
        pastoralScope !== 'general' &&
        !candidate.pastorals.some((pastoral) => pastoral.communityPastoralId === pastoralScope)
      ) {
        return false;
      }

      return true;
    });
  }, [addPastoralId, candidates, pickerMode, schedule, selectedAssignment]);

  const levelCounts = useMemo(() => {
    const counts: Record<CandidateFilter, number> = {
      all: scopedCandidates.length,
      RECOMMENDED: 0,
      ATTENTION: 0,
      CONFLICT: 0,
    };
    scopedCandidates.forEach((candidate) => {
      counts[candidate.recommendation.level] += 1;
    });
    return counts;
  }, [scopedCandidates]);

  const filteredCandidates = useMemo(() => {
    const query = normalizeName(candidateSearch.trim());
    return scopedCandidates.filter(
      (candidate) =>
        (candidateFilter === 'all' || candidate.recommendation.level === candidateFilter) &&
        (!query || normalizeName(candidate.fullName).includes(query)),
    );
  }, [candidateFilter, candidateSearch, scopedCandidates]);

  useEffect(() => {
    if (!candidates || !autoFilterPending.current) return;
    autoFilterPending.current = false;
    if (levelCounts.RECOMMENDED === 0 && levelCounts.all > 0) setCandidateFilter('all');
  }, [candidates, levelCounts]);

  const getStatusColor = (assignment: CoordinatorScheduleAssignment) => {
    if (assignment.checkedIn) {
      return colors.success;
    }

    if (assignment.status === 'DECLINED') {
      return colors.error;
    }

    if (assignment.status === 'CONFIRMED') {
      return colors.primary;
    }

    return colors.warning;
  };

  const getStatusLabel = (assignment: CoordinatorScheduleAssignment) => {
    if (assignment.checkedIn) {
      return assignment.checkedInAt
        ? `Presente às ${formatToBrazilianDate(assignment.checkedInAt, 'HH:mm')}`
        : 'Presente';
    }

    if (assignment.status === 'DECLINED') {
      return 'Recusou';
    }

    if (assignment.status === 'CONFIRMED') {
      return 'Confirmado';
    }

    return 'Pendente';
  };

  if (planLocked) {
    return <PlanLockedScreen title="Escala" />;
  }

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.centerState}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={styles.centerText}>Carregando a escala...</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!schedule) {
    // Só 404 é "não encontrada"; falha de rede ou do servidor oferece tentar de novo
    const notFound = !loadError || (axios.isAxiosError(loadError) && loadError.response?.status === 404);
    return (
      <SafeAreaView style={styles.safeArea}>
        <ScreenHeader title="Escala" />
        {notFound ? (
          <View style={styles.centerState}>
            <Text style={styles.centerTitle}>Escala não encontrada</Text>
            <Text style={styles.centerText}>Ela pode ter sido excluída.</Text>
          </View>
        ) : (
          <ErrorState error={loadError} onRetry={() => void loadSchedule()} />
        )}
      </SafeAreaView>
    );
  }

  const placeLabel = schedule.event.location || schedule.event.community?.name || '';

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScreenHeader title="Escala" />
      <ScrollView
        style={styles.scrollView}
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={() => loadSchedule(true)} />}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          {loadError ? (
            <Notice
              tone="warning"
              message={`${describeLoadError(loadError).title}. Mostrando a escala carregada antes.`}
              actionLabel="Tentar de novo"
              onAction={() => void loadSchedule(true)}
              style={styles.noticeSpacing}
            />
          ) : null}
          <Text style={styles.title} accessibilityRole="header">{schedule.title}</Text>
          {schedule.event.title && schedule.event.title !== schedule.title ? (
            <Text style={styles.subtitle}>{schedule.event.title}</Text>
          ) : null}
          <Text style={styles.meta}>{scheduleWhenLabel(schedule)}</Text>
          {placeLabel ? <Text style={styles.meta}>{placeLabel}</Text> : null}

          {/* Situação da escala */}
          <Text style={styles.statusLabel}>Situação da escala</Text>
          <View style={styles.statusRow}>
            {STATUS_OPTIONS.map((option) => (
              <Chip
                key={option.value}
                label={option.label}
                selected={schedule.status === option.value}
                disabled={isSavingStatus}
                onPress={() => handleStatusChange(option.value)}
              />
            ))}
          </View>

          {/* Ações principais */}
          <View style={styles.headerActions}>
            <TouchableOpacity
              style={styles.autoFillButton}
              onPress={openRotation}
              accessibilityRole="button"
              accessibilityLabel="Preencher automático"
            >
              <Text style={styles.autoFillButtonText}>⚡ Preencher automático</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.notifyTeamButton}
              onPress={() => setIsNotifyModalVisible(true)}
              accessibilityRole="button"
              accessibilityLabel="Avisar equipe"
            >
              <Text style={styles.notifyTeamButtonText}>📣 Avisar equipe</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.notifyTeamButton}
              onPress={openSlots}
              accessibilityRole="button"
              accessibilityLabel="Editar vagas por pastoral"
            >
              <Text style={styles.notifyTeamButtonText}>✏️ Vagas</Text>
            </TouchableOpacity>
          </View>

          {/* KPIs */}
          <View style={styles.kpiRow}>
            <View style={styles.kpiItem}>
              <Text style={styles.kpiValue}>{kpis.total}</Text>
              <Text style={styles.kpiLabel}>Escalados</Text>
            </View>
            <View style={styles.kpiItem}>
              <Text style={[styles.kpiValue, { color: colors.warning }]}>{kpis.pending}</Text>
              <Text style={styles.kpiLabel}>Pendentes</Text>
            </View>
            <View style={styles.kpiItem}>
              <Text style={[styles.kpiValue, { color: colors.primary }]}>{kpis.confirmed}</Text>
              <Text style={styles.kpiLabel}>Confirm.</Text>
            </View>
            <View style={styles.kpiItem}>
              <Text style={[styles.kpiValue, { color: colors.success }]}>{kpis.checkedIn}</Text>
              <Text style={styles.kpiLabel}>Presentes</Text>
            </View>
            {kpis.swaps > 0 ? (
              <View style={styles.kpiItem}>
                <Text style={[styles.kpiValue, { color: colors.swap }]}>{kpis.swaps}</Text>
                <Text style={styles.kpiLabel}>🔁 Trocas</Text>
              </View>
            ) : null}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle} accessibilityRole="header">Pastorais e vagas</Text>
          <View style={styles.summaryGrid}>
            {assignmentSections.map((section) => {
              const open =
                section.requiredPeople > 0
                  ? Math.max(0, section.requiredPeople - section.assignments.length)
                  : null;
              return (
                <View
                  key={section.key}
                  style={[styles.summaryCard, open ? styles.summaryCardOpen : null]}
                >
                  <Text style={styles.summaryTitle}>
                    {section.title}
                    {section.couplesTogether ? ' 💍' : ''}
                  </Text>
                  <Text style={styles.summarySubtitle}>{section.subtitle}</Text>
                  <Text style={styles.summaryValue}>
                    {section.assignments.length}
                    {section.requiredPeople > 0 ? `/${section.requiredPeople}` : ''}
                  </Text>
                  {open ? (
                    <TouchableOpacity
                      style={styles.openSlotButton}
                      onPress={() => openAddMember(section.key === 'general' ? null : section.key, section.defaultRole)}
                      accessibilityRole="button"
                      accessibilityLabel={`Preencher ${open} vaga${open > 1 ? 's' : ''} em aberto em ${section.title}`}
                    >
                      <Text style={styles.openSlotButtonText}>
                        ➕ Preencher {open} vaga{open > 1 ? 's' : ''} em aberto
                      </Text>
                    </TouchableOpacity>
                  ) : section.requiredPeople > 0 ? (
                    <Text style={styles.summaryComplete}>✓ Completa</Text>
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle} accessibilityRole="header">Equipe por pastoral</Text>
          <View style={styles.list}>
            {assignmentSections.map((section) => (
              <View key={section.key} style={styles.groupCard}>
                <View style={styles.groupHeader}>
                  <View style={styles.groupHeaderText}>
                    <Text style={styles.groupTitle}>{section.title}</Text>
                    <Text style={styles.groupSubtitle}>{section.subtitle}</Text>
                  </View>
                  <TouchableOpacity
                    style={styles.addMemberButton}
                    onPress={() => openAddMember(section.key === 'general' ? null : section.key, section.defaultRole)}
                    accessibilityRole="button"
                    accessibilityLabel={`Escalar membro em ${section.title}`}
                  >
                    <Text style={styles.addMemberButtonText}>➕ Escalar</Text>
                  </TouchableOpacity>
                </View>

                {section.assignments.length === 0 ? (
                  <Text style={styles.emptyInline}>Sem membros atribuídos nesta equipe.</Text>
                ) : (
                  section.assignments.map((assignment) => {
                    const swap = assignment.swapRequests?.[0];
                    const spouseTogether =
                      assignment.member.spouseId &&
                      schedule.assignments.some((a) => a.member.id === assignment.member.spouseId);
                    const showSpouseAction =
                      !spouseTogether &&
                      assignment.member.spouseId &&
                      assignment.spouseInSamePastoral &&
                      coupleRuleFor(assignment.communityPastoral?.id);

                    return (
                      <View key={assignment.id} style={styles.assignmentCard}>
                        <View style={styles.assignmentHeader}>
                          <View style={styles.assignmentText}>
                            <Text style={styles.assignmentName}>
                              {assignment.member.fullName}
                              {spouseTogether ? ' 💍' : ''}
                            </Text>
                            <Text style={styles.assignmentRole}>
                              {assignment.role}
                              {assignment.pastoralGroup ? `  •  🎵 ${assignment.pastoralGroup.name}` : ''}
                            </Text>
                            {assignment.member.phone ? (
                              <TouchableOpacity
                                style={styles.whatsappTouch}
                                onPress={() => Linking.openURL(whatsappUrl(assignment.member.phone!))}
                                hitSlop={HIT_SLOP}
                                accessibilityRole="link"
                                accessibilityLabel={`Conversar com ${assignment.member.fullName} no WhatsApp`}
                              >
                                <Text style={styles.whatsappLink}>
                                  💬 {assignment.member.phone}
                                </Text>
                              </TouchableOpacity>
                            ) : null}
                          </View>
                          <Text style={[styles.assignmentStatus, { color: getStatusColor(assignment) }]}>
                            {getStatusLabel(assignment)}
                          </Text>
                        </View>

                        {swap ? (
                          <View style={styles.swapNote}>
                            <Text style={styles.swapNoteText}>
                              🔁 Pediu troca{swap.message ? `: “${swap.message}”` : ' (sem mensagem)'}
                            </Text>
                          </View>
                        ) : null}

                        <View style={styles.assignmentActions}>
                          {assignment.status !== 'DECLINED' && !assignment.checkedIn ? (
                            <TouchableOpacity
                              style={styles.smallPrimaryButton}
                              onPress={() => handleCheckIn(assignment)}
                              disabled={actionAssignmentId === assignment.id}
                              accessibilityRole="button"
                              accessibilityLabel={`Marcar presença de ${assignment.member.fullName}`}
                              accessibilityHint={
                                assignment.status === 'PENDING'
                                  ? 'Confirma por ele ou ela e registra a presença'
                                  : undefined
                              }
                              accessibilityState={{ busy: actionAssignmentId === assignment.id }}
                            >
                              <Text style={styles.smallPrimaryButtonText}>
                                {actionAssignmentId === assignment.id ? 'Registrando…' : 'Marcar presença'}
                              </Text>
                            </TouchableOpacity>
                          ) : null}

                          {assignment.checkedIn ? (
                            <TouchableOpacity
                              style={styles.smallSecondaryButton}
                              onPress={() => handleCheckIn(assignment, true)}
                              disabled={actionAssignmentId === assignment.id}
                              accessibilityRole="button"
                              accessibilityLabel={`Desfazer presença de ${assignment.member.fullName}`}
                            >
                              <Text style={styles.smallSecondaryButtonText}>Desfazer presença</Text>
                            </TouchableOpacity>
                          ) : null}

                          {showSpouseAction ? (
                            <TouchableOpacity
                              style={styles.coupleButton}
                              onPress={() => handleQuickAssignSpouse(assignment)}
                              disabled={actionAssignmentId === assignment.id}
                              accessibilityRole="button"
                              accessibilityLabel={`Escalar o cônjuge de ${assignment.member.fullName}`}
                            >
                              <Text style={styles.coupleButtonText}>
                                💍 Escalar cônjuge
                                {assignment.member.spouse?.fullName
                                  ? `: ${assignment.member.spouse.fullName.split(' ')[0]}`
                                  : ''}
                              </Text>
                            </TouchableOpacity>
                          ) : null}

                          <TouchableOpacity
                            style={styles.smallSecondaryButton}
                            onPress={() => openReplacement(assignment)}
                            accessibilityRole="button"
                            accessibilityLabel={`Substituir ${assignment.member.fullName}`}
                          >
                            <Text style={styles.smallSecondaryButtonText}>Substituir</Text>
                          </TouchableOpacity>

                          <TouchableOpacity
                            style={styles.smallDangerButton}
                            onPress={() => handleRemove(assignment)}
                            disabled={actionAssignmentId === assignment.id}
                            accessibilityRole="button"
                            accessibilityLabel={`Remover ${assignment.member.fullName} da escala`}
                          >
                            <Text style={styles.smallDangerButtonText}>Remover</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    );
                  })
                )}
              </View>
            ))}
          </View>
        </View>
      </ScrollView>

      {/* Picker de candidatos: substituição OU preencher vaga */}
      <Sheet
        visible={isPickerVisible}
        onClose={closePicker}
        title={pickerMode === 'replace' ? 'Substituição rápida' : 'Escalar membro'}
      >
        <Text style={styles.sheetIntro}>
          {pickerMode === 'replace'
            ? `${selectedAssignment?.member.fullName} • ${selectedAssignment?.role}`
            : 'Escolha o membro para preencher a vaga'}
        </Text>

        {pickerMode === 'add' ? (
          <TextInput
            style={styles.roleInput}
            placeholder="Função para esta vaga (ex.: Leitor, Cantor)"
            placeholderTextColor={colors.placeholder}
            accessibilityLabel="Função para esta vaga"
            value={addRole}
            onChangeText={setAddRole}
            maxLength={60}
          />
        ) : null}

        {addedNote ? (
          <Notice tone="info" icon="check-circle" message={addedNote} style={styles.noticeSpacing} />
        ) : null}

        <TextInput
          style={styles.roleInput}
          placeholder="Buscar por nome"
          placeholderTextColor={colors.placeholder}
          accessibilityLabel="Buscar membro por nome"
          value={candidateSearch}
          onChangeText={setCandidateSearch}
          autoCorrect={false}
          returnKeyType="search"
        />

        <View style={styles.filterRow}>
          {(
            [
              { key: 'RECOMMENDED', label: 'Prontos' },
              { key: 'ATTENTION', label: 'Atenção' },
              { key: 'CONFLICT', label: 'Conflitos' },
              { key: 'all', label: 'Todos' },
            ] as { key: CandidateFilter; label: string }[]
          ).map((item) => (
            <Chip
              key={item.key}
              label={item.label}
              count={candidates ? levelCounts[item.key] : undefined}
              selected={candidateFilter === item.key}
              onPress={() => setCandidateFilter(item.key)}
            />
          ))}
        </View>

        {isCandidatesLoading ? (
          <View style={styles.centerState}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={styles.centerText}>Carregando candidatos...</Text>
          </View>
        ) : candidatesError ? (
          <ErrorState compact error={candidatesError} onRetry={() => void loadCandidates()} />
        ) : filteredCandidates.length === 0 ? (
          <View style={styles.centerState}>
            <Text style={styles.centerTitle}>Nenhum candidato disponível</Text>
            <Text style={styles.centerText}>
              {candidateSearch.trim()
                ? 'Ninguém com esse nome neste filtro. Tente "Todos" ou outro nome.'
                : 'Verifique o filtro ou cadastre disponibilidade dos membros.'}
            </Text>
          </View>
        ) : (
          <View style={styles.candidateList}>
            {filteredCandidates.map((candidate) => {
              const spouseCandidate = candidate.spouseId
                ? candidates?.members.find((m) => m.id === candidate.spouseId)
                : null;
              const pastoralScope =
                pickerMode === 'replace'
                  ? selectedAssignment?.communityPastoral?.id
                  : addPastoralId;
              const spouseSamePastoral =
                spouseCandidate && pastoralScope
                  ? spouseCandidate.pastorals.some(
                      (p) => p.communityPastoralId === pastoralScope,
                    )
                  : false;

              return (
                <View key={candidate.id} style={styles.candidateCard}>
                  <View style={styles.candidateHeader}>
                    <View style={styles.candidateHeaderText}>
                      <Text style={styles.candidateName}>
                        {candidate.fullName}
                        {spouseSamePastoral ? ' 💍' : ''}
                      </Text>
                      <Text style={styles.candidateMeta}>
                        Pontuação {candidate.recommendation.score} • {candidate.availability.summary[0]}
                      </Text>
                      {spouseSamePastoral && spouseCandidate ? (
                        <Text style={styles.candidateCouple}>
                          💍 Cônjuge: {spouseCandidate.fullName}
                        </Text>
                      ) : null}
                    </View>
                    <Text
                      style={[
                        styles.candidateBadge,
                        candidate.recommendation.level === 'RECOMMENDED'
                          ? { color: colors.success }
                          : candidate.recommendation.level === 'ATTENTION'
                            ? { color: colors.warning }
                            : { color: colors.error },
                      ]}
                    >
                      {candidate.recommendation.level === 'RECOMMENDED'
                        ? 'Pronto'
                        : candidate.recommendation.level === 'ATTENTION'
                          ? 'Atenção'
                          : 'Conflito'}
                    </Text>
                  </View>

                  <Text style={styles.candidateDetail}>
                    Próximas escalas: {candidate.load.upcoming30DaysCount} • Faltas recentes:{' '}
                    {candidate.history.noShowCount}
                  </Text>
                  <Text style={styles.candidateDetail}>
                    Confirmações: {candidate.history.respondedCount} • Presença:{' '}
                    {Math.round(candidate.history.attendanceRate)}%
                  </Text>
                  {candidate.recommendation.reasons[0] ? (
                    <Text style={styles.candidateReason}>{candidate.recommendation.reasons[0]}</Text>
                  ) : null}

                  <TouchableOpacity
                    style={styles.primaryButton}
                    disabled={pickingMemberId === candidate.id}
                    accessibilityRole="button"
                    accessibilityLabel={
                      pickerMode === 'replace'
                        ? `Substituir por ${candidate.fullName}`
                        : `Escalar ${candidate.fullName}`
                    }
                    accessibilityState={{ busy: pickingMemberId === candidate.id }}
                    onPress={() =>
                      pickerMode === 'replace'
                        ? handleReplace(candidate.id)
                        : handleAdd(candidate)
                    }
                  >
                    <Text style={styles.primaryButtonText}>
                      {pickingMemberId === candidate.id
                        ? 'Processando...'
                        : pickerMode === 'replace'
                          ? 'Substituir por este membro'
                          : 'Escalar este membro'}
                    </Text>
                  </TouchableOpacity>
                </View>
              );
            })}
          </View>
        )}
      </Sheet>

      {/* Preencher automático */}
      <Sheet
        visible={isRotationVisible}
        onClose={() => setIsRotationVisible(false)}
        title="Preencher automático"
        footer={
          <View style={styles.rotationActions}>
            <TouchableOpacity
              style={styles.smallSecondaryButton}
              disabled={isRotationLoading}
              onPress={() => runRotation(true)}
              accessibilityRole="button"
              accessibilityState={{ busy: isRotationLoading }}
            >
              <Text style={styles.smallSecondaryButtonText}>
                {isRotationLoading ? 'Gerando...' : 'Gerar prévia'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.primaryButton, styles.rotationPublish]}
              disabled={
                isRotationLoading ||
                !rotationPreview ||
                rotationPreview.preview.every((item) => item.suggestions.length === 0)
              }
              onPress={() => runRotation(false)}
              accessibilityRole="button"
              accessibilityState={{
                disabled:
                  isRotationLoading ||
                  !rotationPreview ||
                  rotationPreview.preview.every((item) => item.suggestions.length === 0),
              }}
            >
              <Text style={styles.primaryButtonText}>Publicar atribuições</Text>
            </TouchableOpacity>
          </View>
        }
      >
        <Text style={styles.sheetIntro}>
          Sugere membros para as vagas em aberto pelas regras do rodízio, sem alterar quem já está
          escalado.
        </Text>

        <Checkbox
          checked={rotationCouples}
          onChange={(checked) => {
            setRotationCouples(checked);
            setRotationPreview(null);
          }}
          label="Escalar casais juntos (nas pastorais com a regra ativa)"
        />

        {rotationPreview ? (
          rotationPreview.preview.map((item) => (
            <View key={item.scheduleId} style={styles.rotationCard}>
              {item.suggestions.length > 0 ? (
                item.suggestions.map((suggestion, index) => {
                  const coupleTogether = suggestion.spouseId
                    ? item.suggestions.some((s2) => s2.memberId === suggestion.spouseId)
                    : false;
                  return (
                    <Text key={index} style={styles.rotationSuggestion}>
                      • {suggestion.memberName} — {suggestion.role}
                      {coupleTogether ? ' 💍' : ''}
                    </Text>
                  );
                })
              ) : item.allFilled ? (
                <Text style={[styles.rotationNote, { color: colors.success }]}>
                  ✓ Todas as vagas desta escala já estão preenchidas.
                </Text>
              ) : item.noPastorals ? (
                <Text style={styles.rotationNote}>⚠️ Sem pastorais vinculadas a esta escala.</Text>
              ) : item.noSlots ? (
                <Text style={styles.rotationNote}>
                  ⚠️ As pastorais estão com 0 vagas — ajuste em “✏️ Vagas”.
                </Text>
              ) : (
                <Text style={styles.rotationNote}>Sem candidatos elegíveis para as vagas.</Text>
              )}

              {(item.coupleWarnings?.length ?? 0) > 0
                ? item.coupleWarnings!.map((warning, index) => (
                    <Text key={`w-${index}`} style={styles.rotationWarning}>
                      💍 {warning}
                    </Text>
                  ))
                : null}
              {(item.groupWarnings?.length ?? 0) > 0
                ? item.groupWarnings!.map((warning, index) => (
                    <Text key={`gw-${index}`} style={styles.rotationWarning}>
                      🎵 {warning}
                    </Text>
                  ))
                : null}
              {item.gaps.length > 0 ? (
                <Text style={styles.rotationWarning}>
                  ⚠️ Vagas sem candidato:{' '}
                  {item.gaps.map((gap) => `${gap.role} (${gap.missing})`).join(', ')}
                </Text>
              ) : null}
            </View>
          ))
        ) : (
          <Text style={styles.rotationNote}>
            Gere a prévia para revisar as sugestões antes de publicar.
          </Text>
        )}
      </Sheet>

      {/* Vagas por pastoral */}
      <Sheet
        visible={isSlotsVisible}
        onClose={() => setIsSlotsVisible(false)}
        title="Vagas por pastoral"
        footer={
          <Button
            label="Salvar vagas"
            busyLabel="Salvando…"
            loading={isSavingSlots}
            disabled={slotsDraft.length === 0}
            onPress={handleSaveSlots}
          />
        }
      >
        <Text style={styles.sheetIntro}>
          Valem só para esta escala. O rodízio usa esses números para sugerir membros.
        </Text>

        {slotsDraft.map((item, index) => (
          <View key={item.communityPastoralId} style={styles.slotRow}>
            <Text style={styles.slotName}>{item.name}</Text>
            <View style={styles.slotStepper}>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Diminuir vagas de ${item.name}`}
                style={styles.slotStepButton}
                onPress={() =>
                  setSlotsDraft((prev) =>
                    prev.map((entry, entryIndex) =>
                      entryIndex === index
                        ? { ...entry, requiredPeople: Math.max(0, entry.requiredPeople - 1) }
                        : entry,
                    ),
                  )
                }
              >
                <Text style={styles.slotStepButtonText}>−</Text>
              </TouchableOpacity>
              <Text style={styles.slotValue}>{item.requiredPeople}</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Aumentar vagas de ${item.name}`}
                style={styles.slotStepButton}
                onPress={() =>
                  setSlotsDraft((prev) =>
                    prev.map((entry, entryIndex) =>
                      entryIndex === index
                        ? { ...entry, requiredPeople: entry.requiredPeople + 1 }
                        : entry,
                    ),
                  )
                }
              >
                <Text style={styles.slotStepButtonText}>+</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))}
      </Sheet>

      <Sheet
        visible={isNotifyModalVisible}
        onClose={() => setIsNotifyModalVisible(false)}
        title="Avisar equipe"
        dismissable={!isSendingNotify}
        footer={
          <Button
            label="Enviar aviso"
            busyLabel="Enviando…"
            loading={isSendingNotify}
            onPress={handleSendNotifyTeam}
          />
        }
      >
        <Text style={styles.sheetIntro}>
          Envia uma notificação para quem está escalado nesta escala (menos quem recusou).
        </Text>

        <TextInput
          style={styles.notifyInput}
          placeholder="Ex: Missa adiantada 15 minutos hoje"
          placeholderTextColor={colors.placeholder}
          accessibilityLabel="Mensagem do aviso para a equipe"
          multiline
          value={notifyMessage}
          onChangeText={setNotifyMessage}
          maxLength={500}
        />
      </Sheet>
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
    },
    header: {
      paddingHorizontal: 18,
      paddingTop: 18,
      gap: 4,
    },
    noticeSpacing: { marginBottom: 10 },
    title: {
      fontSize: 24,
      fontWeight: '700',
      color: colors.text,
    },
    subtitle: {
      fontSize: 16,
      color: colors.primary,
      fontWeight: '600',
    },
    meta: {
      fontSize: 13,
      color: colors.textSecondary,
    },
    statusLabel: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textSecondary,
      marginTop: 10,
    },
    statusRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      marginTop: 6,
    },
    headerActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      marginTop: 10,
    },
    autoFillButton: {
      backgroundColor: colors.primary,
      borderRadius: 10,
      paddingHorizontal: 14,
      paddingVertical: 8,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
    },
    autoFillButtonText: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.onPrimary,
    },
    notifyTeamButton: {
      backgroundColor: `${colors.primary}18`,
      borderWidth: 1,
      borderColor: colors.primary,
      borderRadius: 10,
      paddingHorizontal: 14,
      paddingVertical: 8,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
    },
    notifyTeamButtonText: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.primary,
    },
    kpiRow: {
      flexDirection: 'row',
      gap: 8,
      marginTop: 12,
    },
    kpiItem: {
      flex: 1,
      alignItems: 'center',
      backgroundColor: colors.card,
      borderRadius: 12,
      paddingVertical: 10,
      borderWidth: 1,
      borderColor: colors.border,
    },
    kpiValue: { fontSize: 17, fontWeight: '700', color: colors.text },
    kpiLabel: {
      fontSize: 10,
      color: colors.textSecondary,
      marginTop: 2,
      textTransform: 'uppercase',
    },
    notifyInput: {
      minHeight: 90,
      maxHeight: 160,
      borderWidth: 1,
      borderColor: colors.inputBorder,
      borderRadius: 12,
      padding: 12,
      fontSize: 14,
      color: colors.text,
      textAlignVertical: 'top',
      marginBottom: 14,
    },
    roleInput: {
      borderWidth: 1,
      borderColor: colors.inputBorder,
      borderRadius: 12,
      padding: 12,
      fontSize: 14,
      color: colors.text,
      marginBottom: 12,
      backgroundColor: colors.background,
    },
    section: {
      paddingHorizontal: 18,
      marginTop: 18,
    },
    sectionTitle: {
      fontSize: 13,
      color: colors.textSecondary,
      textTransform: 'uppercase',
      fontWeight: '700',
      marginBottom: 10,
    },
    summaryGrid: {
      gap: 10,
    },
    summaryCard: {
      backgroundColor: colors.card,
      borderRadius: 16,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
    },
    summaryCardOpen: {
      borderColor: colors.warning,
      borderLeftWidth: 4,
    },
    summaryTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: colors.text,
    },
    summarySubtitle: {
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 2,
    },
    summaryValue: {
      marginTop: 12,
      fontSize: 26,
      fontWeight: '700',
      color: colors.primary,
    },
    summaryComplete: {
      marginTop: 6,
      fontSize: 13,
      fontWeight: '700',
      color: colors.success,
    },
    openSlotButton: {
      marginTop: 10,
      alignSelf: 'flex-start',
      backgroundColor: `${colors.warning}22`,
      borderWidth: 1,
      borderColor: colors.warning,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 8,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
    },
    openSlotButtonText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.warning,
    },
    list: {
      gap: 12,
      paddingBottom: 24,
    },
    groupCard: {
      backgroundColor: colors.card,
      borderRadius: 18,
      padding: 14,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 12,
    },
    groupHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: 10,
    },
    groupHeaderText: {
      flex: 1,
    },
    groupTitle: {
      fontSize: 17,
      fontWeight: '700',
      color: colors.text,
    },
    groupSubtitle: {
      fontSize: 13,
      color: colors.textSecondary,
      marginTop: 2,
    },
    addMemberButton: {
      backgroundColor: `${colors.primary}18`,
      borderWidth: 1,
      borderColor: colors.primary,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 8,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
    },
    addMemberButtonText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.primary,
    },
    assignmentCard: {
      backgroundColor: colors.background,
      borderRadius: 14,
      padding: 12,
      gap: 10,
    },
    assignmentHeader: {
      gap: 6,
    },
    assignmentText: {
      gap: 2,
    },
    assignmentName: {
      fontSize: 15,
      fontWeight: '700',
      color: colors.text,
    },
    assignmentRole: {
      fontSize: 13,
      color: colors.textSecondary,
    },
    whatsappTouch: {
      alignSelf: 'flex-start',
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
    },
    whatsappLink: {
      fontSize: 13,
      color: colors.primary,
      fontWeight: '600',
      marginTop: 2,
    },
    assignmentStatus: {
      fontSize: 12,
      fontWeight: '700',
      textTransform: 'uppercase',
    },
    swapNote: {
      backgroundColor: `${colors.swap}1F`,
      borderWidth: 1,
      borderColor: colors.swap,
      borderRadius: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    swapNoteText: {
      fontSize: 12,
      color: colors.swap,
      fontWeight: '600',
      lineHeight: 17,
    },
    assignmentActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    smallPrimaryButton: {
      backgroundColor: colors.primary,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 10,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
    },
    smallPrimaryButtonText: {
      color: colors.onPrimary,
      fontSize: 12,
      fontWeight: '700',
    },
    smallSecondaryButton: {
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.inputBorder,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 10,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
    },
    smallSecondaryButtonText: {
      color: colors.text,
      fontSize: 12,
      fontWeight: '700',
    },
    smallDangerButton: {
      backgroundColor: `${colors.error}15`,
      borderWidth: 1,
      borderColor: colors.error,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 10,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
    },
    smallDangerButtonText: {
      color: colors.error,
      fontSize: 12,
      fontWeight: '700',
    },
    // Casal: cor do Matrimônio (sacramento) no tema, legível nos dois modos
    coupleButton: {
      backgroundColor: `${colors.eventTypes.SACRAMENT}1F`,
      borderWidth: 1,
      borderColor: colors.eventTypes.SACRAMENT,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 10,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
    },
    coupleButtonText: {
      color: colors.eventTypes.SACRAMENT,
      fontSize: 12,
      fontWeight: '700',
    },
    emptyInline: {
      fontSize: 13,
      color: colors.textSecondary,
    },
    sheetIntro: {
      fontSize: 13,
      color: colors.textSecondary,
      lineHeight: 19,
      marginBottom: 12,
    },
    filterRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      marginBottom: 12,
    },
    candidateList: {
      gap: 12,
      paddingBottom: 16,
    },
    candidateCard: {
      backgroundColor: colors.background,
      borderRadius: 16,
      padding: 14,
      gap: 8,
    },
    candidateHeader: {
      gap: 4,
    },
    candidateHeaderText: {
      gap: 2,
    },
    candidateName: {
      fontSize: 15,
      fontWeight: '700',
      color: colors.text,
    },
    candidateMeta: {
      fontSize: 12,
      color: colors.textSecondary,
      lineHeight: 18,
    },
    candidateCouple: {
      fontSize: 12,
      color: colors.eventTypes.SACRAMENT,
      fontWeight: '700',
    },
    candidateBadge: {
      fontSize: 12,
      fontWeight: '700',
      textTransform: 'uppercase',
    },
    candidateDetail: {
      fontSize: 12,
      color: colors.textSecondary,
    },
    candidateReason: {
      fontSize: 12,
      color: colors.text,
      fontWeight: '600',
    },
    primaryButton: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 12,
      minHeight: MIN_TOUCH,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 4,
    },
    primaryButtonText: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.onPrimary,
    },
    rotationCard: {
      backgroundColor: colors.background,
      borderRadius: 14,
      padding: 12,
      gap: 6,
      marginBottom: 10,
    },
    rotationSuggestion: {
      fontSize: 14,
      color: colors.text,
    },
    rotationNote: {
      fontSize: 13,
      color: colors.textSecondary,
      lineHeight: 19,
    },
    rotationWarning: {
      fontSize: 12.5,
      color: colors.warning,
      fontWeight: '600',
      lineHeight: 18,
    },
    rotationActions: {
      flexDirection: 'row',
      gap: 10,
      marginTop: 12,
      alignItems: 'center',
    },
    rotationPublish: {
      flex: 1,
      marginTop: 0,
    },
    slotRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    slotName: {
      flex: 1,
      fontSize: 15,
      fontWeight: '600',
      color: colors.text,
    },
    slotStepper: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    slotStepButton: {
      width: MIN_TOUCH,
      height: MIN_TOUCH,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
      alignItems: 'center',
      justifyContent: 'center',
    },
    slotStepButtonText: {
      fontSize: 18,
      fontWeight: '700',
      color: colors.text,
    },
    slotValue: {
      minWidth: 28,
      textAlign: 'center',
      fontSize: 16,
      fontWeight: '700',
      color: colors.text,
    },
    centerState: {
      padding: 24,
      alignItems: 'center',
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
  });
