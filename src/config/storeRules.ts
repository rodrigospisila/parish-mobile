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
 * Para reativar: trocar para `false`. É só JavaScript, então vale por OTA.
 * Entrada nova para o dízimo precisa consultar esta constante.
 */
export const TITHE_HIDDEN = Platform.OS === 'ios';
