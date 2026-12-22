import React, { useEffect } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import axios from 'axios';
import { format } from 'date-fns';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../../context/ThemeContext';
import { requestIdOf } from '../../config/api';
import { Button } from './Button';
import { MIN_TOUCH } from './touch';

export type LoadErrorKind = 'offline' | 'timeout' | 'server' | 'other';

export type LoadErrorInfo = {
  kind: LoadErrorKind;
  title: string;
  message: string;
};

/**
 * Traduz a falha de uma busca em título + orientação em português simples,
 * sem texto técnico do axios. "Sem conexão" só quando não houve resposta;
 * erro do servidor tem texto próprio (com o código curto do requestId).
 */
export function describeLoadError(error: unknown): LoadErrorInfo {
  if (axios.isAxiosError(error)) {
    if (!error.response) {
      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        return {
          kind: 'timeout',
          title: 'A conexão demorou demais',
          message: 'O servidor pode estar lento ou a internet fraca. Tente de novo em instantes.',
        };
      }
      return {
        kind: 'offline',
        title: 'Sem conexão com a internet',
        message: 'Confira o Wi-Fi ou os dados móveis e tente de novo.',
      };
    }
    if (error.response.status >= 500) {
      const id = requestIdOf(error);
      return {
        kind: 'server',
        title: 'O servidor não respondeu como deveria',
        message: `Tente de novo em instantes.${id ? ` Se continuar, informe o código ${id.slice(0, 8)}.` : ''}`,
      };
    }
  }
  return {
    kind: 'other',
    title: 'Não foi possível carregar',
    message: 'Tente de novo. Se continuar, feche e abra o app.',
  };
}

/**
 * Texto da faixa de "dados salvos" quando a tela mostra o cache depois de uma
 * falha: "Sem conexão" só se não houve resposta; erro do servidor vira "Não foi
 * possível atualizar agora". Sem `error`, só informa a data do dado salvo.
 */
export function describeCachedData(cachedAt: number, error?: unknown): string {
  const when = format(new Date(cachedAt), "dd/MM 'às' HH:mm");
  if (error === undefined) return `Mostrando dados salvos em ${when}.`;
  const kind = describeLoadError(error).kind;
  if (kind === 'offline') return `Sem conexão — mostrando dados salvos em ${when}.`;
  return `Não foi possível atualizar agora — mostrando dados salvos em ${when}.`;
}

const ICON_BY_KIND: Record<LoadErrorKind, string> = {
  offline: 'wifi',
  timeout: 'hourglass-half',
  server: 'exclamation-triangle',
  other: 'exclamation-circle',
};

type StateBoxProps = {
  /** Ocupa a tela toda (padrão) ou só o espaço do bloco, dentro de uma seção */
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
};

/** Carregando: indicador + texto (o leitor de tela anuncia o texto) */
export function LoadingState({ label = 'Carregando…', compact = false, style }: StateBoxProps & { label?: string }) {
  const colors = useColors();
  return (
    <View
      style={[compact ? styles.compact : styles.full, style]}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
    >
      <ActivityIndicator size="large" color={colors.primary} />
      <Text style={[styles.loadingText, { color: colors.textSecondary }]}>{label}</Text>
    </View>
  );
}

export type EmptyStateProps = StateBoxProps & {
  /** Ícone FontAwesome5 */
  icon?: string;
  title: string;
  /** Orientação: o que a pessoa pode fazer, ou por que está vazio */
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
};

/** Vazio com orientação — nunca uma tela em branco */
export function EmptyState({ icon = 'inbox', title, message, actionLabel, onAction, compact = false, style }: EmptyStateProps) {
  const colors = useColors();
  return (
    <View style={[compact ? styles.compact : styles.full, style]}>
      <View style={[styles.iconWrap, { backgroundColor: colors.primary + '1A' }]}>
        <FontAwesome5 name={icon} size={24} color={colors.primary} />
      </View>
      <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
        {title}
      </Text>
      {message ? <Text style={[styles.message, { color: colors.textSecondary }]}>{message}</Text> : null}
      {actionLabel && onAction ? (
        <Button label={actionLabel} onPress={onAction} variant="secondary" size="compact" style={styles.action} />
      ) : null}
    </View>
  );
}

export type ErrorStateProps = StateBoxProps & {
  /** Erro capturado: escolhe o texto (sem internet, servidor, demora) */
  error?: unknown;
  /** Substitui o título padrão (ex.: "Não foi possível carregar a escala") */
  title?: string;
  /** Substitui a orientação padrão */
  message?: string;
  onRetry: () => void;
  /** true enquanto tenta de novo (o botão mostra "Tentando…" e não aceita duplo toque) */
  retrying?: boolean;
};

