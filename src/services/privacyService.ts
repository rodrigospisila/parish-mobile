import api, { getErrorMessage } from '../config/api';

/** Consentimentos granulares do cadastro (LGPD). */
export type ConsentType = 'DATA_PROCESSING' | 'IMAGE_USE' | 'COMMUNICATIONS';

export interface ConsentRow {
  type: ConsentType;
  granted: boolean;
  grantedAt?: string | null;
  revokedAt?: string | null;
  /** true: não há registro e `granted` é o valor padrão aplicado (servidor antigo: ausente) */
  implicit?: boolean;
}

/** Filho/dependente cujo cadastro tem a conta como responsável legal. */
export interface Dependent {
  id: string;
  fullName: string;
  birthDate?: string | null;
}

/** Correção dos próprios dados de acesso (PATCH /users/me). */
export interface MyAccountUpdate {
  name?: string;
  email?: string;
  /** Token de POST /auth/otp/verify para o celular novo */
  verifiedPhoneToken?: string;
  /** Exigida para trocar e-mail ou celular */
  currentPassword?: string;
}

export interface TermsStatus {
  /** true: a conta ainda não aceitou os termos vigentes (servidor antigo: ausente) */
  termsAcceptanceRequired?: boolean;
  termsVersion?: string;
}

/**
 * Privacidade do titular (M3/M4 e B62 da auditoria): aceite dos termos,
 * consentimentos, exportação dos dados. A exclusão da conta segue em
 * authService.deleteAccount.
 */
export const privacyService = {
  async getTermsStatus(): Promise<TermsStatus> {
    const { data } = await api.get('/users/me');
    return { termsAcceptanceRequired: data?.termsAcceptanceRequired, termsVersion: data?.termsVersion };
  },

  async acceptTerms(version?: string): Promise<void> {
    try {
      await api.post('/users/me/accept-terms', version ? { version } : {});
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },

  /**
   * O titular corrige nome, e-mail e celular (LGPD art. 18, III). Servidor
   * antigo, sem a rota (cai no PATCH /users/:id da gestão: 403/404), vira
   * orientação para pedir à secretaria.
   */
  async updateMyAccount(body: MyAccountUpdate): Promise<void> {
    try {
      await api.patch('/users/me', body);
    } catch (error: any) {
      const status = error?.response?.status;
      if (status === 403 || status === 404) {
        throw new Error('Ainda não dá para corrigir por aqui. Peça à secretaria da paróquia para corrigir os seus dados.');
      }
      throw new Error(getErrorMessage(error));
    }
  },

  /** Id do cadastro de membro da conta (null quando não há cadastro). */
  async getMyMemberId(): Promise<string | null> {
    const { data } = await api.get('/users/me');
    return data?.member?.id ?? null;
  },

  async getConsents(memberId: string): Promise<ConsentRow[]> {
    try {
      const { data } = await api.get<ConsentRow[]>(`/members/${memberId}/consents`);
      return Array.isArray(data) ? data : [];
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },

  async setConsent(memberId: string, type: ConsentType, granted: boolean): Promise<void> {
    try {
      await api.put(`/members/${memberId}/consents`, { type, granted });
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },

  /** Cadastros que têm esta conta como responsável (filhos na catequese etc.). */
  async getDependents(): Promise<Dependent[]> {
    const { data } = await api.get<Dependent[]>('/members/me/dependents');
    return Array.isArray(data) ? data : [];
  },

  /**
   * Dados do cadastro de um dependente (/members/:id/export aceita o
   * responsável legal), para o pai ou a mãe baixar e conferir.
   */
  async exportDependentData(memberId: string): Promise<Record<string, unknown>> {
    try {
      const { data } = await api.get(`/members/${memberId}/export`);
      return { exportedAt: data?.exportedAt ?? new Date().toISOString(), member: data?.member ?? null };
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },

  /** Conta (/users/me) + cadastro exportado (/members/:id/export), num só objeto. */
  async exportMyData(memberId: string | null): Promise<Record<string, unknown>> {
    try {
      const [{ data: account }, memberExport] = await Promise.all([
        api.get('/users/me'),
        memberId ? api.get(`/members/${memberId}/export`).then((response) => response.data) : Promise.resolve(null),
      ]);
      return { exportedAt: new Date().toISOString(), account, member: memberExport?.member ?? null };
    } catch (error) {
      throw new Error(getErrorMessage(error));
    }
  },
};
