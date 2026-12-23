import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { FontAwesome5 } from '@expo/vector-icons';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { useColors } from '../../../src/context/ThemeContext';
import { useFontScale } from '../../../src/hooks/useFontScale';
import { usePlanLock } from '../../../src/context/EntitlementsContext';
import { PlanLockedScreen } from '../../../src/components/PlanLockedState';
import {
  AttendanceGrid,
  AttendanceGridMark,
  getAttendanceGrid,
  markSessionAttendance,
} from '../../../src/services/catechesisService';
import { ErrorState, FONT_SIZE, Notice } from '../../../src/components/ui';

const NAME_WIDTH = 132;
const CELL_WIDTH = 46;
const ROW_HEIGHT = 44;

/** Estado de uma célula ('empty' = sem chamada). */
type CellState = 'present' | 'late' | 'absent' | 'justified' | 'empty';
/** O que o leitor de tela fala de cada célula */
const STATE_SPOKEN: Record<CellState, string> = {
  present: 'Presente',
  late: 'Presente com atraso',
  absent: 'Falta',
  justified: 'Falta justificada',
  empty: 'Sem registro',
};
const NEXT_STATE: Record<CellState, CellState> = {
  empty: 'present',
  present: 'late',
  late: 'absent',
  absent: 'justified',
  justified: 'empty',
};

/**
 * Folha de presença (alunos × encontros), como o formulário de papel.
 * Toque na célula lança na hora: presente → falta → falta justificada.
 * O atestado da falta é anexado pela chamada do encontro.
 */
