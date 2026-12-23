import api, { USE_MOCK, getErrorMessage } from '../config/api';
import { EventType } from '../types';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { cachedFetch } from '../utils/offlineCache';
import { dropQueuedWrites, enqueueWrite, isNetworkError } from '../utils/offlineQueue';

/**
 * Resultado de uma escrita que pode ser enfileirada offline (roadmap 4.7):
 * 'ok' = enviada; 'queued' = sem rede, entrou na fila de sincronização.
 * Recusa do servidor lança Error com a mensagem dele em português (ex.:
 * "Escala não encontrada" quando a coordenação tirou a pessoa da escala).
 */
export type WriteOutcome = 'ok' | 'queued';

// ============================================
// INTERFACES
// ============================================

/**
 * Representa um membro de uma pastoral (do backend)
 */
export interface PastoralMember {
  id: string;
  memberId: string;
  communityPastoralId: string;
  pastoralGroupId?: string;
  role: string;
  joinedAt: string;
  isActive: boolean;
  member?: {
    id: string;
    fullName: string;
    email: string;
    phone?: string;
  };
}

/**
 * Representa um membro simplificado (para exibição)
 */
export interface Member {
  id: string;
  name: string;
  phone?: string;
  role?: string;
}

/**
 * Representa uma pastoral global (template)
 */
export interface GlobalPastoral {
  id: string;
  name: string;
  description?: string;
  isActive: boolean;
  createdAt: string;
}

/**
 * Representa uma pastoral da comunidade
 */
export interface CommunityPastoral {
  id: string;
  communityId: string;
  globalPastoralId: string;
  isActive: boolean;
  createdAt: string;
  globalPastoral?: GlobalPastoral;
  members?: PastoralMember[];
  groups?: PastoralGroup[];
  community?: {
    id: string;
    name: string;
  };
}

/**
 * Representa um grupo dentro de uma pastoral
 */
export interface PastoralGroup {
  id: string;
  name: string;
  description?: string;
  communityPastoralId: string;
  createdAt: string;
  members?: PastoralMember[];
}

/**
 * Interface simplificada de Pastoral para exibição no app
 */
export interface Pastoral {
  id: string;
  name: string;
  description?: string;
  communityId: string;
  coordinator?: Member;
  members: Member[];
  groups?: PastoralGroup[];
}

/**
 * Representa uma escala de serviço para um evento específico
 */
export interface ServiceRoster {
  id: string;
  eventId: string;
  pastoralId: string;
  pastoralName: string;
  responsibilities: string;
  membersOnDuty: Member[];
}

/**
 * Status de confirmação de presença na escala
 */
export type RosterConfirmationStatus = 'pending' | 'confirmed' | 'declined' | 'checked_in';

export interface CoordinatorAssignmentSummary {
  id: string;
  memberId: string;
  memberName: string;
  role: string;
  status: 'PENDING' | 'CONFIRMED' | 'DECLINED';
  checkedIn: boolean;
  checkedInAt?: string;
}

export interface CoordinatorScheduleSummary {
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
  counts: {
    total: number;
    pending: number;
    confirmed: number;
    declined: number;
    checkedIn: number;
  };
  attendanceRate: number;
  assignments: CoordinatorAssignmentSummary[];
}

export interface CoordinatorScheduleQueryParams {
  from?: string;
  to?: string;
}

/**
 * Interface para escala do usuário com informações do evento
 */
export interface UserRoster {
  id: string;
  scheduleId: string;
  eventId: string;
  eventTitle: string;
  eventDate: string;
  eventLocation: string;
  eventType: EventType;
  pastoralName: string;
  /** Comunidade real da escala (evento ou agenda fixa) */
  communityName?: string | null;
  parishName?: string | null;
  /** HH:MM da escala sem evento (agenda fixa) — hora exibida sem fuso */
  startTime?: string | null;
  /** Escala sem evento: `eventDate` é só o dia (a API antiga não manda) */
  isStandalone?: boolean | null;
  responsibilities: string;
  /** Nome do cônjuge escalado JUNTO nesta mesma escala (regra casais juntos) */
  coupleWith?: string | null;
  confirmationStatus: RosterConfirmationStatus;
  checkedIn?: boolean;
  confirmedAt?: string;
  /** Grupo escalado como unidade (pastorais por grupos) */
  pastoralGroupId?: string | null;
  pastoralGroupName?: string | null;
  /** O usuário é líder do grupo — pode responder pela equipe */
  isGroupLeader?: boolean;
  /** Situação da escala; CANCELLED não pede resposta (a API antiga não manda) */
  scheduleStatus?: 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED' | null;
  /** Pedido de troca PENDENTE desta atribuição (a API antiga não manda) */
  pendingSwapId?: string | null;
  /**
   * A API confere a vaga e avisa a coordenação quando quem recusou volta atrás.
   * A API antiga confirmava em silêncio, sem checar a vaga: lá o botão "Posso ir" não aparece.
   */
  canReconfirm?: boolean;
}

