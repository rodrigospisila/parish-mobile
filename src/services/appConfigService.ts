import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import api from '../config/api';
import { safeSupportEmail, safeSupportWhatsapp, type AppConfig } from '../utils/appVersion';

/** Contato de suporte da última resposta do servidor (sobrevive ao fechar o app) */
const SUPPORT_CONTACT_KEY = '@parish:support-contact';

export interface SupportContact {
  /** null = o servidor não definiu: vale o e-mail embutido no app (config/links) */
  email: string | null;
  /** Só dígitos, com DDD; null = não definido */
  whatsapp: string | null;
}

let supportContact: SupportContact = { email: null, whatsapp: null };
/** Já veio resposta do servidor nesta execução (o guardado não a sobrescreve) */
let supportContactFresh = false;

/**
 * Contato de suporte vindo do servidor. O app da loja não muda de endereço sem
 * versão nova; assim, trocar SUPPORT_EMAIL no servidor vale para todos.
 */
export function getSupportContact(): SupportContact {
  return supportContact;
}

/** Lê o contato guardado da última consulta (na abertura, antes da resposta nova). */
export async function loadSupportContact(): Promise<SupportContact> {
  try {
    const raw = await AsyncStorage.getItem(SUPPORT_CONTACT_KEY);
    if (raw && !supportContactFresh) {
      const saved = JSON.parse(raw);
      supportContact = { email: safeSupportEmail(saved?.email), whatsapp: safeSupportWhatsapp(saved?.whatsapp) };
    }
  } catch {
    // sem armazenamento: segue com a reserva
  }
  return supportContact;
}

function rememberSupportContact(config: AppConfig) {
  supportContact = {
    email: safeSupportEmail(config.supportEmail),
    whatsapp: safeSupportWhatsapp(config.supportWhatsapp),
  };
  supportContactFresh = true;
  AsyncStorage.setItem(SUPPORT_CONTACT_KEY, JSON.stringify(supportContact)).catch(() => undefined);
}

/**
 * GET /public/app-config (contrato C4): versão mínima suportada, versão mais
 * recente, links das lojas e contato de suporte. Rota pública (vai sem token).
 * `platform` pede as versões próprias do iOS ou do Android (servidor antigo
 * ignora). Qualquer falha → null: sem resposta, o app segue normalmente
 * (nunca bloqueia por erro).
 */
export async function getAppConfig(): Promise<AppConfig | null> {
  try {
    const platform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : undefined;
    const { data } = await api.get<AppConfig>('/public/app-config', {
      timeout: 8000,
      ...(platform ? { params: { platform } } : {}),
    });
    if (!data || typeof data !== 'object') return null;
    rememberSupportContact(data);
    return data;
  } catch {
    return null;
  }
}
