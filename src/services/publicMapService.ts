import axios from 'axios';
import api, { getErrorMessage } from '../config/api';
import type { ScheduleCancellationDay } from '../types';

// ============================================
// Mapa público das igrejas (sem login)
//
// Todas as rotas `/public/*` vão SEM token e um 401/403 nelas nunca dispara
// refresh nem logout (ver `isPublicRoute` em src/config/api.ts). Só o envio de
// sugestão (`POST /communities/:id/suggestions`) exige sessão.
// ============================================

// ---------- Tipos ----------

export type CelebrationType = 'MASS' | 'WORD_CELEBRATION' | 'CONFESSION' | 'ADORATION' | 'ROSARY';

export interface MapConfig {
  tileUrl: string;
  tileUrlDark: string | null;
  /** HTML curto do provedor (ex.: "&copy; <a href=...>OpenStreetMap</a>") — sempre visível no mapa */
  attribution: string;
  maxZoom: number;
  subdomains: string | string[];
  /** Imagem de satélite (botão de camadas); ausente/nulo = sem modo satélite */
  satellite?: SatelliteConfig | null;
}

export interface SatelliteConfig {
  tileUrl: string;
  /** Ruas e nomes por cima da imagem (nulo = só a imagem) */
  labelsUrl: string | null;
  attribution: string;
  maxZoom: number;
}

export interface PublicMass {
  id: string;
  title: string;
  type: string;
  /** Rótulo pronto do tipo ("Missa", "Celebração da Palavra"…) — ausente em servidor antigo */
  typeLabel?: string;
  /** relógio de parede, sem fuso: YYYY-MM-DDTHH:MM:SS */
  start: string;
  end: string | null;
  source: 'fixed' | 'event';
  /** Horário fixo suspenso nesta data ("não haverá"). Servidor antigo não manda: tratar como false. */
  cancelled?: boolean;
  /** Motivo curto da suspensão, para mostrar ao fiel. */
  cancelReason?: string | null;
  /**
   * Acontecendo agora (início ≤ agora < fim, no fuso da comunidade; nunca numa
   * data suspensa). Servidor antigo não manda: tratar como false.
   */
  happeningNow?: boolean;
  /** Fim informado pela equipe (HH:MM), quando o servidor repassa; `end` pode ser só a duração padrão. */
  endTime?: string | null;
}

export interface MapCommunity {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  latitude: number;
  longitude: number;
  approximate: boolean;
  verified: boolean;
  parish: { id: string; name: string } | null;
  distanceKm: number | null;
  nextMasses: PublicMass[];
}

export interface MapResult {
  origin: { lat: number; lng: number } | null;
  /** [minLng, minLat, maxLng, maxLat] */
  bbox: number[] | null;
  radiusKm: number | null;
  days: number;
  count: number;
  truncated: boolean;
  communities: MapCommunity[];
}

/** Grupo de igrejas numa célula da grade (mapa afastado). */
export interface MapCluster {
  lat: number;
  lng: number;
  count: number;
  /** [minLng, minLat, maxLng, maxLat] dos pinos do grupo */
  bbox: [number, number, number, number];
  /** Só nos grupos de uma igreja */
  id?: string;
  name?: string;
}

/** `/public/map/area` em modo pinos: o resultado de sempre + modo e zoom. */
export type MapPinsResult = MapResult & { mode: 'pins'; zoom: number | null };

/** `/public/map/area` em modo agrupado (zoom < 11 ou pinos demais): só contagens, sem horários. */
export interface MapClustersResult {
  mode: 'clusters';
  bbox: number[];
  zoom: number;
  total: number;
  clusters: MapCluster[];
}

export type MapAreaResult = MapPinsResult | MapClustersResult;

/** Zoom a partir do qual o backend devolve os pinos um a um (abaixo, agrupa). */
export const PINS_MIN_ZOOM = 11;

export interface CommunitySchedule {
  id: string;
  type: string;
  /** Rótulo pronto do tipo — ausente em servidor antigo */
  typeLabel?: string;
  /** 0 = domingo */
  dayOfWeek: number | null;
  time: string;
  /** Fim (HH:MM) informado pela equipe — ausente em servidor antigo, nulo = sem fim definido */
  endTime?: string | null;
  /** A ocorrência de HOJE deste horário está acontecendo agora (ausente em servidor antigo) */
  happeningNow?: boolean;
  recurrence: 'WEEKLY' | 'MONTHLY_NTH' | 'MONTHLY_DAY' | null;
  weeksOfMonth: number[] | null;
  dayOfMonth: number | null;
  notes: string | null;
  /** Datas suspensas de hoje até +60 dias (ausente em servidor antigo). */
  upcomingCancellations?: ScheduleCancellationDay[];
}

