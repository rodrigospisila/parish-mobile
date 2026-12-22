/**
 * Aviso para a tela de login quando a sessão terminou sem a pessoa tocar em
 * "Sair" (o servidor recusou a renovação: senha trocada em outro aparelho,
 * "Sair de todos os aparelhos", senha redefinida pela secretaria). Fica só em
 * memória e é apagado quando alguém entra de novo.
 */
let sessionEnded = false;

export function markSessionEnded() {
  sessionEnded = true;
}

export function isSessionEnded(): boolean {
  return sessionEnded;
}

export function clearSessionEnded() {
  sessionEnded = false;
}