/** Próximas escalas + de onde vieram (cache offline depois de uma falha). */
export interface UpcomingRostersResult {
  rosters: UserRoster[];
  fromCache: boolean;
  /** Quando o dado do cache foi salvo (ms) */
  cachedAt?: number;
  /** Erro que levou ao cache (escolhe "Sem conexão" × "Não foi possível atualizar") */
  error?: unknown;
}

export interface ScheduleTeamMember {
  assignmentId: string;
  memberName: string;
  role: string;
  status: 'PENDING' | 'CONFIRMED' | 'DECLINED';
  checkedIn: boolean;
}

// ============================================
// DADOS MOCK
// ============================================

const mockMembers: Member[] = [
  { id: 'm1', name: 'Maria Silva', phone: '(11) 99999-1111', role: 'Coordenadora' },
  { id: 'm2', name: 'João Santos', phone: '(11) 99999-2222', role: 'Ministro' },
  { id: 'm3', name: 'Ana Oliveira', phone: '(11) 99999-3333', role: 'Voluntária' },
  { id: 'm4', name: 'Pedro Costa', phone: '(11) 99999-4444', role: 'Ministro' },
  { id: 'm5', name: 'Carla Souza', phone: '(11) 99999-5555', role: 'Voluntária' },
  { id: 'm6', name: 'Lucas Ferreira', phone: '(11) 99999-6666', role: 'Coordenador' },
  { id: 'm7', name: 'Juliana Lima', phone: '(11) 99999-7777', role: 'Voluntária' },
  { id: 'm8', name: 'Roberto Alves', phone: '(11) 99999-8888', role: 'Ministro' },
  { id: 'm9', name: 'Fernanda Rocha', phone: '(11) 99999-9999', role: 'Voluntária' },
  { id: 'm10', name: 'Marcos Pereira', phone: '(11) 99999-0000', role: 'Coordenador' },
];

const mockPastorals: Pastoral[] = [
  {
    id: 'p1',
    name: 'Pastoral da Liturgia',
    description: 'Responsável pela organização das celebrações litúrgicas',
    communityId: '1001',
    coordinator: mockMembers[0],
    members: [mockMembers[0], mockMembers[1], mockMembers[2], mockMembers[3]],
  },
  {
    id: 'p2',
    name: 'Pastoral do Canto',
    description: 'Animação musical das celebrações',
    communityId: '1001',
    coordinator: mockMembers[5],
    members: [mockMembers[5], mockMembers[6], mockMembers[7]],
  },
  {
    id: 'p3',
    name: 'Pastoral da Acolhida',
    description: 'Recepção e acolhimento dos fiéis',
    communityId: '1001',
    coordinator: mockMembers[9],
    members: [mockMembers[9], mockMembers[4], mockMembers[8]],
  },
  {
    id: 'p4',
    name: 'Ministros da Eucaristia',
    description: 'Distribuição da Sagrada Comunhão',
    communityId: '1001',
    coordinator: mockMembers[1],
    members: [mockMembers[1], mockMembers[3], mockMembers[7]],
  },
  {
    id: 'p5',
    name: 'Pastoral da Catequese',
    description: 'Formação catequética de crianças e adultos',
    communityId: '1001',
    coordinator: mockMembers[2],
    members: [mockMembers[2], mockMembers[4], mockMembers[6], mockMembers[8]],
  },
];

