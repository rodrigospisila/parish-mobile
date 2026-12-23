import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import { Platform } from 'react-native';
import api, {
  USE_MOCK,
  getDeviceHeaders,
  saveTokens,
  saveUser,
  clearTokens,
  getErrorMessage,
  getRetryAfterSeconds,
  getAccessToken,
  getRefreshToken,
} from '../config/api';
import { clearWriteQueue } from '../utils/offlineQueue';
import { cancelAllNotifications } from './notificationService';
import { biometricService } from './biometricService';

/** Último push token registrado por este aparelho (para desligá-lo no logout) */
const PUSH_TOKEN_KEY = '@parish:push_token';

/** Último login (e-mail ou celular) usado neste aparelho — nunca a senha */
export const LAST_LOGIN_KEY = '@parish:lastLogin';
/** Chave antiga (só e-mail), lida uma vez para quem já tinha entrado */
export const LEGACY_LAST_EMAIL_KEY = '@parish:lastLoginEmail';

/**
 * Dados locais da conta que NÃO podem passar para a próxima pessoa que entrar
 * neste aparelho (B24): ações pendentes da fila offline e lembretes locais.
 */
export const clearAccountLocalData = async (): Promise<void> => {
  await Promise.all([
    clearWriteQueue(),
    cancelAllNotifications(),
    AsyncStorage.removeItem(PUSH_TOKEN_KEY).catch(() => {}),
  ]);
};

/**
 * Erro com o status HTTP junto (0 = sem resposta do servidor), para a tela
 * escolher a mensagem. Em 429, `retryAfter` traz o Retry-After (segundos);
 * `code` é o código estável do servidor, quando houver (ex.: TWO_FACTOR_LOCKED).
 */
export type AuthFailure = Error & { status: number; retryAfter?: number; code?: string };
const authFailure = (error: any): AuthFailure => {
  const status = Number(error?.response?.status) || 0;
  const retryAfter = status === 429 ? getRetryAfterSeconds(error) : null;
  const code = error?.response?.data?.code;
  return Object.assign(new Error(getErrorMessage(error)), {
    status,
    ...(retryAfter !== null ? { retryAfter } : {}),
    ...(typeof code === 'string' && code ? { code } : {}),
  });
};

/** Prazo de cada chamada do aviso de saída (o padrão da API é 30 s) */
const LOGOUT_TIMEOUT_MS = 8000;

/**
 * Encerra no servidor a sessão deste aparelho e desliga o push dele, com os
 * tokens lidos antes de apagá-los. Vai fora da instância `api`: o interceptor
 * não teria mais token para anexar e um 401 viraria "sessão terminou". Access
 * token vencido: renova uma vez com o refresh e repete.
 */
const notifyServerLogout = async (
  accessToken: string,
  refreshToken: string | null,
  pushToken: string | null,
): Promise<void> => {
  const baseURL = api.defaults.baseURL;
  const deviceHeaders = await getDeviceHeaders();
  const post = (token: string, currentRefresh: string | null) =>
    axios.post(
      `${baseURL}/auth/logout`,
      { ...(currentRefresh ? { refreshToken: currentRefresh } : {}), ...(pushToken ? { pushToken } : {}) },
      { headers: { ...deviceHeaders, Authorization: `Bearer ${token}` }, timeout: LOGOUT_TIMEOUT_MS },
    );

  try {
    await post(accessToken, refreshToken);
    return;
  } catch (error) {
    if (!refreshToken || !axios.isAxiosError(error) || error.response?.status !== 401) return;
  }
  const refreshed = await axios.post(
    `${baseURL}/auth/refresh`,
    { refreshToken },
    { headers: deviceHeaders, timeout: LOGOUT_TIMEOUT_MS },
  );
  const { accessToken: freshAccess, refreshToken: freshRefresh } = refreshed.data ?? {};
  if (typeof freshAccess !== 'string' || !freshAccess) return;
  await post(freshAccess, typeof freshRefresh === 'string' && freshRefresh ? freshRefresh : refreshToken);
};

// ============================================
// TIPOS
// ============================================

/**
 * Roles de usuário (corresponde ao enum UserRole do backend)
 */
export type UserRole = 
  | 'SYSTEM_ADMIN'
  | 'DIOCESAN_ADMIN'
  | 'PARISH_ADMIN'
  | 'COMMUNITY_COORDINATOR'
  | 'PASTORAL_COORDINATOR'
  | 'VOLUNTEER'
  | 'SECRETARY'
  | 'CATECHIST'
  | 'MINISTER'
  | 'FAITHFUL';

