/**
 * Endereços externos configuráveis por env (Onda 1 — suporte e domínio ainda
 * não existem; o Rodrigo vai criar). Nada de domínio inventado: sem env, valem
 * os padrões abaixo.
 *
 * As envs EXPO_PUBLIC_* são embutidas no bundle na hora do build/OTA, por isso
 * o acesso é sempre literal (`process.env.EXPO_PUBLIC_...`).
 */
import { Alert, Linking } from 'react-native';
import { getSupportContact } from '../services/appConfigService';

const DEFAULT_WEB_URL = 'https://parish-web-three.vercel.app';
/** Valor que o produto já usa hoje (web: LegalPages). */
const DEFAULT_SUPPORT_EMAIL = 'suporte@parish.app';

/**
 * Fora do desenvolvimento, só HTTPS público — uma atualização pelo ar
 * publicada com o .env local (ex.: http://localhost:5173) mandaria todo mundo
 * para um endereço que não abre (mesma regra da URL da API).
 */
export const resolveWebUrl = (configured: string | undefined, dev: boolean): string => {
  const url = (configured || '').trim().replace(/\/+$/, '');
  if (!url) return DEFAULT_WEB_URL;
  if (dev) return url;
  const local = /^http:\/\/|\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i;
  return /^https:\/\//i.test(url) && !local.test(url) ? url : DEFAULT_WEB_URL;
};

/** Painel web do Parish (gestão da paróquia, reivindicação, convites). */
export const WEB_URL = resolveWebUrl(process.env.EXPO_PUBLIC_WEB_URL, __DEV__);

const resolveSupportEmail = (configured?: string): string => {
  const email = (configured || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : DEFAULT_SUPPORT_EMAIL;
};

/**
 * E-mail de suporte embutido no app (saas-implantacao-06) — só RESERVA: as
 * telas usam `getSupportEmail()`, que prefere o do servidor.
 */
export const SUPPORT_EMAIL = resolveSupportEmail(process.env.EXPO_PUBLIC_SUPPORT_EMAIL);

/**
 * E-mail de suporte em uso: o do GET /public/app-config (env SUPPORT_EMAIL do
 * servidor, guardado pelo appConfigService) quando válido; senão a reserva.
 * Assim, trocar o endereço no servidor vale para os apps já instalados.
 */
export const getSupportEmail = (): string => getSupportContact().email ?? SUPPORT_EMAIL;

/** Página pública de reivindicação da paróquia no painel web (contrato C1). */
export const claimParishUrl = (parishId: string): string =>
  `${WEB_URL}/reivindicar/${encodeURIComponent(parishId)}`;

/** mailto: do suporte, com assunto e (opcional) corpo já preenchidos. */
export const supportMailto = (subject: string, body?: string): string => {
  const params = [`subject=${encodeURIComponent(subject)}`];
  if (body) params.push(`body=${encodeURIComponent(body)}`);
  return `mailto:${getSupportEmail()}?${params.join('&')}`;
};

export type ParishContact = { phone?: string | null; email?: string | null };

/** Há como falar com a secretaria (telefone ou e-mail da paróquia)? */
export const hasParishContact = (contact?: ParishContact | null): boolean => !!(contact?.phone || contact?.email);

/**
 * "Falar com a secretaria": WhatsApp e ligação quando há telefone; senão e-mail.
 * No máximo 3 botões (o Android não mostra mais que isso num Alert).
 */
export const openParishContact = (contact: ParishContact): void => {
  const options: { text: string; style?: 'cancel'; onPress?: () => void }[] = [];
  if (contact.phone) {
    const phone = contact.phone;
    const digits = phone.replace(/\D/g, '');
    const intl = digits.startsWith('55') ? digits : `55${digits}`;
    options.push({ text: 'WhatsApp', onPress: () => void Linking.openURL(`https://wa.me/${intl}`).catch(() => undefined) });
    options.push({ text: 'Ligar', onPress: () => void Linking.openURL(`tel:${phone}`).catch(() => undefined) });
  } else if (contact.email) {
    const email = contact.email;
    options.push({ text: 'E-mail', onPress: () => void Linking.openURL(`mailto:${email}`).catch(() => undefined) });
  }
  options.push({ text: 'Fechar', style: 'cancel' });
  Alert.alert('Falar com a secretaria', 'Como prefere entrar em contato?', options, { cancelable: true });
};