// Chave para armazenar confirmações no AsyncStorage
const ROSTER_CONFIRMATIONS_KEY = '@parish:roster_confirmations';

// ============================================
// FUNÇÕES AUXILIARES
// ============================================

/**
 * Converte um PastoralMember para Member simplificado
 */
const isCoordinatorRole = (role: string | undefined): boolean =>
  role === 'COORDINATOR' || role === 'Coordenador';

const convertToMember = (pm: PastoralMember): Member => ({
  id: pm.id,
  name: pm.member?.fullName || 'Sem nome',
  phone: pm.member?.phone,
  role: isCoordinatorRole(pm.role) ? 'Coordenador(a)' : (pm.role || 'Membro'),
});

/**
 * Converte uma CommunityPastoral para Pastoral simplificada
 */
const convertToPastoral = (cp: CommunityPastoral): Pastoral => {
  const members = cp.members?.map(convertToMember) || [];
  const coordinator = members.find(m => m.role === 'Coordenador(a)');
  
  return {
    id: cp.id,
    name: cp.globalPastoral?.name || 'Pastoral',
    description: cp.globalPastoral?.description,
    communityId: cp.communityId,
    coordinator,
    members,
    groups: cp.groups,
  };
};

// ============================================
// FUNÇÕES DE CONFIRMAÇÃO (LOCAL)
// ============================================

/**
 * Carrega as confirmações salvas do AsyncStorage
 */
const loadConfirmations = async (): Promise<Record<string, { status: RosterConfirmationStatus; confirmedAt?: string }>> => {
  try {
    const data = await AsyncStorage.getItem(ROSTER_CONFIRMATIONS_KEY);
    return data ? JSON.parse(data) : {};
  } catch (error) {
    console.error('Erro ao carregar confirmações:', error);
    return {};
  }
};

/**
 * Salva as confirmações no AsyncStorage
 */
const saveConfirmations = async (
  confirmations: Record<string, { status: RosterConfirmationStatus; confirmedAt?: string }>
): Promise<void> => {
  try {
    await AsyncStorage.setItem(ROSTER_CONFIRMATIONS_KEY, JSON.stringify(confirmations));
  } catch (error) {
    console.error('Erro ao salvar confirmações:', error);
  }
};

/**
 * Texto do item da fila offline: leva o título do evento para o aviso de
 * resposta recusada depois (ex.: Confirmar presença em "Missa 18:00").
 */
const queuedDescription = (action: string, eventTitle?: string): string =>
  eventTitle ? `${action} em "${eventTitle}"` : `${action} na escala`;

/**
 * Confirma presença em uma escala. `startsAt` (ms) = início da escala: a
 * resposta feita sem internet não é mais enviada depois dele.
 */
export const confirmRosterPresence = async (
  rosterId: string,
  eventTitle?: string,
  startsAt?: number,
): Promise<WriteOutcome> => {
  try {
    if (!USE_MOCK) {
      // API real - confirmar participação na escala
      await api.patch(`/schedules/assignments/${rosterId}/confirm`);
      // Resposta antiga da fila (sem internet) não pode sobrescrever esta
      await dropQueuedWrites(`/schedules/assignments/${rosterId}/`);
      return 'ok';
    }

    const confirmations = await loadConfirmations();
    confirmations[rosterId] = {
      status: 'confirmed',
      confirmedAt: new Date().toISOString(),
    };
    await saveConfirmations(confirmations);
    return 'ok';
  } catch (error) {
    // Sem rede: enfileira para sincronizar quando a conexão voltar (4.7)
    if (!USE_MOCK && isNetworkError(error)) {
      await enqueueWrite({
        method: 'patch',
        path: `/schedules/assignments/${rosterId}/confirm`,
        description: queuedDescription('Confirmar presença', eventTitle),
        label: eventTitle,
        expiresAt: startsAt,
      });
      return 'queued';
    }
    throw new Error(getErrorMessage(error));
  }
};
export const declineRosterPresence = async (
  rosterId: string,
  reason?: string,
  declineCouple = false,
  eventTitle?: string,
  startsAt?: number,
): Promise<WriteOutcome> => {
  const payload = reason || declineCouple ? { ...(reason ? { reason } : {}), ...(declineCouple ? { declineCouple: true } : {}) } : undefined;
  try {
    if (!USE_MOCK) {
      // API real - recusar participação na escala (com justificativa opcional, 4.6)
      await api.patch(`/schedules/assignments/${rosterId}/decline`, payload);
      await dropQueuedWrites(`/schedules/assignments/${rosterId}/`);
      return 'ok';
    }

    const confirmations = await loadConfirmations();
    confirmations[rosterId] = {
      status: 'declined',
      confirmedAt: new Date().toISOString(),
    };
    await saveConfirmations(confirmations);
    return 'ok';
  } catch (error) {
    // Sem rede: enfileira para sincronizar quando a conexão voltar (4.7)
    if (!USE_MOCK && isNetworkError(error)) {
      await enqueueWrite({
        method: 'patch',
        path: `/schedules/assignments/${rosterId}/decline`,
        body: payload,
        description: queuedDescription('Recusar presença', eventTitle),
        label: eventTitle,
        expiresAt: startsAt,
      });
      return 'queued';
    }
    throw new Error(getErrorMessage(error));
  }
};
/**
 * Líder do grupo responde (confirma/recusa) a escala em nome de TODA a equipe.
 * Lança Error com a mensagem do servidor em português (ex.: prazo encerrado).
 */
