import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { secureDelete, secureGet, secureSet } from '../utils/secureStorage';

// ============================================
// CONFIGURAÇÃO
// ============================================

// URL do backend NestJS
// Em desenvolvimento: ajustar para o IP da máquina ou usar localhost com proxy
// Em produção: usar a URL do servidor
//
// SEGURANÇA: dados mock NUNCA são usados em produção. USE_MOCK só pode ser
// ativado em build de desenvolvimento (__DEV__), mesmo que a env esteja setada.
export const USE_MOCK = __DEV__ && process.env.EXPO_PUBLIC_USE_MOCK === 'true';
const PRODUCTION_API_URL = 'https://parish-backend-production.up.railway.app/api/v1';
/**
 * Fora do desenvolvimento, só HTTPS público: uma atualização pelo ar publicada
 * com o .env local (ex.: http://192.168.0.5:3003) derrubaria o app de todos.
 */
const resolveApiUrl = (configured?: string): string => {
  const url = (configured || '').trim();
  if (__DEV__) return url || 'http://localhost:3003/api/v1';
  const local = /^http:\/\/|\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i;
  return url && !local.test(url) ? url : PRODUCTION_API_URL;
};
const API_URL = resolveApiUrl(process.env.EXPO_PUBLIC_API_URL);

// Chaves do AsyncStorage (os tokens migraram para o SecureStore; as chaves
// antigas ficam aqui para a migração e para o web)
export const STORAGE_KEYS = {
  ACCESS_TOKEN: '@parish:access_token',
  REFRESH_TOKEN: '@parish:refresh_token',
  USER: '@parish:user',
  DEVICE_ID: '@parish:device_id',
};

// ============================================
// IDENTIFICAÇÃO DO DISPOSITIVO (Dízimo D4.7 — governança de acesso)
// ============================================

/**
 * Gera um identificador aleatório (hex, 32 caracteres). Usa crypto.randomUUID
 * quando disponível; senão cai em Math.random — suficiente para distinguir
 * aparelhos (não é segredo, é só um rótulo estável por instalação).
 */
const generateDeviceId = (): string => {
  const cryptoObj = (globalThis as any)?.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    try {
      return String(cryptoObj.randomUUID()).replace(/-/g, '');
    } catch {
      // cai no fallback abaixo
    }
  }
  let id = '';
  for (let i = 0; i < 32; i++) {
    id += Math.floor(Math.random() * 16).toString(16);
  }
  return id;
};

let deviceIdPromise: Promise<string> | null = null;

/**
 * Obtém o ID do dispositivo (gerado uma única vez e persistido no AsyncStorage,
 * ao lado dos tokens). Sobrevive a logout — `clearTokens` não o remove — para
 * que o backend reconheça o mesmo aparelho em logins futuros.
 */
export const getDeviceId = async (): Promise<string> => {
  if (!deviceIdPromise) {
    deviceIdPromise = (async () => {
      try {
        const stored = await AsyncStorage.getItem(STORAGE_KEYS.DEVICE_ID);
        if (stored) return stored;
        const fresh = generateDeviceId();
        await AsyncStorage.setItem(STORAGE_KEYS.DEVICE_ID, fresh);
        return fresh;
      } catch (error) {
        console.error('Erro ao obter ID do dispositivo:', error);
        // Sem storage, usa um ID efêmero (válido só nesta execução)
        return generateDeviceId();
      }
    })();
  }
  return deviceIdPromise;
};

/**
 * Nome legível do aparelho (ex.: "iPhone 15", "SM-G991B"). Cabeçalhos HTTP
 * só aceitam ASCII imprimível, então caracteres fora disso são descartados.
 */
export const getDeviceName = (): string => {
  const raw = Device.modelName ?? Platform.OS;
  const ascii = String(raw)
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, 64);
  return ascii || Platform.OS;
};

/** Versão do app instalada (a do app.json embutida no pacote) */
const APP_VERSION = String(Constants.expoConfig?.version ?? '').replace(/[^\x20-\x7E]/g, '');

/**
 * Cabeçalhos de identificação do dispositivo enviados em TODAS as requisições
 * (inclusive login e refresh) — o backend usa para reconhecer "novo aparelho".
 * Versão e plataforma permitem à API medir quem ainda usa uma versão antiga
 * antes de mudar um contrato (iOS e Android saem em datas diferentes).
 */
