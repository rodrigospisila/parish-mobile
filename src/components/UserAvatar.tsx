import React, { useEffect, useRef, useState } from 'react';
import { View, Text, Image, StyleSheet, ViewStyle, TextStyle } from 'react-native';
import {
  avatarUrlFor,
  getAuthHeader,
  getAvatarVersion,
  onAvatarVersion,
  refreshAvatarAuthHeader,
} from '../services/avatarService';

/**
 * Avatar do usuário: mostra a foto de perfil quando existe e cai nas iniciais
 * quando não há foto (404) ou a imagem falha. Re-busca sozinho quando a foto
 * é trocada em qualquer tela (versão global do avatarService).
 */
export default function UserAvatar({
  userId,
  name,
  size = 44,
  style,
  textStyle,
}: {
  userId?: string | null;
  name?: string | null;
  size?: number;
  /** Estilo do círculo de fallback (cor de fundo etc.) */
  style?: ViewStyle;
  /** Estilo do texto das iniciais */
  textStyle?: TextStyle;
}) {
  const [version, setVersion] = useState(getAvatarVersion());
  const [failed, setFailed] = useState(false);
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  // Já tentou de novo com a sessão renovada (uma vez por versão da foto)
  const [retried, setRetried] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => onAvatarVersion((v) => {
    setFailed(false);
    setRetried(false);
    setVersion(v);
  }), []);

  // A imagem é baixada fora da API, sem renovar o token: vencido (app reaberto
  // depois de horas), o servidor recusa. Uma consulta pela API renova a sessão
  // e a foto é pedida de novo com o token novo; sem foto, ficam as iniciais.
  const handleError = () => {
    if (retried || !userId) {
      setFailed(true);
      return;
    }
    setRetried(true);
    // Iniciais enquanto renova: a imagem só volta com o cabeçalho novo
    setHeaders(null);
    void refreshAvatarAuthHeader(userId).then((fresh) => {
      if (!mounted.current) return;
      if (fresh) setHeaders(fresh);
      else setFailed(true);
    }).catch(() => {
      if (mounted.current) setFailed(true);
    });
  };

  useEffect(() => {
    let cancelled = false;
    void getAuthHeader().then((h) => {
      if (!cancelled) setHeaders(h);
    });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const initials = (() => {
    const parts = (name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase();
  })();

  const base: ViewStyle = {
    width: size,
    height: size,
    borderRadius: size / 2,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  };

  if (!userId || failed || !headers) {
    return (
      <View style={[styles.fallback, base, style]}>
        <Text style={[styles.fallbackText, { fontSize: size * 0.38 }, textStyle]}>{initials}</Text>
      </View>
    );
  }

  return (
    <View style={[styles.fallback, base, style]}>
      <Text style={[styles.fallbackText, { fontSize: size * 0.38 }, textStyle]}>{initials}</Text>
      <Image
        // Nova tentativa = nova imagem (o cabeçalho trocado sozinho pode não refazer o pedido)
        key={retried ? 'retry' : 'first'}
        source={{ uri: avatarUrlFor(userId, version), headers }}
        style={StyleSheet.absoluteFillObject}
        onError={handleError}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fallback: { backgroundColor: 'rgba(255,255,255,0.25)' },
  fallbackText: { color: '#fff', fontWeight: '800' },
});