export const respondGroupPresence = async (
  scheduleId: string,
  pastoralGroupId: string,
  action: 'confirm' | 'decline',
  reason?: string,
): Promise<void> => {
  try {
    await api.patch('/schedules/assignments/group/respond', {
      scheduleId,
      pastoralGroupId,
      action,
      ...(reason ? { reason } : {}),
    });
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/**
 * Membros escalados numa escala. Falha é relançada: a tela distingue "ninguém
 * escalado" de "não carregou".
 */
export const getScheduleTeam = async (scheduleId: string): Promise<ScheduleTeamMember[]> => {
  const response = await api.get(`/schedules/assignments/all?scheduleId=${scheduleId}`);
  return (response.data || []).map((a: any) => ({
    assignmentId: a.id,
    memberName: a.member?.fullName || 'Membro',
    role: a.role || 'Participação',
    status: a.status as 'PENDING' | 'CONFIRMED' | 'DECLINED',
    checkedIn: !!a.checkedIn,
  }));
};

/**
 * Reseta o status de confirmação de uma escala
 */
export const resetRosterConfirmation = async (rosterId: string): Promise<boolean> => {
  try {
    const confirmations = await loadConfirmations();
    delete confirmations[rosterId];
    await saveConfirmations(confirmations);
    return true;
  } catch (error) {
    console.error('Erro ao resetar confirmação:', error);
    return false;
  }
};

// ============================================
// FUNÇÕES DE PASTORAIS GLOBAIS
// ============================================

/**
 * Busca todas as pastorais globais (templates)
 */
export const getGlobalPastorals = async (): Promise<GlobalPastoral[]> => {
  if (USE_MOCK) {
    return new Promise((resolve) => {
      setTimeout(() => {
        resolve([
          { id: 'gp1', name: 'Pastoral da Liturgia', description: 'Organização das celebrações litúrgicas', isActive: true, createdAt: new Date().toISOString() },
          { id: 'gp2', name: 'Pastoral do Canto', description: 'Animação musical das celebrações', isActive: true, createdAt: new Date().toISOString() },
          { id: 'gp3', name: 'Pastoral da Acolhida', description: 'Recepção e acolhimento dos fiéis', isActive: true, createdAt: new Date().toISOString() },
          { id: 'gp4', name: 'Ministros da Eucaristia', description: 'Distribuição da Sagrada Comunhão', isActive: true, createdAt: new Date().toISOString() },
          { id: 'gp5', name: 'Pastoral da Catequese', description: 'Formação catequética', isActive: true, createdAt: new Date().toISOString() },
        ]);
      }, 200);
    });
  }

  const response = await api.get('/pastorals/global');
  return response.data;
};

// ============================================
// FUNÇÕES DE PASTORAIS DA COMUNIDADE
// ============================================

/**
 * Busca todas as pastorais de uma comunidade. Falha é relançada (inclusive o
 * 403 do plano, que a tela trata com trackPlan): "nenhuma pastoral" só quando
 * a lista veio vazia de verdade.
 */
export const getPastorals = async (communityId: string): Promise<Pastoral[]> => {
  if (USE_MOCK) {
    return new Promise((resolve) => {
      setTimeout(() => {
        const pastorals = mockPastorals.map((p) => ({ ...p, communityId }));
        resolve(pastorals);
      }, 200);
    });
  }

  const response = await api.get('/pastorals/community', {
    params: { communityId },
  });

  const communityPastorals: CommunityPastoral[] = response.data;
  return communityPastorals.map(convertToPastoral);
};

/**
 * Busca uma pastoral específica pelo ID
 */
export const getPastoralById = async (pastoralId: string): Promise<Pastoral | null> => {
  if (USE_MOCK) {
    return new Promise((resolve) => {
      setTimeout(() => {
        const pastoral = mockPastorals.find((p) => p.id === pastoralId);
        resolve(pastoral || null);
      }, 100);
    });
  }

  try {
    const response = await api.get(`/pastorals/community/${pastoralId}`);
    return convertToPastoral(response.data);
  } catch (error) {
    console.error('Erro ao buscar pastoral:', error);
    return null;
  }
};

// ============================================
// FUNÇÕES DE MEMBROS
// ============================================

/**
 * Busca os membros de uma pastoral
 */
export const getPastoralMembers = async (pastoralId: string): Promise<Member[]> => {
  if (USE_MOCK) {
    return new Promise((resolve) => {
      setTimeout(() => {
        const pastoral = mockPastorals.find((p) => p.id === pastoralId);
        resolve(pastoral?.members || []);
      }, 100);
    });
  }

  try {
    const response = await api.get('/pastorals/members', {
      params: { communityPastoralId: pastoralId },
    });
    
    const members: PastoralMember[] = response.data;
    return members.map(convertToMember);
  } catch (error) {
    console.error('Erro ao buscar membros:', error);
    return [];
  }
};

// ============================================
// FUNÇÕES DE GRUPOS
// ============================================

/**
 * Busca os grupos de uma pastoral
 */
export const getPastoralGroups = async (communityPastoralId: string): Promise<PastoralGroup[]> => {
  if (USE_MOCK) {
    return new Promise((resolve) => {
      setTimeout(() => {
        resolve([]);
      }, 100);
    });
  }

  try {
    const response = await api.get('/pastorals/groups', {
      params: { communityPastoralId },
    });
    return response.data;
  } catch (error) {
    console.error('Erro ao buscar grupos:', error);
    return [];
  }
};

// ============================================
// FUNÇÕES DE ESCALAS DE SERVIÇO
// ============================================

/**
 * Busca as escalas de serviço para um evento específico
 */
export const getServiceRostersByEventId = async (eventId: string): Promise<ServiceRoster[]> => {
  if (USE_MOCK) {
    return new Promise((resolve) => {
      setTimeout(() => {
        const mockRosters: ServiceRoster[] = [];

        if (eventId === '1') {
          mockRosters.push(
            {
              id: 'sr1',
              eventId: '1',
              pastoralId: 'p1',
              pastoralName: 'Pastoral da Liturgia',
              responsibilities: '1ª Leitura, 2ª Leitura, Salmo',
              membersOnDuty: [mockMembers[1], mockMembers[2]],
            },
            {
              id: 'sr2',
              eventId: '1',
              pastoralId: 'p2',
              pastoralName: 'Pastoral do Canto',
              responsibilities: 'Animação musical',
              membersOnDuty: [mockMembers[5], mockMembers[6]],
            },
            {
              id: 'sr3',
              eventId: '1',
              pastoralId: 'p3',
              pastoralName: 'Pastoral da Acolhida',
              responsibilities: 'Recepção e entrega de folhetos',
              membersOnDuty: [mockMembers[9], mockMembers[4]],
            },
            {
              id: 'sr4',
              eventId: '1',
              pastoralId: 'p4',
              pastoralName: 'Ministros da Eucaristia',
              responsibilities: 'Distribuição da Comunhão',
              membersOnDuty: [mockMembers[1], mockMembers[3]],
            }
          );
        }

        if (eventId === '2') {
          mockRosters.push({
            id: 'sr5',
            eventId: '2',
            pastoralId: 'p1',
            pastoralName: 'Pastoral da Liturgia',
            responsibilities: 'Organização da pauta',
            membersOnDuty: [mockMembers[0]],
          });
        }

        if (eventId === '3') {
          mockRosters.push({
            id: 'sr6',
            eventId: '3',
            pastoralId: 'p5',
            pastoralName: 'Pastoral da Catequese',
            responsibilities: 'Encontro semanal - Tema: Batismo',
            membersOnDuty: [mockMembers[2], mockMembers[4], mockMembers[6]],
          });
        }

        resolve(mockRosters);
      }, 200);
    });
  }

  // API real - escalas vêm junto com o evento
  // Por enquanto retorna vazio, pois o backend retorna as escalas no próprio evento
  return [];
};

// ============================================
// FUNÇÕES DE ESCALAS DO USUÁRIO
// ============================================

/**
 * Busca as próximas escalas do usuário logado. Sem rede, devolve o último dado
 * salvo com `fromCache` (a tela avisa que é de antes); sem cache, relança o
 * erro (inclusive o 403 do plano) — a tela mostra o erro, nunca "não está escalado".
 */
export const getUserUpcomingRosters = async (userId: string): Promise<UpcomingRostersResult> => {
  if (USE_MOCK) {
    const confirmations = await loadConfirmations();

    return new Promise((resolve) => {
      setTimeout(() => {
        const now = new Date();
        const mockUserRosters: UserRoster[] = [
          {
            id: 'ur1',
            scheduleId: 'sched-1',
            eventId: '1',
            eventTitle: 'Santa Missa Dominical',
            eventDate: new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000).toISOString(),
            eventLocation: 'Igreja Matriz',
            eventType: 'MASS',
            pastoralName: 'Pastoral da Liturgia',
            responsibilities: '1ª Leitura',
            confirmationStatus: confirmations['ur1']?.status || 'pending',
            confirmedAt: confirmations['ur1']?.confirmedAt,
          },
          {
            id: 'ur2',
            scheduleId: 'sched-2',
            eventId: '2',
            eventTitle: 'Reunião da Pastoral',
            eventDate: new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000).toISOString(),
            eventLocation: 'Salão Paroquial',
            eventType: 'PASTORAL_MEETING',
            pastoralName: 'Pastoral da Liturgia',
            responsibilities: 'Participação',
            confirmationStatus: confirmations['ur2']?.status || 'pending',
            confirmedAt: confirmations['ur2']?.confirmedAt,
          },
          {
            id: 'ur3',
            scheduleId: 'sched-3',
            eventId: '3',
            eventTitle: 'Missa da Festa do Padroeiro',
            eventDate: new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000).toISOString(),
            eventLocation: 'Igreja Matriz',
            eventType: 'MASS',
            pastoralName: 'Ministros da Eucaristia',
            responsibilities: 'Distribuição da Comunhão',
            confirmationStatus: confirmations['ur3']?.status || 'pending',
            confirmedAt: confirmations['ur3']?.confirmedAt,
          },
        ];

        resolve({ rosters: mockUserRosters, fromCache: false });
      }, 300);
    });
  }

  // Resiliência offline (Fase 4.7): network-first com fallback para o cache.
  // O app abre as escalas do usuário mesmo sem internet. Fora do plano, o
  // cachedFetch limpa o cache e relança o 403 (a tela mostra o estado calmo).
  const result = await cachedFetch<UserRoster[]>(`upcoming-rosters:${userId}`, async () => {
    const response = await api.get('/schedules/my-assignments');

    // Só a falta da lista significa "sem escalas": um `message` no corpo (ex.:
    // "sem cadastro de membro") não pode esconder escalas que vieram junto
    if (!Array.isArray(response.data?.upcoming)) {
      return [];
    }

    // `hasMember` veio junto com a regra nova de desfazer a recusa (mesma versão da API)
    const canReconfirm = typeof response.data.hasMember === 'boolean';

    return response.data.upcoming.map((assignment: any): UserRoster => {
      let confirmationStatus: RosterConfirmationStatus = 'pending';
      if (assignment.checkedIn) {
        confirmationStatus = 'checked_in';
      } else if (assignment.status === 'CONFIRMED') {
        confirmationStatus = 'confirmed';
      } else if (assignment.status === 'DECLINED') {
        confirmationStatus = 'declined';
      }

      return {
        ...mapRosterSchedule(assignment),
        coupleWith: assignment.coupleWith ?? null,
        confirmationStatus,
        pastoralGroupId: assignment.pastoralGroup?.id ?? null,
        pastoralGroupName: assignment.pastoralGroup?.name ?? null,
        isGroupLeader: !!assignment.isGroupLeader,
        pendingSwapId: assignment.pendingSwapId ?? null,
        canReconfirm,
      };
    });
  });

  return {
    rosters: result.data,
    fromCache: result.fromCache,
    cachedAt: result.cachedAt,
    error: result.error,
  };
};