export const getDeviceHeaders = async (): Promise<Record<string, string>> => {
  const deviceId = await getDeviceId();
  return {
    'X-Device-Id': deviceId,
    'X-Device-Name': getDeviceName(),
    'X-App-Platform': Platform.OS,
    ...(APP_VERSION ? { 'X-App-Version': APP_VERSION } : {}),
  };
};

// ============================================
// INSTÂNCIA DO AXIOS
// ============================================

const api = axios.create({
  baseURL: API_URL,
  timeout: 30000, // 30 segundos
  headers: {
    'Content-Type': 'application/json',
  },
});

// ============================================
// FUNÇÕES AUXILIARES
// ============================================

/**
 * Tokens ficam no armazenamento protegido do aparelho (Keychain/Keystore) —
 * antes ficavam no AsyncStorage em texto puro; a primeira leitura migra.
 * O access token é lido a cada requisição: fica também em memória.
 */
const SECURE_KEYS = {
  ACCESS_TOKEN: 'parish.access_token',
  REFRESH_TOKEN: 'parish.refresh_token',
};
let accessTokenCache: string | null | undefined;

/**
 * Obtém o access token
 */
export const getAccessToken = async (): Promise<string | null> => {
  if (accessTokenCache !== undefined) return accessTokenCache;
  try {
    accessTokenCache = await secureGet(SECURE_KEYS.ACCESS_TOKEN, STORAGE_KEYS.ACCESS_TOKEN);
    return accessTokenCache;
  } catch (error) {
    console.error('Erro ao obter access token:', error);
    return null;
  }
};

/**
 * Obtém o refresh token
 */
export const getRefreshToken = async (): Promise<string | null> => {
  try {
    return await secureGet(SECURE_KEYS.REFRESH_TOKEN, STORAGE_KEYS.REFRESH_TOKEN);
  } catch (error) {
    console.error('Erro ao obter refresh token:', error);
    return null;
  }
};

/**
 * Salva os tokens
 */
export const saveTokens = async (accessToken: string, refreshToken: string): Promise<void> => {
  accessTokenCache = accessToken;
  try {
    await secureSet(SECURE_KEYS.ACCESS_TOKEN, accessToken, STORAGE_KEYS.ACCESS_TOKEN);
    await secureSet(SECURE_KEYS.REFRESH_TOKEN, refreshToken, STORAGE_KEYS.REFRESH_TOKEN);
  } catch (error) {
    console.error('Erro ao salvar tokens:', error);
  }
};

/**
 * Remove os tokens e o usuário salvo
 */
export const clearTokens = async (): Promise<void> => {
  accessTokenCache = null;
  try {
    await secureDelete(SECURE_KEYS.ACCESS_TOKEN, STORAGE_KEYS.ACCESS_TOKEN);
    await secureDelete(SECURE_KEYS.REFRESH_TOKEN, STORAGE_KEYS.REFRESH_TOKEN);
    await AsyncStorage.removeItem(STORAGE_KEYS.USER);
  } catch (error) {
    console.error('Erro ao limpar tokens:', error);
  }
};

/**
 * Salva o usuário no AsyncStorage
 */
export const saveUser = async (user: any): Promise<void> => {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(user));
  } catch (error) {
    console.error('Erro ao salvar usuário:', error);
  }
};

/**
 * Obtém o usuário do AsyncStorage
 */
export const getStoredUser = async (): Promise<any | null> => {
  try {
    const userJson = await AsyncStorage.getItem(STORAGE_KEYS.USER);
    return userJson ? JSON.parse(userJson) : null;
  } catch (error) {
    console.error('Erro ao obter usuário:', error);
    return null;
  }
};

// ============================================
// SESSÃO EXPIRADA (refresh token definitivamente inválido)
// ============================================

type AuthFailureListener = () => void;
const authFailureListeners = new Set<AuthFailureListener>();

/**
 * Registra um ouvinte para quando a sessão morre de vez (refresh token
 * rejeitado pelo servidor). O AuthContext usa isso para zerar o usuário em
 * memória e mandar o app de volta à tela de login — sem isso o estado fica
 * "logado" com o storage limpo e todas as requisições falham em loop.
 */
export const onAuthFailure = (listener: AuthFailureListener): (() => void) => {
  authFailureListeners.add(listener);
  return () => authFailureListeners.delete(listener);
};

const emitAuthFailure = () => {
  authFailureListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ouvinte não pode quebrar o interceptor
    }
  });
};

// ============================================
// TROCA DE SENHA OBRIGATÓRIA (servidor com PASSWORD_CHANGE_ENFORCEMENT=on)
// ============================================

