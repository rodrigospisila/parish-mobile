import { useFocusEffect } from '@react-navigation/native';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, StyleSheet, Alert, TouchableOpacity, FlatList, RefreshControl } from 'react-native';
// SafeAreaView da safe-area-context: o do react-native só vale no iOS (no Android
// com edge-to-edge o topo ficava sob o relógio/bateria)
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../../src/context/AuthContext';
import { useCommunity } from '../../src/context/CommunityContext';
import { useEntitlements, usePlanLock } from '../../src/context/EntitlementsContext';
import PlanLockedState from '../../src/components/PlanLockedState';
import { useColors } from '../../src/context/ThemeContext';
import {
  Button,
  ErrorState,
  FONT_SIZE,
  HIT_SLOP_SMALL,
  LoadingState,
  Notice,
  Sheet,
  describeLoadError,
} from '../../src/components/ui';
import {
  Pastoral,
  Member,
  getPastorals,
  getMyJoinRequests,
  requestJoinPastoral,
  MyJoinRequests,
} from '../../src/services/pastoralService';

export default function PastoralsScreen() {
  const { user } = useAuth();
  const { refresh: refreshPlan } = useEntitlements();

  // "Quero participar" (Onda 4): estado dos meus pedidos e vínculos
  const [joinInfo, setJoinInfo] = useState<MyJoinRequests>({ requests: [], memberOfPastoralIds: [] });
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const loadJoinInfo = useCallback(async () => {
    setJoinInfo(await getMyJoinRequests());
  }, []);
  useEffect(() => {
    void loadJoinInfo();
  }, [loadJoinInfo]);
  const joinRequestOf = (pastoralId: string) =>
    joinInfo.requests.find((r) => r.communityPastoralId === pastoralId);
  const joinStateOf = (pastoralId: string): 'member' | 'pending' | 'rejected' | 'none' => {
    if (joinInfo.memberOfPastoralIds.includes(pastoralId)) return 'member';
    const request = joinRequestOf(pastoralId);
    if (request?.status === 'PENDING') return 'pending';
    if (request?.status === 'REJECTED') return 'rejected';
    return 'none';
  };
  const handleJoin = (pastoral: Pastoral) => {
    Alert.alert(
      'Quero participar',
      `Enviar seu pedido para entrar na pastoral "${pastoral.name}"? A coordenação aprova e você recebe o aviso por aqui.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Enviar pedido',
          onPress: async () => {
            setJoiningId(pastoral.id);
            try {
              await requestJoinPastoral(pastoral.id);
              await loadJoinInfo();
              Alert.alert('Pedido enviado', 'A coordenação da pastoral foi avisada.');
            } catch (error: any) {
              Alert.alert('Não foi possível', error?.message ?? 'Tente novamente.');
            } finally {
              setJoiningId(null);
            }
          },
        },
      ],
    );
  };
  const colors = useColors();
  const [pastorals, setPastorals] = useState<Pastoral[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [selectedPastoral, setSelectedPastoral] = useState<Pastoral | null>(null);
  const [isModalVisible, setIsModalVisible] = useState(false);

  const { activeCommunityId } = useCommunity();
  const communityId = activeCommunityId ?? user?.communityId;
  // Bloqueio só pela comunidade exibida (403 dela ou o plano da principal)
  const reloadOnRecheck = useRef<() => void>(() => undefined);
  const { locked: pastoralsLocked, track: trackPlan } = usePlanLock('pastorals', {
    communityId,
    onRecheck: () => reloadOnRecheck.current(),
  });

  // Carregar Pastorais — ao focar a aba (pedido aprovado/recusado reflete na volta)
  const [isRefreshing, setIsRefreshing] = useState(false);
  const loadPastorals = useCallback(
    async (refresh = false) => {
      if (!communityId) {
        setIsLoading(false);
        return;
      }
      if (refresh) setIsRefreshing(true);
      else setIsLoading(true);
      try {
        const data = await getPastorals(communityId);
        setPastorals(data);
        setLoadError(null);
        trackPlan(null);
      } catch (error) {
        // Fora do plano: a tela mostra o estado calmo, sem aviso de erro
        if (trackPlan(error)) return;
        console.error(error);
        setLoadError(error);
        // Carga ao abrir (ou troca de comunidade): não mostra a lista de antes como atual
        if (!refresh) setPastorals([]);
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [communityId, trackPlan],
  );
  reloadOnRecheck.current = () => void loadPastorals();
  useFocusEffect(
    useCallback(() => {
      void loadPastorals();
      void loadJoinInfo();
    }, [loadPastorals, loadJoinInfo]),
  );

  const openPastoralDetails = (pastoral: Pastoral) => {
    setSelectedPastoral(pastoral);
    setIsModalVisible(true);
  };

  const closePastoralDetails = () => {
    setIsModalVisible(false);
    setSelectedPastoral(null);
  };

  const styles = createStyles(colors);

  // Cores para os ícones das pastorais
  const pastoralColors = [
    colors.eventMissa,
    colors.eventReuniao,
    colors.eventAtividade,
    colors.primary,
    colors.highlight,
  ];

  const getPastoralColor = (index: number) => {
    return pastoralColors[index % pastoralColors.length];
  };

  const renderPastoralCard = ({ item, index }: { item: Pastoral; index: number }) => {
    const state = joinStateOf(item.id);
    const rejectionReason = state === 'rejected' ? joinRequestOf(item.id)?.rejectionReason?.trim() : undefined;
    return (
      // Card = View: o botão "quero participar" não pode ficar aninhado no
      // touchable do card (botão dentro de botão quebra na web e confunde o toque)
      <View style={styles.pastoralCard}>
        <TouchableOpacity
          style={styles.pastoralCardTop}
          onPress={() => openPastoralDetails(item)}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityHint="Mostra a coordenação e os membros"
        >
          <View style={[styles.pastoralIcon, { backgroundColor: getPastoralColor(index) }]}>
            <Text style={styles.pastoralIconText}>{item.name.charAt(0)}</Text>
          </View>
          <View style={styles.pastoralInfo}>
            <Text style={styles.pastoralName}>{item.name}</Text>
            {item.description && (
              <Text style={styles.pastoralDescription} numberOfLines={2}>
                {item.description}
              </Text>
            )}
            <View style={styles.pastoralMeta}>
              <Text style={styles.pastoralMetaText}>
                {item.members.length} {item.members.length === 1 ? 'membro' : 'membros'}
              </Text>
              {item.coordinator && (
                <Text style={styles.pastoralMetaText}>
                  • Coord: {item.coordinator.name.split(' ')[0]}
                </Text>
              )}
            </View>
          </View>
          <Text style={styles.chevron}>›</Text>
        </TouchableOpacity>
        {state === 'member' ? (
          <Text style={styles.joinState}>✓ Você participa</Text>
        ) : state === 'pending' ? (
          <Text style={styles.joinState}>Pedido enviado — aguardando a coordenação</Text>
        ) : (
          <>
            {/* Recusa da coordenação: diz que não foi aprovado e o motivo, antes de pedir de novo */}
            {state === 'rejected' ? (
              <View style={styles.rejectedBox}>
                <Text style={styles.rejectedTitle}>Pedido não aprovado</Text>
                {rejectionReason ? (
                  <Text style={styles.rejectedReason}>Motivo: {rejectionReason}</Text>
                ) : null}
              </View>
            ) : null}
            <TouchableOpacity
              style={styles.joinBtn}
              disabled={joiningId === item.id}
              onPress={() => handleJoin(item)}
              hitSlop={HIT_SLOP_SMALL}
              accessibilityRole="button"
              accessibilityLabel={`${state === 'rejected' ? 'Pedir novamente para participar' : 'Quero participar'} da pastoral ${item.name}`}
            >
              <Text style={styles.joinBtnText}>
                {joiningId === item.id ? 'Enviando...' : state === 'rejected' ? 'Pedir novamente' : 'Quero participar'}
              </Text>
            </TouchableOpacity>
          </>
        )}
      </View>
    );
  };

  const renderMemberItem = (member: Member, isCoordinator: boolean = false) => (
    <View key={member.id} style={styles.memberItem}>
      <View style={[styles.memberAvatar, isCoordinator && styles.coordinatorAvatar]}>
        <Text style={styles.memberAvatarText}>{member.name.charAt(0).toUpperCase()}</Text>
      </View>
      <View style={styles.memberInfo}>
        <View style={styles.memberNameRow}>
          <Text style={styles.memberName}>{member.name}</Text>
          {isCoordinator && (
            <View style={styles.coordinatorBadge}>
              <Text style={styles.coordinatorBadgeText}>Coordenador(a)</Text>
            </View>
          )}
        </View>
        {member.role && !isCoordinator && (
          <Text style={styles.memberRole}>{member.role}</Text>
        )}
        {member.phone && (
          <Text style={styles.memberPhone}>{member.phone}</Text>
        )}
      </View>
    </View>
  );

  if (!communityId) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
        <View style={styles.centered}>
          <Text style={styles.message}>Selecione sua comunidade para ver as pastorais.</Text>
        </View>
      </SafeAreaView>
    );
  }

  // Pastorais fora do plano da comunidade: estado calmo, sem lista vazia enganosa
  if (pastoralsLocked) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
        <PlanLockedState title="Pastorais" refreshable />
      </SafeAreaView>
    );
  }

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
        <LoadingState label="Carregando pastorais…" />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <View style={styles.container}>
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">Pastorais</Text>
          {loadError && pastorals.length === 0 ? null : (
            <Text style={styles.subtitle}>
              {pastorals.length} {pastorals.length === 1 ? 'pastoral' : 'pastorais'} na sua comunidade
            </Text>
          )}
        </View>

        {loadError && pastorals.length > 0 ? (
          <Notice
            tone="warning"
            message={`${describeLoadError(loadError).title}. Mostrando as pastorais carregadas antes.`}
            actionLabel="Tentar de novo"
            onAction={() => void loadPastorals(true)}
            style={styles.noticeSpacing}
          />
        ) : null}

        <FlatList
          data={pastorals}
          keyExtractor={(item) => item.id}
          renderItem={renderPastoralCard}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={() => {
                void refreshPlan();
                void loadPastorals(true);
                void loadJoinInfo();
              }}
            />
          }
          ListEmptyComponent={
            loadError ? (
              <ErrorState compact error={loadError} onRetry={() => void loadPastorals()} />
            ) : (
              <View style={styles.emptyState}>
                <Text style={styles.emptyStateText}>Nenhuma pastoral cadastrada.</Text>
              </View>
            )
          }
        />

        {/* Detalhes da pastoral */}
        <Sheet
          visible={isModalVisible}
          onClose={closePastoralDetails}
          title={selectedPastoral?.name ?? 'Pastoral'}
          footer={<Button label="Fechar" variant="secondary" onPress={closePastoralDetails} />}
        >
          {selectedPastoral && (
            <>
              {selectedPastoral.description && (
                <View style={styles.modalSection}>
                  <Text style={styles.modalSectionTitle} accessibilityRole="header">Sobre</Text>
                  <Text style={styles.modalDescription}>{selectedPastoral.description}</Text>
                </View>
              )}

              {selectedPastoral.coordinator && (
                <View style={styles.modalSection}>
                  <Text style={styles.modalSectionTitle} accessibilityRole="header">Coordenação</Text>
                  {renderMemberItem(selectedPastoral.coordinator, true)}
                </View>
              )}

              <View style={styles.modalSection}>
                <Text style={styles.modalSectionTitle} accessibilityRole="header">
                  Membros ({selectedPastoral.members.length})
                </Text>
                {selectedPastoral.members
                  .filter((m) => m.id !== selectedPastoral.coordinator?.id)
                  .map((member) => renderMemberItem(member))}
              </View>
            </>
          )}
        </Sheet>
      </View>
    </SafeAreaView>
  );
}

const createStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: colors.background,
    },
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    centered: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: colors.background,
    },
    message: {
      fontSize: 16,
      color: colors.textSecondary,
      textAlign: 'center',
      paddingHorizontal: 20,
    },
    header: {
      padding: 20,
      paddingBottom: 10,
      backgroundColor: colors.surface,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    title: {
      fontSize: 28,
      fontWeight: 'bold',
      color: colors.text,
    },
    subtitle: {
      fontSize: 14,
      color: colors.textSecondary,
      marginTop: 4,
    },
    listContent: {
      padding: 15,
    },
    pastoralCard: {
      backgroundColor: colors.card,
      borderRadius: 12,
      padding: 15,
      marginBottom: 12,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.1,
      shadowRadius: 2,
      elevation: 2,
    },
    pastoralIcon: {
      width: 50,
      height: 50,
      borderRadius: 25,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: 15,
    },
    pastoralIconText: {
      color: '#fff',
      fontSize: 22,
      fontWeight: 'bold',
    },
    pastoralInfo: {
      flex: 1,
    },
    pastoralName: {
      fontSize: 16,
      fontWeight: 'bold',
      color: colors.text,
      marginBottom: 4,
    },
    pastoralDescription: {
      fontSize: 13,
      color: colors.textSecondary,
      marginBottom: 6,
    },
    pastoralMeta: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    pastoralMetaText: {
      fontSize: 12,
      color: colors.textSecondary,
      marginRight: 5,
    },
    pastoralCardTop: { flexDirection: 'row', alignItems: 'center' },
    joinState: { marginTop: 8, marginLeft: 62, fontSize: 12, fontWeight: '600', color: colors.textSecondary },
    rejectedBox: {
      marginTop: 8,
      marginLeft: 62,
      padding: 10,
      borderRadius: 8,
      backgroundColor: colors.warning + '1F',
      gap: 2,
    },
    rejectedTitle: { fontSize: FONT_SIZE.small, fontWeight: '700', color: colors.warning },
    rejectedReason: { fontSize: FONT_SIZE.caption, color: colors.text },
    joinBtn: {
      alignSelf: 'flex-start',
      marginTop: 8,
      marginLeft: 62,
      borderWidth: 1,
      borderColor: colors.primary,
      borderRadius: 999,
      paddingHorizontal: 12,
      paddingVertical: 5,
      minHeight: 36,
      justifyContent: 'center',
    },
    joinBtnText: { fontSize: 12.5, fontWeight: '700', color: colors.primary },
    chevron: {
      fontSize: 24,
      color: colors.textTertiary,
      marginLeft: 10,
    },
    emptyState: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingVertical: 50,
    },
    emptyStateText: {
      fontSize: 16,
      color: colors.textSecondary,
    },
    noticeSpacing: { marginHorizontal: 15, marginTop: 10 },
    // Folha de detalhes
    modalSection: {
      marginBottom: 20,
    },
    modalSectionTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: colors.textSecondary,
      marginBottom: 12,
    },
    modalDescription: {
      fontSize: 15,
      color: colors.text,
      lineHeight: 22,
    },
    memberItem: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.card,
      borderRadius: 10,
      padding: 12,
      marginBottom: 8,
    },
    memberAvatar: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.primary,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: 12,
    },
    coordinatorAvatar: {
      backgroundColor: colors.highlight,
    },
    memberAvatarText: {
      color: colors.onPrimary,
      fontWeight: 'bold',
      fontSize: 16,
    },
    memberInfo: {
      flex: 1,
    },
    memberNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
    },
    memberName: {
      fontSize: 15,
      color: colors.text,
      fontWeight: '500',
      marginRight: 8,
    },
    coordinatorBadge: {
      backgroundColor: colors.highlightLight,
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.highlight,
    },
    coordinatorBadgeText: {
      fontSize: 10,
      color: colors.highlight,
      fontWeight: '600',
    },
    memberRole: {
      fontSize: 13,
      color: colors.textSecondary,
      marginTop: 2,
    },
    memberPhone: {
      fontSize: 12,
      color: colors.textTertiary,
      marginTop: 2,
    },
  });