/**
 * Campos comuns de uma atribuição de `GET /schedules/my-assignments`
 * (`upcoming` e `past`). Escala da agenda fixa não tem evento: o título vem da
 * escala, o local é o gravado na própria escala (`schedule.location`, API nova;
 * sem ele a linha some) e a comunidade vem de `schedule.community`.
 */
const mapRosterSchedule = (assignment: any) => {
  const schedule = assignment.schedule;
  const community = schedule?.community ?? schedule?.event?.community ?? null;
  return {
    id: assignment.id,
    scheduleId: schedule?.id || '',
    eventId: schedule?.event?.id || '',
    eventTitle: schedule?.event?.title || schedule?.title || 'Escala',
    eventDate: schedule?.date,
    eventLocation: schedule?.location || schedule?.event?.location || '',
    eventType: (schedule?.event?.type || 'OTHER') as EventType,
    pastoralName: community?.name || 'Comunidade',
    communityName: community?.name ?? null,
    parishName: community?.parish?.name ?? null,
    startTime: schedule?.startTime ?? null,
    isStandalone: schedule?.isStandalone ?? null,
    scheduleStatus: schedule?.status ?? null,
    responsibilities: assignment.role || 'Participação',
    checkedIn: !!assignment.checkedIn,
    confirmedAt: assignment.checkedInAt,
  };
};

