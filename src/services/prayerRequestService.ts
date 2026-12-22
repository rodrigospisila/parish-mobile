import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import api, { getErrorMessage } from '../config/api';

// ============================================
// PEDIDOS DE ORAÇÃO (mural da comunidade)
// ============================================

export type PrayerCategory = 'HEALTH' | 'FAMILY' | 'WORK' | 'STUDIES' | 'OTHER';

export const PRAYER_CATEGORY_LABELS: Record<PrayerCategory, string> = {
  HEALTH: 'Saúde',
  FAMILY: 'Família',
  WORK: 'Trabalho',
  STUDIES: 'Estudos',
  OTHER: 'Outros',
};

export type PrayerRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export const PRAYER_STATUS_LABELS: Record<PrayerRequestStatus, string> = {
  PENDING: 'Aguardando a coordenação',
  APPROVED: 'No mural',
  REJECTED: 'Não publicado',
};

export interface PrayerRequest {
  id: string;
  title: string;
  description: string;
  category: PrayerCategory;
  isAnonymous: boolean;
  prayerCount: number;
  createdAt: string;
  community?: { id: string; name: string } | null;
  member?: { fullName: string } | null;
  /** Chave opaca do autor (só em pedido não anônimo; servidor antigo: ausente) */
  authorKey?: string | null;
  /** Só em "Meus pedidos" */
  status?: PrayerRequestStatus;
}

/** Tamanho da página do mural (a API devolve no máximo 100). */
export const PRAYER_PAGE_SIZE = 50;

/**
 * Pedidos aprovados da comunidade (mural), do mais novo para o mais antigo.
 * `before` = createdAt do último item já carregado ("carregar mais"). A API
 * antiga ignora os parâmetros e devolve tudo: quem chama descarta repetidos.
 * Erro relançado como veio, para a tela distinguir sem internet × servidor × plano.
 */
export const getApprovedPrayerRequests = async (
  communityId?: string | null,
  before?: string,
): Promise<PrayerRequest[]> => {
  const { data } = await api.get('/prayer-requests/approved', {
    params: {
      ...(communityId ? { communityId } : {}),
      limit: PRAYER_PAGE_SIZE,
      ...(before ? { before } : {}),
    },
  });
  return Array.isArray(data) ? data : [];
};

/**
 * "Meus pedidos": os pedidos do próprio autor em qualquer situação.
 * `null` quando o servidor ainda não tem a rota — no servidor antigo "mine"
 * cai em GET /:id e volta 400/403/404 — e a tela esconde a seção.
 */
export const getMyPrayerRequests = async (): Promise<PrayerRequest[] | null> => {
  try {
    const { data } = await api.get('/prayer-requests/mine');
    return Array.isArray(data) ? data : [];
  } catch (error) {
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    if (status === 400 || status === 403 || status === 404) return null;
    throw error;
  }
};

/** O autor apaga o próprio pedido (sai do mural e da lista). */
export const deleteMyPrayerRequest = async (id: string): Promise<void> => {
  try {
    await api.delete(`/prayer-requests/mine/${id}`);
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Denuncia um pedido do mural: ele sai do mural e a coordenação revisa. */
export const reportPrayerRequest = async (id: string, reason?: string): Promise<void> => {
  try {
    await api.post(`/prayer-requests/${id}/report`, reason ? { reason } : {});
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Envia um pedido — entra em moderação antes de aparecer no mural. */
export const createPrayerRequest = async (input: {
  title: string;
  description: string;
  category: PrayerCategory;
  isAnonymous: boolean;
  communityId: string;
}): Promise<void> => {
  try {
    await api.post('/prayer-requests', input);
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** "Rezei por isso" — incrementa o contador de orações. */
export const prayForRequest = async (id: string): Promise<number> => {
  try {
    const { data } = await api.post(`/prayer-requests/${id}/pray`);
    return data?.prayerCount ?? 0;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

// ============================================
// OCULTOS NESTE APARELHO (por conta)
// ============================================

/** Pedidos e autores que a pessoa escolheu não ver mais no mural. */
export interface HiddenPrayers {
  requestIds: string[];
  authorKeys: string[];
}

const hiddenKey = (userId: string) => `@parish:prayer-hidden:${userId}`;

export const getHiddenPrayers = async (userId: string): Promise<HiddenPrayers> => {
  try {
    const raw = await AsyncStorage.getItem(hiddenKey(userId));
    const parsed = raw ? (JSON.parse(raw) as Partial<HiddenPrayers>) : {};
    return {
      requestIds: Array.isArray(parsed.requestIds) ? parsed.requestIds : [],
      authorKeys: Array.isArray(parsed.authorKeys) ? parsed.authorKeys : [],
    };
  } catch {
    return { requestIds: [], authorKeys: [] };
  }
};

/** Acrescenta um pedido (`requestId`) ou um autor (`authorKey`) à lista de ocultos. */
export const addHiddenPrayer = async (
  userId: string,
  item: { requestId?: string; authorKey?: string },
): Promise<HiddenPrayers> => {
  const current = await getHiddenPrayers(userId);
  const next: HiddenPrayers = {
    requestIds:
      item.requestId && !current.requestIds.includes(item.requestId)
        ? [...current.requestIds, item.requestId]
        : current.requestIds,
    authorKeys:
      item.authorKey && !current.authorKeys.includes(item.authorKey)
        ? [...current.authorKeys, item.authorKey]
        : current.authorKeys,
  };
  try {
    await AsyncStorage.setItem(hiddenKey(userId), JSON.stringify(next));
  } catch {
    // Sem gravar, o pedido volta a aparecer na próxima visita; nesta, fica oculto
  }
  return next;
};

/** Volta a mostrar no mural tudo o que a pessoa tinha ocultado. */
export const clearHiddenPrayers = async (userId: string): Promise<void> => {
  try {
    await AsyncStorage.removeItem(hiddenKey(userId));
  } catch {
    // best-effort: a tela já limpou a lista em memória
  }
};