/** Erro de carregamento com "Tentar de novo", anunciado ao leitor de tela */
export function ErrorState({ error, title, message, onRetry, retrying = false, compact = false, style }: ErrorStateProps) {
  const colors = useColors();
  const info = describeLoadError(error);
  const finalTitle = title ?? info.title;
  const finalMessage = message ?? info.message;

  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${finalTitle}. ${finalMessage}`);
  }, [finalTitle, finalMessage]);

  return (
    <View style={[compact ? styles.compact : styles.full, style]} accessibilityLiveRegion="polite">
      <View style={[styles.iconWrap, { backgroundColor: colors.error + '1A' }]}>
        <FontAwesome5 name={ICON_BY_KIND[info.kind]} size={22} color={colors.error} />
      </View>
      <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
        {finalTitle}
      </Text>
      <Text style={[styles.message, { color: colors.textSecondary }]}>{finalMessage}</Text>
      <Button
        label="Tentar de novo"
        busyLabel="Tentando…"
        loading={retrying}
        onPress={onRetry}
        icon="redo"
        size="compact"
        style={styles.action}
      />
    </View>
  );
}

export type NoticeProps = {
  message: string;
  /** info (padrão), warning (ex.: dados salvos de antes) ou error */
  tone?: 'info' | 'warning' | 'error';
  /** Ícone FontAwesome5; padrão conforme o tom */
  icon?: string;
  /** Ação opcional (ex.: "Tentar de novo"); a faixa inteira fica tocável */
  actionLabel?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
};

const NOTICE_ICON = { info: 'info-circle', warning: 'clock', error: 'exclamation-circle' } as const;

/**
 * Faixa de aviso dentro da tela (ex.: "Mostrando dados salvos de antes — sem
 * conexão", "Não foi possível atualizar os eventos"). Texto em colors.text para
 * ficar legível nos dois temas; a cor do tom vai só no ícone e na borda.
 */
export function Notice({ message, tone = 'info', icon, actionLabel, onAction, style }: NoticeProps) {
  const colors = useColors();
  const toneColor = tone === 'error' ? colors.error : tone === 'warning' ? colors.warning : colors.info;
  const body = (
    <>
      <FontAwesome5 name={icon ?? NOTICE_ICON[tone]} size={14} color={toneColor} solid />
      <View style={styles.noticeContent}>
        <Text style={[styles.noticeText, { color: colors.text }]}>{message}</Text>
        {actionLabel && onAction ? (
          <Text style={[styles.noticeAction, { color: colors.primary }]}>{actionLabel}</Text>
        ) : null}
      </View>
    </>
  );
  const boxStyle = [styles.notice, { backgroundColor: toneColor + '14', borderColor: toneColor + '55' }, style];

  if (actionLabel && onAction) {
    return (
      <TouchableOpacity
        style={[boxStyle, styles.noticeTouchable]}
        onPress={onAction}
        activeOpacity={0.75}
        accessibilityRole="button"
        accessibilityLabel={`${message}. ${actionLabel}`}
      >
        {body}
      </TouchableOpacity>
    );
  }
  return (
    <View style={boxStyle} accessible accessibilityRole="text" accessibilityLiveRegion="polite">
      {body}
    </View>
  );
}

export type CachedDataNoticeProps = {
  /** `cachedAt` devolvido por cachedFetch (ms) */
  cachedAt: number;
  /** Erro que levou ao cache (escolhe "Sem conexão" × "Não foi possível atualizar") */
  error?: unknown;
  onRetry?: () => void;
  style?: StyleProp<ViewStyle>;
};

/** Faixa padrão para dado do cache exibido depois de uma falha, com "Tentar de novo" */
export function CachedDataNotice({ cachedAt, error, onRetry, style }: CachedDataNoticeProps) {
  return (
    <Notice
      tone="warning"
      message={describeCachedData(cachedAt, error)}
      actionLabel={onRetry ? 'Tentar de novo' : undefined}
      onAction={onRetry}
      style={style}
    />
  );
}

const styles = StyleSheet.create({
  full: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28, paddingVertical: 40 },
  compact: { alignItems: 'center', paddingHorizontal: 20, paddingVertical: 24 },
  loadingText: { marginTop: 12, fontSize: 15 },
  iconWrap: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  title: { fontSize: 17, fontWeight: '800', textAlign: 'center', marginBottom: 6 },
  message: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  action: { marginTop: 16, alignSelf: 'center', minWidth: 180 },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  noticeTouchable: { minHeight: MIN_TOUCH },
  noticeContent: { flex: 1 },
  noticeText: { fontSize: 14, lineHeight: 20 },
  noticeAction: { fontSize: 14, fontWeight: '700', marginTop: 4 },
});