export interface PublicCommunity {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  zipCode: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  logoUrl: string | null;
  latitude: number | null;
  longitude: number | null;
  geoPrecision: string | null;
  approximate: boolean;
  verified: boolean;
  parish: {
    id: string;
    name: string;
    address: string | null;
    phone: string | null;
    email: string | null;
    website: string | null;
    priestName: string | null;
  } | null;
  diocese: { id: string; name: string } | null;
  patrons: { name: string; feastMonth: number | null; feastDay: number | null }[];
  schedules: CommunitySchedule[];
  nextMasses: PublicMass[];
}

export type SuggestionKind = 'LOCATION' | 'SCHEDULE' | 'INFO';

export interface SuggestionPayload {
  kind: SuggestionKind;
  scheduleType?: CelebrationType;
  latitude?: number;
  longitude?: number;
  accuracyM?: number;
  atChurch?: boolean;
  message: string;
}

export interface GeocodeResult {
  latitude: number;
  longitude: number;
  label: string;
}

/** Filtros comuns às buscas do mapa. */
export interface MapQueryFilters {
  days?: number;
  types?: string[];
  /** incluir comunidades com pino aproximado (approx=1) */
  approx?: boolean;
  /**
   * Filtros de dia e de horário da tela: o servidor PRIORIZA as celebrações que casam
   * antes do teto por igreja (não filtra). Sem isso, igreja grande perdia o domingo.
   */
  day?: 'today' | 'sunday';
  /** "HH:MM", inclusive */
  from?: string;
  to?: string;
}

// ---------- Mapa-base ----------

/**
 * Mapa-base padrão (OSM) — usado quando /public/map/config não responde. Sem
 * satélite: o provedor de imagem (e o contrato dele) é escolhido no servidor
 * (MAP_SATELLITE_*), nunca fixo no app.
 */
export const FALLBACK_MAP_CONFIG: MapConfig = {
  tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileUrlDark: null,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  maxZoom: 19,
  subdomains: 'abc',
  satellite: null,
};

/** Satélite do servidor, validado; ausente ou sem tileUrl = sem modo satélite. */
const toSatellite = (raw: MapConfig['satellite']): SatelliteConfig | null => {
  if (!raw || typeof raw.tileUrl !== 'string' || !raw.tileUrl) return null;
  return {
    tileUrl: raw.tileUrl,
    labelsUrl: typeof raw.labelsUrl === 'string' && raw.labelsUrl ? raw.labelsUrl : null,
    attribution: raw.attribution || '',
    maxZoom: Number(raw.maxZoom) || 19,
  };
};

