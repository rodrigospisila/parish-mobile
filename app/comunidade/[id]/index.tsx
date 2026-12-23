import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { FontAwesome5 } from '@expo/vector-icons';
import axios from 'axios';
import { useColors } from '../../../src/context/ThemeContext';
import { useAuth } from '../../../src/context/AuthContext';
import { useCommunity } from '../../../src/context/CommunityContext';
import { useNotifications } from '../../../src/context/NotificationContext';
import type { ThemeColors } from '../../../src/constants/Colors';
import {
  CommunitySchedule,
  PublicCommunity,
  getPublicCommunity,
} from '../../../src/services/publicMapService';
import { setPendingCommunity } from '../../../src/utils/pendingCommunity';
import {
  addFavoriteMassSchedule,
  getFavoriteMassSchedules,
  removeFavoriteMassSchedule,
} from '../../../src/services/massScheduleService';
import { CachedDataNotice, ErrorState, FONT_SIZE, IconButton } from '../../../src/components/ui';
import { cachedFetch } from '../../../src/utils/offlineCache';
import { useFocusedInterval } from '../../../src/hooks/useFocusedInterval';
import { descreverRecorrencia, ehMensal } from '../../../src/utils/recorrencia';
import {
  formatMassRange,
  happeningNowLabel,
  isCancelled,
  isHappeningNow,
  isOnSearchedDay,
  typeLabel,
} from '../../../src/components/map/format';
import { aoVivo, intervalo } from '../../../src/utils/aoVivo';
import { chaveDaquiA, diaMes, juntarLista, motivoCurto, suspensoesDe } from '../../../src/utils/suspensoes';
import { openDirectionsTo, openDirectionsToAddress } from '../../../src/components/map/directions';
import { claimParishUrl } from '../../../src/config/links';
import { track, useTrackScreen } from '../../../src/services/analytics';

/** Ordem de exibição: domingo primeiro, como nos murais de paróquia. */
const DAY_ORDER = [0, 1, 2, 3, 4, 5, 6];
const DAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const TYPE_ORDER = ['MASS', 'WORD_CELEBRATION', 'CONFESSION', 'ADORATION', 'ROSARY'];
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

const typeRank = (t: string) => {
  const i = TYPE_ORDER.indexOf(t);
  return i === -1 ? TYPE_ORDER.length : i;
};

/** Horário com estrela: 36 pt visíveis + folga = alvo de 44 pt */
const HIT_SLOP_CHIP = { top: 4, bottom: 4, left: 2, right: 2 };

