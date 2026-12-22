import { format } from 'date-fns';
import api, { USE_MOCK, getErrorMessage } from '../config/api';

/** Conflito global de escala (409 GLOBAL_CONFLICT): erro enriquecido para a UI
 *  oferecer "escalar mesmo assim" (retry com overrideConflict). */
export interface GlobalConflictInfo {
  memberName: string;
  scheduleTitle: string;
  communityName?: string | null;
  type: 'OVERLAP' | 'SAME_DAY';
}

const toGlobalConflictError = (
  error: any,
): (Error & { isGlobalConflict: true; conflicts: GlobalConflictInfo[] }) | null => {
  const data = error?.response?.data;
  if (error?.response?.status === 409 && data?.code === 'GLOBAL_CONFLICT') {
    const err: any = new Error(data.message || 'Já escalado em outra escala no mesmo dia/horário.');
    err.isGlobalConflict = true;
    err.conflicts = data.conflicts ?? [];
    return err;
  }
  return null;
};

export type CoordinatorAssignmentStatus = 'PENDING' | 'CONFIRMED' | 'DECLINED';
export type CandidateRecommendationLevel = 'RECOMMENDED' | 'ATTENTION' | 'CONFLICT';
export type CandidateAvailabilityStatus = 'NOT_CONFIGURED' | 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE';

export interface CoordinatorOverviewParams {
  from?: string;
  to?: string;
}

export interface CoordinatorAssignmentSummary {
  id: string;
  memberId: string;
  memberName: string;
  role: string;
  status: CoordinatorAssignmentStatus;
  checkedIn: boolean;
  checkedInAt?: string;
  /** Pedido de troca em aberto (alerta ao coordenador) */
  hasPendingSwap?: boolean;
  /** Mensagem do pedido de troca mais recente */
  pendingSwapMessage?: string | null;
  /** Cônjuge (para destacar casais escalados juntos) */
  spouseId?: string | null;
}

export interface CoordinatorScheduleSummary {
  scheduleId: string;
  title: string;
  date: string;
  /** HH:MM da escala sem evento (agenda fixa/avulsa) */
  startTime?: string | null;
  /** Sem evento: `date` é só o dia (a API antiga não manda) */
  isStandalone?: boolean | null;
  /** Situação da escala (a API antiga não manda) */
  status?: ScheduleStatus | null;
  event: {
    id: string;
    title: string;
    type: string;
    location?: string;
    community?: {
      id: string;
      name: string;
      parish?: {
        id: string;
        name: string;
      };
    };
  };
  counts: {
    total: number;
    pending: number;
    confirmed: number;
    declined: number;
    checkedIn: number;
    /** Atribuições com pedido de troca em aberto */
    swapsPending?: number;
  };
  attendanceRate: number;
  assignments: CoordinatorAssignmentSummary[];
}

export interface CoordinatorSchedulePastoral {
  communityPastoralId: string;
  requiredPeople: number;
  role?: string;
  isLeader: boolean;
  communityPastoral: {
    id: string;
    /** Regra da pastoral: casais servem juntos */
    scheduleCouplesTogether?: boolean;
    globalPastoral?: {
      id: string;
      name: string;
    };
  };
}

export interface CoordinatorScheduleAssignment {
  id: string;
  role: string;
  status: CoordinatorAssignmentStatus;
  checkedIn: boolean;
  checkedInAt?: string;
  communityPastoral?: {
    id: string;
    globalPastoral?: {
      id: string;
      name: string;
    };
  };
  member: {
    id: string;
    fullName: string;
    email?: string;
    phone?: string;
    photoUrl?: string;
    spouseId?: string | null;
    spouse?: { id: string; fullName: string } | null;
  };
  /** Pedidos de troca em aberto */
  swapRequests?: Array<{ id: string; message?: string | null; createdAt?: string }>;
  /** O cônjuge participa da mesma pastoral desta atribuição */
  spouseInSamePastoral?: boolean;
  /** Grupo escalado como unidade (pastorais por grupos) */
  pastoralGroup?: { id: string; name: string } | null;
}

