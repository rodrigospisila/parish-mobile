import React from 'react';
import { TITHE_HIDDEN } from '../../src/config/storeRules';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  Switch,
  ScrollView,
  ActivityIndicator,
  TextInput,
} from 'react-native';
// SafeAreaView da safe-area-context: o do react-native só vale no iOS (no Android
// com edge-to-edge o topo ficava sob o relógio/bateria)
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useColors, useTheme } from '../../src/context/ThemeContext';
import { useNotifications } from '../../src/context/NotificationContext';
import { authService } from '../../src/services/authService';
import { useCommunity } from '../../src/context/CommunityContext';
import { removeMyCommunity } from '../../src/services/memberCommunitiesService';
import { getMyCatechesisClasses, getMyFamilyCatechesis } from '../../src/services/catechesisService';
import { getParishById } from '../../src/services/churchService';
import { Linking } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import UserAvatar from '../../src/components/UserAvatar';
import { getSupportEmail, hasParishContact, parishContactOptions, supportMailto } from '../../src/config/links';
import { uploadMyAvatar, deleteMyAvatar, hasAvatar, onAvatarVersion } from '../../src/services/avatarService';
import { privacyService } from '../../src/services/privacyService';
import { getErrorMessage } from '../../src/config/api';
import { displayEmail } from '../../src/utils/displayEmail';
import { useEntitlements } from '../../src/context/EntitlementsContext';
import { canManageScheduleCancellations } from '../../src/services/massScheduleService';
import { Button, ChoiceSheet, FONT_SIZE, IconButton, MIN_TOUCH, Sheet, switchColors } from '../../src/components/ui';
import { countLabel } from '../../src/types';

/** Antecedência dos lembretes locais (minutos) */
const REMINDER_OPTIONS: { minutes: number; label: string }[] = [
  { minutes: 15, label: '15 minutos' },
  { minutes: 30, label: '30 minutos' },
  { minutes: 60, label: '1 hora' },
  { minutes: 120, label: '2 horas' },
  { minutes: 1440, label: '1 dia' },
];

/** O comprovante do celular vale 30 min no servidor; reaproveita com folga */
const VERIFIED_PHONE_REUSE_MS = 25 * 60_000;

/** (42) 99999-9999 enquanto digita (até 11 números, com DDD) */
const maskPhone = (raw: string): string => {
  const digits = raw.replace(/\D/g, '').slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 7) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
};

/** Celular gravado (+55…) no formato de leitura */
const formatStoredPhone = (phone?: string | null): string => {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (!digits) return '';
  return maskPhone(digits.length > 11 && digits.startsWith('55') ? digits.slice(2) : digits);
};

/**
 * Versão real do app para o suporte: a do binário (app.json) e, quando o app
 * roda uma atualização OTA, o começo do id dela ("v1.1.0 · atualização a1b2c3d4").
 */
const appVersionLabel = (): string => {
  const version = Constants.expoConfig?.version ?? '?';
  let update = '';
  try {
    if (Updates.updateId && !Updates.isEmbeddedLaunch) update = ` · atualização ${Updates.updateId.slice(0, 8)}`;
  } catch {
    // expo-updates indisponível (Expo Go/dev): mostra só a versão
  }
  return `Parish v${version}${update}`;
};