/**
 * Busca o histórico de escalas do usuário. Falha é relançada: a tela distingue
 * "nenhuma participação" de "não carregou".
 */
export const getUserRosterHistory = async (userId: string): Promise<UserRoster[]> => {
  if (USE_MOCK) {
    const confirmations = await loadConfirmations();

    return new Promise((resolve) => {
      setTimeout(() => {
        const now = new Date();
        const mockHistory: UserRoster[] = [
          {
            id: 'urh1',
            scheduleId: 'sched-h1',
            eventId: '10',
            eventTitle: 'Santa Missa Dominical',
            eventDate: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString(),
            eventLocation: 'Igreja Matriz',
            eventType: 'MASS',
            pastoralName: 'Pastoral da Liturgia',
            responsibilities: '2ª Leitura',
            confirmationStatus: 'confirmed',
            confirmedAt: new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000).toISOString(),
          },
          {
            id: 'urh2',
            scheduleId: 'sched-h2',
            eventId: '11',
            eventTitle: 'Reunião Mensal',
            eventDate: new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000).toISOString(),
            eventLocation: 'Salão Paroquial',
            eventType: 'PASTORAL_MEETING',
            pastoralName: 'Pastoral da Liturgia',
            responsibilities: 'Participação',
            confirmationStatus: 'confirmed',
            confirmedAt: new Date(now.getTime() - 15 * 24 * 60 * 60 * 1000).toISOString(),
          },
        ];

        resolve(mockHistory);
      }, 300);
    });
  }

  const response = await api.get('/schedules/my-assignments');

  if (!Array.isArray(response.data?.past)) {
    return [];
  }

  return response.data.past.map((assignment: any): UserRoster => {
    let confirmationStatus: RosterConfirmationStatus = 'declined';
    if (assignment.checkedIn) {
      confirmationStatus = 'checked_in';
    } else if (assignment.status === 'CONFIRMED') {
      confirmationStatus = 'confirmed';
    } else if (assignment.status === 'PENDING') {
      confirmationStatus = 'pending';
    }

    return {
      ...mapRosterSchedule(assignment),
      coupleWith: assignment.coupleWith ?? null,
      confirmationStatus,
    };
  });
};