/** Código do 403 quando a conta precisa trocar a senha antes de qualquer outra coisa */
export const PASSWORD_CHANGE_REQUIRED = 'PASSWORD_CHANGE_REQUIRED';

type PasswordChangeListener = () => void;
const passwordChangeListeners = new Set<PasswordChangeListener>();

/** O AuthContext marca o usuário e o layout leva à tela de troca de senha. */
export const onPasswordChangeRequired = (listener: PasswordChangeListener): (() => void) => {
  passwordChangeListeners.add(listener);
  return () => passwordChangeListeners.delete(listener);
};

const emitPasswordChangeRequired = () => {
  passwordChangeListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ouvinte não pode quebrar o interceptor
    }
  });
};

// ============================================
// ACEITE DOS TERMOS PENDENTE (servidor com TERMS_ENFORCEMENT=on)
// ============================================

/** Código do 403 quando a conta precisa aceitar os termos vigentes */
export const TERMS_ACCEPTANCE_REQUIRED = 'TERMS_ACCEPTANCE_REQUIRED';

type TermsRequiredListener = () => void;
const termsRequiredListeners = new Set<TermsRequiredListener>();

/**
 * Termos mudaram com o app aberto (ou a consulta da abertura falhou): o aviso
 * de aceite escuta e reconsulta, em vez de cada tela mostrar só o erro.
 */
export const onTermsAcceptanceRequired = (listener: TermsRequiredListener): (() => void) => {
  termsRequiredListeners.add(listener);
  return () => termsRequiredListeners.delete(listener);
};

const emitTermsAcceptanceRequired = () => {
  termsRequiredListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ouvinte não pode quebrar o interceptor
    }
  });
};

// ============================================
// SESSÃO ENCERRADA
// ============================================

/** Mesma frase da API para o refresh recusado */
export const SESSION_ENDED_MESSAGE = 'Sua sessão terminou. Entre de novo na sua conta.';

/**
 * Erro entregue às telas quando a sessão acabou de vez: 401 com frase simples
 * (servidor antigo responde "Refresh token expirado"; sem refresh guardado o
 * erro nem era do axios e virava "Ocorreu um erro inesperado").
 */
const sessionEndedError = (config: InternalAxiosRequestConfig): AxiosError =>
  new AxiosError(SESSION_ENDED_MESSAGE, 'ERR_SESSION_ENDED', config, undefined, {
    data: { statusCode: 401, message: SESSION_ENDED_MESSAGE },
    status: 401,
    statusText: 'Unauthorized',
    headers: {},
    config,
  });

// ============================================
// INTERCEPTOR DE REQUEST
// ============================================

// Flag para evitar múltiplas tentativas de refresh simultâneas
let isRefreshing = false;

/**
 * Falha TEMPORÁRIA no refresh (429, 5xx, sem rede): a sessão fica e a
 * renovação só é tentada de novo depois desta hora — respeitando o
 * Retry-After do servidor — para não martelar um servidor que pediu calma.
 */
let refreshBlockedUntil = 0;
let lastTemporaryRefreshError: unknown = null;
/** Espera padrão quando a falha temporária não trouxe Retry-After */
const TEMPORARY_REFRESH_BACKOFF_SECONDS = 15;

/**
 * Lê o cabeçalho Retry-After (segundos ou data HTTP) de um erro do axios.
 * null quando não veio. Toda resposta 429 do backend traz o cabeçalho.
 */
export const getRetryAfterSeconds = (error: unknown): number | null => {
  if (!axios.isAxiosError(error)) return null;
  const headers: any = error.response?.headers;
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
  if (raw === undefined || raw === null || raw === '') return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(String(raw));
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : null;
};
let failedQueue: Array<{
  resolve: (token: string) => void;
  reject: (error: any) => void;
}> = [];

const processQueue = (error: any, token: string | null = null) => {
  failedQueue.forEach((prom) => {
    if (error) {
      prom.reject(error);
    } else {
      prom.resolve(token!);
    }
  });
  failedQueue = [];
};

/**
 * Rotas que não exigem sessão (sem Bearer e sem tentativa de refresh no 401 —
 * um 401 aqui significa credencial/código inválido, não sessão expirada).
 */
const PUBLIC_ROUTES = [
  '/auth/login',
  '/auth/2fa/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/otp/send',
  '/auth/otp/verify',
];

/**
 * Prefixo das rotas abertas a quem não está logado (mapa das igrejas, página
 * pública da comunidade). Elas vão SEM token — um token vencido não pode
 * atrapalhar uma leitura pública — e um 401 nelas nunca vira refresh/logout.
 */
const PUBLIC_PREFIX = '/public/';