/**
 * Usuário retornado pela API
 */
export interface UserPastoral {
  id: string;
  name: string;
  communityId: string;
  role: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  phone?: string;
  role: UserRole;
  isActive: boolean;
  forcePasswordChange?: boolean;
  dioceseId?: string;
  parishId?: string;
  /**
   * Comunidade do usuário. No gestor sem comunidade de escopo (PARISH_ADMIN,
   * DIOCESAN_ADMIN...), o backend novo devolve a comunidade de FÉ (só exibição).
   */
  communityId?: string;
  /** Comunidade de ESCOPO gravada (backend novo; ausente no servidor antigo) */
  scopeCommunityId?: string | null;
  // Escopo resolvido (nomes) retornado por /users/me
  diocese?: { id: string; name: string };
  parish?: { id: string; name: string };
  community?: { id: string; name: string };
  createdAt: string;
  /** IDs das pastorais da comunidade em que o usuário é membro ativo */
  pastoralIds?: string[];
  /** Pastorais que o usuário COORDENA (backend novo) — só elas dão gestão */
  coordinatedPastoralIds?: string[];
  pastorals?: UserPastoral[];
  /** Segundo fator (TOTP) ativo — governança de acesso (D4.7) */
  twoFactorEnabled?: boolean;
}

/**
 * Resposta do login/registro
 */
export interface AuthResponse {
  user: User;
  accessToken: string;
  refreshToken: string;
  /** true quando é o primeiro acesso da conta neste aparelho */
  newDevice?: boolean;
}

/**
 * Resposta do login quando a conta tem 2FA ativo: o servidor NÃO emite tokens;
 * o app precisa concluir com o código do autenticador (POST /auth/2fa/login).
 */
export interface TwoFactorChallenge {
  requiresTwoFactor: true;
  challengeToken: string;
  user: Pick<User, 'id' | 'email' | 'name'>;
}

export type LoginResult = AuthResponse | TwoFactorChallenge;

export const isTwoFactorChallenge = (result: LoginResult): result is TwoFactorChallenge =>
  (result as TwoFactorChallenge).requiresTwoFactor === true;

/**
 * Dados para login
 */
/** Login por e-mail OU celular (o backend aceita um dos dois) */
export type LoginData =
  | { email: string; phone?: never; password: string }
  | { phone: string; email?: never; password: string };

/**
 * Dados para registro
 */
export interface RegisterData {
  email: string;
  password: string;
  name: string;
  phone?: string;
  verifiedPhoneToken?: string;
  /** Aceite dos Termos de uso e da Política de Privacidade (LGPD) no cadastro */
  consentGiven?: boolean;
  role?: UserRole;
  dioceseId?: string;
  parishId?: string;
  communityId?: string;
}

/**
 * Dados para atualizar usuário
 */
export interface UpdateUserData {
  name?: string;
  phone?: string;
  communityId?: string;
  parishId?: string;
  dioceseId?: string;
}

// ============================================
// CONFIGURAÇÃO DE AMBIENTE
// ============================================

// USE_MOCK vem de config/api: só em desenvolvimento (__DEV__) — um build de
// produção com a env herdada por engano NUNCA aceita as credenciais fictícias

// ============================================
// MOCK DATA (para desenvolvimento sem backend)
// ============================================

// Contas fictícias (domínio .test reservado): não correspondem a ninguém real
const mockUsers: Record<string, { user: User; password: string }> = {
  'coordenador@exemplo.test': {
    password: 'senha-ficticia',
    user: {
      id: 'mock-user-1',
      email: 'coordenador@exemplo.test',
      name: 'Administrador',
      phone: '11999999999',
      role: 'COMMUNITY_COORDINATOR',
      isActive: true,
      communityId: 'mock-community-1',
      createdAt: new Date().toISOString(),
    },
  },
  'fiel@exemplo.test': {
    password: 'senha-ficticia',
    user: {
      id: 'mock-user-2',
      email: 'fiel@exemplo.test',
      name: 'Usuário Teste',
      phone: '11988888888',
      role: 'FAITHFUL',
      isActive: true,
      communityId: undefined,
      createdAt: new Date().toISOString(),
    },
  },
};

