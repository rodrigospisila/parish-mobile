/**
 * Paleta de cores do aplicativo Parish — Identidade Visual v2.0
 * Suporte para modo claro (light) e modo escuro (dark).
 *
 * Diretriz da marca:
 *  - No modo escuro, ação = Azul Parish (#0A84FF).
 *  - No modo claro, ação = Azul Santuário (#075AA9).
 *  - Dourado Altar (#D8A83E) só na marca e em destaques especiais.
 *
 * Contraste (WCAG AA, conferido nos dois temas): text, textSecondary,
 * textTertiary, placeholder, success, warning, error, highlight e eventTypes
 * servem como texto (≥ 4,5:1; success/warning/error/swap também sobre o
 * próprio tom + '1F' no cartão); inputBorder é o contorno de controles (≥ 3:1);
 * `border` é só divisória. Botão cheio: primary/highlight + onPrimary,
 * successFill/warningFill/errorFill + onFill. Pílula com cor vinda de dado:
 * texto textOn(cor). Botão desabilitado mantém a própria cor com opacity 0,5
 * (como o Button de components/ui): `disabled` NÃO é fundo de botão — no escuro
 * (#3A4048) com texto branco ele parece um botão ativo. Switch: switchColors.
 */

export const Colors = {
  light: {
    // Cores primárias (ação no claro = Azul Santuário)
    primary: '#075AA9',
    primaryLight: '#0A84FF',
    primaryDark: '#17324D',

    // Marca
    gold: '#D8A83E',
    goldSoft: '#F4E2B3',

    // Cores de fundo
    background: '#F5F7FA',
    surface: '#FFFFFF',
    card: '#FFFFFF',

    // Cores de texto
    text: '#151A20',
    textSecondary: '#52606D',
    textTertiary: '#66727F',
    textInverse: '#FFFFFF',

    // Cores de borda
    border: '#D8DEE6',
    borderLight: '#E9EDF2',
    // Contorno de campo, caixa de seleção, rádio e trilho desligado do Switch (≥ 3:1)
    inputBorder: '#8A96A3',

    // Cores de status/feedback (usáveis como texto: ≥ 4,5:1 no cartão e no fundo)
    success: '#1F7A4A',
    warning: '#8A5800',
    error: '#B83238',
    info: '#2979C8',
    // Avisos de troca de escala
    swap: '#6D43A5',

    // Texto/ícone sobre botão cheio na cor de ação (primary/highlight)
    onPrimary: '#FFFFFF',
    // Botões cheios de status, sempre com texto onFill (≥ 5:1 nos dois temas)
    successFill: '#1F7A4A',
    warningFill: '#8A5800',
    errorFill: '#C53B42',
    onFill: '#FFFFFF',
    switchThumb: '#FFFFFF',

    // Cores específicas de eventos
    eventMissa: '#C53B42',
    eventReuniao: '#2979C8',
    eventAtividade: '#2E9D62',

    // Cores de UI
    tabBar: '#FFFFFF',
    tabBarInactive: '#66727F',
    inputBackground: '#F1F4F8',
    placeholder: '#6B7785',
    disabled: '#C3CBD4',

    // Overlay e Modal
    overlay: 'rgba(11, 28, 44, 0.5)',
    modalBackground: '#FFFFFF',

    // Cores de destaque (azul de destaque legível como texto + Azul suave)
    highlight: '#0866C6',
    highlightLight: '#EAF4FF',

    // Cor por tipo de evento (texto no cartão ≥ 4,5:1; texto da pílula: textOn(cor))
    eventTypes: {
      MASS: '#C62828',
      SACRAMENT: '#7B1FA2',
      PASTORAL_MEETING: '#1565C0',
      PASTORAL_ACTIVITY: '#2A7030',
      COMMUNITY_EVENT: '#A04A06',
      RETREAT: '#00737D',
      FORMATION: '#5E35B1',
      VISITATION: '#6D4C41',
      OTHER: '#616161',
    },
  },

  dark: {
    // Cores primárias (ação no escuro = Azul Parish)
    primary: '#0A84FF',
    primaryLight: '#4DA3FF',
    primaryDark: '#075AA9',

    // Marca
    gold: '#D8A83E',
    goldSoft: '#3A2F14',

    // Cores de fundo
    background: '#090B0E',
    surface: '#171A1F',
    card: '#24282E',

    // Cores de texto
    text: '#F7F9FB',
    textSecondary: '#AEB6C1',
    textTertiary: '#8A929E',
    textInverse: '#000000',

    // Cores de borda
    border: '#2C333B',
    borderLight: '#24282E',
    inputBorder: '#6B7480',

    // Cores de status/feedback: tons claros para TEXTO (≥ 4,5:1 no cartão e no
    // fundo tingido + '1F'); fundo cheio de status usa *Fill + onFill
    success: '#35C36E',
    warning: '#E3B24A',
    error: '#F07A7F',
    info: '#5AA9EC',
    swap: '#B79AE0',

    // No escuro a ação é o Azul Parish (#0A84FF): texto preto (5,8:1); branco daria 3,6:1
    onPrimary: '#000000',
    successFill: '#1F7A4A',
    warningFill: '#8A5800',
    errorFill: '#C53B42',
    onFill: '#FFFFFF',
    switchThumb: '#FFFFFF',

    // Cores específicas de eventos
    eventMissa: '#E1565C',
    eventReuniao: '#5AA9EC',
    eventAtividade: '#35C36E',

    // Cores de UI
    tabBar: '#171A1F',
    tabBarInactive: '#8A929E',
    inputBackground: '#24282E',
    placeholder: '#8A929E',
    disabled: '#3A4048',

    // Overlay e Modal
    overlay: 'rgba(0, 0, 0, 0.7)',
    modalBackground: '#24282E',

    // Cores de destaque
    highlight: '#0A84FF',
    highlightLight: '#12324E',

    eventTypes: {
      MASS: '#EF9A9A',
      SACRAMENT: '#CE93D8',
      PASTORAL_MEETING: '#64B5F6',
      PASTORAL_ACTIVITY: '#81C784',
      COMMUNITY_EVENT: '#FFB74D',
      RETREAT: '#4DD0E1',
      FORMATION: '#B39DDB',
      VISITATION: '#BCAAA4',
      OTHER: '#BDBDBD',
    },
  },
};

/** Fundo da abertura (splash do app.json) — usado enquanto o tema ainda não carregou */
export const SPLASH_BACKGROUND = '#0B1C2C';

const DARK_TEXT = '#151A20';
const LIGHT_TEXT = '#FFFFFF';

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Cor de texto (branco ou quase preto) com mais contraste sobre um fundo sólido
 * em hex de 6 dígitos — para pílulas e selos cuja cor vem de dado (ex.: tipo de evento).
 */
export function textOn(background: string): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(background)) return LIGHT_TEXT;
  const l = luminance(background);
  const withLight = 1.05 / (l + 0.05);
  const withDark = (l + 0.05) / (luminance(DARK_TEXT) + 0.05);
  return withLight >= withDark ? LIGHT_TEXT : DARK_TEXT;
}

// Tipo para as cores do tema
export type ThemeColors = typeof Colors.light;

// Tipo para o nome do tema
export type ThemeName = 'light' | 'dark' | 'system';