export interface CoordinatorScheduleDetail {
  id: string;
  title: string;
  description?: string;
  date: string;
  /** HH:MM da escala sem evento (agenda fixa/avulsa) */
  startTime?: string | null;
  /** Sem evento: `date` é só o dia */
  isStandalone?: boolean | null;
  status: 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED';
  event: {
    id: string;
    title: string;
    type: string;
    location?: string;
    /** Comunidade do evento ou, sem evento, da própria escala */
    community?: { id: string; name: string } | null;
    eventPastorals: CoordinatorSchedulePastoral[];
  };
  /** Pastorais da PRÓPRIA escala (fonte das vagas e da regra de casais) */
  pastorals?: CoordinatorSchedulePastoral[];
  assignments: CoordinatorScheduleAssignment[];
}

export interface CandidatePastoralMembership {
  id: string;
  communityPastoralId: string;
  name: string;
  role: string;
  eventRole?: string;
  isLeader?: boolean;
}

export interface CandidateConflictItem {
  assignmentId: string;
  scheduleId: string;
  title: string;
  role: string;
  date: string;
  location?: string | null;
  community?: string | null;
  status: CoordinatorAssignmentStatus;
  checkedIn: boolean;
}

export interface CandidateHistoryItem {
  assignmentId: string;
  scheduleId: string;
  title: string;
  role: string;
  date: string;
  location?: string | null;
  outcome: 'CHECKED_IN' | 'DECLINED' | 'NO_SHOW';
  status: CoordinatorAssignmentStatus;
  checkedIn: boolean;
  checkedInAt?: string | null;
}

export interface ScheduleCandidateMember {
  id: string;
  fullName: string;
  email?: string;
  phone?: string;
  photoUrl?: string;
  spouseId?: string | null;
  spouse?: { id: string; fullName: string } | null;
  pastorals: CandidatePastoralMembership[];
  currentScheduleAssigned: boolean;
  conflicts: {
    sameDayAssignments: CandidateConflictItem[];
    overlappingAssignments: CandidateConflictItem[];
  };
  load: {
    upcoming30DaysCount: number;
    past30DaysCount: number;
    nextAssignments: CandidateConflictItem[];
  };
  history: {
    totalPastAssignments: number;
    actionableAssignments: number;
    respondedCount: number;
    checkedInCount: number;
    declinedCount: number;
    noShowCount: number;
    attendanceRate: number;
    responseRate: number;
    recent: CandidateHistoryItem[];
  };
  availability: {
    status: CandidateAvailabilityStatus;
    summary: string[];
  };
  recommendation: {
    level: CandidateRecommendationLevel;
    score: number;
    reasons: string[];
  };
}

export interface ScheduleCandidatesResponse {
  scheduleId: string;
  title: string;
  date: string;
  event: {
    id: string;
    title: string;
    type: string;
    location?: string;
    community?: {
      id: string;
      name: string;
      parish?: {
        id: string;
        name: string;
      };
    };
  };
  pastorals: Array<{
    id: string;
    communityPastoralId: string;
    name: string;
    role?: string;
    isLeader?: boolean;
    requiredPeople: number;
    assignedCount: number;
    remainingPeople?: number | null;
    /** Regra da pastoral: casais servem juntos */
    scheduleCouplesTogether?: boolean;
  }>;
  hasPastorals: boolean;
  availabilityFeatureEnabled: boolean;
  members: ScheduleCandidateMember[];
}

const mapOverviewItem = (item: any): CoordinatorScheduleSummary => {
  const event = item.event || {};
  return {
    scheduleId: item.scheduleId,
    title: item.title,
    date: item.date,
    startTime: item.startTime ?? null,
    isStandalone: item.isStandalone ?? null,
    status: item.status ?? null,
    event: {
      id: event.id || '',
      title: event.title || item.title || '',
      type: event.type || 'OTHER',
      location: event.location,
      community: event.community,
    },
    counts: item.counts || {
      total: 0,
      pending: 0,
      confirmed: 0,
      declined: 0,
      checkedIn: 0,
      swapsPending: 0,
    },
    attendanceRate: item.attendanceRate || 0,
    assignments: (item.assignments || []).map((assignment: any) => ({
      id: assignment.id,
      memberId: assignment.memberId,
      memberName: assignment.memberName,
      role: assignment.role,
      status: assignment.status || 'PENDING',
      checkedIn: assignment.checkedIn || false,
      checkedInAt: assignment.checkedInAt,
      hasPendingSwap: assignment.hasPendingSwap || false,
      pendingSwapMessage: assignment.pendingSwapMessage ?? null,
      spouseId: assignment.spouseId ?? null,
    })),
  };
};

