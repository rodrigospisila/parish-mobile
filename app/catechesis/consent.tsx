import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  Linking,
  TextInput,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../../src/context/ThemeContext';
import {
  FamilyCatechesisItem,
  canChangeImageConsent,
  getMyFamilyCatechesis,
  isConsentPending,
  recordCatechesisConsent,
} from '../../src/services/catechesisService';
import { CATECHESIS_CONSENT_TEXT as T } from '../../src/constants/catechesisConsent';
import { AUTH_WEB_URL } from '../../src/components/auth/authPalette';
import { Button, Checkbox, ErrorState, FONT_SIZE, LoadingState, RadioOption } from '../../src/components/ui';
import { maskBrDate, parseBrDate } from '../../src/utils/holidays';

/**
 * Termo da catequese (M8): o responsável (ou o próprio adulto) registra pelo
 * app o consentimento do tratamento de dados da matrícula e responde, em
 * separado, sobre o uso de imagem. Nada vem marcado: as duas respostas são
 * escolha explícita. Termo já respondido: a mesma tela muda só a resposta de
 * imagem. Textos em src/constants/catechesisConsent.ts.
 */
export default function CatechesisConsentScreen() {
  const router = useRouter();
  const colors = useColors();
  const styles = createStyles(colors);
  const { enrollmentId } = useLocalSearchParams<{ enrollmentId?: string }>();

  const [item, setItem] = useState<FamilyCatechesisItem | null>(null);
  // full = termo pendente (dados + imagem); image = termo já aceito, muda só a imagem
  const [mode, setMode] = useState<'full' | 'image'>('full');
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dataConsent, setDataConsent] = useState(false);
  const [imageConsent, setImageConsent] = useState<boolean | null>(null);
  const [birthText, setBirthText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const family = await getMyFamilyCatechesis();
      const found = family.find((entry) => entry.enrollmentId === enrollmentId) ?? null;
      if (found && isConsentPending(found)) {
        setMode('full');
        setItem(found);
      } else if (found && canChangeImageConsent(found)) {
        setMode('image');
        setImageConsent(typeof found.imageConsent === 'boolean' ? found.imageConsent : null);
        setItem(found);
      } else {
        setItem(null);
      }
    } catch (error: any) {
      setLoadError(error?.message ?? 'Não foi possível carregar.');
    } finally {
      setIsLoading(false);
    }
  }, [enrollmentId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const needsBirthDate = mode === 'full' && item?.consentNeedsBirthDate === true;

  const handleSubmit = async () => {
    if (!item || submitting) return;
    let birthDate: string | undefined;
    if (needsBirthDate) {
      birthDate = parseBrDate(birthText) ?? undefined;
      if (!birthDate) {
        Alert.alert(T.screenTitle, T.missingBirth);
        return;
      }
    }
    if (mode === 'full' && !dataConsent) {
      Alert.alert(T.screenTitle, T.missingData);
      return;
    }
    if (imageConsent === null) {
      Alert.alert(T.screenTitle, T.missingImage);
      return;
    }
    setSubmitting(true);
    try {
      await recordCatechesisConsent(
        item.enrollmentId,
        mode === 'full' ? { consentGiven: true, imageConsent, ...(birthDate ? { birthDate } : {}) } : { imageConsent },
      );
      Alert.alert(
        mode === 'full' ? T.successTitle : T.imageTitle,
        mode === 'full' ? T.successBody : T.imageChangeSuccess,
        [{ text: 'OK', onPress: () => router.back() }],
      );
    } catch (error: any) {
      Alert.alert('Não foi possível registrar', error?.message ?? 'Tente novamente.');
    } finally {
      setSubmitting(false);
    }
  };

  const isSelf = !!item?.member.isSelf;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.headerBtn}
          onPress={() => router.back()}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Voltar"
        >
          <FontAwesome5 name="arrow-left" size={17} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} accessibilityRole="header">
          {mode === 'image' && item ? T.imageTitle : T.screenTitle}
        </Text>
        <View style={styles.headerBtn} />
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {isLoading ? (
          <LoadingState label="Carregando o termo…" />
        ) : loadError ? (
          <ErrorState message={loadError} onRetry={() => void load()} />
        ) : !item ? (
          <View style={styles.empty}>
            <FontAwesome5 name="check-circle" size={28} color={colors.success} />
            <Text style={styles.emptyText}>{T.notFound}</Text>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => router.back()} accessibilityRole="button">
              <Text style={styles.secondaryBtnText}>Voltar</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            <View style={styles.who}>
              <Text style={styles.whoName}>{isSelf ? 'Você' : item.member.fullName}</Text>
              <Text style={styles.whoMeta}>
                {item.class.name} · {item.class.year} · {item.class.community.name}
              </Text>
            </View>
            <Text style={styles.intro}>
              {mode === 'full' ? T.intro(item.member.fullName, isSelf) : T.imageChangeIntro(item.member.fullName, isSelf)}
            </Text>

            {needsBirthDate && (
              <>
                <Text style={styles.sectionTitle} accessibilityRole="header">{T.birthTitle}</Text>
                <Text style={styles.body}>{T.birthBody}</Text>
                <TextInput
                  style={styles.input}
                  value={birthText}
                  onChangeText={(text) => setBirthText(maskBrDate(text))}
                  placeholder={T.birthPlaceholder}
                  placeholderTextColor={colors.placeholder}
                  keyboardType="number-pad"
                  maxLength={10}
                  accessibilityLabel={T.birthTitle}
                />
              </>
            )}

            {mode === 'full' && (
              <>
                <Text style={styles.sectionTitle} accessibilityRole="header">{T.dataTitle}</Text>
                <Text style={styles.body}>{T.dataBody}</Text>
                {/* Paróquia sem a conferência por IA: o aviso não se aplica */}
                {item.aiDocCheckAvailable !== false && <Text style={styles.body}>{T.aiDocNote}</Text>}
                <Checkbox checked={dataConsent} onChange={setDataConsent} label={T.dataCheckbox(isSelf)} />
              </>
            )}

            <Text style={styles.sectionTitle} accessibilityRole="header">{T.imageTitle}</Text>
            <Text style={styles.body}>{T.imageBody}</Text>
            {mode === 'full' && typeof item.imageConsent === 'boolean' && (
              <Text style={styles.hint}>{T.previousImageAnswer(item.imageConsent)}</Text>
            )}
            {([true, false] as const).map((value) => {
              const on = imageConsent === value;
              return (
                <RadioOption
                  key={String(value)}
                  selected={on}
                  onSelect={() => setImageConsent(value)}
                  label={value ? T.imageYes : T.imageNo}
                  style={[styles.option, on && styles.optionOn]}
                />
              );
            })}

            <Text style={styles.rights}>{T.rights}</Text>
            <View style={styles.links}>
              <TouchableOpacity onPress={() => Linking.openURL(`${AUTH_WEB_URL}/privacidade`)} accessibilityRole="link">
                <Text style={styles.link}>{T.privacyLink}</Text>
              </TouchableOpacity>
              <Text style={styles.linkSep}>·</Text>
              <TouchableOpacity onPress={() => Linking.openURL(`${AUTH_WEB_URL}/termos`)} accessibilityRole="link">
                <Text style={styles.link}>{T.termsLink}</Text>
              </TouchableOpacity>
            </View>

            <Button
              label={mode === 'full' ? T.submit : T.imageChangeSubmit}
              onPress={() => void handleSubmit()}
              loading={submitting}
              busyLabel={T.submitting}
              style={styles.primaryBtn}
            />
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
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
    headerBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    headerTitle: { fontSize: 17, fontWeight: '800', color: colors.text },
    scroll: { padding: 16, paddingBottom: 40 },
    empty: { alignItems: 'center', gap: 12, marginTop: 48, paddingHorizontal: 24 },
    emptyText: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', lineHeight: 20 },
    who: {
      backgroundColor: colors.card,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 12,
    },
    whoName: { fontSize: 15.5, fontWeight: '800', color: colors.text },
    whoMeta: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, marginTop: 2 },
    intro: { fontSize: 14, color: colors.text, lineHeight: 20, marginTop: 14 },
    sectionTitle: { fontSize: 14.5, fontWeight: '800', color: colors.text, marginTop: 18, marginBottom: 4 },
    body: { fontSize: 13, color: colors.textSecondary, lineHeight: 19, marginBottom: 10 },
    hint: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, lineHeight: 18, marginBottom: 8 },
    input: {
      borderWidth: 1,
      borderColor: colors.inputBorder,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 15,
      color: colors.text,
      backgroundColor: colors.card,
    },
    option: {
      borderWidth: 1.5,
      borderColor: colors.inputBorder,
      borderRadius: 10,
      paddingHorizontal: 12,
      marginBottom: 8,
      backgroundColor: colors.card,
    },
    optionOn: { borderColor: colors.primary, backgroundColor: colors.primary + '10' },
    rights: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, lineHeight: 18, marginTop: 14 },
    links: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
    link: { fontSize: 13, fontWeight: '700', color: colors.primary, textDecorationLine: 'underline' },
    linkSep: { color: colors.textTertiary },
    primaryBtn: { marginTop: 20 },
    secondaryBtn: {
      borderWidth: 1.5,
      borderColor: colors.primary,
      borderRadius: 10,
      paddingHorizontal: 16,
      paddingVertical: 8,
      minHeight: 44,
      justifyContent: 'center',
    },
    secondaryBtnText: { color: colors.primary, fontSize: 14, fontWeight: '700' },
  });