const isPublicRoute = (url?: string): boolean =>
  !!url &&
  (url.startsWith(PUBLIC_PREFIX) || PUBLIC_ROUTES.some((route) => url.includes(route)));

/**
 * Interceptor de request: adiciona o token JWT e os cabeçalhos de dispositivo
 * em todas as requisições
 */
api.interceptors.request.use(
  async (config: InternalAxiosRequestConfig) => {
    // Identificação do aparelho — vai em todas as requisições
    try {
      const deviceHeaders = await getDeviceHeaders();
      Object.entries(deviceHeaders).forEach(([key, value]) => {
        config.headers.set(key, value);
      });
    } catch {
      // identificação do aparelho nunca pode bloquear a requisição
    }

    // Não adicionar token em rotas públicas
    if (!isPublicRoute(config.url)) {
      const token = await getAccessToken();
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
    }

    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// ============================================
// INTERCEPTOR DE RESPONSE
// ============================================

/**
 * Interceptor de response: trata erros e renova token automaticamente
 */
api.interceptors.response.use(
  (response) => {
    // Resposta bem-sucedida
    return response;
  },
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };

    // Se não houver config ou já tentou retry, rejeita
    if (!originalRequest) {
      return Promise.reject(error);
    }

    if (error.response?.status === 403 && (error.response?.data as any)?.code === PASSWORD_CHANGE_REQUIRED) {
      emitPasswordChangeRequired();
      return Promise.reject(error);
    }

    if (error.response?.status === 403 && (error.response?.data as any)?.code === TERMS_ACCEPTANCE_REQUIRED) {
      emitTermsAcceptanceRequired();
      return Promise.reject(error);
    }

    // Se o erro for 401 (Unauthorized) e não for uma tentativa de retry
    if (error.response?.status === 401 && !originalRequest._retry) {
      // Se for a rota de refresh, não tenta novamente
      if (originalRequest.url?.includes('/auth/refresh')) {
        await clearTokens();
        emitAuthFailure();
        return Promise.reject(error);
      }

      // Rotas públicas (login, 2FA, registro...): o 401 é "credencial inválida",
      // não sessão expirada. Devolve o erro original para a tela mostrar a
      // mensagem da API em vez de tentar um refresh sem sessão.
      if (isPublicRoute(originalRequest.url)) {
        return Promise.reject(error);
      }

      // Se já está fazendo refresh, adiciona à fila
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        })
          .then((token) => {
            originalRequest.headers.Authorization = `Bearer ${token}`;
            return api(originalRequest);
          })
          .catch((err) => {
            return Promise.reject(err);
          });
      }

      // Renovação falhou há pouco por motivo temporário: não tenta de novo
      // antes da hora (a sessão continua; a tela mostra o erro e o usuário
      // pode repetir depois)
      if (Date.now() < refreshBlockedUntil) {
        return Promise.reject(lastTemporaryRefreshError ?? error);
      }

      originalRequest._retry = true;
      isRefreshing = true;

      try {
        const refreshToken = await getRefreshToken();

        if (!refreshToken) {
          throw new Error('No refresh token available');
        }

        // Tenta renovar o token (com os cabeçalhos de dispositivo — o backend
        // pode vincular o refresh token ao aparelho). O axios global não tem
        // prazo: sem este, um servidor travado prenderia todas as telas na fila
        // (o tempo esgotado cai no ramo temporário abaixo e libera a fila).
        const response = await axios.post(
          `${API_URL}/auth/refresh`,
          { refreshToken },
          { headers: await getDeviceHeaders(), timeout: 15000 },
        );

        const { accessToken: newAccessToken, refreshToken: newRefreshToken } = response.data ?? {};
        if (typeof newAccessToken !== 'string' || !newAccessToken) {
          // Resposta fora do contrato: problema do servidor, não da sessão
          throw new AxiosError('Resposta de renovação sem token de acesso', 'ERR_BAD_RESPONSE', originalRequest);
        }

        // Salva os novos tokens (sem refresh novo na resposta, segue o atual)
        await saveTokens(newAccessToken, typeof newRefreshToken === 'string' && newRefreshToken ? newRefreshToken : refreshToken);
        refreshBlockedUntil = 0;
        lastTemporaryRefreshError = null;

        // Processa a fila de requisições que estavam esperando
        processQueue(null, newAccessToken);

        // Refaz a requisição original com o novo token
        originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
        return api(originalRequest);
      } catch (refreshError) {
        // Só desloga quando o SERVIDOR recusa o refresh (401/403: token
        // inválido, expirado, revogado) ou não há refresh token guardado.
        // Limite (429), servidor com problema (5xx), tempo esgotado ou falha de
        // REDE são TEMPORÁRIOS: mantém os tokens, não desloga e tenta de novo
        // depois (respeitando o Retry-After) — o app segue com o cache offline.
        const status = axios.isAxiosError(refreshError) ? refreshError.response?.status : undefined;
        const sessionRejected = status === 401 || status === 403 || !axios.isAxiosError(refreshError);
        if (sessionRejected) {
          const ended = sessionEndedError(originalRequest);
          processQueue(ended, null);
          refreshBlockedUntil = 0;
          lastTemporaryRefreshError = null;
          await clearTokens();
          emitAuthFailure();
          return Promise.reject(ended);
        }
        processQueue(refreshError, null);
        const waitSeconds = getRetryAfterSeconds(refreshError) ?? TEMPORARY_REFRESH_BACKOFF_SECONDS;
        refreshBlockedUntil = Date.now() + waitSeconds * 1000;
        lastTemporaryRefreshError = refreshError;
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }

    // Para outros erros, apenas rejeita
    return Promise.reject(error);
  }
);

