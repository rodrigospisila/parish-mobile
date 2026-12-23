import React, { useCallback, useEffect, useState } from 'react';
import { TITHE_HIDDEN } from '../src/config/storeRules';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Switch,
  Alert,
  ActivityIndicator,
  Linking,
  RefreshControl,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useRouter } from 'expo-router';
import { FontAwesome5, Ionicons } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { format } from 'date-fns';
import { useAuth } from '../src/context/AuthContext';
import { useColors } from '../src/context/ThemeContext';
import { authService } from '../src/services/authService';
import { privacyService, ConsentRow, ConsentType, Dependent } from '../src/services/privacyService';
import { AUTH_WEB_URL } from '../src/components/auth/authPalette';
import { getSupportEmail } from '../src/config/links';
import { displayEmail } from '../src/utils/displayEmail';
import { ErrorState, FONT_SIZE, MIN_TOUCH, Notice, switchColors } from '../src/components/ui';

const CONSENT_COPY: Record<ConsentType, { title: string; description: string }> = {
  COMMUNICATIONS: {
    title: 'Comunicações não essenciais',
    description:
      TITHE_HIDDEN
        ? 'Notícias, liturgia do dia e lembretes de eventos. Avisos de escala que você pediu continuam chegando.'
        : 'Notícias, liturgia do dia e lembretes de eventos. Avisos de escala e do dízimo que você pediu continuam chegando.',
  },
  IMAGE_USE: {
    title: 'Uso de imagem',
    description: 'Fotos suas em publicações da comunidade (site, redes sociais, murais).',
  },
  DATA_PROCESSING: {
    title: 'Tratamento do cadastro',
    description:
      'Uso do seu cadastro pela comunidade (pastorais, escalas, sacramentos). Para apagar tudo, exclua a conta.',
  },
};

const CONSENT_ORDER: ConsentType[] = ['COMMUNICATIONS', 'IMAGE_USE', 'DATA_PROCESSING'];

/** Textos dos consentimentos do cadastro de um filho/dependente (o responsável decide). */
const dependentCopy = (firstName: string): Record<ConsentType, { title: string; description: string }> => ({
  COMMUNICATIONS: {
    title: CONSENT_COPY.COMMUNICATIONS.title,
    description: `Notícias e lembretes da comunidade ligados ao cadastro de ${firstName}.`,
  },
  IMAGE_USE: {
    title: CONSENT_COPY.IMAGE_USE.title,
    description: `Fotos de ${firstName} em publicações da comunidade (site, redes sociais, murais).`,
  },
  DATA_PROCESSING: {
    title: CONSENT_COPY.DATA_PROCESSING.title,
    description: `Uso do cadastro de ${firstName} pela comunidade (catequese, pastorais, sacramentos). Para apagar o cadastro, fale com a secretaria.`,
  },
});

const firstNameOf = (fullName: string) => fullName.trim().split(/\s+/)[0] || fullName;

/** Salva o JSON no cache do aparelho e abre o compartilhamento. */
const shareJson = async (filename: string, payload: Record<string, unknown>) => {
  const target = `${FileSystem.cacheDirectory}${filename}`;
  await FileSystem.writeAsStringAsync(target, JSON.stringify(payload, null, 2));
  if (!(await Sharing.isAvailableAsync())) {
    Alert.alert('Arquivo gerado', 'Este aparelho não permite compartilhar o arquivo.');
    return;
  }
  await Sharing.shareAsync(target, { mimeType: 'application/json', dialogTitle: filename });
};

/**
 * Privacidade e meus dados (B62 da auditoria): o titular revoga
 * consentimentos, sai das comunicações, baixa os próprios dados e exclui a
 * conta — direitos do art. 18 da LGPD, pelas rotas que a API já tinha.
 */
