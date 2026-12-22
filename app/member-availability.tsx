import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
// SafeAreaView da safe-area-context: o do react-native só vale no iOS (no Android
// com edge-to-edge o topo ficava sob o relógio/bateria)
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useColors } from '../src/context/ThemeContext';
import { usePlanLock } from '../src/context/EntitlementsContext';
import { PlanLockedScreen } from '../src/components/PlanLockedState';
import {
  Button,
  ErrorState,
  HIT_SLOP,
  MIN_TOUCH,
  Notice,
  ScreenHeader,
  describeLoadError,
} from '../src/components/ui';
import { isoToBr, maskBrDate, parseBrDate } from '../src/utils/holidays';
import {
  MemberAvailabilityResponse,
  getMyAvailability,
  updateMyAvailability,
} from '../src/services/memberAvailabilityService';

type RuleForm = {
  id: string;
  dayOfWeek: number;
  start: string;
  end: string;
  notes: string;
};

type ExceptionForm = {
  id: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  notes: string;
};

const weekdayLabels = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

/** Máscara progressiva hh:mm enquanto digita (só números). */
const maskTime = (raw: string): string => {
  const digits = raw.replace(/\D/g, '').slice(0, 4);
  return digits.length <= 2 ? digits : `${digits.slice(0, 2)}:${digits.slice(2)}`;
};

const minutesToTime = (minutes: number) => {
  const hours = Math.floor(minutes / 60)
    .toString()
    .padStart(2, '0');
  const mins = Math.floor(minutes % 60)
    .toString()
    .padStart(2, '0');
  return `${hours}:${mins}`;
};

/** Aceita "19:00", "9:30", "9" ou "19" (só a hora); devolve minutos do dia. */
const parseTime = (value: string) => {
  const match = /^(\d{1,2})(?::(\d{2}))?$/.exec(value);
  if (!match) {
    return null;
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2] ?? '0');
  if (hours > 23 || minutes > 59) {
    return null;
  }

  return hours * 60 + minutes;
};

/** Retrato do formulário para saber se há alteração não salva. */
const formSnapshot = (rules: RuleForm[], exceptions: ExceptionForm[]) => JSON.stringify({ rules, exceptions });

const toRuleForm = (data: MemberAvailabilityResponse): RuleForm[] =>
  data.rules.map((rule, index) => ({
    id: rule.id || `rule-${index}`,
    dayOfWeek: rule.dayOfWeek,
    start: minutesToTime(rule.startMinutes),
    end: minutesToTime(rule.endMinutes),
    notes: rule.notes || '',
  }));

const toExceptionForm = (data: MemberAvailabilityResponse): ExceptionForm[] =>
  data.exceptions.map((item, index) => {
    const start = new Date(item.startDate);
    const end = new Date(item.endDate);
    return {
      id: item.id || `exception-${index}`,
      startDate: isoToBr(
        `${start.getFullYear()}-${(start.getMonth() + 1).toString().padStart(2, '0')}-${start
          .getDate()
          .toString()
          .padStart(2, '0')}`,
      ),
      startTime: `${start.getHours().toString().padStart(2, '0')}:${start
        .getMinutes()
        .toString()
        .padStart(2, '0')}`,
      endDate: isoToBr(
        `${end.getFullYear()}-${(end.getMonth() + 1).toString().padStart(2, '0')}-${end
          .getDate()
          .toString()
          .padStart(2, '0')}`,
      ),
      endTime: `${end.getHours().toString().padStart(2, '0')}:${end
        .getMinutes()
        .toString()
        .padStart(2, '0')}`,
      notes: item.notes || '',
    };
  });