// ============================================
// TIPOS DE ERRO
// ============================================

export interface ApiError {
  message: string;
  statusCode: number;
  error?: string;
  /** Id da requisição (corpo do erro e cabeçalho X-Request-Id) */
  requestId?: string;
}

/** requestId do erro: corpo da resposta ou cabeçalho X-Request-Id. */
export const requestIdOf = (error: unknown): string | null => {
  if (!axios.isAxiosError(error) || !error.response) return null;
  const fromBody = (error.response.data as { requestId?: unknown } | undefined)?.requestId;
  if (typeof fromBody === 'string' && fromBody) return fromBody;
  const headers: any = error.response.headers;
  const fromHeader = typeof headers?.get === 'function' ? headers.get('x-request-id') : headers?.['x-request-id'];
  return typeof fromHeader === 'string' && fromHeader ? fromHeader : null;
};

/**
 * Anexa "(código abcd1234)" — os 8 primeiros caracteres do requestId. Se a
 * mensagem do servidor já traz o id inteiro ("informe o código …"), encurta
 * no lugar em vez de repetir.
 */
const withRequestCode = (message: string, requestId: string | null): string => {
  if (!requestId) return message;
  const short = requestId.slice(0, 8);
  if (message.includes(requestId)) return message.split(requestId).join(short);
  return `${message} (código ${short})`;
};

/**
 * Extrai a mensagem de erro de uma resposta da API
 */
export const getErrorMessage = (error: any): string => {
  if (axios.isAxiosError(error)) {
    const axiosError = error as AxiosError<ApiError>;
    
    // Sem resposta do servidor: frase simples, sem o texto técnico do axios em
    // inglês ("timeout of 30000ms exceeded", "Request aborted") — mesmos
    // casos do describeLoadError das telas
    if (!axiosError.response) {
      if (axiosError.code === 'ECONNABORTED' || axiosError.code === 'ETIMEDOUT') {
        return 'O servidor demorou para responder. Tente de novo em instantes.';
      }
      return 'Sem conexão. Verifique sua internet e tente de novo.';
    }

    // Erro da API
    const apiError = axiosError.response.data;

    // Falha do servidor (5xx): mensagem + código curto do requestId para o
    // suporte achar a requisição no log
    if (axiosError.response.status >= 500) {
      const base =
        typeof apiError?.message === 'string' && apiError.message
          ? apiError.message
          : 'Erro no servidor. Tente novamente em instantes.';
      return withRequestCode(base, requestIdOf(axiosError));
    }

    if (apiError?.message) {
      // Se for array de mensagens (validação)
      if (Array.isArray(apiError.message)) {
        return apiError.message.join(', ');
      }
      return apiError.message;
    }

    // Mensagens padrão por status
    switch (axiosError.response.status) {
      case 400:
        return 'Dados inválidos. Verifique as informações.';
      case 401:
        return 'Sessão expirada. Faça login novamente.';
      case 403:
        return 'Você não tem permissão para esta ação.';
      case 404:
        return 'Recurso não encontrado.';
      case 409:
        return 'Conflito de dados. Este registro já existe.';
      case 429:
        return 'Muitas requisições seguidas. Aguarde um pouco e tente de novo.';
      default:
        return 'Ocorreu um erro. Tente novamente.';
    }
  }

  return 'Ocorreu um erro inesperado.';
};

export default api;