// ============================================
// FUNÇÕES DE VISÃO COORDENAÇÃO
// ============================================

export const getCoordinatorScheduleOverview = async (
  params: CoordinatorScheduleQueryParams = {}
): Promise<CoordinatorScheduleSummary[]> => {
  if (USE_MOCK) {
    return [];
  }

  try {
    const response = await api.get('/schedules/coordinator-overview', { params });
    return response.data.map((item: any) => {
      const event = item.event || {};
      return {
        scheduleId: item.scheduleId,
        title: item.title,
        date: item.date,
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
        })),
      };
    });
  } catch (error) {
    console.error('Erro ao buscar visão de coordenação:', error);
    return [];
  }
};

// ============================================
// "QUERO PARTICIPAR" + PENDÊNCIAS DA COORDENAÇÃO (Onda 4)
// ============================================

export interface JoinRequestInfo {
  id: string;
  communityPastoralId: string;
  pastoralName: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  message?: string | null;
  rejectionReason?: string | null;
  createdAt: string;
  reviewedAt?: string | null;
}

export interface MyJoinRequests {
  requests: JoinRequestInfo[];
  memberOfPastoralIds: string[];
}

export const getMyJoinRequests = async (): Promise<MyJoinRequests> => {
  try {
    const { data } = await api.get('/pastorals/join-requests/mine');
    return data ?? { requests: [], memberOfPastoralIds: [] };
  } catch (error) {
    console.error('Erro ao buscar pedidos de participação:', error);
    return { requests: [], memberOfPastoralIds: [] };
  }
};

