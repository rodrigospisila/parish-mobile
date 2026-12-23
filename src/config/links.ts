/**
 * Endereços externos configuráveis por env (Onda 1 — suporte e domínio ainda
 * não existem; o Rodrigo vai criar). Nada de domínio inventado: sem env, valem
 * os padrões abaixo.
 *
 * As envs EXPO_PUBLIC_* são embutidas no bundle na hora do build/OTA, por isso
 * o acesso é sempre literal (`process.env.EXPO_PUBLIC_...`).
 */
import { Alert, Linking } from 'react-native';
import type { ChoiceOption } from '../components/ui';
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

/** Celular brasileiro (DDD + 9 + 8 números), sem o 55: telefone fixo não tem WhatsApp */
const mobileDigits = (phone: string): string | null => {
  const digits = phone.replace(/\D/g, '');
  const local = digits.length > 11 && digits.startsWith('55') ? digits.slice(2) : digits;
  return local.length === 11 && local[2] === '9' ? local : null;
};

/** Abre o app de contato; se não houver (ex.: sem app de e-mail), mostra o dado para anotar */
const openContactUrl = (url: string, fallback: string) => () =>
  void Linking.openURL(url).catch(() => Alert.alert('Falar com a secretaria', fallback));

/**
 * Opções de "Falar com a secretaria" para o `ChoiceSheet`: WhatsApp só quando o
 * telefone é celular, ligação quando há telefone e e-mail quando há e-mail.
 */
export const parishContactOptions = (contact: ParishContact): ChoiceOption[] => {
  const options: ChoiceOption[] = [];
  if (contact.phone) {
    const phone = contact.phone;
    const mobile = mobileDigits(phone);
    if (mobile) {
      options.push({
        label: 'WhatsApp',
        icon: 'whatsapp',
        onPress: openContactUrl(`https://wa.me/55${mobile}`, `Não foi possível abrir o WhatsApp. O número da secretaria é ${phone}.`),
      });
    }
    options.push({
      label: 'Ligar',
      icon: 'phone',
      onPress: openContactUrl(`tel:${phone.replace(/[^\d+]/g, '')}`, `Ligue para a secretaria: ${phone}.`),
    });
  }
  if (contact.email) {
    const email = contact.email;
    options.push({
      label: 'E-mail',
      icon: 'envelope',
      onPress: openContactUrl(`mailto:${email}`, `Escreva para a secretaria: ${email}.`),
    });
  }
  return options;
};