// ============================================
// SERVIÇO DE AUTENTICAÇÃO
// ============================================

export const authService = {
  /**
   * Realiza login do usuário.
   * Pode devolver um desafio de segundo fator (sem tokens) — nesse caso nada
   * é salvo e o chamador deve concluir com `loginWithTwoFactor`.
   */
  async login(data: LoginData): Promise<LoginResult> {
    // Modo Mock
    if (USE_MOCK) {
      return mockLogin(data);
    }

    // Chamada real para a API
    try {
      const response = await api.post<LoginResult>('/auth/login', data);

      if (isTwoFactorChallenge(response.data)) {
        return response.data;
      }

      const { user, accessToken, refreshToken } = response.data;

      // Salva os tokens e usuário no AsyncStorage
      await saveTokens(accessToken, refreshToken);
      await saveUser(user);

      return response.data;
    } catch (error) {
      throw authFailure(error);
    }
  },

  /**
   * Segunda etapa do login (2FA): código do autenticador ou de recuperação.
   * 401 = código inválido ou desafio expirado (5 min).
   */
  async loginWithTwoFactor(challengeToken: string, code: string): Promise<AuthResponse> {
    if (USE_MOCK) {
      throw new Error('Segundo fator não disponível no modo Mock');
    }

    try {
      const response = await api.post<AuthResponse>('/auth/2fa/login', {
        challengeToken,
        code: code.trim(),
      });
      const { user, accessToken, refreshToken } = response.data;

      await saveTokens(accessToken, refreshToken);
      await saveUser(user);

      return response.data;
    } catch (error) {
      throw authFailure(error);
    }
  },

  /**
   * Registra um novo usuário
   */
  async register(data: RegisterData): Promise<AuthResponse> {
    // Modo Mock
    if (USE_MOCK) {
      return mockRegister(data);
    }

    // Chamada real para a API
    try {
      const response = await api.post<AuthResponse>('/auth/register', data);
      const { user, accessToken, refreshToken } = response.data;

      // Salva os tokens e usuário no AsyncStorage
      await saveTokens(accessToken, refreshToken);
      await saveUser(user);

      return response.data;
    } catch (error) {
      throw authFailure(error);
    }
  },

  /**
   * Solicita a recuperação de senha (envia código por SMS/e-mail).
   * A resposta é sempre genérica (não revela se a conta existe).
   */
  async forgotPassword(params: { email?: string; phone?: string }): Promise<string> {
    try {
      const response = await api.post<{ message: string }>('/auth/forgot-password', params);
      return response.data.message;
    } catch (error) {
      throw authFailure(error);
    }
  },

  /**
   * Redefine a senha usando o código recebido.
   */
  async resetPassword(token: string, newPassword: string): Promise<string> {
    try {
      const response = await api.post<{ message: string }>('/auth/reset-password', {
        token,
        newPassword,
      });
      return response.data.message;
    } catch (error) {
      throw authFailure(error);
    }
  },

  /**
   * Sai DESTE aparelho: o servidor encerra só esta sessão (os outros aparelhos
   * seguem logados) e desliga o push deste aparelho na conta. Fila offline e
   * lembretes locais são apagados — não passam para a próxima conta.
   */
  async logout(): Promise<void> {
    // Modo Mock
    if (USE_MOCK) {
      await clearTokens();
      await clearAccountLocalData();
      return;
    }

    // Limpa o aparelho primeiro e avisa o servidor em segundo plano: com sinal
    // fraco (dentro da igreja) "Sair" não pode ficar parado esperando a resposta.
    // Se o aviso falhar, o servidor tira o push desta conta quando a próxima
    // conta registrar o mesmo aparelho.
    const [accessToken, refreshToken, pushToken] = await Promise.all([
      getAccessToken(),
      getRefreshToken(),
      AsyncStorage.getItem(PUSH_TOKEN_KEY).catch(() => null),
    ]);
    await clearTokens();
    await clearAccountLocalData();
    if (accessToken) {
      notifyServerLogout(accessToken, refreshToken, pushToken).catch(() => undefined);
    }
  },

  /** "Sair de todos os aparelhos": encerra todas as sessões da conta, inclusive esta. */
  async logoutAllDevices(): Promise<void> {
    if (USE_MOCK) {
      await clearTokens();
      await clearAccountLocalData();
      return;
    }
    try {
      await api.post('/auth/logout-all');
    } catch (error) {
      throw authFailure(error);
    }
    await clearTokens();
    await clearAccountLocalData();
  },

  /**
   * Troca a senha da própria conta. O servidor encerra as sessões dos outros
   * aparelhos; a deste segue (o próximo pedido renova o token sozinho).
   */
  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    if (USE_MOCK) return;
    try {
      await api.post(`/users/${userId}/change-password`, { currentPassword, newPassword });
    } catch (error) {
      throw authFailure(error);
    }
  },

  /** Confere a senha da conta logada SEM abrir outra sessão (ex.: ativar a biometria). */
  async verifyPassword(password: string): Promise<void> {
    if (USE_MOCK) return;
    try {
      await api.post('/auth/password/verify', { password });
    } catch (error) {
      throw authFailure(error);
    }
  },

  /**
   * Exclui DEFINITIVAMENTE a conta do usuário logado (autoatendimento —
   * exigido pela App Store e pela LGPD). Em caso de sucesso, o chamador deve
   * encerrar a sessão local (signOut) para voltar à tela de login.
   */
  async deleteAccount(password: string): Promise<void> {
    if (USE_MOCK) {
      return;
    }
    // O backend exige a senha atual (R2#25): só o token não basta para apagar a conta
    await api.delete('/users/me', { data: { password } });
    // A conta não existe mais: a senha guardada para Face ID/digital e o login
    // salvo saem do aparelho (senão o login ofereceria entrar numa conta apagada).
    // Os tokens também: o servidor já encerrou as sessões, e o signOut seguinte
    // não deve chamar a API com eles (o 401 viraria "Sua sessão terminou").
    await Promise.allSettled([
      biometricService.disable(),
      AsyncStorage.multiRemove([LAST_LOGIN_KEY, LEGACY_LAST_EMAIL_KEY]),
      clearTokens(),
    ]);
  },

  /**
   * Depois de trocar o e-mail ou o celular da conta (Perfil › Meus dados): o
   * login lembrado na tela de entrada e o da biometria passam para o dado novo,
   * quando eram o dado que mudou. `password` é a senha que a troca conferiu.
   * Nunca lança: a troca já deu certo no servidor.
   */
  async loginChanged(changed: { email?: string; phone?: string }, password: string): Promise<void> {
    try {
      const saved =
        (await AsyncStorage.getItem(LAST_LOGIN_KEY)) ?? (await AsyncStorage.getItem(LEGACY_LAST_EMAIL_KEY));
      const next = saved ? (saved.includes('@') ? changed.email : changed.phone) : undefined;
      if (next) await AsyncStorage.setItem(LAST_LOGIN_KEY, next);
    } catch {
      // o login lembrado é só conveniência
    }
    await biometricService.updateLogin(changed, password).catch(() => undefined);
  },

  /**
   * Registra (ou limpa, com null) o token de push notification do dispositivo
   * no usuário logado. Best-effort: falha aqui nunca deve travar login/logout.
   */
  async registerPushToken(pushToken: string | null): Promise<void> {
    if (USE_MOCK) {
      return;
    }

    try {
      // A plataforma deixa o servidor poupar o iPhone do push do dízimo (TITHE_HIDDEN)
      const platform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : undefined;
      await api.patch('/users/me/push-token', { pushToken, ...(platform ? { platform } : {}) });
      // Guardado para o logout desligar exatamente este aparelho
      if (pushToken) await AsyncStorage.setItem(PUSH_TOKEN_KEY, pushToken).catch(() => {});
      else await AsyncStorage.removeItem(PUSH_TOKEN_KEY).catch(() => {});
    } catch (error) {
      console.warn('Erro ao registrar push token:', error);
    }
  },

  /**
   * Renova o token de acesso
   */
  async refreshToken(refreshToken: string): Promise<{ accessToken: string; refreshToken: string }> {
    // Modo Mock
    if (USE_MOCK) {
      return {
        accessToken: 'mock-access-token-refreshed',
        refreshToken: 'mock-refresh-token-refreshed',
      };
    }

    // Chamada real para a API
    try {
      const response = await api.post('/auth/refresh', { refreshToken });
      const { accessToken: newAccessToken, refreshToken: newRefreshToken } = response.data;

      // Salva os novos tokens
      await saveTokens(newAccessToken, newRefreshToken);

      return response.data;
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },

  /**
   * Envia código OTP por SMS para o celular informado
   */
  async sendOtp(phone: string): Promise<void> {
    try {
      await api.post('/auth/otp/send', { phone });
    } catch (error) {
      throw authFailure(error);
    }
  },

  /**
   * Verifica o código OTP e retorna o token de celular verificado
   */
  async verifyOtp(phone: string, code: string): Promise<string> {
    try {
      const response = await api.post<{ verifiedPhoneToken: string }>('/auth/otp/verify', { phone, code });
      return response.data.verifiedPhoneToken;
    } catch (error) {
      throw authFailure(error);
    }
  },

  /**
   * Atualiza a comunidade do usuário
   * Usa o endpoint /users/me/community que permite qualquer usuário autenticado
   * atualizar sua própria comunidade (usado no fluxo de onboarding)
   */
  async updateCommunity(userId: string, communityId: string, consentGiven?: boolean): Promise<User> {
    // Modo Mock
    if (USE_MOCK) {
      return mockUpdateCommunity(userId, communityId);
    }

    // Chamada real para a API - usa endpoint específico para atualizar própria comunidade
    try {
      const response = await api.patch<User>('/users/me/community', { communityId, consentGiven });

      // Atualiza o usuário no AsyncStorage
      await saveUser(response.data);
      
      return response.data;
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },

  /**
   * Obtém os dados do usuário atual
   */
  async getCurrentUser(): Promise<User> {
    // Modo Mock
    if (USE_MOCK) {
      throw new Error('Usuário não encontrado (Mock)');
    }

    // Chamada real para a API
    try {
      const response = await api.get<User>('/users/me');
      
      // Atualiza o usuário no AsyncStorage
      await saveUser(response.data);
      
      return response.data;
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },

  /**
   * Atualiza os dados do usuário
   */
  async updateUser(userId: string, data: UpdateUserData): Promise<User> {
    // Modo Mock
    if (USE_MOCK) {
      throw new Error('Não implementado (Mock)');
    }

    // Chamada real para a API
    try {
      const response = await api.patch<User>(`/users/${userId}`, data);
      
      // Atualiza o usuário no AsyncStorage
      await saveUser(response.data);
      
      return response.data;
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },
};

// ============================================
// FUNÇÕES MOCK
// ============================================

async function mockLogin(data: LoginData): Promise<AuthResponse> {
  // Simula delay de rede
  await new Promise((resolve) => setTimeout(resolve, 500));

  const mockUser = data.email ? mockUsers[data.email] : undefined;

  if (!mockUser || mockUser.password !== data.password) {
    throw new Error('Credenciais inválidas');
  }

  const response: AuthResponse = {
    user: mockUser.user,
    accessToken: 'mock-access-token',
    refreshToken: 'mock-refresh-token',
  };

  // Salva no AsyncStorage (mesmo no mock)
  await saveTokens(response.accessToken, response.refreshToken);
  await saveUser(response.user);

  return response;
}

async function mockRegister(data: RegisterData): Promise<AuthResponse> {
  // Simula delay de rede
  await new Promise((resolve) => setTimeout(resolve, 500));

  // Verifica se o email já existe
  if (mockUsers[data.email]) {
    throw new Error('Email já cadastrado');
  }

  const newUser: User = {
    id: `mock-user-${Date.now()}`,
    email: data.email,
    name: data.name,
    phone: data.phone,
    role: data.role || 'FAITHFUL',
    isActive: true,
    communityId: data.communityId,
    createdAt: new Date().toISOString(),
  };

  const response: AuthResponse = {
    user: newUser,
    accessToken: 'mock-access-token-new',
    refreshToken: 'mock-refresh-token-new',
  };

  // Salva no AsyncStorage (mesmo no mock)
  await saveTokens(response.accessToken, response.refreshToken);
  await saveUser(response.user);

  return response;
}

async function mockUpdateCommunity(userId: string, communityId: string): Promise<User> {
  // Simula delay de rede
  await new Promise((resolve) => setTimeout(resolve, 300));

  // Busca o usuário mock pelo ID
  const userEntry = Object.values(mockUsers).find((entry) => entry.user.id === userId);

  if (!userEntry) {
    throw new Error('Usuário não encontrado');
  }

  // Atualiza a comunidade
  userEntry.user.communityId = communityId;

  // Salva no AsyncStorage
  await saveUser(userEntry.user);

  return userEntry.user;
}

export default authService;