export const getMapConfig = async (): Promise<MapConfig> => {
  try {
    const { data } = await api.get<MapConfig>('/public/map/config');
    if (!data || typeof data.tileUrl !== 'string' || !data.tileUrl) {
      throw new Error('Configuração do mapa inválida.');
    }
    return {
      tileUrl: data.tileUrl,
      tileUrlDark: data.tileUrlDark || null,
      attribution: data.attribution || FALLBACK_MAP_CONFIG.attribution,
      maxZoom: Number(data.maxZoom) || 19,
      subdomains: data.subdomains ?? 'abc',
      // Antes este campo era descartado e o botão "Satélite" nunca aparecia
      satellite: toSatellite(data.satellite),
    };
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

// ---------- Buscas ----------

/**
 * `live=1`: este app entende `happeningNow`, então pede que a celebração em andamento fique na lista até o fim.
 * Sem o parâmetro (app antigo), o servidor tira o item 30 min depois do início.
 */
const LIVE_PARAM = { live: 1 } as const;

const filterParams = (f: MapQueryFilters) => ({
  ...LIVE_PARAM,
  ...(f.days != null ? { days: f.days } : {}),
  ...(f.types?.length ? { types: f.types.join(',') } : {}),
  approx: f.approx ? 1 : 0,
  ...(f.day ? { day: f.day } : {}),
  ...(f.from ? { from: f.from } : {}),
  ...(f.to ? { to: f.to } : {}),
});

/** Igrejas num raio em torno de um ponto (abertura com GPS / "minha localização"). */
export const getNearbyChurches = async (
  params: { lat: number; lng: number; radiusKm?: number } & MapQueryFilters,
): Promise<MapResult> => {
  try {
    const { data } = await api.get<MapResult>('/public/map/nearby', {
      params: {
        lat: params.lat,
        lng: params.lng,
        ...(params.radiusKm != null ? { radiusKm: params.radiusKm } : {}),
        ...filterParams(params),
      },
    });
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** A requisição foi cancelada (AbortController) — não é erro para mostrar. */
export class MapRequestCanceled extends Error {
  constructor() {
    super('cancelada');
  }
}

/**
 * Igrejas no retângulo visível do mapa, de qualquer tamanho (o backend recorta ao Brasil).
 * Com `zoom` < 11, ou pinos demais, a resposta vem agrupada (`mode: 'clusters'`).
 * `signal` cancela a busca anterior quando o mapa se move de novo.
 */
export const getMapArea = async (
  params: { bbox: [number, number, number, number]; zoom: number; limit?: number } & MapQueryFilters,
  signal?: AbortSignal,
): Promise<MapAreaResult> => {
  try {
    const { data } = await api.get<MapAreaResult | MapResult>('/public/map/area', {
      params: {
        bbox: params.bbox.map((n) => n.toFixed(5)).join(','),
        zoom: Math.min(20, Math.max(0, Math.round(params.zoom))),
        ...(params.limit != null ? { limit: params.limit } : {}),
        ...filterParams(params),
      },
      signal,
    });
    // Backend anterior ao agrupamento: sem `mode`, é sempre pinos
    if (!data || (data as MapAreaResult).mode !== 'clusters') {
      return { ...(data as MapResult), mode: 'pins', zoom: (data as MapPinsResult)?.zoom ?? null };
    }
    const c = data as MapClustersResult;
    return { ...c, clusters: Array.isArray(c.clusters) ? c.clusters : [], total: Number(c.total) || 0 };
  } catch (error) {
    if (axios.isCancel(error) || (error as any)?.name === 'CanceledError' || signal?.aborted) {
      throw new MapRequestCanceled();
    }
    // `cause` guarda o erro original: a tela distingue "sem conexão" de "servidor"
    throw Object.assign(new Error(getErrorMessage(error)), { cause: error });
  }
};

// ---------- Comunidade ----------

/**
 * Relança o erro ORIGINAL: a página da comunidade escolhe o texto (sem
 * internet × servidor × não encontrada) e a faixa da cópia salva também.
 */
export const getPublicCommunity = async (id: string): Promise<PublicCommunity> => {
  const { data } = await api.get<PublicCommunity>(`/public/communities/${encodeURIComponent(id)}`, {
    params: LIVE_PARAM,
  });
  return data;
};

// ---------- Sugestão de correção (exige login) ----------

export class SuggestionError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

export const sendSuggestion = async (
  communityId: string,
  payload: SuggestionPayload,
): Promise<{ id: string; status: string }> => {
  try {
    const { data } = await api.post<{ id: string; status: string }>(
      `/communities/${encodeURIComponent(communityId)}/suggestions`,
      payload,
    );
    return data;
  } catch (error: any) {
    const status: number | undefined = error?.response?.status;
    if (status === 429) {
      throw new SuggestionError(
        'Você já enviou muitas sugestões na última hora. Tente de novo mais tarde.',
        429,
      );
    }
    throw new SuggestionError(getErrorMessage(error), status);
  }
};

// ---------- Busca de lugar (cidade, bairro, igreja) ----------

/**
 * Converte um texto em coordenadas pela rota pública do backend (`GET /public/map/geocode`: proxy com cache e
 * limite por IP) — com ou sem sessão. O aparelho nunca consulta o Nominatim direto.
 */
export const searchPlace = async (query: string, _authenticated?: boolean): Promise<GeocodeResult[]> => {
  const q = query.trim();
  if (q.length < 3) return [];
  try {
    const { data } = await api.get<GeocodeResult[]>('/public/map/geocode', { params: { q } });
    return data || [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};
