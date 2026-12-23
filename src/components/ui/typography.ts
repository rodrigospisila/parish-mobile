/**
 * Escala de tamanhos de letra do app (pt; acompanha a fonte do sistema). O
 * público lê no celular e muitas vezes tem vista cansada: nada abaixo de
 * `badge`, e texto que a pessoa precisa LER (instrução, legenda, metadado,
 * aviso, código Pix) fica em `caption` ou acima.
 */
export const FONT_SIZE = {
  /** Selo/etiqueta curta (1 a 3 palavras, ex.: "Pago", "Hoje"). Mínimo do app */
  badge: 12,
  /** Metadado e legenda: data, local, contagem, rodapé de cartão, dia da semana */
  caption: 13,
  /** Texto de apoio: instrução, aviso dentro de cartão, descrição */
  small: 14,
  /** Corpo de texto */
  body: 15,
  /** Item de lista e texto de botão */
  large: 16,
  /** Título de seção / de folha */
  title: 18,
} as const;

export type FontSizeToken = keyof typeof FONT_SIZE;