// Leituras (painel, detalhe, candidatos) relançam o erro ORIGINAL: a tela
// escolhe o texto pelo tipo de falha (sem internet × servidor), reconhece o 404
// ("Escala não encontrada") e o 403 do plano — e nunca mostra error.message.

export const getCoordinatorScheduleOverview = async (
  params: CoordinatorOverviewParams = {},
): Promise<CoordinatorScheduleSummary[]> => {
  if (USE_MOCK) {
    return [];
  }

  const response = await api.get('/schedules/coordinator-overview', { params });
  return (response.data || []).map(mapOverviewItem);
};

export const getCoordinatorScheduleDetail = async (
  scheduleId: string,
): Promise<CoordinatorScheduleDetail> => {
  if (USE_MOCK) {
    throw new Error('Detalhe da escala indisponível em modo mock');
  }

  const response = await api.get(`/schedules/${scheduleId}`);
  return response.data;
};

export const getScheduleCandidates = async (
  scheduleId: string,
): Promise<ScheduleCandidatesResponse> => {
  if (USE_MOCK) {
    return {
      scheduleId,
      title: 'Escala',
      date: new Date().toISOString(),
      event: {
        id: '',
        title: 'Evento',
        type: 'OTHER',
      },
      pastorals: [],
      hasPastorals: false,
      availabilityFeatureEnabled: true,
      members: [],
    };
  }

  const response = await api.get(`/schedules/${scheduleId}/candidates`);
  return response.data;
};

export const replaceCoordinatorAssignment = async (
  assignmentId: string,
  memberId: string,
  overrideConflict = false,
): Promise<any> => {
  if (USE_MOCK) {
    return;
  }

  try {
    const response = await api.patch(`/schedules/assignments/${assignmentId}/replace`, {
      memberId,
      ...(overrideConflict ? { overrideConflict: true } : {}),
    });
    return response.data;
  } catch (error) {
    const conflictError = toGlobalConflictError(error);
    if (conflictError) throw conflictError;
    throw new Error(getErrorMessage(error));
  }
};

/**
 * Coordenação confirma em nome do membro (ele não respondeu pelo app). O
 * check-in exige atribuição confirmada: "Marcar presença" chama esta e depois o check-in.
 */