export default function ProfileScreen() {
  const { user, signOut, updateCommunity, refreshUser } = useAuth();
  const { links, activeCommunityId, setActiveCommunity, refreshLinks } = useCommunity();

  const [catechesisClassCount, setCatechesisClassCount] = React.useState(0);

  // Atalhos de recurso fora do plano da comunidade somem (a tela em si mostra o estado calmo)
  const { isLockedFor } = useEntitlements();
  // No iOS o dízimo fica escondido (src/config/storeRules.ts)
  const titheLocked = TITHE_HIDDEN || isLockedFor('tithe', user?.communityId);
  const availabilityLocked = isLockedFor('schedules', user?.communityId);
  const catechesisLocked = isLockedFor('catechesis', user?.communityId) && catechesisClassCount === 0;
  // Grátis: a equipe avisa que um horário fixo (missa, confissão) não vai acontecer
  const canSuspendSchedules = canManageScheduleCancellations(user?.role);

  // Revalida os vínculos ao abrir o perfil (cobre revogações feitas pela web)
  useFocusEffect(
    React.useCallback(() => {
      void refreshLinks();
      // Após o login a resposta traz só os IDs — sem isto a Comunidade fica
      // "Definir" até o app ir a background e voltar
      void refreshUser();
      Promise.all([
        getMyCatechesisClasses().catch(() => []),
        getMyFamilyCatechesis().catch(() => []),
      ])
        .then(([classes, family]) => setCatechesisClassCount(classes.length + family.length))
        .catch(() => setCatechesisClassCount(0));
    }, [refreshLinks, refreshUser]),
  );

  // Fallback: usuários antigos podem ter parishId nulo no cadastro — o vínculo
  // principal de comunidade resolve a paróquia para exibição
  const primaryLink = links.find((link) => link.isPrimary) ?? links[0];

  // Contato da secretaria paroquial (telefone/e-mail da paróquia)
  const [parishContact, setParishContact] = React.useState<{
    phone?: string | null;
    email?: string | null;
    website?: string | null;
  } | null>(null);
  const parishIdForContact = user?.parishId ?? (primaryLink?.community as any)?.parish?.id;
  React.useEffect(() => {
    if (!parishIdForContact) return;
    getParishById(parishIdForContact)
      .then((parish: any) =>
        setParishContact({ phone: parish?.phone, email: parish?.email, website: parish?.website }),
      )
      .catch(() => setParishContact(null));
  }, [parishIdForContact]);
  const router = useRouter();
  const colors = useColors();
  const { theme, setTheme, isDark } = useTheme();
  const {
    settings,
    isPermissionGranted,
    permissionStatus,
    canAskPermissionAgain,
    requestPermission,
    openSystemSettings,
    scheduledCount,
    updateSettings,
    testNotification,
  } = useNotifications();

  // Com sinal fraco o aviso ao servidor demora: "Saindo…" e botão travado até terminar
  const [signingOut, setSigningOut] = React.useState(false);
  const confirmSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      setSigningOut(false);
    }
  };

  const handleSignOut = () => {
    if (signingOut) return;
    Alert.alert(
      'Sair',
      'Tem certeza que deseja sair?',
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Sair', onPress: () => void confirmSignOut(), style: 'destructive' },
      ],
      { cancelable: true }
    );
  };

  // Exclusão da conta mora na tela Privacidade (pede a senha atual — R2#25)
  const handleDeleteAccount = () => router.push('/privacy' as never);

  const handleThemeChange = (value: boolean) => setTheme(value ? 'dark' : 'light');

  const handleNotificationToggle = async (value: boolean) => {
    if (value && !isPermissionGranted) {
      // Nunca perguntado (ou o sistema ainda deixa perguntar): o gesto de ligar
      // é a autorização para abrir o diálogo do sistema
      if (permissionStatus === 'undetermined' || canAskPermissionAgain) {
        const granted = await requestPermission();
        if (granted) await updateSettings({ enabled: true });
        return;
      }
      Alert.alert(
        'Notificações desligadas no aparelho',
        'Para receber avisos de escala, catequese e da paróquia, ative as notificações do Parish nos Ajustes do aparelho.',
        [
          { text: 'Agora não', style: 'cancel' },
          { text: 'Abrir Ajustes', onPress: openSystemSettings },
        ],
      );
      return;
    }
    await updateSettings({ enabled: value });
  };

  const handleEventRemindersToggle = async (value: boolean) => {
    await updateSettings({ eventReminders: value });
  };

  // Escolhas com mais de 3 opções vão numa folha (no Android o Alert mostra só 3 botões)
  const [reminderMenu, setReminderMenu] = React.useState(false);
  const [photoMenu, setPhotoMenu] = React.useState(false);
  const [contactMenu, setContactMenu] = React.useState(false);
  const [savingPhoto, setSavingPhoto] = React.useState(false);
  // null = não deu para saber (sem internet): "Remover foto" continua oferecido
  const [hasPhoto, setHasPhoto] = React.useState<boolean | null>(null);
  const userId = user?.id;
  React.useEffect(() => {
    if (!userId) return;
    const check = () => void hasAvatar(userId).then(setHasPhoto);
    check();
    return onAvatarVersion(check);
  }, [userId]);

  const handleTestNotification = async () => {
    if (!isPermissionGranted) {
      Alert.alert('Permissão necessária', 'Você precisa permitir notificações para testar.', [{ text: 'OK' }]);
      return;
    }
    await testNotification();
    Alert.alert('Notificação enviada', 'Verifique a central de notificações do seu dispositivo.');
  };

  const formatReminderTime = (minutes: number): string => {
    const known = REMINDER_OPTIONS.find((option) => option.minutes === minutes);
    if (known) return known.label;
    if (minutes >= 1440) return countLabel(Math.floor(minutes / 1440), 'dia', 'dias');
    if (minutes >= 60) return countLabel(Math.floor(minutes / 60), 'hora', 'horas');
    return countLabel(minutes, 'minuto', 'minutos');
  };

  /** Trocar/remover a foto de perfil (aparece em todos os avatares do app). */
  const sendPhoto = async (asset: ImagePicker.ImagePickerAsset) => {
    setSavingPhoto(true);
    try {
      await uploadMyAvatar({ uri: asset.uri, mimeType: asset.mimeType, fileName: asset.fileName ?? 'avatar.jpg' });
      Alert.alert('Foto atualizada', 'Sua foto de perfil foi trocada.');
    } catch (error: any) {
      Alert.alert(
        'Não foi possível trocar a foto',
        error?.response?.status === 413
          ? 'A foto passa de 3 MB. Escolha outra ou recorte um pedaço menor.'
          : getErrorMessage(error),
      );
    } finally {
      setSavingPhoto(false);
    }
  };

  const takePhoto = async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(
          'Câmera sem permissão',
          'Para tirar a foto do perfil, permita o acesso à câmera nos Ajustes do aparelho. Você também pode escolher uma foto da galeria.',
          [
            { text: 'Agora não', style: 'cancel' },
            { text: 'Abrir Ajustes', onPress: () => void Linking.openSettings() },
          ],
          { cancelable: true },
        );
        return;
      }
      const picked = await ImagePicker.launchCameraAsync({ quality: 0.4, allowsEditing: true, aspect: [1, 1] });
      const asset = picked.assets?.[0];
      if (asset) void sendPhoto(asset);
    } catch {
      Alert.alert('Não foi possível abrir a câmera', 'Tente de novo ou escolha uma foto da galeria.');
    }
  };

  const pickPhoto = async () => {
    try {
      const picked = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.4,
        allowsEditing: true,
        aspect: [1, 1],
      });
      const asset = picked.assets?.[0];
      if (asset) void sendPhoto(asset);
    } catch {
      Alert.alert('Não foi possível abrir a galeria', 'Tente de novo em instantes.');
    }
  };

  const confirmRemovePhoto = () => {
    Alert.alert(
      'Remover sua foto de perfil?',
      'No lugar dela aparecem as iniciais do seu nome.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Remover',
          style: 'destructive',
          onPress: async () => {
            setSavingPhoto(true);
            try {
              await deleteMyAvatar();
            } catch (error) {
              Alert.alert('Não foi possível remover a foto', getErrorMessage(error));
            } finally {
              setSavingPhoto(false);
            }
          },
        },
      ],
      { cancelable: true },
    );
  };

  // Correção dos próprios dados (LGPD art. 18, III): nome, e-mail e celular
  const [editOpen, setEditOpen] = React.useState(false);
  const [editName, setEditName] = React.useState('');
  const [editEmail, setEditEmail] = React.useState('');
  const [editPhone, setEditPhone] = React.useState('');
  const [editCode, setEditCode] = React.useState('');
  const [codeSentTo, setCodeSentTo] = React.useState<string | null>(null);
  const [editPassword, setEditPassword] = React.useState('');
  const [sendingCode, setSendingCode] = React.useState(false);
  const [savingData, setSavingData] = React.useState(false);
  // O servidor apaga o código ao conferir: se o salvamento falhar depois (senha
  // errada, e-mail já usado, sem internet), a nova tentativa usa o comprovante
  // já recebido em vez de conferir de novo um código que não existe mais
  const verifiedPhone = React.useRef<{ phone: string; code: string; token: string; at: number } | null>(null);
  const currentEmail = displayEmail(user?.email);
  const typedEmail = editEmail.trim().toLowerCase();
  const emailChanged = !!typedEmail && typedEmail !== currentEmail.toLowerCase();
  const phoneDigits = editPhone.replace(/\D/g, '');
  const needsPassword = emailChanged || phoneDigits.length > 0;

  const openEditData = () => {
    setEditName(user?.name ?? '');
    setEditEmail(currentEmail);
    setEditPhone('');
    setEditCode('');
    setCodeSentTo(null);
    setEditPassword('');
    verifiedPhone.current = null;
    setEditOpen(true);
  };

  const sendPhoneCode = async () => {
    if (phoneDigits.length !== 11) {
      Alert.alert('Celular incompleto', 'Digite o celular novo com DDD: 11 números, por exemplo (42) 99999-9999.');
      return;
    }
    setSendingCode(true);
    try {
      await authService.sendOtp(phoneDigits);
      verifiedPhone.current = null;
      setCodeSentTo(phoneDigits);
      setEditCode('');
    } catch (error: any) {
      Alert.alert('Não foi possível enviar o código', error?.message ?? 'Tente novamente.');
    } finally {
      setSendingCode(false);
    }
  };

  const saveMyData = async () => {
    const name = editName.replace(/\s+/g, ' ').trim();
    if (!name) {
      Alert.alert('Informe o nome', 'O nome não pode ficar em branco.');
      return;
    }
    if (phoneDigits && codeSentTo !== phoneDigits) {
      Alert.alert('Confirme o celular', 'Toque em "Enviar código" e digite o código que chegar por SMS no celular novo.');
      return;
    }
    if (phoneDigits && editCode.trim().length < 6) {
      Alert.alert('Digite o código', 'Digite o código de 6 números que chegou por SMS.');
      return;
    }
    if (needsPassword && !editPassword) {
      Alert.alert('Digite a sua senha', 'Para trocar o e-mail ou o celular, confirme com a sua senha atual.');
      return;
    }
    setSavingData(true);
    try {
      let verifiedPhoneToken: string | undefined;
      if (phoneDigits) {
        const code = editCode.trim();
        const previous = verifiedPhone.current;
        if (
          previous &&
          previous.phone === phoneDigits &&
          previous.code === code &&
          Date.now() - previous.at < VERIFIED_PHONE_REUSE_MS
        ) {
          verifiedPhoneToken = previous.token;
        } else {
          verifiedPhoneToken = await authService.verifyOtp(phoneDigits, code);
          verifiedPhone.current = { phone: phoneDigits, code, token: verifiedPhoneToken, at: Date.now() };
        }
      }
      await privacyService.updateMyAccount({
        ...(name !== user?.name ? { name } : {}),
        ...(emailChanged ? { email: typedEmail } : {}),
        ...(verifiedPhoneToken ? { verifiedPhoneToken } : {}),
        ...(needsPassword ? { currentPassword: editPassword } : {}),
      });
      verifiedPhone.current = null;
      // O login lembrado e o da biometria passam para o e-mail/celular novo
      if (needsPassword) {
        await authService.loginChanged(
          {
            ...(emailChanged ? { email: typedEmail } : {}),
            ...(verifiedPhoneToken ? { phone: phoneDigits } : {}),
          },
          editPassword,
        );
      }
      await refreshUser().catch(() => undefined);
      setEditOpen(false);
      Alert.alert('Dados atualizados', 'Seus dados foram corrigidos.');
    } catch (error: any) {
      Alert.alert('Não foi possível salvar', error?.message ?? 'Tente novamente.');
    } finally {
      setSavingData(false);
    }
  };

  const styles = createStyles(colors);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <ScrollView style={styles.scrollView} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Trocar foto do perfil"
            accessibilityState={{ busy: savingPhoto, disabled: savingPhoto }}
            activeOpacity={0.8}
            onPress={() => setPhotoMenu(true)}
            disabled={savingPhoto}
          >
            <UserAvatar
              userId={user?.id}
              name={user?.name}
              size={84}
              style={{ backgroundColor: colors.primary }}
            />
            {savingPhoto ? (
              <View style={styles.avatarBusy}>
                <ActivityIndicator color={colors.onFill} />
              </View>
            ) : null}
            <View style={styles.avatarEditBadge}>
              <FontAwesome5 name="camera" size={12} color={colors.onPrimary} />
            </View>
          </TouchableOpacity>
          <Text style={styles.avatarHint}>{savingPhoto ? 'Salvando a foto…' : 'Toque para trocar a foto'}</Text>
          <Text style={styles.userName}>{user?.name || 'Usuário'}</Text>
          <Text style={styles.userEmail}>{displayEmail(user?.email)}</Text>
          {!availabilityLocked && (
            <TouchableOpacity
              style={styles.headerAction}
              onPress={() => router.push('/member-availability')}
              accessibilityRole="button"
              accessibilityLabel="Minha disponibilidade nas escalas. Avise quando não puder servir"
            >
              <Text style={styles.headerActionText}>Minha disponibilidade nas escalas</Text>
            </TouchableOpacity>
          )}
          {!catechesisLocked && (
            <TouchableOpacity
              style={[styles.headerAction, { marginTop: 8 }]}
              onPress={() => router.push('/catechesis' as never)}
              accessibilityRole="button"
            >
              <Text style={styles.headerActionText}>Catequese</Text>
            </TouchableOpacity>
          )}
          {canSuspendSchedules && (
            <TouchableOpacity
              style={[styles.headerAction, { marginTop: 8 }]}
              onPress={() => router.push('/horarios-da-semana' as never)}
              accessibilityRole="button"
              accessibilityLabel="Horários da semana. Avise quando uma missa ou um atendimento não vai acontecer"
            >
              <Text style={styles.headerActionText}>Horários da semana</Text>
            </TouchableOpacity>
          )}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Informações</Text>
          <View style={styles.card}>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Nome</Text>
              <Text style={styles.infoValue}>{user?.name || 'Não informado'}</Text>
            </View>
            <View style={styles.divider} />
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>E-mail</Text>
              <Text style={styles.infoValue}>{displayEmail(user?.email) || 'Não informado'}</Text>
            </View>
            <View style={styles.divider} />
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Celular</Text>
              <Text style={styles.infoValue}>{formatStoredPhone(user?.phone) || 'Não informado'}</Text>
            </View>
            <View style={styles.divider} />
            <TouchableOpacity
              style={styles.infoRow}
              onPress={openEditData}
              accessibilityRole="button"
              accessibilityLabel="Corrigir meus dados: nome, e-mail ou celular"
            >
              <Text style={styles.infoLabel}>Meus dados</Text>
              <View style={styles.infoValueLink}>
                <Text style={[styles.infoValue, { color: colors.primary }]}>Corrigir</Text>
                <FontAwesome5 name="chevron-right" size={13} color={colors.textTertiary} />
              </View>
            </TouchableOpacity>
            <View style={styles.divider} />
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Paróquia</Text>
              <Text style={[styles.infoValue, styles.infoValueSpaced]} numberOfLines={2}>
                {user?.parish?.name || primaryLink?.community?.parish?.name || 'Não informada'}
              </Text>
            </View>
            {parishContact && hasParishContact(parishContact) ? (
              <>
                <View style={styles.divider} />
                <TouchableOpacity
                  style={styles.infoRow}
                  activeOpacity={0.7}
                  onPress={() => setContactMenu(true)}
                  accessibilityRole="button"
                >
                  <Text style={styles.infoLabel}>Secretaria</Text>
                  <View style={styles.infoValueLink}>
                    <Text style={[styles.infoValue, { color: colors.primary }]}>Falar com a secretaria</Text>
                    <FontAwesome5 name="chevron-right" size={13} color={colors.textTertiary} />
                  </View>
                </TouchableOpacity>
              </>
            ) : null}
            {!titheLocked && (
              <>
                <View style={styles.divider} />
                <TouchableOpacity
                  style={styles.infoRow}
                  onPress={() => router.push('/tithe' as never)}
                  accessibilityRole="button"
                >
                  <Text style={styles.infoLabel}>Dízimo</Text>
                  <View style={styles.infoValueLink}>
                    <Text style={[styles.infoValue, { color: colors.primary }]}>Dízimo e ofertas</Text>
                    <FontAwesome5 name="chevron-right" size={13} color={colors.textTertiary} />
                  </View>
                </TouchableOpacity>
              </>
            )}
            <View style={styles.divider} />
            {/* Governança de acesso (D4.7): 2FA e dispositivos conhecidos */}
            <TouchableOpacity style={styles.infoRow} onPress={() => router.push('/security' as never)}>
              <Text style={styles.infoLabel}>Segurança</Text>
              <View style={styles.infoValueLink}>
                <Text style={[styles.infoValue, { color: colors.primary }]} numberOfLines={1}>
                  {user?.twoFactorEnabled ? 'Duas etapas ativas' : 'Duas etapas e dispositivos'}
                </Text>
                <FontAwesome5 name="chevron-right" size={13} color={colors.textTertiary} />
              </View>
            </TouchableOpacity>
            <View style={styles.divider} />
            {/* Direitos do titular (LGPD — B62): consentimentos, exportação e exclusão */}
            <TouchableOpacity
              style={styles.infoRow}
              onPress={() => router.push('/privacy' as never)}
              accessibilityRole="button"
              accessibilityLabel="Privacidade: consentimentos e meus dados"
            >
              <Text style={styles.infoLabel}>Privacidade</Text>
              <View style={styles.infoValueLink}>
                <Text style={[styles.infoValue, { color: colors.primary }]} numberOfLines={2}>
                  Consentimentos e meus dados
                </Text>
                <FontAwesome5 name="chevron-right" size={13} color={colors.textTertiary} />
              </View>
            </TouchableOpacity>
            <View style={styles.divider} />
            {/* Só informa: a troca é pelo botão "Trocar paróquia / comunidade" logo abaixo */}
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Comunidade</Text>
              <Text style={[styles.infoValue, styles.infoValueSpaced]} numberOfLines={2}>
                {user?.community?.name || primaryLink?.community?.name || 'Não definida'}
              </Text>
            </View>
          </View>
          <TouchableOpacity
            style={styles.changeCommunityBtn}
            onPress={() => router.push('/change-community' as never)}
            activeOpacity={0.8}
            accessibilityRole="button"
          >
            <FontAwesome5 name="exchange-alt" size={15} color={colors.primary} />
            <Text style={styles.changeCommunityText}>Trocar paróquia / comunidade</Text>
          </TouchableOpacity>
        </View>

        {/* Minhas comunidades (multi-comunidade, Fase 3) */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Minhas comunidades</Text>
          <View style={styles.card}>
            {links.length === 0 ? (
              <View style={styles.infoRow}>
                <Text style={[styles.infoValue, { textAlign: 'left', flex: 1 }]}>
                  {user?.community?.name
                    ? `⭐ ${user.community.name} (principal)`
                    : 'Nenhuma comunidade vinculada ainda.'}
                </Text>
              </View>
            ) : (
              links.map((link, index) => (
                <React.Fragment key={link.id}>
                  {index > 0 && <View style={styles.divider} />}
                  <View style={styles.infoRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.infoValue, { textAlign: 'left', color: colors.text }]} numberOfLines={2}>
                        {link.isPrimary ? '⭐ ' : '🔗 '}
                        {link.community.name}
                        {link.isPrimary ? ' · principal' : ''}
                        {link.communityId === activeCommunityId ? ' · em foco' : ''}
                      </Text>
                      {link.community.parish?.name ? (
                        <Text
                          style={[styles.infoValue, { textAlign: 'left', fontSize: 13 }]}
                          numberOfLines={2}
                        >
                          {link.community.parish.name}
                        </Text>
                      ) : null}
                    </View>
                    {!link.isPrimary && (
                      <IconButton
                        icon="ellipsis-h"
                        label={`Opções do vínculo com ${link.community.name}`}
                        color={colors.textSecondary}
                        onPress={() => {
                          Alert.alert(link.community.name, 'O que deseja fazer com este vínculo?', [
                            {
                              text: 'Tornar principal',
                              onPress: () => {
                                Alert.alert(
                                  'Trocar comunidade principal',
                                  `${link.community.name} vira sua comunidade principal e a atual passa a ser um vínculo secundário.${
                                    link.community.parish?.id &&
                                    primaryLink?.community?.parish?.id &&
                                    link.community.parish.id !== primaryLink.community.parish.id
                                      ? ' Como ela é de outra paróquia, o seu cadastro passa para essa paróquia.'
                                      : ''
                                  }`,
                                  [
                                    { text: 'Cancelar', style: 'cancel' },
                                    {
                                      text: 'Confirmar',
                                      onPress: async () => {
                                        try {
                                          await updateCommunity(link.communityId, true);
                                          await refreshLinks();
                                          await setActiveCommunity(link.communityId);
                                        } catch (error: any) {
                                          Alert.alert('Não foi possível trocar', error?.message ?? 'Tente novamente.');
                                        }
                                      },
                                    },
                                  ],
                                );
                              },
                            },
                            {
                              text: 'Remover vínculo',
                              style: 'destructive',
                              onPress: async () => {
                                try {
                                  await removeMyCommunity(link.communityId);
                                  await refreshLinks();
                                  if (activeCommunityId === link.communityId && user?.communityId) {
                                    await setActiveCommunity(user.communityId);
                                  }
                                } catch (error: any) {
                                  Alert.alert('Erro', error?.message ?? 'Não foi possível remover.');
                                }
                              },
                            },
                            { text: 'Cancelar', style: 'cancel' },
                          ], { cancelable: true });
                        }}
                      />
                    )}
                  </View>
                </React.Fragment>
              ))
            )}
          </View>
          <TouchableOpacity
            style={styles.changeCommunityBtn}
            onPress={() => router.push('/link-community' as never)}
            activeOpacity={0.8}
          >
            <FontAwesome5 name="plus-circle" size={15} color={colors.primary} />
            <Text style={styles.changeCommunityText}>Vincular outra comunidade</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Notificações</Text>
          <View style={styles.card}>
            <View style={styles.preferenceRow}>
              <View style={styles.preferenceTextContainer}>
                <Text style={styles.preferenceLabel}>Notificações</Text>
                <Text style={styles.preferenceDescription}>
                  {isPermissionGranted
                    ? settings.enabled
                      ? `Avisos da paróquia e lembretes neste aparelho · ${countLabel(scheduledCount, 'lembrete agendado', 'lembretes agendados')}`
                      : 'Desligadas neste aparelho: avisos da paróquia e lembretes não chegam aqui'
                    : permissionStatus === 'denied' && !canAskPermissionAgain
                      ? 'Desligadas no aparelho — toque para abrir os Ajustes'
                      : 'Toque para ativar os avisos'}
                </Text>
              </View>
              <Switch
                value={settings.enabled && isPermissionGranted}
                onValueChange={handleNotificationToggle}
                {...switchColors(colors)}
                accessibilityLabel="Notificações"
              />
            </View>

            {settings.enabled && isPermissionGranted && (
              <>
                <View style={styles.divider} />
                <View style={styles.preferenceRow}>
                  <View style={styles.preferenceTextContainer}>
                    <Text style={styles.preferenceLabel}>Lembretes de eventos e horários favoritos</Text>
                    <Text style={styles.preferenceDescription}>
                      Lembrete neste aparelho antes dos eventos e das missas que você marcou como favoritas. Os avisos de
                      escala vêm da coordenação e continuam chegando.
                    </Text>
                  </View>
                  <Switch
                    value={settings.eventReminders}
                    onValueChange={handleEventRemindersToggle}
                    {...switchColors(colors)}
                    accessibilityLabel="Lembretes de eventos e horários favoritos"
                  />
                </View>
                <View style={styles.divider} />
                <TouchableOpacity
                  style={styles.preferenceRow}
                  onPress={() => setReminderMenu(true)}
                  accessibilityRole="button"
                  accessibilityLabel={`Tempo de antecedência: ${formatReminderTime(settings.reminderTime)} antes`}
                >
                  <View style={styles.preferenceTextContainer}>
                    <Text style={styles.preferenceLabel}>Tempo de antecedência</Text>
                    <Text style={styles.preferenceDescription}>
                      Notificar {formatReminderTime(settings.reminderTime)} antes
                    </Text>
                  </View>
                  <Text style={styles.chevron}>›</Text>
                </TouchableOpacity>
                <View style={styles.divider} />
                <TouchableOpacity style={styles.preferenceRow} onPress={handleTestNotification} accessibilityRole="button">
                  <View style={styles.preferenceTextContainer}>
                    <Text style={styles.preferenceLabel}>Testar notificação</Text>
                    <Text style={styles.preferenceDescription}>Enviar uma notificação de teste</Text>
                  </View>
                  <Text style={styles.chevron}>›</Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Aparência</Text>
          <View style={styles.card}>
            <View style={styles.preferenceRow}>
              <View style={styles.preferenceTextContainer}>
                <Text style={styles.preferenceLabel}>Modo escuro</Text>
                <Text style={styles.preferenceDescription}>
                  {theme === 'system' ? 'Seguindo o sistema' : isDark ? 'Ativado' : 'Desativado'}
                </Text>
              </View>
              <Switch
                value={isDark}
                onValueChange={handleThemeChange}
                {...switchColors(colors)}
                accessibilityLabel="Modo escuro"
              />
            </View>
            <View style={styles.divider} />
            <TouchableOpacity
              style={styles.preferenceRow}
              onPress={() => setTheme('system')}
              accessibilityRole="radio"
              accessibilityState={{ checked: theme === 'system' }}
            >
              <View style={styles.preferenceTextContainer}>
                <Text style={styles.preferenceLabel}>Usar tema do sistema</Text>
                <Text style={styles.preferenceDescription}>
                  Alternar automaticamente entre claro e escuro
                </Text>
              </View>
              {theme === 'system' && <Text style={styles.checkmark}>✓</Text>}
            </TouchableOpacity>
          </View>
        </View>

        <TouchableOpacity
          style={[styles.signOutButton, signingOut && styles.signOutBusy]}
          onPress={handleSignOut}
          disabled={signingOut}
          accessibilityRole="button"
          accessibilityState={{ busy: signingOut, disabled: signingOut }}
        >
          {signingOut ? <ActivityIndicator color={colors.onFill} /> : null}
          <Text style={styles.signOutText}>{signingOut ? 'Saindo…' : 'Sair da conta'}</Text>
        </TouchableOpacity>

        {/* Zona de risco — exclusão da conta (App Store 5.1.1(v) / LGPD) */}
        <TouchableOpacity style={styles.deleteButton} onPress={handleDeleteAccount} activeOpacity={0.7}>
          <Text style={styles.deleteText}>Excluir minha conta</Text>
        </TouchableOpacity>
        <Text style={styles.deleteHint}>
          Remove permanentemente sua conta e seus dados pessoais.
        </Text>

        <View style={styles.versionContainer}>
          <Text style={styles.versionText}>{appVersionLabel()}</Text>
          {/* Suporte do Parish (saas-implantacao-06): e-mail por env, com a versão no corpo */}
          <TouchableOpacity
            onPress={() =>
              Linking.openURL(supportMailto('Suporte do app Parish', `

—
${appVersionLabel()}`)).catch(() =>
                Alert.alert('Suporte do Parish', `Escreva para ${getSupportEmail()}`),
              )
            }
            accessibilityRole="link"
            hitSlop={8}
          >
            <Text style={[styles.versionText, { color: colors.primary, marginTop: 4 }]}>
              Suporte: {getSupportEmail()}
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>

      <ChoiceSheet
        visible={reminderMenu}
        onClose={() => setReminderMenu(false)}
        title="Tempo de antecedência"
        message="Quanto tempo antes do evento você quer ser avisado?"
        options={REMINDER_OPTIONS.map((option) => ({
          label: option.label,
          icon: option.minutes === settings.reminderTime ? 'check' : 'clock',
          accessibilityHint: option.minutes === settings.reminderTime ? 'Opção atual' : undefined,
          onPress: () => void updateSettings({ reminderTime: option.minutes }),
        }))}
      />

      <ChoiceSheet
        visible={contactMenu}
        onClose={() => setContactMenu(false)}
        title="Falar com a secretaria"
        message="Como prefere entrar em contato?"
        options={parishContact ? parishContactOptions(parishContact) : []}
      />

      <ChoiceSheet
        visible={photoMenu}
        onClose={() => setPhotoMenu(false)}
        title="Foto do perfil"
        options={[
          { label: 'Tirar foto', icon: 'camera', onPress: () => void takePhoto() },
          { label: 'Escolher da galeria', icon: 'images', onPress: () => void pickPhoto() },
          ...(hasPhoto === false
            ? []
            : [{ label: 'Remover foto', icon: 'trash-alt', destructive: true, onPress: confirmRemovePhoto }]),
        ]}
      />

      <Sheet
        visible={editOpen}
        onClose={() => setEditOpen(false)}
        title="Corrigir meus dados"
        dismissable={!savingData}
        footer={<Button label="Salvar" busyLabel="Salvando…" loading={savingData} onPress={() => void saveMyData()} />}
      >
        <Text style={styles.fieldLabel}>Nome</Text>
        <TextInput
          style={styles.field}
          value={editName}
          onChangeText={setEditName}
          autoCapitalize="words"
          maxLength={120}
          accessibilityLabel="Nome"
          placeholderTextColor={colors.placeholder}
        />
        <Text style={styles.fieldLabel}>E-mail</Text>
        <TextInput
          style={styles.field}
          value={editEmail}
          onChangeText={setEditEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="seu@email.com"
          accessibilityLabel="E-mail"
          placeholderTextColor={colors.placeholder}
        />
        <Text style={styles.fieldLabel}>Celular novo</Text>
        <Text style={styles.fieldHint}>
          {user?.phone
            ? `Atual: ${formatStoredPhone(user.phone)}. Deixe em branco para manter.`
            : 'Com DDD. Enviamos um código por SMS para confirmar.'}
        </Text>
        <View style={styles.phoneRow}>
          <TextInput
            style={[styles.field, styles.phoneField]}
            value={editPhone}
            onChangeText={(text) => setEditPhone(maskPhone(text))}
            keyboardType="number-pad"
            placeholder="(42) 99999-9999"
            accessibilityLabel="Celular novo, com DDD"
            placeholderTextColor={colors.placeholder}
          />
          <Button
            size="compact"
            variant="secondary"
            label={codeSentTo && codeSentTo === phoneDigits ? 'Reenviar' : 'Enviar código'}
            loading={sendingCode}
            onPress={() => void sendPhoneCode()}
          />
        </View>
        {codeSentTo && codeSentTo === phoneDigits ? (
          <>
            <Text style={styles.fieldLabel}>Código recebido por SMS</Text>
            <TextInput
              style={styles.field}
              value={editCode}
              onChangeText={(text) => setEditCode(text.replace(/\D/g, '').slice(0, 6))}
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              placeholder="000000"
              accessibilityLabel="Código recebido por SMS"
              placeholderTextColor={colors.placeholder}
            />
          </>
        ) : null}
        {needsPassword ? (
          <>
            <Text style={styles.fieldLabel}>Senha atual</Text>
            <Text style={styles.fieldHint}>Para trocar o e-mail ou o celular, confirme com a sua senha.</Text>
            <TextInput
              style={styles.field}
              value={editPassword}
              onChangeText={setEditPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="Senha atual"
              placeholderTextColor={colors.placeholder}
            />
          </>
        ) : null}
      </Sheet>
    </SafeAreaView>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: colors.background },
    scrollView: { flex: 1 },
    header: {
      alignItems: 'center',
      paddingVertical: 30,
      backgroundColor: colors.surface,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    avatar: {
      width: 80,
      height: 80,
      borderRadius: 40,
      backgroundColor: colors.primary,
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: 12,
    },
    avatarText: { fontSize: 32, fontWeight: 'bold', color: colors.onPrimary },
    avatarEditBadge: {
      position: 'absolute',
      right: -2,
      bottom: -2,
      width: 26,
      height: 26,
      borderRadius: 13,
      backgroundColor: colors.primary,
      borderWidth: 2,
      borderColor: colors.background,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarBusy: {
      ...StyleSheet.absoluteFillObject,
      borderRadius: 42,
      backgroundColor: colors.overlay,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarHint: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, marginTop: 6, marginBottom: 6 },
    userName: { fontSize: 22, fontWeight: 'bold', color: colors.text },
    userEmail: { fontSize: 14, color: colors.textSecondary, marginTop: 4 },
    headerAction: {
      marginTop: 14,
      backgroundColor: colors.primary,
      paddingHorizontal: 14,
      paddingVertical: 10,
      minHeight: MIN_TOUCH,
      justifyContent: 'center',
      borderRadius: 999,
    },
    headerActionText: { color: colors.onPrimary, fontSize: 13, fontWeight: '700' },
    section: { marginTop: 20, paddingHorizontal: 16 },
    sectionTitle: {
      fontSize: 14,
      fontWeight: '600',
      color: colors.textSecondary,
      textTransform: 'uppercase',
    },
    card: { backgroundColor: colors.card, borderRadius: 12, overflow: 'hidden' },
    infoRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: 16,
    },
    infoLabel: { fontSize: 16, color: colors.text },
    infoValue: { fontSize: 16, color: colors.textSecondary, flexShrink: 1, textAlign: 'right' },
    infoValueSpaced: { marginLeft: 12 },
    infoValueLink: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1, marginLeft: 12 },
    changeCommunityBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      marginTop: 10,
      paddingVertical: 12,
      borderRadius: 12,
      backgroundColor: colors.highlightLight,
    },
    changeCommunityText: { color: colors.primary, fontWeight: '700', fontSize: 14.5 },
    divider: { height: 1, backgroundColor: colors.border, marginLeft: 16 },
    preferenceRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: 16,
    },
    preferenceTextContainer: { flex: 1, marginRight: 10 },
    preferenceLabel: { fontSize: 16, color: colors.text },
    preferenceDescription: { fontSize: FONT_SIZE.caption, color: colors.textTertiary, marginTop: 2 },
    checkmark: { fontSize: 18, color: colors.primary, fontWeight: 'bold' },
    chevron: { fontSize: 20, color: colors.textTertiary },
    signOutButton: {
      marginTop: 30,
      marginHorizontal: 16,
      backgroundColor: colors.errorFill,
      padding: 16,
      borderRadius: 12,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
    },
    signOutBusy: { opacity: 0.7 },
    signOutText: { color: colors.onFill, fontSize: 16, fontWeight: '600' },
    deleteButton: {
      marginTop: 14,
      marginHorizontal: 16,
      padding: 14,
      borderRadius: 12,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.error,
    },
    deleteText: { color: colors.error, fontSize: 15, fontWeight: '600' },
    deleteHint: {
      fontSize: FONT_SIZE.caption,
      color: colors.textTertiary,
      textAlign: 'center',
      marginTop: 6,
      marginHorizontal: 24,
    },
    fieldLabel: { fontSize: 14, fontWeight: '700', color: colors.text, marginTop: 14, marginBottom: 6 },
    fieldHint: { fontSize: 13, color: colors.textSecondary, marginBottom: 6, lineHeight: 18 },
    field: {
      borderWidth: 1,
      borderColor: colors.inputBorder,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      minHeight: 44,
      fontSize: 16,
      color: colors.text,
    },
    phoneRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    phoneField: { flexGrow: 1, minWidth: 170 },
    versionContainer: { alignItems: 'center', paddingVertical: 20, marginBottom: 20 },
    versionText: { fontSize: FONT_SIZE.caption, color: colors.textTertiary },
  });