export default function PrivacyScreen() {
  const router = useRouter();
  const colors = useColors();
  const styles = createStyles(colors);
  const { user, signOut } = useAuth();

  const [memberId, setMemberId] = useState<string | null>(null);
  const [consents, setConsents] = useState<ConsentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Chave "<membro>:<tipo>" do consentimento sendo salvo (próprio ou de dependente)
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  // Filhos/dependentes: o responsável gere os consentimentos e baixa os dados (LGPD art. 14)
  const [dependents, setDependents] = useState<Dependent[]>([]);
  const [dependentConsents, setDependentConsents] = useState<Record<string, ConsentRow[]>>({});
  const [dependentsError, setDependentsError] = useState(false);
  const [exportingDependentId, setExportingDependentId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [askPassword, setAskPassword] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');

  const loadDependents = useCallback(async () => {
    try {
      const list = await privacyService.getDependents();
      const rows = await Promise.all(list.map((dependent) => privacyService.getConsents(dependent.id)));
      setDependents(list);
      setDependentConsents(Object.fromEntries(list.map((dependent, index) => [dependent.id, rows[index]])));
      setDependentsError(false);
    } catch {
      setDependentsError(true);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const id = await privacyService.getMyMemberId();
      setMemberId(id);
      setConsents(id ? await privacyService.getConsents(id) : []);
      setError(null);
    } catch (err) {
      setError(err);
    }
    await loadDependents();
  }, [loadDependents]);

  useEffect(() => {
    load().finally(() => setLoading(false));
  }, [load]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  /** Grava o consentimento do próprio cadastro (dependentId ausente) ou do cadastro de um dependente. */
  const saveConsent = async (targetId: string, type: ConsentType, granted: boolean, dependentId?: string) => {
    setSavingKey(`${targetId}:${type}`);
    try {
      await privacyService.setConsent(targetId, type, granted);
      const update = (previous: ConsentRow[] = []) => [
        ...previous.filter((row) => row.type !== type),
        { type, granted, implicit: false },
      ];
      if (dependentId) {
        setDependentConsents((previous) => ({ ...previous, [dependentId]: update(previous[dependentId]) }));
      } else {
        setConsents((previous) => update(previous));
      }
    } catch (err: any) {
      Alert.alert('Não foi possível salvar', err?.message ?? 'Tente novamente.');
    } finally {
      setSavingKey(null);
    }
  };

  const toggleConsent = (type: ConsentType, granted: boolean, dependent?: Dependent) => {
    const targetId = dependent?.id ?? memberId;
    if (!targetId) return;
    if (type === 'DATA_PROCESSING' && !granted) {
      Alert.alert(
        dependent ? `Revogar o tratamento do cadastro de ${firstNameOf(dependent.fullName)}?` : 'Revogar o tratamento do cadastro?',
        dependent ? dependentCopy(firstNameOf(dependent.fullName)).DATA_PROCESSING.description : CONSENT_COPY.DATA_PROCESSING.description,
        [
          { text: 'Cancelar', style: 'cancel' },
          { text: 'Revogar', style: 'destructive', onPress: () => void saveConsent(targetId, type, granted, dependent?.id) },
        ],
        { cancelable: true },
      );
      return;
    }
    void saveConsent(targetId, type, granted, dependent?.id);
  };

  const exportData = async () => {
    setExporting(true);
    try {
      const payload = await privacyService.exportMyData(memberId);
      await shareJson(`meus-dados-parish-${format(new Date(), 'yyyy-MM-dd')}.json`, payload);
    } catch (err: any) {
      Alert.alert('Não foi possível gerar o arquivo', err?.message ?? 'Tente novamente.');
    } finally {
      setExporting(false);
    }
  };

  const exportDependentData = async (dependent: Dependent) => {
    setExportingDependentId(dependent.id);
    try {
      const payload = await privacyService.exportDependentData(dependent.id);
      const slug = firstNameOf(dependent.fullName)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Za-z0-9]/g, '')
        .toLowerCase();
      await shareJson(`dados-${slug || 'dependente'}-parish-${format(new Date(), 'yyyy-MM-dd')}.json`, payload);
    } catch (err: any) {
      Alert.alert('Não foi possível gerar o arquivo', err?.message ?? 'Tente novamente.');
    } finally {
      setExportingDependentId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deletePassword) return;
    setDeleting(true);
    try {
      await authService.deleteAccount(deletePassword);
      setAskPassword(false);
      setDeletePassword('');
      // deleteAccount já apagou a senha do Face ID/digital, o login salvo e os tokens
      Alert.alert('Conta excluída', 'Sua conta foi apagada e o seu cadastro, anonimizado.');
      await signOut();
    } catch (err: any) {
      setDeleting(false);
      const status = err?.response?.status;
      const msg = err?.response?.data?.message;
      Alert.alert(
        'Não foi possível excluir',
        status === 400 || status === 401 || status === 409 || status === 429
          ? (Array.isArray(msg) ? msg.join(' ') : msg) || 'Confira a senha e tente de novo.'
          : `Não foi possível excluir a conta agora. Tente novamente ou fale com o suporte: ${getSupportEmail()}.`,
      );
    }
  };

  /**
   * Quem entra por Face ID/digital muitas vezes não lembra a senha: sai da conta e
   * abre "Esqueci minha senha" com o e-mail (ou o celular) já preenchido.
   */
  const goToForgotPassword = async () => {
    const login =
      displayEmail(user?.email) || (user?.phone ?? '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
    setAskPassword(false);
    setDeletePassword('');
    await signOut();
    router.replace({ pathname: '/(auth)/forgot-password', params: login ? { login } : {} } as never);
  };

  const forgotPassword = () => {
    Alert.alert(
      'Criar uma nova senha',
      'Você vai sair da conta para criar uma nova senha. Depois de entrar com ela, volte em Perfil → Excluir minha conta.',
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Continuar', onPress: () => void goToForgotPassword() },
      ],
      { cancelable: true },
    );
  };

  const handleDelete = () => {
    Alert.alert(
      'Excluir minha conta',
      'A conta é apagada e o seu cadastro anonimizado: você sai das pastorais, das escalas futuras e das comunidades.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Continuar',
          style: 'destructive',
          onPress: () =>
            Alert.alert('Confirmação final', 'Tem certeza? Esta ação não pode ser desfeita.', [
              { text: 'Cancelar', style: 'cancel' },
              { text: 'Excluir definitivamente', style: 'destructive', onPress: () => setAskPassword(true) },
            ]),
        },
      ],
    );
  };

  const renderConsentRows = (
    targetId: string,
    rows: ConsentRow[],
    copy: Record<ConsentType, { title: string; description: string }>,
    dependent?: Dependent,
  ) =>
    CONSENT_ORDER.map((type, index) => {
      const row = rows.find((item) => item.type === type);
      return (
        <View key={type}>
          {index > 0 && <View style={styles.divider} />}
          <View style={styles.consentRow}>
            <View style={styles.consentText}>
              <Text style={styles.consentTitle}>{copy[type].title}</Text>
              <Text style={styles.consentDescription}>{copy[type].description}</Text>
              {/* Sem escolha gravada: a API devolve o que vale hoje (ex.: comunicações permitidas até desligar) */}
              {row?.implicit && row.granted ? (
                <Text style={styles.consentDefault}>Autorizado por padrão — desligue se não quiser.</Text>
              ) : null}
            </View>
            {savingKey === `${targetId}:${type}` ? (
              <ActivityIndicator color={colors.primary} />
            ) : (
              <Switch
                value={!!row?.granted}
                onValueChange={(value) => toggleConsent(type, value, dependent)}
                {...switchColors(colors)}
                accessibilityLabel={dependent ? `${copy[type].title} de ${dependent.fullName}` : copy[type].title}
              />
            )}
          </View>
        </View>
      );
    });

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <TouchableOpacity style={styles.headerBtn} onPress={() => router.back()} hitSlop={10} accessibilityLabel="Voltar">
          <FontAwesome5 name="arrow-left" size={17} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Privacidade e meus dados</Text>
        <View style={styles.headerBtn} />
      </View>

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.scroll}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={colors.primary} />}
        >
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Consentimentos</Text>
            <View style={styles.card}>
              {error ? (
                <ErrorState
                  compact
                  error={error}
                  title="Não foi possível carregar os seus consentimentos"
                  onRetry={() => void handleRefresh()}
                  retrying={refreshing}
                />
              ) : !memberId ? (
                <Text style={[styles.cardBody, styles.mutedText]}>
                  Sua conta não tem cadastro de membro numa comunidade, então não há consentimentos a gerir aqui.
                </Text>
              ) : (
                renderConsentRows(memberId, consents, CONSENT_COPY)
              )}
            </View>
          </View>

          {dependentsError ? (
            <View style={styles.section}>
              <Notice
                tone="warning"
                message="Não foi possível carregar os cadastros dos seus filhos ou dependentes."
                actionLabel="Tentar de novo"
                onAction={() => void loadDependents()}
              />
            </View>
          ) : null}

          {dependents.map((dependent) => {
            const firstName = firstNameOf(dependent.fullName);
            const exportingThis = exportingDependentId === dependent.id;
            return (
              <View key={dependent.id} style={styles.section}>
                <Text style={styles.sectionTitle} accessibilityRole="header">
                  Cadastro de {dependent.fullName}
                </Text>
                <Text style={styles.sectionHint}>
                  Você é responsável por este cadastro e pode mudar estas autorizações a qualquer momento.
                </Text>
                <View style={styles.card}>
                  {renderConsentRows(dependent.id, dependentConsents[dependent.id] ?? [], dependentCopy(firstName), dependent)}
                  <View style={styles.divider} />
                  <TouchableOpacity
                    style={styles.actionRow}
                    onPress={() => void exportDependentData(dependent)}
                    disabled={exportingThis}
                    accessibilityRole="button"
                    accessibilityLabel={`Baixar os dados de ${dependent.fullName}`}
                    accessibilityState={{ busy: exportingThis }}
                  >
                    <FontAwesome5 name="download" size={17} color={colors.primary} />
                    <Text style={[styles.actionText, styles.consentText]}>
                      {exportingThis ? 'Gerando arquivo...' : `Baixar os dados de ${firstName}`}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })}

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Seus dados</Text>
            <View style={styles.card}>
              <TouchableOpacity style={styles.actionRow} onPress={exportData} disabled={exporting}>
                <Ionicons name="download-outline" size={20} color={colors.primary} />
                <View style={styles.consentText}>
                  <Text style={styles.actionText}>{exporting ? 'Gerando arquivo...' : 'Baixar meus dados'}</Text>
                  <Text style={styles.consentDescription}>
                    {TITHE_HIDDEN
                      ? 'Conta, cadastro, consentimentos, catequese e notificações recebidas.'
                      : 'Conta, cadastro, consentimentos, catequese, dízimo e notificações recebidas.'}
                  </Text>
                </View>
              </TouchableOpacity>
              <View style={styles.divider} />
              <TouchableOpacity style={styles.actionRow} onPress={() => Linking.openURL(`${AUTH_WEB_URL}/privacidade`)}>
                <Ionicons name="shield-checkmark-outline" size={20} color={colors.primary} />
                <Text style={[styles.actionText, styles.consentText]}>Política de privacidade</Text>
              </TouchableOpacity>
              <View style={styles.divider} />
              <TouchableOpacity style={styles.actionRow} onPress={() => Linking.openURL(`${AUTH_WEB_URL}/termos`)}>
                <Ionicons name="document-text-outline" size={20} color={colors.primary} />
                <Text style={[styles.actionText, styles.consentText]}>Termos de uso</Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.section}>
            <TouchableOpacity style={styles.deleteBtn} onPress={handleDelete} disabled={deleting}>
              {deleting ? (
                <ActivityIndicator color={colors.error} />
              ) : (
                <Text style={styles.deleteText}>Excluir minha conta</Text>
              )}
            </TouchableOpacity>
          </View>
        </ScrollView>
      )}
      <Modal visible={askPassword} transparent animationType="fade" onRequestClose={() => setAskPassword(false)}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalBackdrop}
        >
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Confirme a sua senha</Text>
            <Text style={styles.modalText}>Para excluir a conta, digite a senha atual.</Text>
            <TextInput
              style={styles.modalInput}
              value={deletePassword}
              onChangeText={setDeletePassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="Senha atual"
              placeholderTextColor={colors.placeholder}
              accessibilityLabel="Senha atual"
            />
            <TouchableOpacity
              onPress={forgotPassword}
              disabled={deleting}
              accessibilityRole="button"
              style={styles.forgotBtn}
            >
              <Text style={styles.forgotText}>Esqueci minha senha</Text>
            </TouchableOpacity>
            <View style={styles.modalActions}>
              <TouchableOpacity
                onPress={() => {
                  setAskPassword(false);
                  setDeletePassword('');
                }}
                disabled={deleting}
                accessibilityRole="button"
                style={styles.modalBtn}
              >
                <Text style={styles.modalCancel}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => void confirmDelete()}
                disabled={deleting || !deletePassword}
                accessibilityRole="button"
                accessibilityLabel="Excluir a conta"
                accessibilityState={{ disabled: deleting || !deletePassword, busy: deleting }}
                style={styles.modalBtn}
              >
                {deleting ? (
                  <ActivityIndicator color={colors.error} />
                ) : (
                  <Text style={[styles.modalDanger, !deletePassword && { opacity: 0.4 }]}>Excluir</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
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
    headerBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
    headerTitle: { fontSize: 17, fontWeight: '800', color: colors.text },
    scroll: { paddingBottom: 32 },
    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 40 },
    section: { marginTop: 20, paddingHorizontal: 16 },
    sectionTitle: { fontSize: 14, fontWeight: '600', color: colors.textSecondary, textTransform: 'uppercase' },
    sectionHint: { fontSize: 13, color: colors.textSecondary, marginTop: 4, lineHeight: 18 },
    card: { backgroundColor: colors.card, borderRadius: 12, overflow: 'hidden', marginTop: 8 },
    cardBody: { padding: 16 },
    modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
    modalCard: { backgroundColor: colors.card, borderRadius: 14, padding: 20 },
    modalTitle: { fontSize: 17, fontWeight: '800', color: colors.text },
    modalText: { fontSize: 14, color: colors.textSecondary, marginTop: 6 },
    modalInput: {
      marginTop: 14,
      borderWidth: 1,
      borderColor: colors.inputBorder,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 16,
      color: colors.text,
    },
    forgotBtn: { alignSelf: 'flex-start', minHeight: MIN_TOUCH, justifyContent: 'center', marginTop: 4 },
    forgotText: { fontSize: FONT_SIZE.small, fontWeight: '700', color: colors.primary },
    modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 6 },
    modalBtn: { minHeight: MIN_TOUCH, minWidth: MIN_TOUCH, paddingHorizontal: 12, justifyContent: 'center', alignItems: 'center' },
    modalCancel: { fontSize: 16, color: colors.textSecondary, fontWeight: '600' },
    modalDanger: { fontSize: 16, color: colors.error, fontWeight: '800' },
    mutedText: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
    divider: { height: 1, backgroundColor: colors.border, marginLeft: 16 },
    consentRow: { flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12 },
    consentText: { flex: 1 },
    consentTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
    consentDescription: { fontSize: 13, color: colors.textSecondary, marginTop: 3, lineHeight: 18 },
    consentDefault: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, marginTop: 4, fontStyle: 'italic' },
    actionRow: { flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12 },
    actionText: { fontSize: 15, fontWeight: '700', color: colors.primary },
    deleteBtn: {
      borderWidth: 1,
      borderColor: colors.error,
      borderRadius: 12,
      paddingVertical: 14,
      alignItems: 'center',
    },
    deleteText: { color: colors.error, fontSize: 15, fontWeight: '700' },
  });