export const confirmCoordinatorAssignment = async (assignmentId: string): Promise<void> => {
  if (USE_MOCK) {
    return;
  }

  try {
    await api.patch(`/schedules/assignments/${assignmentId}/confirm`);
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export const checkInCoordinatorAssignment = async (assignmentId: string): Promise<void> => {
  if (USE_MOCK) {
    return;
  }

  try {
    await api.patch(`/schedules/assignments/${assignmentId}/checkin`);
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export const undoCheckInCoordinatorAssignment = async (assignmentId: string): Promise<void> => {
  if (USE_MOCK) {
    return;
  }

  try {
    await api.patch(`/schedules/assignments/${assignmentId}/undo-checkin`);
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export interface NotifyTeamResult {
  notified: number;
}

export type ScheduleStatus = 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED';

/** Atualiza o status da escala (Aberta/Fechada/Concluída/Cancelada). */
export const updateScheduleStatus = async (
  scheduleId: string,
  status: ScheduleStatus,
): Promise<void> => {
  if (USE_MOCK) {
    return;
  }
  try {
    await api.patch(`/schedules/${scheduleId}/status`, { status });
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Remove um membro da escala. */
export const removeCoordinatorAssignment = async (assignmentId: string): Promise<void> => {
  if (USE_MOCK) {
    return;
  }
  try {
    await api.delete(`/schedules/assignments/${assignmentId}`);
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Escala um membro (preencher vaga). */
export const createScheduleAssignment = async (params: {
  scheduleId: string;
  memberId: string;
  role: string;
  communityPastoralId?: string;
  overrideConflict?: boolean;
}): Promise<void> => {
  if (USE_MOCK) {
    return;
  }
  try {
    await api.post('/schedules/assignments', {
      scheduleId: params.scheduleId,
      memberId: params.memberId,
      role: params.role,
      ...(params.communityPastoralId ? { communityPastoralId: params.communityPastoralId } : {}),
      ...(params.overrideConflict ? { overrideConflict: true } : {}),
    });
  } catch (error) {
    const conflictError = toGlobalConflictError(error);
    if (conflictError) throw conflictError;
    throw new Error(getErrorMessage(error));
  }
};

/** Ajusta as vagas (requiredPeople) das pastorais da escala. */
export const updateSchedulePastorals = async (
  scheduleId: string,
  pastoralSettings: Array<{ communityPastoralId: string; requiredPeople: number }>,
): Promise<void> => {
  if (USE_MOCK) {
    return;
  }
  try {
    await api.patch(`/schedules/${scheduleId}/pastorals`, { pastoralSettings });
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export interface RotationPreviewItem {
  scheduleId: string;
  title: string;
  date: string;
  suggestions: Array<{
    role: string;
    memberId: string;
    memberName: string;
    score: number;
    spouseId?: string | null;
    pastoralGroupId?: string | null;
  }>;
  gaps: Array<{ role: string; missing: number }>;
  pastorals?: Array<{ communityPastoralId: string; name: string; requiredPeople: number }>;
  noPastorals?: boolean;
  noSlots?: boolean;
  allFilled?: boolean;
  coupleWarnings?: string[];
  groupWarnings?: string[];
}

export interface RotationResponse {
  dryRun: boolean;
  created?: number;
  preview: RotationPreviewItem[];
}

/** Gera o rodízio (preencher automático) — prévia (dryRun) ou publicação. */
export const generateScheduleRotation = async (params: {
  scheduleIds: string[];
  dryRun: boolean;
  couplesTogether?: boolean;
}): Promise<RotationResponse> => {
  if (USE_MOCK) {
    return { dryRun: params.dryRun, preview: [] };
  }
  try {
    const response = await api.post('/schedules/generate', {
      scheduleIds: params.scheduleIds,
      dryRun: params.dryRun,
      couplesTogether: params.couplesTogether !== false,
    });
    return response.data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export const notifyScheduleTeam = async (
  scheduleId: string,
  message: string,
): Promise<NotifyTeamResult> => {
  if (USE_MOCK) {
    return { notified: 0 };
  }

  try {
    const response = await api.post(`/schedules/${scheduleId}/notify-team`, { message });
    return response.data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

// ===== Agenda fixa: pendencias (ocorrencias projetadas sem escala criada) =====

export interface FixedPendingItem {
  massScheduleId: string;
  title: string;
  type: string;
  notes?: string | null;
  /** YYYY-MM-DD (relogio de parede da comunidade) */
  date: string;
  /** HH:MM */
  time: string;
  community: { id: string; name: string } | null;
  pastorals: { id: string; name: string; requiredPeople?: number }[];
}

/**
 * Período 'yyyy-MM-dd' de hoje (dia LOCAL) até hoje + `days`. Com toISOString
 * o dia sai em UTC: das 21h às 23h59 de Brasília "hoje" já seria amanhã.
 */
const fixedPendingRange = (days: number) => ({
  from: format(new Date(), 'yyyy-MM-dd'),
  to: format(new Date(Date.now() + days * 24 * 60 * 60 * 1000), 'yyyy-MM-dd'),
});

/** Horarios fixos dos proximos `days` dias que ainda nao receberam escala. */
export async function getFixedSchedulePending(days = 30): Promise<FixedPendingItem[]> {
  if (USE_MOCK) return [];
  const { from, to } = fixedPendingRange(days);
  try {
    const { data } = await api.get('/mass-schedules/pending', { params: { from, to } });
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
}

/** Cria de uma vez as escalas de todas as pendencias do periodo. */
export async function generateAllFixedPending(
  days = 30,
  pastoralIds?: string[],
): Promise<{ created: number; failed: number }> {
  const { from, to } = fixedPendingRange(days);
  try {
    const { data } = await api.post('/mass-schedules/generate-pending', {
      from,
      to,
      pastoralIds: pastoralIds?.length ? pastoralIds : undefined,
    });
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
}

/** Cria a escala de uma data especifica do horario fixo (copia as pastorais vinculadas). */
export async function createScheduleFromFixed(
  massScheduleId: string,
  date: string,
): Promise<{ id: string }> {
  try {
    const { data } = await api.post(`/mass-schedules/${massScheduleId}/schedule`, { date });
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
}