/** Pede para entrar numa pastoral — a coordenação aprova/recusa. Lança Error com a mensagem do backend. */
export const requestJoinPastoral = async (communityPastoralId: string, message?: string): Promise<void> => {
  try {
    await api.post(`/pastorals/community/${communityPastoralId}/join-requests`, message ? { message } : {});
  } catch (error: any) {
    const msg = error?.response?.data?.message;
    throw new Error(Array.isArray(msg) ? msg.join(', ') : msg || 'Não foi possível enviar o pedido.');
  }
};

export interface CoordinatorOverview {
  catechesis: { pendingApprovals: number; documentsToReview: number; sessionsWithoutAttendance: number; unreadFamilyMessages: number };
  schedules: { pendingResponses: number; declinedToReplace: number; upcomingWeek: number };
  swaps: { pending: number };
  pastorals: { joinRequests: number };
  prayers: { pendingModeration: number };
  canModeratePrayers?: boolean;
  total: number;
}

/** Pendências consolidadas do coordenador (403 para quem não coordena → null). */
export const getCoordinatorOverview = async (communityId?: string | null): Promise<CoordinatorOverview | null> => {
  try {
    const { data } = await api.get('/dashboard/coordinator', { params: communityId ? { communityId } : undefined });
    return data ?? null;
  } catch {
    return null;
  }
};

/**
 * Recusa em casal: devolve quem mais foi recusado (null = só a própria presença;
 * o backend só recusa o cônjuge na MESMA pastoral e quando ela escala casais juntos).
 */
export const declineRosterPresenceWithCouple = async (
  rosterId: string,
  eventTitle?: string,
  startsAt?: number,
): Promise<{ outcome: WriteOutcome; coupleDeclined: string | null }> => {
  const payload = { declineCouple: true };
  try {
    const res = await api.patch(`/schedules/assignments/${rosterId}/decline`, payload);
    await dropQueuedWrites(`/schedules/assignments/${rosterId}/`);
    return { outcome: 'ok', coupleDeclined: res.data?.coupleDeclined ?? null };
  } catch (error) {
    if (isNetworkError(error)) {
      await enqueueWrite({
        method: 'patch',
        path: `/schedules/assignments/${rosterId}/decline`,
        body: payload,
        description: queuedDescription('Recusar presença do casal', eventTitle),
        label: eventTitle,
        expiresAt: startsAt,
      });
      return { outcome: 'queued', coupleDeclined: null };
    }
    throw new Error(getErrorMessage(error));
  }
};
