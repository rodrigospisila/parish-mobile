import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../context/AuthContext';
import { useColors } from '../context/ThemeContext';
import { getErrorMessage, onTermsAcceptanceRequired } from '../config/api';
import { authService } from '../services/authService';
import { privacyService, TermsStatus } from '../services/privacyService';
import { useModalAnimation } from '../hooks/useReduceMotion';
import { AUTH_WEB_URL } from './auth/authPalette';
import { Button, Checkbox, MIN_TOUCH } from './ui';

/**
 * Aviso BLOQUEANTE de aceite dos termos de uso e da política de privacidade
 * (M3/M4 da auditoria): quem entrou sem aceite gravado (conta criada pela
 * gestão, cadastro antigo) ou com aceite de versão anterior só segue depois
 * de aceitar. Consulta o GET /users/me a cada usuário logado e de novo quando
 * alguma tela recebe o 403 TERMS_ACCEPTANCE_REQUIRED (termos mudaram com o app
 * aberto); servidor antigo, sem o campo, não bloqueia ninguém.
 * Quem não concorda pode sair ou excluir a conta daqui mesmo (a API aceita a
 * exclusão com o aceite pendente).
 */
export default function TermsAcceptanceGate({
  onClearChange,
}: {
  /** true quando já se sabe que não há aceite pendente (outros avisos podem aparecer) */
  onClearChange?: (clear: boolean) => void;
} = {}) {
  const { user, isAuthenticated, signOut } = useAuth();
  const colors = useColors();
  const styles = createStyles(colors);
  // Android edge-to-edge: o Modal desenha sob as barras do sistema
  const insets = useSafeAreaInsets();
  const animationType = useModalAnimation('fade');
  const [status, setStatus] = useState<TermsStatus | null>(null);
  /** A consulta do aceite terminou (com ou sem rede) para o usuário atual */
  const [loaded, setLoaded] = useState(false);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Tocou em aceitar sem marcar a caixa */
  const [missingCheck, setMissingCheck] = useState(false);
  /** "Não concordo — excluir minha conta": pede a senha antes de apagar */
  const [deleting, setDeleting] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const userId = user?.id ?? null;
  const loadingRef = useRef(false);

  const load = useCallback(async () => {
    loadingRef.current = true;
    try {
      setStatus(await privacyService.getTermsStatus());
    } catch {
      // Sem rede ou sessão caindo: não bloqueia (tenta de novo no próximo login)
      setStatus(null);
    } finally {
      loadingRef.current = false;
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    setChecked(false);
    setMissingCheck(false);
    setLoaded(false);
    setDeleting(false);
    setDeletePassword('');
    setDeleteError('');
    if (isAuthenticated && userId) void load();
    else setStatus(null);
  }, [isAuthenticated, userId, load]);

  // Alguma tela levou 403 TERMS_ACCEPTANCE_REQUIRED: reconsulta e abre o aviso
  // (várias telas recusadas juntas geram uma consulta só)
  useEffect(() => {
    if (!isAuthenticated || !userId) return;
    return onTermsAcceptanceRequired(() => {
      if (!loadingRef.current) void load();
    });
  }, [isAuthenticated, userId, load]);

  const visible = isAuthenticated && !!status?.termsAcceptanceRequired;

  // Avisa o layout (convite de notificações não pode abrir por cima deste aviso)
  const clear = isAuthenticated && loaded && !visible;
  useEffect(() => {
    onClearChange?.(clear);
  }, [clear, onClearChange]);

  const accept = async () => {
    if (busy) return;
    if (!checked) {
      // Botão sempre ativo: diz o que falta em vez de não responder
      setMissingCheck(true);
      AccessibilityInfo.announceForAccessibility('Marque a caixa "Li e aceito" para continuar.');
      return;
    }
    setBusy(true);
    try {
      await privacyService.acceptTerms(status?.termsVersion);
      setStatus({ ...status, termsAcceptanceRequired: false });
    } catch (error: any) {
      Alert.alert('Não foi possível registrar o aceite', error?.message ?? 'Tente novamente.');
      // Termos atualizados enquanto a tela estava aberta: recarrega a versão
      setChecked(false);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const openDelete = () => {
    setDeletePassword('');
    setDeleteError('');
    setDeleting(true);
  };

  const closeDelete = () => {
    if (deleteBusy) return;
    setDeleting(false);
    setDeletePassword('');
    setDeleteError('');
  };

  const showDeleteError = (message: string) => {
    setDeleteError(message);
    AccessibilityInfo.announceForAccessibility(message);
  };

  const confirmDelete = async () => {
    if (deleteBusy) return;
    if (!deletePassword) {
      showDeleteError('Digite a sua senha para confirmar.');
      return;
    }
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await authService.deleteAccount(deletePassword);
      Alert.alert('Conta excluída', 'Sua conta foi apagada e o seu cadastro, anonimizado.');
      await signOut();
    } catch (error) {
      showDeleteError(getErrorMessage(error));
    } finally {
      setDeleteBusy(false);
    }
  };

  const renderDelete = () => (
    <>
      <Text style={styles.title} accessibilityRole="header">
        Excluir minha conta
      </Text>
      <Text style={styles.body}>
        A conta é apagada e o seu cadastro na comunidade fica anonimizado. Isso não pode ser desfeito. Digite a sua
        senha para confirmar.
      </Text>
      <TextInput
        style={[styles.input, !!deleteError && { borderColor: colors.error }]}
        value={deletePassword}
        onChangeText={(value) => {
          setDeletePassword(value);
          if (deleteError) setDeleteError('');
        }}
        placeholder="Sua senha"
        placeholderTextColor={colors.placeholder}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="done"
        onSubmitEditing={() => void confirmDelete()}
        editable={!deleteBusy}
        accessibilityLabel="Senha"
      />
      {!!deleteError && <Text style={styles.missingText}>{deleteError}</Text>}
      <Button
        label="Excluir minha conta"
        busyLabel="Excluindo…"
        variant="danger"
        onPress={() => void confirmDelete()}
        loading={deleteBusy}
        style={styles.primaryBtn}
      />
      <TouchableOpacity
        style={styles.secondaryBtn}
        onPress={closeDelete}
        disabled={deleteBusy}
        accessibilityRole="button"
      >
        <Text style={styles.secondaryBtnText}>Voltar</Text>
      </TouchableOpacity>
    </>
  );

  const renderAccept = () => (
    <>
      <Text style={styles.title} accessibilityRole="header">
        Termos de uso e privacidade
      </Text>
      <Text style={styles.body}>
        Para continuar usando o Parish, leia e aceite os termos de uso e a política de privacidade. Eles
        explicam quais dados pessoais tratamos, para quê e como você exerce os seus direitos (LGPD).
      </Text>

      <View style={styles.links}>
        <TouchableOpacity
          style={styles.linkTouch}
          onPress={() => Linking.openURL(`${AUTH_WEB_URL}/termos`)}
          accessibilityRole="link"
        >
          <Text style={styles.link}>Termos de uso</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.linkTouch}
          onPress={() => Linking.openURL(`${AUTH_WEB_URL}/privacidade`)}
          accessibilityRole="link"
        >
          <Text style={styles.link}>Política de privacidade</Text>
        </TouchableOpacity>
      </View>

      <Checkbox
        checked={checked}
        onChange={(value) => {
          setChecked(value);
          if (value) setMissingCheck(false);
        }}
        invalid={missingCheck}
        label="Li e aceito os termos de uso e a política de privacidade."
        style={styles.checkRow}
      />
      {missingCheck && (
        <Text style={styles.missingText}>Marque a caixa acima para continuar.</Text>
      )}

      <Button
        label="Aceitar e continuar"
        busyLabel="Registrando…"
        onPress={() => void accept()}
        loading={busy}
        style={styles.primaryBtn}
      />
      <TouchableOpacity
        style={styles.secondaryBtn}
        onPress={() => void signOut()}
        disabled={busy}
        accessibilityRole="button"
      >
        <Text style={styles.secondaryBtnText}>Sair</Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={styles.secondaryBtn}
        onPress={openDelete}
        disabled={busy}
        accessibilityRole="button"
      >
        <Text style={styles.deleteLinkText}>Não concordo — excluir minha conta</Text>
      </TouchableOpacity>
    </>
  );

  return (
    <Modal visible={visible} transparent animationType={animationType} onRequestClose={() => undefined}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* Rola com a fonte do sistema bem aumentada: os botões nunca saem da tela */}
        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            { paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20 },
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.card} accessibilityViewIsModal>
            {deleting ? renderDelete() : renderAccept()}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(11, 28, 44, 0.72)',
    },
    scrollContent: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 20 },
    card: { backgroundColor: colors.card, borderRadius: 16, padding: 20 },
    title: { fontSize: 19, fontWeight: '800', color: colors.text, marginBottom: 10 },
    body: { fontSize: 15, lineHeight: 21, color: colors.textSecondary },
    links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, marginTop: 6 },
    linkTouch: { minHeight: MIN_TOUCH, justifyContent: 'center' },
    link: { fontSize: 15, fontWeight: '700', color: colors.primary, textDecorationLine: 'underline' },
    checkRow: { paddingVertical: 8 },
    missingText: { fontSize: 14, fontWeight: '600', color: colors.error, marginBottom: 4 },
    primaryBtn: { marginTop: 6 },
    secondaryBtn: { minHeight: MIN_TOUCH, paddingVertical: 12, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
    secondaryBtnText: { color: colors.textSecondary, fontSize: 15, fontWeight: '600' },
    deleteLinkText: { color: colors.error, fontSize: 14, fontWeight: '600', textDecorationLine: 'underline' },
    input: {
      minHeight: 48,
      borderWidth: 1,
      borderColor: colors.inputBorder,
      borderRadius: 10,
      paddingHorizontal: 14,
      fontSize: 16,
      color: colors.text,
      backgroundColor: colors.card,
      marginTop: 14,
      marginBottom: 6,
    },
  });
