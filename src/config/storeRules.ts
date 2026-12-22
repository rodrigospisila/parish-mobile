import { Platform } from 'react-native';

/**
 * Regras das lojas que mudam o que o app mostra.
 *
 * DÍZIMO ESCONDIDO NO iOS (decisão do Rodrigo, 10/12/2026, para a primeira
 * submissão à App Store): a Apple restringe arrecadação de doações dentro do
 * app (diretriz 3.2). Enquanto isso não for tratado com a revisão, o iPhone
 * não mostra nenhuma entrada para o dízimo, as telas /tithe e /tithe-agent
 * voltam para o Início e o toque em notificação de dízimo abre a lista de
 * notificações. No Android e no painel web nada muda.
 *
 * Para reativar no iOS: SOMENTE junto com uma versão nova (`version` no
 * app.json) enviada para revisão da Apple, com o dízimo descrito nas notas
 * do revisor. Como o runtimeVersion segue a versão do app (policy
 * "appVersion"), o OTA dessa versão não chega aos binários antigos. NUNCA
 * reativar por OTA na mesma versão: ligar depois da aprovação um recurso que
 * a Apple não revisou contraria as diretrizes 2.3.1 e 3.3.1 e pode tirar o
 * app da loja.
 * Entrada nova para o dízimo precisa consultar esta constante. O app também
 * informa a plataforma ao registrar o token de push (`platform`), para o
 * servidor não mandar aviso do dízimo ao iPhone enquanto ele estiver escondido.
 */
export const TITHE_HIDDEN = Platform.OS === 'ios';

/**
 * Aviso do dízimo (campanha, lembrete, Pix, balancete) que não deve aparecer
 * enquanto o dízimo estiver escondido: `data.kind` começando com "tithe" ou
 * "finance-statement". A central de avisos filtra a lista com isto (o campo
 * `data` vem em GET /notifications/mine).
 */
export function isHiddenTitheNotification(data: unknown): boolean {
  if (!TITHE_HIDDEN || !data || typeof data !== 'object') return false;
  const kind = (data as { kind?: unknown }).kind;
  return typeof kind === 'string' && (kind === 'finance-statement' || kind.startsWith('tithe'));
}