const withScheme = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url}`);
const phoneDigits = (p: string) => p.replace(/[^\d+]/g, '');

interface DayGroup {
  day: number;
  types: { type: string; items: CommunitySchedule[] }[];
}

/** Semanais agrupados por dia → tipo; mensais descritos à parte ("1º domingo do mês"). */
function groupSchedules(schedules: CommunitySchedule[]) {
  const weekly = schedules.filter((s) => !ehMensal(s) && typeof s.dayOfWeek === 'number');
  const monthly = schedules
    .filter((s) => ehMensal(s))
    .sort((a, b) => typeRank(a.type) - typeRank(b.type) || (a.time || '').localeCompare(b.time || ''));

  const days: DayGroup[] = DAY_ORDER.map((day) => {
    const ofDay = weekly.filter((s) => s.dayOfWeek === day);
    const byType = new Map<string, CommunitySchedule[]>();
    ofDay.forEach((s) => byType.set(s.type, [...(byType.get(s.type) || []), s]));
    const types = [...byType.entries()]
      .sort((a, b) => typeRank(a[0]) - typeRank(b[0]))
      .map(([type, items]) => ({ type, items: items.sort((a, b) => (a.time || '').localeCompare(b.time || '')) }));
    return { day, types };
  }).filter((g) => g.types.length > 0);

  return { days, monthly };
}

interface AvisoSuspensao {
  key: string;
  ordem: string;
  texto: string;
}

/** Suspensões de hoje e amanhã, para o aviso no topo dos horários. */
function avisosProximos(schedules: CommunitySchedule[], now: Date = new Date()): AvisoSuspensao[] {
  const hoje = chaveDaquiA(0, now);
  const amanha = chaveDaquiA(1, now);
  const out: AvisoSuspensao[] = [];
  for (const s of schedules) {
    for (const c of suspensoesDe(s)) {
      if (c.date !== hoje && c.date !== amanha) continue;
      const quando = c.date === hoje ? 'Hoje' : 'Amanhã';
      const motivo = motivoCurto(c.reason);
      out.push({
        key: `${s.id}-${c.date}`,
        ordem: `${c.date}T${s.time}`,
        texto: `${quando} não haverá ${typeLabel(s.type, s.typeLabel)} às ${s.time}${motivo ? ` — ${motivo}` : ''}`,
      });
    }
  }
  return out.sort((a, b) => a.ordem.localeCompare(b.ordem));
}

/** "Suspenso em 02/10 e 09/10" — datas depois de amanhã (hoje/amanhã já estão no aviso). */
function linhaSuspensas(s: CommunitySchedule, now: Date = new Date()): string | null {
  const amanha = chaveDaquiA(1, now);
  const datas = suspensoesDe(s)
    .filter((c) => c.date > amanha)
    .map((c) => diaMes(c.date));
  if (datas.length === 0) return null;
  const lista = datas.length > 4 ? `${datas.slice(0, 4).join(', ')} e mais ${datas.length - 4}` : juntarLista(datas);
  return `Suspenso em ${lista}`;
}

export default function CommunityPublicScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const { isAuthenticated, user } = useAuth();
  const { links } = useCommunity();
  const { rescheduleEventNotifications } = useNotifications();
  const router = useRouter();
  const styles = useMemo(() => createStyles(colors), [colors]);
  // Telemetria: a visita à página pública conta para ESTA comunidade
  useTrackScreen('screen_community', { communityId: id ? String(id) : null });

  const [data, setData] = useState<PublicCommunity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ error: unknown } | null>(null);
  // Página mostrada é a cópia salva (sem internet / servidor fora): quando e por quê
  const [cache, setCache] = useState<{ cachedAt: number; error: unknown } | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await cachedFetch(`community-public:${id}`, () => getPublicCommunity(String(id)));
      setData(res.data);
      setCache(res.fromCache ? { cachedAt: res.cachedAt ?? Date.now(), error: res.error } : null);
    } catch (e) {
      setError({ error: e });
    } finally {
      setLoading(false);
    }
  }, [id]);

  // Lembretes: horários desta comunidade que a pessoa marcou (estrela). O
  // favorito é da conta (servidor) e agenda o aviso antes de cada horário.
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!isAuthenticated) {
      setFavoriteIds(new Set());
      return;
    }
    let alive = true;
    getFavoriteMassSchedules()
      .then((list) => {
        if (alive) setFavoriteIds(new Set(list.map((schedule) => schedule.id)));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [isAuthenticated, user?.id]);

  const toggleReminder = async (scheduleId: string) => {
    const wasFavorite = favoriteIds.has(scheduleId);
    const apply = (favorite: boolean) =>
      setFavoriteIds((prev) => {
        const next = new Set(prev);
        if (favorite) next.add(scheduleId);
        else next.delete(scheduleId);
        return next;
      });
    apply(!wasFavorite);
    try {
      if (wasFavorite) await removeFavoriteMassSchedule(scheduleId);
      else await addFavoriteMassSchedule(scheduleId);
      await rescheduleEventNotifications().catch(() => undefined);
    } catch (e: any) {
      apply(wasFavorite);
      Alert.alert('Lembrete', e?.message || 'Não foi possível atualizar o lembrete. Tente de novo.');
    }
  };

  useEffect(() => {
    load();
  }, [load]);

  // "Acontecendo agora" com a página aberta: a cada 60 s, em foco, refaz a
  // consulta pública da comunidade em silêncio (sem "carregando" nem erro na
  // tela; falhou, fica o que já estava). Para ao sair da tela e em segundo plano.
  const refreshSeq = useRef(0);
  useFocusedInterval(() => {
    if (!id || !data) return;
    const seq = ++refreshSeq.current;
    const communityId = String(id);
    getPublicCommunity(communityId)
      .then((fresh) => {
        if (seq !== refreshSeq.current || !fresh || fresh.id !== communityId) return;
        setData(fresh);
        setCache(null);
      })
      .catch(() => undefined);
  }, 60_000);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/nearby-masses' as never);
  };

  const grouped = useMemo(() => (data ? groupSchedules(data.schedules || []) : null), [data]);
  const avisos = useMemo(() => (data ? avisosProximos(data.schedules || []) : []), [data]);

  const phone = data?.phone || data?.parish?.phone || null;
  const website = data?.website || data?.parish?.website || null;
  const hasCoords = data != null && Number.isFinite(data.latitude as number) && Number.isFinite(data.longitude as number);
  const addressLine = data
    ? [data.address, [data.city, data.state].filter(Boolean).join('/'), data.zipCode ? `CEP ${data.zipCode}` : null]
        .filter(Boolean)
        .join(' · ')
    : '';

  const onCall = () => {
    if (!phone) return;
    Linking.openURL(`tel:${phoneDigits(phone)}`).catch(() => Alert.alert('Ligar', `Telefone: ${phone}`));
  };
  const onRoute = () => {
    if (!data || !hasCoords) return;
    const openPin = () => openDirectionsTo(data.latitude as number, data.longitude as number, data.name);
    if (!data.approximate) {
      openPin();
      return;
    }
    // Pino aproximado (centro da cidade/localidade): a rota pelo pino leva para
    // longe da igreja. Pelo endereço, quando há rua, o app de mapas acerta mais.
    const street = data.address?.trim();
    const fullAddress = [street, data.city, data.state].filter(Boolean).join(', ');
    Alert.alert(
      'Localização aproximada',
      street
        ? 'O pino desta igreja é aproximado e pode estar longe dela. É melhor traçar a rota pelo endereço.'
        : 'O pino desta igreja é aproximado e pode estar a quilômetros dela. Confira o endereço com a paróquia antes de ir.',
      [
        { text: 'Cancelar', style: 'cancel' },
        ...(street ? [{ text: 'Ir pelo endereço', onPress: () => openDirectionsToAddress(fullAddress) }] : []),
        { text: street ? 'Usar o pino' : 'Abrir assim mesmo', onPress: openPin },
      ],
      { cancelable: true },
    );
  };
  const onSite = () => {
    if (!website) return;
    Linking.openURL(withScheme(website)).catch(() => Alert.alert('Site', 'Não foi possível abrir o site.'));
  };
  const onClaim = () => {
    const parishId = data?.parish?.id;
    if (!parishId) return;
    const url = claimParishUrl(parishId);
    track('claim_started', { communityId: data?.id ?? null });
    Linking.openURL(url).catch(() => Alert.alert('Gerenciar no Parish', `Abra no navegador: ${url}`));
  };
  const onShare = () => {
    if (!data) return;
    const lines = [
      data.name,
      data.parish?.name && data.parish.name !== data.name ? data.parish.name : null,
      addressLine || null,
      // Link do OpenStreetMap (Google Maps nunca é link nem fonte — contrato).
      // Pino aproximado fica de fora: levaria quem recebe para longe da igreja.
      hasCoords && !data.approximate
        ? `https://www.openstreetmap.org/?mlat=${data.latitude}&mlon=${data.longitude}#map=18/${data.latitude}/${data.longitude}`
        : null,
    ].filter(Boolean);
    Share.share({ message: lines.join('\n') }).catch(() => undefined);
  };

  const patronLine = (p: PublicCommunity['patrons'][number]) => {
    const feast =
      p.feastDay && p.feastMonth && p.feastMonth >= 1 && p.feastMonth <= 12
        ? ` · festa em ${p.feastDay} de ${MONTHS[p.feastMonth - 1]}`
        : '';
    return `${p.name}${feast}`;
  };

  // "Participo desta comunidade": quem achou a igreja no mapa não precisa achá-la
  // de novo na lista Diocese → Paróquia → Comunidade
  const alreadyMember =
    !!data && (user?.communityId === data.id || links.some((link) => link.communityId === data.id));
  const onJoin = async () => {
    if (!data) return;
    if (!isAuthenticated) {
      // o assistente de comunidade (select-community) lê e já abre nela; o
      // cadastro começa pela confirmação do celular
      await setPendingCommunity(data.id);
      router.push('/(auth)/phone-verify' as never);
      return;
    }
    if (!user?.communityId) {
      // volta ao assistente que já estava aberto (veio por "Procurar no mapa")
      await setPendingCommunity(data.id);
      router.dismissTo('/select-community' as never);
      return;
    }
    router.push({ pathname: '/link-community', params: { communityId: data.id } } as never);
  };

  const renderAction = (icon: string, label: string, onPress: () => void, enabled: boolean, hint?: string) => (
    <TouchableOpacity
      style={[styles.action, !enabled && { opacity: 0.4 }]}
      onPress={onPress}
      disabled={!enabled}
      activeOpacity={0.8}
      hitSlop={{ top: 4, bottom: 4 }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !enabled }}
    >
      <View style={styles.actionIcon}>
        <FontAwesome5 name={icon as never} size={16} color={colors.primary} />
      </View>
      <Text style={styles.actionText}>{label}</Text>
    </TouchableOpacity>
  );

  /** Horário tocável com estrela (logado): liga/desliga o lembrete antes da celebração */
  const reminderChip = (s: CommunitySchedule, when: string) => {
    const on = favoriteIds.has(s.id);
    return (
      <TouchableOpacity
        key={`fav-${s.id}`}
        style={[styles.timeChip, on && styles.timeChipOn]}
        onPress={() => void toggleReminder(s.id)}
        activeOpacity={0.8}
        hitSlop={HIT_SLOP_CHIP}
        accessibilityRole="button"
        accessibilityState={{ selected: on }}
        accessibilityLabel={`${typeLabel(s.type, s.typeLabel)}, ${when} às ${intervalo(s.time, s.endTime)}`}
        accessibilityHint={on ? 'Desliga o lembrete deste horário' : 'Liga um lembrete antes deste horário'}
      >
        <FontAwesome5 name="star" size={12} solid={on} color={on ? colors.primary : colors.textSecondary} />
        <Text style={styles.times}>{intervalo(s.time, s.endTime)}</Text>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <IconButton icon="arrow-left" label="Voltar" onPress={goBack} iconSize={17} />
        <Text style={styles.headerTitle} numberOfLines={1} accessibilityRole="header">
          Comunidade
        </Text>
        <IconButton
          icon="share-alt"
          label="Compartilhar"
          onPress={onShare}
          disabled={!data}
          iconSize={16}
          color={data ? colors.text : colors.textTertiary}
        />
      </View>

      {loading && !data ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : error && !data ? (
        <ErrorState
          error={error.error}
          {...(axios.isAxiosError(error.error) && error.error.response?.status === 404
            ? { title: 'Comunidade não encontrada', message: 'Ela pode ter saído do mapa. Volte e procure de novo.' }
            : {})}
          onRetry={load}
          retrying={loading}
        />
      ) : data ? (
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {cache ? (
            <CachedDataNotice cachedAt={cache.cachedAt} error={cache.error} onRetry={load} style={{ marginBottom: 12 }} />
          ) : null}

          {/* CABEÇALHO */}
          <View style={styles.hero}>
            {data.logoUrl && /^https:\/\//i.test(data.logoUrl) ? (
              <Image source={{ uri: data.logoUrl }} style={styles.logo} resizeMode="cover" />
            ) : (
              <View style={[styles.logo, styles.logoFallback]}>
                <FontAwesome5 name="church" size={28} color={colors.onPrimary} />
              </View>
            )}
            <Text style={styles.name}>{data.name}</Text>
            {!!data.parish && data.parish.name !== data.name && <Text style={styles.parish}>{data.parish.name}</Text>}
            {!!data.diocese && <Text style={styles.diocese}>{data.diocese.name}</Text>}
            {(data.patrons?.length ?? 0) > 0 && (
              <View style={styles.patrons}>
                {data.patrons.map((p, i) => (
                  <Text key={`${p.name}-${i}`} style={styles.patron}>
                    <FontAwesome5 name="star-of-life" size={10} color={colors.gold} /> {patronLine(p)}
                  </Text>
                ))}
              </View>
            )}
          </View>

          {/* AÇÕES */}
          <View style={styles.actions}>
            {renderAction('phone-alt', 'Ligar', onCall, !!phone)}
            {renderAction(
              'directions',
              'Rota',
              onRoute,
              hasCoords,
              data.approximate ? 'A localização desta igreja é aproximada' : undefined,
            )}
            {renderAction('globe', 'Site', onSite, !!website)}
            {renderAction('share-alt', 'Compartilhar', onShare, true)}
          </View>
          {hasCoords && data.approximate ? (
            <View style={[styles.geoBadge, styles.geoBadgeActions, { backgroundColor: colors.goldSoft }]}>
              <FontAwesome5 name="exclamation-triangle" size={11} color={colors.warning} />
              <Text style={[styles.geoText, { color: colors.text }]}>
                Localização aproximada — confira o endereço antes de ir.
              </Text>
            </View>
          ) : null}
          {!!phone && (
            <TouchableOpacity
              onPress={onCall}
              style={styles.phoneRow}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={`Ligar para ${phone}`}
            >
              <FontAwesome5 name="phone-alt" size={12} color={colors.textSecondary} />
              <Text style={styles.phoneText} selectable>
                {phone}
              </Text>
            </TouchableOpacity>
          )}

          {/* PARTICIPO DESTA COMUNIDADE (vínculo de fé, aberto a qualquer comunidade) */}
          {!alreadyMember && (
            <TouchableOpacity
              style={styles.joinBtn}
              onPress={onJoin}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityHint={
                isAuthenticated ? 'Vincula sua conta a esta comunidade' : 'Abre o cadastro no Parish'
              }
            >
              <FontAwesome5 name="hand-holding-heart" size={15} color={colors.onPrimary} />
              <Text style={styles.joinText}>Participo desta comunidade</Text>
            </TouchableOpacity>
          )}

          {/* PRÓXIMAS CELEBRAÇÕES */}
          {(data.nextMasses?.length ?? 0) > 0 && (
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Próximas celebrações</Text>
              {data.nextMasses.slice(0, 6).map((m) => {
                const off = isCancelled(m);
                const soon = !off && isOnSearchedDay(m);
                const live = isHappeningNow(m);
                const motivo = motivoCurto(m.cancelReason);
                return (
                  <View key={m.id} style={styles.nextItem}>
                    <View style={styles.nextRow}>
                      <View style={[styles.dot, { backgroundColor: soon ? colors.success : colors.border }]} />
                      <Text
                        style={[
                          styles.nextText,
                          soon && { color: colors.success, fontWeight: '800' },
                          off && styles.offText,
                        ]}
                      >
                        {formatMassRange(m)}
                      </Text>
                      <Text style={[styles.nextType, off && styles.offText]}>
                        {typeLabel(m.type, m.typeLabel)}
                        {m.source === 'event' ? ' · especial' : ''}
                      </Text>
                      {live && (
                        <View style={styles.liveBadge} accessible accessibilityLabel={happeningNowLabel(m)}>
                          <Text style={styles.liveBadgeText}>Acontecendo agora</Text>
                        </View>
                      )}
                      {off && (
                        <View style={styles.offBadge}>
                          <Text style={styles.offBadgeText}>Não haverá</Text>
                        </View>
                      )}
                    </View>
                    {off && !!motivo && (
                      <Text style={styles.offReason} numberOfLines={1}>
                        {motivo}
                      </Text>
                    )}
                  </View>
                );
              })}
            </View>
          )}

          {/* HORÁRIOS DA SEMANA */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle} accessibilityRole="header">
              Horários
            </Text>
            {isAuthenticated && (data.schedules?.length ?? 0) > 0 && (
              <Text style={styles.reminderHint}>
                Toque na estrela de um horário para receber um lembrete antes dele.
              </Text>
            )}
            {avisos.length > 0 && (
              <View style={styles.alertBox} accessibilityRole="alert">
                <FontAwesome5 name="exclamation-circle" size={16} color={colors.error} style={{ marginTop: 2 }} />
                <View style={{ flex: 1, gap: 4 }}>
                  {avisos.map((a) => (
                    <Text key={a.key} style={styles.alertText}>
                      {a.texto}
                    </Text>
                  ))}
                </View>
              </View>
            )}
            {grouped && grouped.days.length === 0 && grouped.monthly.length === 0 ? (
              <Text style={styles.muted}>Nenhum horário cadastrado ainda.</Text>
            ) : (
              <>
                {grouped?.days.map((g) => (
                  <View key={g.day} style={styles.dayBlock}>
                    <Text style={styles.dayName}>{DAY_NAMES[g.day]}</Text>
                    {g.types.map((t) => (
                      <View key={t.type} style={styles.typeRow}>
                        <Text style={styles.typeName}>{typeLabel(t.type, t.items[0]?.typeLabel)}</Text>
                        <View style={{ flex: 1 }}>
                          {isAuthenticated ? (
                            <View style={styles.timeChips}>
                              {t.items.map((s) => reminderChip(s, DAY_NAMES[g.day].toLowerCase()))}
                            </View>
                          ) : (
                            <Text style={styles.times}>
                              {t.items.map((s) => intervalo(s.time, s.endTime)).join('  ·  ')}
                            </Text>
                          )}
                          {t.items.filter((s) => aoVivo(s)).map((s) => (
                            <View key={`live-${s.id}`} style={[styles.liveBadge, styles.liveBadgeLine]}>
                              <Text style={styles.liveBadgeText}>
                                {t.items.length > 1 ? `${s.time} — ` : ''}Acontecendo agora
                                {intervalo(s.time, s.endTime) !== s.time ? ` · até ${String(s.endTime).slice(0, 5)}` : ''}
                              </Text>
                            </View>
                          ))}
                          {t.items
                            .filter((s) => s.notes)
                            .map((s) => (
                              <Text key={s.id} style={styles.note}>
                                {s.time} — {s.notes}
                              </Text>
                            ))}
                          {t.items.map((s) => {
                            const linha = linhaSuspensas(s);
                            return linha ? (
                              <Text key={`susp-${s.id}`} style={styles.suspLine}>
                                {t.items.length > 1 ? `${s.time} — ` : ''}
                                {linha}
                              </Text>
                            ) : null;
                          })}
                        </View>
                      </View>
                    ))}
                  </View>
                ))}
                {grouped && grouped.monthly.length > 0 && (
                  <View style={styles.dayBlock}>
                    <Text style={styles.dayName}>Mensais</Text>
                    {grouped.monthly.map((s) => (
                      <View key={s.id} style={styles.typeRow}>
                        <Text style={styles.typeName}>{typeLabel(s.type, s.typeLabel)}</Text>
                        <View style={{ flex: 1 }}>
                          {isAuthenticated ? (
                            <View style={styles.timeChips}>
                              <Text style={styles.times}>{descreverRecorrencia(s)}</Text>
                              {reminderChip(s, descreverRecorrencia(s).toLowerCase())}
                            </View>
                          ) : (
                            <Text style={styles.times}>
                              {descreverRecorrencia(s)}, {intervalo(s.time, s.endTime)}
                            </Text>
                          )}
                          {aoVivo(s) && (
                            <View style={[styles.liveBadge, styles.liveBadgeLine]}>
                              <Text style={styles.liveBadgeText}>Acontecendo agora</Text>
                            </View>
                          )}
                          {!!s.notes && <Text style={styles.note}>{s.notes}</Text>}
                          {!!linhaSuspensas(s) && <Text style={styles.suspLine}>{linhaSuspensas(s)}</Text>}
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </>
            )}
          </View>

          {/* ENDEREÇO */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Endereço</Text>
            <Text style={styles.address} selectable>
              {addressLine || 'Endereço não informado'}
            </Text>
            {data.approximate ? (
              <View style={[styles.geoBadge, { backgroundColor: colors.goldSoft }]}>
                <FontAwesome5 name="exclamation-triangle" size={11} color={colors.warning} />
                <Text style={[styles.geoText, { color: colors.text }]}>
                  Localização aproximada — o pino no mapa pode estar a quilômetros da igreja.
                </Text>
              </View>
            ) : data.verified ? (
              <View style={[styles.geoBadge, { backgroundColor: colors.highlightLight }]}>
                <FontAwesome5 name="check-circle" size={11} color={colors.success} solid />
                <Text style={[styles.geoText, { color: colors.success }]}>Localização conferida</Text>
              </View>
            ) : null}
          </View>

          {/* CONTATOS DA PARÓQUIA */}
          {!!data.parish && !!(data.parish.priestName || data.parish.email || data.email) && (
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Contato</Text>
              {!!data.parish.priestName && (
                <Text style={styles.infoLine}>
                  <Text style={styles.infoLabel}>Pároco: </Text>
                  {data.parish.priestName}
                </Text>
              )}
              {!!(data.email || data.parish.email) && (
                <Text style={styles.infoLine} selectable>
                  <Text style={styles.infoLabel}>E-mail: </Text>
                  {data.email || data.parish.email}
                </Text>
              )}
            </View>
          )}

          {/* EQUIPE DA PARÓQUIA → reivindicar no painel web (saas-implantacao-02 / ux-acesso-24) */}
          {!!data.parish?.id && (
            <TouchableOpacity
              style={styles.claim}
              onPress={onClaim}
              activeOpacity={0.85}
              accessibilityRole="link"
              accessibilityLabel="É da equipe desta paróquia? Gerencie no Parish"
              accessibilityHint="Abre o painel do Parish no navegador"
            >
              <View style={styles.claimIcon}>
                <FontAwesome5 name="user-shield" size={16} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.claimTitle}>É da equipe desta paróquia?</Text>
                <Text style={styles.claimText}>
                  Cuide dos horários, da confissão e da localização de graça.
                </Text>
              </View>
              <FontAwesome5 name="external-link-alt" size={13} color={colors.textTertiary} />
            </TouchableOpacity>
          )}

          {/* SUGERIR CORREÇÃO */}
          <TouchableOpacity
            style={styles.suggestBtn}
            onPress={() => router.push(`/comunidade/${data.id}/sugerir` as never)}
            activeOpacity={0.85}
            accessibilityRole="button"
          >
            <FontAwesome5 name="edit" size={14} color={colors.primary} />
            <Text style={styles.suggestText}>Sugerir correção</Text>
          </TouchableOpacity>
          <Text style={styles.suggestHint}>
            Pino no lugar errado ou horário desatualizado? Conte para a equipe
            {isAuthenticated ? '.' : ' (é preciso entrar na sua conta).'}
          </Text>
        </ScrollView>
      ) : null}
    </SafeAreaView>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
      backgroundColor: colors.surface,
    },
    headerTitle: { flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '800', color: colors.text },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
    content: { padding: 16, paddingBottom: 40 },
    hero: { alignItems: 'center', paddingVertical: 8 },
    logo: { width: 76, height: 76, borderRadius: 38, marginBottom: 12, backgroundColor: colors.card },
    logoFallback: { backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    name: { fontSize: 22, fontWeight: '800', color: colors.text, textAlign: 'center' },
    parish: { fontSize: 15, color: colors.textSecondary, marginTop: 4, textAlign: 'center', fontWeight: '600' },
    diocese: { fontSize: 13, color: colors.textTertiary, marginTop: 2, textAlign: 'center' },
    patrons: { marginTop: 10, alignItems: 'center', gap: 2 },
    patron: { fontSize: 13.5, color: colors.text, textAlign: 'center' },
    actions: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 18 },
    action: { flex: 1, alignItems: 'center', gap: 6 },
    actionIcon: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: colors.highlightLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionText: { fontSize: FONT_SIZE.caption, fontWeight: '700', color: colors.text },
    phoneRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 12 },
    phoneText: { fontSize: 15, fontWeight: '700', color: colors.text },
    section: {
      marginTop: 18,
      backgroundColor: colors.card,
      borderRadius: 14,
      padding: 14,
      borderWidth: 1,
      borderColor: colors.borderLight,
    },
    sectionTitle: { fontSize: 15, fontWeight: '800', color: colors.text, marginBottom: 10 },
    muted: { fontSize: 13.5, color: colors.textSecondary, fontStyle: 'italic' },
    reminderHint: { fontSize: 13, color: colors.textSecondary, marginTop: -4, marginBottom: 10, lineHeight: 18 },
    nextItem: { paddingVertical: 4 },
    nextRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    offText: { color: colors.textTertiary, textDecorationLine: 'line-through', fontWeight: '600' },
    offBadge: {
      backgroundColor: colors.error + '1F',
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 6,
    },
    offBadgeText: { fontSize: FONT_SIZE.badge, fontWeight: '800', color: colors.error },
    // "Acontecendo agora": verde + texto (nunca só a cor)
    liveBadge: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 6,
      backgroundColor: colors.success + '1F',
    },
    liveBadgeLine: { alignSelf: 'flex-start', marginTop: 4 },
    liveBadgeText: { fontSize: FONT_SIZE.badge, fontWeight: '800', color: colors.success },
    offReason: { fontSize: 13, color: colors.textSecondary, marginLeft: 16, marginTop: 2 },
    alertBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
      padding: 12,
      borderRadius: 12,
      backgroundColor: colors.error + '14',
      borderWidth: 1,
      borderColor: colors.error + '55',
      marginBottom: 10,
    },
    alertText: { fontSize: 15, fontWeight: '700', color: colors.text, lineHeight: 21 },
    suspLine: { fontSize: FONT_SIZE.caption, color: colors.error, marginTop: 2, fontWeight: '600' },
    dot: { width: 8, height: 8, borderRadius: 4 },
    nextText: { fontSize: 14, fontWeight: '600', color: colors.text },
    nextType: { fontSize: FONT_SIZE.caption, color: colors.textSecondary },
    dayBlock: {
      paddingVertical: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
    },
    dayName: { fontSize: 14, fontWeight: '800', color: colors.primary, marginBottom: 4 },
    typeRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 2 },
    typeName: { width: 86, fontSize: 13, color: colors.textSecondary, fontWeight: '700' },
    times: { fontSize: 14, color: colors.text, fontWeight: '600' },
    // Horários com estrela (logado): quebram linha com fonte grande
    timeChips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
    timeChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 36,
      paddingHorizontal: 10,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.inputBorder,
    },
    timeChipOn: { borderColor: colors.primary, backgroundColor: colors.primary + '14' },
    note: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, marginTop: 1 },
    address: { fontSize: 14, color: colors.text, lineHeight: 20 },
    geoBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: 10,
    },
    geoText: { flex: 1, fontSize: FONT_SIZE.caption, fontWeight: '700' },
    geoBadgeActions: { marginTop: 14 },
    joinBtn: {
      marginTop: 16,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      minHeight: 48,
      paddingHorizontal: 16,
      borderRadius: 12,
      backgroundColor: colors.primary,
    },
    joinText: { fontSize: 15, fontWeight: '800', color: colors.onPrimary },
    infoLine: { fontSize: 14, color: colors.text, marginBottom: 4 },
    infoLabel: { fontWeight: '700', color: colors.textSecondary },
    claim: {
      marginTop: 18,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      padding: 14,
      borderRadius: 14,
      backgroundColor: colors.highlightLight,
      borderWidth: 1,
      borderColor: colors.borderLight,
    },
    claimIcon: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: colors.card,
      alignItems: 'center',
      justifyContent: 'center',
    },
    claimTitle: { fontSize: 14.5, fontWeight: '800', color: colors.text },
    claimText: { fontSize: 13, color: colors.textSecondary, marginTop: 2, lineHeight: 18 },
    suggestBtn: {
      marginTop: 22,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingVertical: 13,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.primary,
    },
    suggestText: { fontSize: 15, fontWeight: '800', color: colors.primary },
    suggestHint: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, textAlign: 'center', marginTop: 8 },
  });
}