export default function MemberAvailabilityScreen() {
  // /members/me/availability não exige plano no backend: só um 403
  // PLAN_REQUIRED da própria chamada mostraria o estado calmo
  const reloadOnRecheck = useRef<() => void>(() => undefined);
  const { locked: planLocked, track: trackPlan } = usePlanLock('schedules', {
    onRecheck: () => reloadOnRecheck.current(),
  });
  const colors = useColors();
  const navigation = useNavigation();
  const [availability, setAvailability] = useState<MemberAvailabilityResponse | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const savedSnapshot = useRef('');
  const [rules, setRules] = useState<RuleForm[]>([]);
  const [exceptions, setExceptions] = useState<ExceptionForm[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const styles = createStyles(colors);

  const loadAvailability = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await getMyAvailability();
      const nextRules = toRuleForm(data);
      const nextExceptions = toExceptionForm(data);
      setAvailability(data);
      setRules(nextRules);
      setExceptions(nextExceptions);
      savedSnapshot.current = formSnapshot(nextRules, nextExceptions);
      setLoadError(null);
      trackPlan(null);
    } catch (error) {
      console.error('Erro ao carregar disponibilidade:', error);
      // Fora do plano: a tela mostra o estado calmo
      if (!trackPlan(error)) setLoadError(error);
    } finally {
      setIsLoading(false);
    }
  }, [trackPlan]);
  reloadOnRecheck.current = () => void loadAvailability();

  useFocusEffect(
    useCallback(() => {
      loadAvailability();
    }, [loadAvailability]),
  );

  // Sair com alterações não salvas (seta, gesto ou voltar do Android) pede confirmação
  const isDirty = Boolean(availability?.hasMember) && formSnapshot(rules, exceptions) !== savedSnapshot.current;
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty && !isSaving;
  useEffect(
    () =>
      navigation.addListener('beforeRemove', (event) => {
        if (!isDirtyRef.current) return;
        event.preventDefault();
        Alert.alert('Sair sem salvar?', 'Você mudou sua disponibilidade e ainda não salvou.', [
          { text: 'Continuar editando', style: 'cancel' },
          {
            text: 'Sair sem salvar',
            style: 'destructive',
            onPress: () => navigation.dispatch(event.data.action),
          },
        ]);
      }),
    [navigation],
  );

  const groupedRules = useMemo(() => {
    return weekdayLabels.map((label, dayOfWeek) => ({
      label,
      dayOfWeek,
      items: rules.filter((rule) => rule.dayOfWeek === dayOfWeek),
    }));
  }, [rules]);

  const updateRule = (id: string, key: keyof RuleForm, value: string | number) => {
    setRules((current) =>
      current.map((rule) => (rule.id === id ? { ...rule, [key]: value } : rule)),
    );
  };

  const updateException = (id: string, key: keyof ExceptionForm, value: string) => {
    setExceptions((current) =>
      current.map((item) => (item.id === id ? { ...item, [key]: value } : item)),
    );
  };

  const addRule = (dayOfWeek: number) => {
    setRules((current) => [
      ...current,
      {
        id: `${dayOfWeek}-${Date.now()}-${current.length}`,
        dayOfWeek,
        start: '19:00',
        end: '21:00',
        notes: '',
      },
    ]);
  };

  const addException = () => {
    setExceptions((current) => [
      ...current,
      {
        id: `exception-${Date.now()}-${current.length}`,
        startDate: '',
        startTime: '00:00',
        endDate: '',
        endTime: '23:59',
        notes: '',
      },
    ]);
  };

  const removeRule = (id: string) => {
    setRules((current) => current.filter((rule) => rule.id !== id));
  };

  const removeException = (id: string) => {
    setExceptions((current) => current.filter((item) => item.id !== id));
  };

  const saveAvailability = async () => {
    if (!availability?.hasMember) {
      return;
    }

    const normalizedRules = [];
    for (const rule of rules) {
      const startMinutes = parseTime(rule.start.trim());
      const endMinutes = parseTime(rule.end.trim());

      if (startMinutes === null || endMinutes === null) {
        Alert.alert('Horário inválido', `Use o formato hh:mm (ex.: 19:00) em ${weekdayLabels[rule.dayOfWeek]}.`);
        return;
      }

      if (endMinutes <= startMinutes) {
        Alert.alert('Horário inválido', `O horário final precisa ser depois do inicial em ${weekdayLabels[rule.dayOfWeek]}.`);
        return;
      }

      normalizedRules.push({
        dayOfWeek: rule.dayOfWeek,
        startMinutes,
        endMinutes,
        isActive: true,
        notes: rule.notes.trim() || undefined,
      });
    }

    const normalizedExceptions = [];
    for (const item of exceptions) {
      if (!item.startDate || !item.endDate) {
        Alert.alert('Período incompleto', 'Preencha a data de início e a data do fim dos bloqueios.');
        return;
      }

      const startIso = parseBrDate(item.startDate);
      const endIso = parseBrDate(item.endDate);
      if (!startIso || !endIso) {
        Alert.alert('Data inválida', 'Use o formato dd/mm/aaaa.');
        return;
      }
      const startTimeMinutes = parseTime(item.startTime.trim() || '00:00');
      const endTimeMinutes = parseTime(item.endTime.trim() || '23:59');
      if (startTimeMinutes === null || endTimeMinutes === null) {
        Alert.alert('Hora inválida', 'Use o formato hh:mm (ex.: 08:30).');
        return;
      }

      const start = new Date(`${startIso}T${minutesToTime(startTimeMinutes)}:00`);
      const end = new Date(`${endIso}T${minutesToTime(endTimeMinutes)}:00`);

      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        Alert.alert('Período inválido', 'Revise as datas e horários dos bloqueios.');
        return;
      }

      if (end.getTime() <= start.getTime()) {
        Alert.alert('Período inválido', 'O fim do bloqueio precisa ser depois do início.');
        return;
      }

      normalizedExceptions.push({
        startDate: start.toISOString(),
        endDate: end.toISOString(),
        notes: item.notes.trim() || undefined,
      });
    }

    setIsSaving(true);
    try {
      const updated = await updateMyAvailability({
        rules: normalizedRules,
        exceptions: normalizedExceptions,
      });
      const nextRules = toRuleForm(updated);
      const nextExceptions = toExceptionForm(updated);
      setAvailability(updated);
      setRules(nextRules);
      setExceptions(nextExceptions);
      savedSnapshot.current = formSnapshot(nextRules, nextExceptions);
      Alert.alert('Disponibilidade salva', 'A coordenação já vê sua disponibilidade ao montar as escalas.');
    } catch (error) {
      console.error('Erro ao salvar disponibilidade:', error);
      Alert.alert(
        'Não foi possível salvar',
        error instanceof Error && error.message ? error.message : 'Tente de novo em instantes.',
      );
    } finally {
      setIsSaving(false);
    }
  };

  if (planLocked) {
    return <PlanLockedScreen title="Minha disponibilidade" />;
  }

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <ScreenHeader title="Minha disponibilidade" />
        <View style={styles.centerState}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={styles.centerText}>Carregando disponibilidade...</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!availability && loadError) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <ScreenHeader title="Minha disponibilidade" />
        <ErrorState error={loadError} onRetry={() => void loadAvailability()} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScreenHeader title="Minha disponibilidade" />
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
      >
        <View style={styles.header}>
          {loadError ? (
            <Notice
              tone="warning"
              message={`${describeLoadError(loadError).title}. Mostrando o que foi carregado antes.`}
              actionLabel="Tentar de novo"
              onAction={() => void loadAvailability()}
            />
          ) : null}
          <Text style={styles.subtitle}>
            Diga em que horários da semana você pode servir e os períodos em que não pode (férias,
            viagens). A coordenação vê isso ao montar as escalas.
          </Text>
        </View>

        {!availability?.hasMember ? (
          <View style={styles.centerCard}>
            <Text style={styles.centerTitle}>Sem cadastro de membro</Text>
            <Text style={styles.centerText}>
              Seu usuário ainda não está vinculado a um membro. Peça ao administrador para concluir esse vínculo.
            </Text>
          </View>
        ) : (
          <>
            <View style={styles.section}>
              <Text style={styles.sectionTitle} accessibilityRole="header">Quando posso servir</Text>
              <Text style={styles.sectionSubtitle}>
                Se você informar algum horário, consideramos que nos outros dias e horários você não
                pode. Se pode em qualquer dia, deixe em branco. Dá para pôr mais de um horário no
                mesmo dia.
              </Text>
              <View style={styles.card}>
                {groupedRules.map((day) => (
                  <View key={day.dayOfWeek} style={styles.dayBlock}>
                    <View style={styles.dayHeader}>
                      <Text style={styles.dayTitle}>{day.label}</Text>
                      <TouchableOpacity
                        onPress={() => addRule(day.dayOfWeek)}
                        style={styles.linkButton}
                        hitSlop={HIT_SLOP}
                        accessibilityRole="button"
                        accessibilityLabel={`Adicionar horário em ${day.label}`}
                      >
                        <Text style={styles.addLink}>Adicionar horário</Text>
                      </TouchableOpacity>
                    </View>

                    {day.items.length === 0 ? (
                      <Text style={styles.emptyInline}>Nenhum horário cadastrado.</Text>
                    ) : (
                      day.items.map((rule) => (
                        <View key={rule.id} style={styles.formRow}>
                          <View style={styles.fieldRow}>
                            <View style={styles.field}>
                              <Text style={styles.fieldLabel}>Das</Text>
                              <TextInput
                                value={rule.start}
                                onChangeText={(value) => updateRule(rule.id, 'start', maskTime(value))}
                                placeholder="19:00"
                                placeholderTextColor={colors.placeholder}
                                keyboardType="number-pad"
                                maxLength={5}
                                accessibilityLabel={`${day.label}: das (hora de início)`}
                                style={styles.input}
                              />
                            </View>
                            <View style={styles.field}>
                              <Text style={styles.fieldLabel}>Até</Text>
                              <TextInput
                                value={rule.end}
                                onChangeText={(value) => updateRule(rule.id, 'end', maskTime(value))}
                                placeholder="21:00"
                                placeholderTextColor={colors.placeholder}
                                keyboardType="number-pad"
                                maxLength={5}
                                accessibilityLabel={`${day.label}: até (hora do fim)`}
                                style={styles.input}
                              />
                            </View>
                          </View>
                          <Text style={styles.fieldLabel}>Observação (opcional)</Text>
                          <TextInput
                            value={rule.notes}
                            onChangeText={(value) => updateRule(rule.id, 'notes', value)}
                            placeholder="Ex.: só na Missa da noite"
                            placeholderTextColor={colors.placeholder}
                            accessibilityLabel={`${day.label}: observação (opcional)`}
                            style={styles.input}
                          />
                          <TouchableOpacity
                            onPress={() => removeRule(rule.id)}
                            style={styles.linkButton}
                            hitSlop={HIT_SLOP}
                            accessibilityRole="button"
                            accessibilityLabel={`Remover horário de ${day.label}`}
                          >
                            <Text style={styles.removeLink}>Remover horário</Text>
                          </TouchableOpacity>
                        </View>
                      ))
                    )}
                  </View>
                ))}
              </View>
            </View>

            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <View style={styles.sectionHeaderText}>
                  <Text style={styles.sectionTitle} accessibilityRole="header">Quando não posso</Text>
                  <Text style={styles.sectionSubtitle}>
                    Períodos em que você não pode servir: férias, viagens, retiros ou afastamentos.
                    Vale mesmo sem horários da semana preenchidos.
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={addException}
                  style={styles.linkButton}
                  hitSlop={HIT_SLOP}
                  accessibilityRole="button"
                  accessibilityLabel="Adicionar período em que não posso servir"
                >
                  <Text style={styles.addLink}>Adicionar período</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.card}>
                {exceptions.length === 0 ? (
                  <Text style={styles.emptyInline}>Nenhum período cadastrado.</Text>
                ) : (
                  exceptions.map((item) => (
                    <View key={item.id} style={styles.exceptionCard}>
                      <View style={styles.fieldRow}>
                        <View style={styles.field}>
                          <Text style={styles.fieldLabel}>Início (data)</Text>
                          <TextInput
                            value={item.startDate}
                            onChangeText={(value) => updateException(item.id, 'startDate', maskBrDate(value))}
                            placeholder="dd/mm/aaaa"
                            placeholderTextColor={colors.placeholder}
                            keyboardType="number-pad"
                            maxLength={10}
                            accessibilityLabel="Data de início do período"
                            style={styles.input}
                          />
                        </View>
                        <View style={styles.field}>
                          <Text style={styles.fieldLabel}>Início (hora)</Text>
                          <TextInput
                            value={item.startTime}
                            onChangeText={(value) => updateException(item.id, 'startTime', maskTime(value))}
                            placeholder="00:00"
                            placeholderTextColor={colors.placeholder}
                            keyboardType="number-pad"
                            maxLength={5}
                            accessibilityLabel="Hora de início do período"
                            style={styles.input}
                          />
                        </View>
                      </View>
                      <View style={styles.fieldRow}>
                        <View style={styles.field}>
                          <Text style={styles.fieldLabel}>Fim (data)</Text>
                          <TextInput
                            value={item.endDate}
                            onChangeText={(value) => updateException(item.id, 'endDate', maskBrDate(value))}
                            placeholder="dd/mm/aaaa"
                            placeholderTextColor={colors.placeholder}
                            keyboardType="number-pad"
                            maxLength={10}
                            accessibilityLabel="Data do fim do período"
                            style={styles.input}
                          />
                        </View>
                        <View style={styles.field}>
                          <Text style={styles.fieldLabel}>Fim (hora)</Text>
                          <TextInput
                            value={item.endTime}
                            onChangeText={(value) => updateException(item.id, 'endTime', maskTime(value))}
                            placeholder="23:59"
                            placeholderTextColor={colors.placeholder}
                            keyboardType="number-pad"
                            maxLength={5}
                            accessibilityLabel="Hora do fim do período"
                            style={styles.input}
                          />
                        </View>
                      </View>

                      <Text style={styles.fieldLabel}>Motivo (opcional)</Text>
                      <TextInput
                        value={item.notes}
                        onChangeText={(value) => updateException(item.id, 'notes', value)}
                        placeholder="Ex.: viagem de férias"
                        placeholderTextColor={colors.placeholder}
                        accessibilityLabel="Motivo do período (opcional)"
                        style={styles.input}
                      />

                      <TouchableOpacity
                        onPress={() => removeException(item.id)}
                        style={styles.linkButton}
                        hitSlop={HIT_SLOP}
                        accessibilityRole="button"
                        accessibilityLabel={`Remover período${item.startDate ? ` que começa em ${item.startDate}` : ''}`}
                      >
                        <Text style={styles.removeLink}>Remover período</Text>
                      </TouchableOpacity>
                    </View>
                  ))
                )}
              </View>
            </View>
          </>
        )}
      </ScrollView>
      {availability?.hasMember ? (
        <View style={styles.footer}>
          <Button
            label="Salvar disponibilidade"
            busyLabel="Salvando…"
            loading={isSaving}
            onPress={saveAvailability}
          />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: colors.background,
    },
    scrollView: {
      flex: 1,
    },
    scrollContent: {
      paddingBottom: 24,
    },
    header: {
      paddingHorizontal: 18,
      paddingTop: 12,
      gap: 6,
    },
    subtitle: {
      fontSize: 14,
      color: colors.textSecondary,
      lineHeight: 20,
    },
    section: {
      paddingHorizontal: 18,
      marginTop: 20,
    },
    sectionHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: 12,
      alignItems: 'flex-start',
    },
    sectionHeaderText: {
      flex: 1,
    },
    sectionTitle: {
      fontSize: 13,
      color: colors.textSecondary,
      textTransform: 'uppercase',
      fontWeight: '700',
    },
    sectionSubtitle: {
      fontSize: 13,
      color: colors.textSecondary,
      lineHeight: 18,
      marginTop: 4,
    },
    card: {
      backgroundColor: colors.card,
      borderRadius: 18,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
      marginTop: 10,
      gap: 18,
    },
    dayBlock: {
      gap: 10,
    },
    dayHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: 12,
    },
    dayTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: colors.text,
    },
    formRow: {
      gap: 10,
      backgroundColor: colors.background,
      padding: 12,
      borderRadius: 14,
    },
    input: {
      backgroundColor: colors.inputBackground,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 12,
      color: colors.text,
      borderWidth: 1,
      borderColor: colors.inputBorder,
      fontSize: 14,
    },
    fieldRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 10,
    },
    field: {
      flexGrow: 1,
      flexBasis: 120,
      gap: 4,
    },
    fieldLabel: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    linkButton: {
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
      alignSelf: 'flex-start',
    },
    addLink: {
      fontSize: 13,
      color: colors.primary,
      fontWeight: '700',
    },
    removeLink: {
      fontSize: 13,
      color: colors.error,
      fontWeight: '700',
    },
    emptyInline: {
      fontSize: 13,
      color: colors.textSecondary,
    },
    exceptionCard: {
      gap: 10,
      backgroundColor: colors.background,
      padding: 12,
      borderRadius: 14,
    },
    footer: {
      paddingHorizontal: 18,
      paddingVertical: 12,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      backgroundColor: colors.background,
    },
    centerState: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      gap: 10,
      padding: 24,
    },
    centerCard: {
      margin: 18,
      padding: 20,
      borderRadius: 18,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 8,
    },
    centerTitle: {
      fontSize: 18,
      fontWeight: '700',
      color: colors.text,
      textAlign: 'center',
    },
    centerText: {
      fontSize: 14,
      color: colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
  });