export default function AttendanceGridScreen() {
  // Fora do plano da comunidade DA TURMA (403 da própria chamada): estado calmo
  const reloadOnRecheck = useRef<() => void>(() => undefined);
  const { locked: planLocked, track: trackPlan } = usePlanLock('catechesis', {
    onRecheck: () => reloadOnRecheck.current(),
  });
  const router = useRouter();
  const colors = useColors();
  // Fonte grande do sistema: as células crescem junto com a letra
  const { scaled } = useFontScale();
  const styles = createStyles(colors, {
    nameWidth: scaled(NAME_WIDTH),
    cellWidth: scaled(CELL_WIDTH),
    rowHeight: scaled(ROW_HEIGHT),
  });
  const { classId } = useLocalSearchParams<{ classId: string }>();

  const [grid, setGrid] = useState<AttendanceGrid | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  /** Falha de rede/servidor: sem a folha não pode aparecer "nenhum encontro" */
  const [loadError, setLoadError] = useState<unknown>(null);
  // Toques ficam em RASCUNHO — só "Salvar chamada" grava (passar pelo F no
  // ciclo não pode avisar falta à família)
  const [draft, setDraft] = useState<Record<string, CellState>>({});
  const [saving, setSaving] = useState(false);
  /** Linha das datas: segue a rolagem lateral do corpo da folha */
  const headerScrollRef = useRef<ScrollView>(null);

  const load = useCallback(async () => {
    if (!classId) return;
    setIsLoading(true);
    try {
      setGrid(await getAttendanceGrid(classId));
      setLoadError(null);
      trackPlan(null);
    } catch (error) {
      if (!trackPlan(error)) setLoadError(error);
    } finally {
      setIsLoading(false);
    }
  }, [classId, trackPlan]);
  reloadOnRecheck.current = () => void load();

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // Rascunho por salvar: voltar (seta, gesto ou botão do Android) pergunta antes de descartar
  const navigation = useNavigation();
  const hasDraft = Object.keys(draft).length > 0;
  useEffect(() => {
    if (!hasDraft) return undefined;
    return navigation.addListener('beforeRemove', (event) => {
      event.preventDefault();
      Alert.alert(
        'Descartar a chamada não salva?',
        'As marcações feitas na folha ainda não foram salvas.',
        [
          { text: 'Continuar marcando', style: 'cancel' },
          { text: 'Descartar', style: 'destructive', onPress: () => navigation.dispatch(event.data.action) },
        ],
        { cancelable: true },
      );
    });
  }, [navigation, hasDraft]);

  const markMap = useMemo(() => {
    const map = new Map<string, AttendanceGridMark>();
    grid?.marks.forEach((mark) => map.set(`${mark.sessionId}:${mark.enrollmentId}`, mark));
    return map;
  }, [grid]);

  /** Estado gravado (o que o servidor conhece). */
  const stateOf = (mark: AttendanceGridMark | undefined): CellState => {
    if (!mark) return 'empty';
    if (mark.present) return mark.late ? 'late' : 'present';
    return mark.justified ? 'justified' : 'absent';
  };

  /** Estado efetivo da célula: rascunho por cima do gravado. */
  const effectiveState = (key: string): CellState => draft[key] ?? stateOf(markMap.get(key));

  /** Toque: só o RASCUNHO muda — presente → atraso → falta → justificada → limpar. */
  const cycleCell = (sessionId: string, enrollmentId: string) => {
    if (saving) return;
    const key = `${sessionId}:${enrollmentId}`;
    setDraft((prev) => {
      const current = prev[key] ?? stateOf(markMap.get(key));
      const next = NEXT_STATE[current];
      const cleaned = { ...prev };
      if (next === stateOf(markMap.get(key))) delete cleaned[key];
      else cleaned[key] = next;
      return cleaned;
    });
  };

  /** Salvar: agrupa o rascunho por encontro e grava o estado FINAL. */
  const saveDraft = async () => {
    if (!grid || saving) return;
    const entries = Object.entries(draft);
    if (!entries.length) return;
    const losesCertificate = entries.some(([key, state]) => {
      const mark = markMap.get(key);
      return !!mark?.hasCertificate && stateOf(mark) === 'justified' && state !== 'justified';
    });
    if (losesCertificate) {
      const proceed = await new Promise<boolean>((resolve) => {
        Alert.alert(
          'Atestado será removido',
          'Alguma falta com atestado deixou de ser "falta justificada" — salvar remove o atestado. Continuar?',
          [
            { text: 'Cancelar', style: 'cancel', onPress: () => resolve(false) },
            { text: 'Salvar mesmo assim', style: 'destructive', onPress: () => resolve(true) },
          ],
        );
      });
      if (!proceed) return;
    }
    const bySession = new Map<string, Array<{ enrollmentId: string; present: boolean; late: boolean; justified: boolean; clear: boolean }>>();
    entries.forEach(([key, state]) => {
      const [sessionId, enrollmentId] = key.split(':');
      const list = bySession.get(sessionId) ?? [];
      list.push({
        enrollmentId,
        present: state === 'present' || state === 'late',
        late: state === 'late',
        justified: state === 'justified',
        clear: state === 'empty',
      });
      bySession.set(sessionId, list);
    });
    setSaving(true);
    try {
      for (const [sessionId, sessionEntries] of bySession) {
        await markSessionAttendance(sessionId, sessionEntries);
      }
      setDraft({});
      await load();
    } catch (error: any) {
      Alert.alert('Não salvo', error?.message ?? 'Tente novamente — os toques continuam em rascunho.');
    } finally {
      setSaving(false);
    }
  };

  const cellVisual = (state: CellState, hasCertificate: boolean) => {
    if (state === 'empty') return { label: '·', color: colors.textTertiary, bg: 'transparent' };
    if (state === 'present') return { label: 'P', color: colors.success, bg: colors.success + '18' };
    if (state === 'late') return { label: 'P🕒', color: colors.success, bg: colors.success + '18' };
    if (state === 'justified') {
      return { label: hasCertificate ? 'FJ📎' : 'FJ', color: colors.warning, bg: colors.warning + '18' };
    }
    return { label: 'F', color: colors.error, bg: colors.error + '18' };
  };

  const dateLabel = (iso: string) => {
    const date = new Date(iso);
    return `${String(date.getUTCDate()).padStart(2, '0')}/${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  };

  /** Data do encontro por extenso para o leitor de tela (ex.: "quarta-feira, 23 de dezembro") */
  const spokenDate = (iso: string) => {
    const date = new Date(iso);
    return format(new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()), "EEEE, d 'de' MMMM", {
      locale: ptBR,
    });
  };

  if (planLocked) {
    return <PlanLockedScreen title="Folha de presença" />;
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false, gestureEnabled: !hasDraft }} />
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Voltar" style={styles.headerBtn} onPress={() => router.back()}>
          <FontAwesome5 name="arrow-left" size={17} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} accessibilityRole="header">Folha de presença</Text>
        <View style={styles.headerBtn} />
      </View>
      <Text
        style={styles.subtitle}
        accessibilityLabel="Toque na célula para mudar: presente, atraso, falta, falta justificada ou limpar. Nada é gravado até tocar em Salvar chamada."
      >
        Toque na célula: presente → atraso → falta → falta justificada → limpar · nada grava até “Salvar chamada”
      </Text>

      {!!loadError && grid && (
        <Notice
          tone="warning"
          message="Não foi possível atualizar a folha agora — o que aparece pode estar desatualizado."
          actionLabel="Tentar de novo"
          onAction={() => void load()}
          style={styles.notice}
        />
      )}
      {isLoading && !grid ? (
        <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 40 }} />
      ) : !grid ? (
        <ErrorState
          error={loadError}
          title="Não foi possível carregar a folha de presença"
          message={loadError instanceof Error && loadError.message ? loadError.message : undefined}
          onRetry={() => void load()}
          retrying={isLoading}
        />
      ) : grid.sessions.length === 0 ? (
        <Text style={styles.emptyText}>Nenhum encontro criado ainda nesta turma.</Text>
      ) : (
        // Coluna de nomes FIXA à esquerda: só as datas rolam para o lado (a linha das
        // datas acompanha a rolagem do corpo), para não marcar na linha errada
        <View style={styles.gridArea}>
          <View style={styles.row}>
            <View style={[styles.nameCell, styles.headCell]}>
              <Text style={styles.headText}>Catequizando</Text>
            </View>
            <ScrollView
              ref={headerScrollRef}
              horizontal
              scrollEnabled={false}
              showsHorizontalScrollIndicator={false}
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
            >
              <View style={styles.row}>
                {grid.sessions.map((session) => (
                  <View key={session.id} style={[styles.cell, styles.headCell]}>
                    <Text style={styles.headText}>{dateLabel(session.date)}</Text>
                  </View>
                ))}
                <View style={[styles.cell, styles.headCell]}>
                  <Text style={styles.headText}>%</Text>
                </View>
              </View>
            </ScrollView>
          </View>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 24 }}>
            <View style={styles.row}>
              <View>
                {grid.students.map((student) => (
                  <View key={student.enrollmentId} style={styles.nameCell}>
                    <Text style={styles.nameText} numberOfLines={2}>
                      {student.member.fullName}
                    </Text>
                  </View>
                ))}
              </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator
                bounces={false}
                scrollEventThrottle={16}
                onScroll={(event) =>
                  headerScrollRef.current?.scrollTo({ x: event.nativeEvent.contentOffset.x, animated: false })
                }
              >
                <View>
                  {grid.students.map((student) => {
                    let present = 0;
                    let marked = 0;
                    grid.sessions.forEach((session) => {
                      const state = effectiveState(`${session.id}:${student.enrollmentId}`);
                      if (state !== 'empty') {
                        marked += 1;
                        if (state === 'present' || state === 'late') present += 1;
                      }
                    });
                    const pct = marked === 0 ? '—' : `${Math.round((present / marked) * 100)}%`;
                    return (
                      <View key={student.enrollmentId} style={styles.row}>
                        {grid.sessions.map((session) => {
                          const key = `${session.id}:${student.enrollmentId}`;
                          const state = effectiveState(key);
                          const dirty = key in draft;
                          const visual = cellVisual(state, !!markMap.get(key)?.hasCertificate);
                          return (
                            <TouchableOpacity
                              key={session.id}
                              style={[styles.cell, { backgroundColor: visual.bg }, dirty && styles.cellDirty]}
                              activeOpacity={0.6}
                              disabled={saving}
                              onPress={() => cycleCell(session.id, student.enrollmentId)}
                              accessibilityRole="button"
                              accessibilityLabel={`${student.member.fullName}, ${spokenDate(session.date)}: ${STATE_SPOKEN[state]}${
                                state === 'justified' && markMap.get(key)?.hasCertificate ? ', com atestado' : ''
                              }${dirty ? ', não salvo' : ''}`}
                              accessibilityHint="Toque para mudar"
                            >
                              <Text style={[styles.cellText, { color: visual.color }]}>{visual.label}</Text>
                            </TouchableOpacity>
                          );
                        })}
                        <View style={styles.cell}>
                          <Text style={styles.pctText} accessibilityLabel={`${student.member.fullName}: presença ${pct === '—' ? 'sem registro' : pct}`}>
                            {pct}
                          </Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
              </ScrollView>
            </View>
          </ScrollView>
        </View>
      )}

      {Object.keys(draft).length > 0 && (
        <View style={styles.saveBar}>
          <TouchableOpacity
            style={styles.discardBtn}
            disabled={saving}
            onPress={() => setDraft({})}
            accessibilityRole="button"
            accessibilityLabel="Descartar as marcações não salvas"
          >
            <Text style={styles.discardBtnText}>Descartar</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.saveBtn, saving && { opacity: 0.6 }]}
            disabled={saving}
            onPress={() => void saveDraft()}
            accessibilityRole="button"
          >
            <Text style={styles.saveBtnText}>
              {saving ? 'Salvando…' : `Salvar chamada (${Object.keys(draft).length})`}
            </Text>
          </TouchableOpacity>
        </View>
      )}
      {!isLoading && grid && grid.sessions.length > 0 && (
        <Text
          style={styles.legend}
          accessibilityLabel="Legenda: P presente, P com relógio atraso, F falta, FJ falta justificada, clipe atestado, borda azul não salvo"
        >
          P presente · P🕒 atraso · F falta · FJ justificada · 📎 atestado · borda azul = não salvo
        </Text>
      )}
    </SafeAreaView>
  );
}

const createStyles = (
  colors: ReturnType<typeof useColors>,
  size: { nameWidth: number; cellWidth: number; rowHeight: number },
) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
      backgroundColor: colors.surface,
    },
    headerBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    headerTitle: { fontSize: 16, fontWeight: '800', color: colors.text },
    subtitle: {
      fontSize: FONT_SIZE.small,
      color: colors.textSecondary,
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    emptyText: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', marginTop: 32 },
    notice: { marginHorizontal: 14, marginBottom: 8 },
    gridArea: { flex: 1 },
    row: { flexDirection: 'row' },
    nameCell: {
      width: size.nameWidth,
      // Altura igual à das células: nomes e marcações ficam em colunas separadas
      height: size.rowHeight,
      justifyContent: 'center',
      paddingHorizontal: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
      backgroundColor: colors.surface,
    },
    nameText: { fontSize: FONT_SIZE.caption, fontWeight: '600', color: colors.text },
    cell: {
      width: size.cellWidth,
      height: size.rowHeight,
      alignItems: 'center',
      justifyContent: 'center',
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderLeftColor: colors.border,
    },
    headCell: { backgroundColor: colors.card },
    headText: { fontSize: FONT_SIZE.caption, fontWeight: '800', color: colors.textSecondary },
    cellText: { fontSize: FONT_SIZE.caption, fontWeight: '800' },
    // Alteração em rascunho (não salva): borda azul na célula
    cellDirty: { borderWidth: 1.5, borderColor: colors.primary, borderRadius: 6 },
    pctText: { fontSize: FONT_SIZE.caption, fontWeight: '700', color: colors.textSecondary },
    saveBar: {
      flexDirection: 'row',
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      backgroundColor: colors.surface,
    },
    discardBtn: {
      minHeight: 48,
      paddingHorizontal: 14,
      justifyContent: 'center',
      borderWidth: 1.5,
      borderColor: colors.border,
      borderRadius: 10,
    },
    discardBtnText: { fontSize: 13.5, fontWeight: '700', color: colors.textSecondary },
    saveBtn: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 12,
      minHeight: 48,
      backgroundColor: colors.primary,
      borderRadius: 10,
    },
    saveBtnText: { fontSize: 14.5, fontWeight: '800', color: colors.onPrimary },
    legend: {
      fontSize: FONT_SIZE.caption,
      color: colors.textTertiary,
      textAlign: 'center',
      paddingVertical: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
    },
  });
