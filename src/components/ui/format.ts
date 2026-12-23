import { differenceInCalendarDays, format, isSameYear, isToday, isYesterday } from 'date-fns';

/**
 * Valor em reais no padrão brasileiro, com separador de milhar:
 * 1500 → "R$ 1.500,00"; -12345.6 → "-R$ 12.345,60". Sem Intl (mesmo resultado
 * em qualquer motor JS do aparelho).
 */
export function formatBRL(value: number): string {
  if (!Number.isFinite(value)) return 'R$ 0,00';
  const [integer, cents] = Math.abs(value).toFixed(2).split('.');
  const withThousands = integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const negative = value < 0 && `${integer}${cents}` !== '000';
  return `${negative ? '-' : ''}R$ ${withThousands},${cents}`;
}

/**
 * Quando algo aconteceu, para avisos e listas de mensagens: "Hoje, 14:30",
 * "Ontem, 09:10", "há 3 dias", "12/11" (este ano) ou "12/11/2025" (outro ano).
 * Data inválida → ''.
 */
export function formatRelativeDate(value: string | number | Date, now: Date = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (isToday(date)) return `Hoje, ${format(date, 'HH:mm')}`;
  if (isYesterday(date)) return `Ontem, ${format(date, 'HH:mm')}`;
  const days = differenceInCalendarDays(now, date);
  if (days > 1 && days < 7) return `há ${days} dias`;
  return format(date, isSameYear(date, now) ? 'dd/MM' : 'dd/MM/yyyy');
}
