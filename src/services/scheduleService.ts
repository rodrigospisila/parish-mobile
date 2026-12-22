import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import api, { getErrorMessage } from '../config/api';

// ============================================
// DATA E HORA DA ESCALA
// ============================================

/** Campos de data de uma escala, como a API manda. */
export interface ScheduleWhenInput {
  date?: string | null;
  /** HH:MM da escala sem evento (agenda fixa ou avulsa) */
  startTime?: string | null;
  /** Sem evento: `date` é só o dia (meia-noite UTC). A API antiga não manda. */
  isStandalone?: boolean | null;
}

const HH_MM = /^(\d{1,2}):(\d{2})$/;

/**
 * Início da escala no relógio do aparelho. A escala da agenda fixa (e a
 * avulsa) grava `date` à meia-noite UTC e a hora em `startTime`: lida direto,
 * em Brasília vira a véspera às 21:00. Nesse caso o dia sai em UTC e a hora,
 * crua. Escala de evento (`isStandalone === false`) já traz o instante real.
 */
const resolveScheduleStart = (schedule: ScheduleWhenInput): { start: Date; hasTime: boolean } | null => {
  if (!schedule.date) return null;
  const instant = new Date(schedule.date);
  if (Number.isNaN(instant.getTime())) return null;
  const time = schedule.isStandalone === false ? null : HH_MM.exec(String(schedule.startTime ?? '').trim());
  const midnightUtc =
    instant.getUTCHours() === 0 && instant.getUTCMinutes() === 0 && instant.getUTCSeconds() === 0;
  if (!time && !(schedule.isStandalone === true && midnightUtc)) {
    return { start: instant, hasTime: true };
  }
  const start = new Date(
    instant.getUTCFullYear(),
    instant.getUTCMonth(),
    instant.getUTCDate(),
    time ? Number(time[1]) : 0,
    time ? Number(time[2]) : 0,
  );
  return { start, hasTime: !!time };
};

/** Início da escala como Date local (para ordenar e agrupar por dia). */
export const scheduleStartDate = (schedule: ScheduleWhenInput): Date | null =>
  resolveScheduleStart(schedule)?.start ?? null;

/** Dia da escala ('yyyy-MM-dd', dia local) — chave do calendário. */
export const scheduleDayKey = (schedule: ScheduleWhenInput): string => {
  const resolved = resolveScheduleStart(schedule);
  return resolved ? format(resolved.start, 'yyyy-MM-dd') : '';
};

/** Hora da escala ('HH:mm'); vazio quando a escala só tem o dia. */
export const scheduleTimeLabel = (schedule: ScheduleWhenInput): string => {
  const resolved = resolveScheduleStart(schedule);
  return resolved?.hasTime ? format(resolved.start, 'HH:mm') : '';
};

/** "dd/MM/yyyy às HH:mm" (ou só o dia, sem hora conhecida). */
export const scheduleWhenLabel = (schedule: ScheduleWhenInput, dayPattern = 'dd/MM/yyyy'): string => {
  const resolved = resolveScheduleStart(schedule);
  if (!resolved) return '';
  const day = format(resolved.start, dayPattern, { locale: ptBR });
  return resolved.hasTime ? `${day} às ${format(resolved.start, 'HH:mm')}` : day;
};

// ============================================
// TIPOS
// ============================================

export type AssignmentStatus = 'PENDING' | 'CONFIRMED' | 'DECLINED';

export interface ScheduleEvent {
  id: string;
  title: string;
  type: string;
  location?: string;
  community?: {
    id: string;
    name: string;
  };
}

export interface Schedule {
  id: string;
  title: string;
  description?: string;
  date: string;
  event: ScheduleEvent;
  status?: 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED';
}

export interface MyAssignment {
  id: string;
  role: string;
  status: AssignmentStatus;
  communityPastoralId?: string;
  checkedIn: boolean;
  checkedInAt?: string;
  schedule: Schedule;
}

export interface MyAssignmentsResponse {
  memberId?: string;
  memberName?: string;
  upcoming: MyAssignment[];
  past: MyAssignment[];
  message?: string;
}

// ============================================
// SERVIÇO
// ============================================

/**
 * Busca as escalas do usuário logado
 */
export const getMyAssignments = async (): Promise<MyAssignmentsResponse> => {
  try {
    const response = await api.get<MyAssignmentsResponse>('/schedules/my-assignments');
    return response.data;
  } catch (error) {
    console.error('Erro ao buscar minhas escalas:', error);
    throw new Error(getErrorMessage(error));
  }
};

/**
 * Confirma participação em uma escala
 */
export const confirmAssignment = async (assignmentId: string): Promise<MyAssignment> => {
  try {
    const response = await api.patch<MyAssignment>(`/schedules/assignments/${assignmentId}/confirm`);
    return response.data;
  } catch (error) {
    console.error('Erro ao confirmar escala:', error);
    throw new Error(getErrorMessage(error));
  }
};

/**
 * Recusa participação em uma escala
 */
export const declineAssignment = async (assignmentId: string): Promise<MyAssignment> => {
  try {
    const response = await api.patch<MyAssignment>(`/schedules/assignments/${assignmentId}/decline`);
    return response.data;
  } catch (error) {
    console.error('Erro ao recusar escala:', error);
    throw new Error(getErrorMessage(error));
  }
};

/**
 * Retorna a label do status
 */
export const getStatusLabel = (status: AssignmentStatus): string => {
  const labels: Record<AssignmentStatus, string> = {
    PENDING: 'Pendente',
    CONFIRMED: 'Confirmado',
    DECLINED: 'Recusado',
  };
  return labels[status] || status;
};

/**
 * Retorna a cor do status
 */
export const getStatusColor = (status: AssignmentStatus): string => {
  const colors: Record<AssignmentStatus, string> = {
    PENDING: '#FFA500', // Laranja
    CONFIRMED: '#28a745', // Verde
    DECLINED: '#dc3545', // Vermelho
  };
  return colors[status] || '#757575';
};

export default {
  getMyAssignments,
  confirmAssignment,
  declineAssignment,
  getStatusLabel,
  getStatusColor,
};
