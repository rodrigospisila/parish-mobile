// USE_MOCK de config/api: só vale em desenvolvimento (nunca num build/OTA de produção)
import api, { USE_MOCK, getErrorMessage } from '../config/api';
import { format } from 'date-fns';
import { readCache, writeCache } from '../utils/offlineCache';

export interface LiturgyReading {
  title: string;
  text: string;
  reference: string;
}

export interface LiturgyData {
  date: string;
  liturgy: string;
  liturgicalColor: string;
  firstReading?: LiturgyReading;
  psalm?: LiturgyReading;
  secondReading?: LiturgyReading;
  gospel?: LiturgyReading;
}

const buildMockLiturgy = (date: string): LiturgyData => ({
  date,
  liturgy: 'Tempo Comum',
  liturgicalColor: 'Verde',
  firstReading: {
    title: 'Primeira Leitura',
    text: '',
    reference: 'At 4,32-35',
  },
  psalm: {
    title: 'Salmo',
    text: '',
    reference: 'Sl 118',
  },
  gospel: {
    title: 'Evangelho',
    text: '',
    reference: 'Jo 3,16-18',
  },
});

/**
 * "Hoje" é o dia LOCAL do aparelho: `/liturgy/today` segue o relógio de Brasília
 * e, no AC/AM/MT/MS/RO/RR, entre 22h/23h e a meia-noite já traria a de amanhã.
 */
export const getTodayLiturgy = async (): Promise<LiturgyData> => {
  const today = format(new Date(), 'yyyy-MM-dd');

  if (USE_MOCK) {
    return buildMockLiturgy(today);
  }

  try {
    const response = await api.get<LiturgyData>(`/liturgy/${today}`);
    return response.data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

const TODAY_CACHE_KEY = 'liturgy:today';

/**
 * Liturgia de hoje com cópia no aparelho (uma só, a do último dia carregado).
 * `dayKey` é o dia LOCAL do pedido (aaaa-mm-dd), e é ele que vai ao servidor
 * (`/liturgy/aaaa-mm-dd`, não `/today`, que segue Brasília). A cópia só vale se
 * for desse mesmo dia — leitura de ontem nunca aparece como a de hoje. Na falha sem cópia
 * do dia, relança o erro original (a tela escolhe o texto).
 */
export const getTodayLiturgyWithCache = async (
  dayKey: string,
): Promise<{ data: LiturgyData; fromCache: boolean; cachedAt?: number; error?: unknown }> => {
  if (USE_MOCK) {
    return { data: buildMockLiturgy(dayKey), fromCache: false };
  }

  try {
    const response = await api.get<LiturgyData>(`/liturgy/${dayKey}`);
    await writeCache(TODAY_CACHE_KEY, { day: dayKey, data: response.data });
    return { data: response.data, fromCache: false };
  } catch (error) {
    const cached = await readCache<{ day: string; data: LiturgyData }>(TODAY_CACHE_KEY);
    if (cached && cached.data.day === dayKey) {
      return { data: cached.data.data, fromCache: true, cachedAt: cached.cachedAt, error };
    }
    throw error;
  }
};

export const getLiturgyByDate = async (date: string): Promise<LiturgyData> => {
  if (USE_MOCK) {
    return buildMockLiturgy(date);
  }

  try {
    const response = await api.get<LiturgyData>(`/liturgy/${date}`);
    return response.data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export default {
  getTodayLiturgy,
  getLiturgyByDate,
};
