import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  TextInput,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../../src/context/ThemeContext';
import { usePlanLock } from '../../src/context/EntitlementsContext';
import { PlanLockedScreen } from '../../src/components/PlanLockedState';
import { useCommunity } from '../../src/context/CommunityContext';
import {
  CatechesisDocRequirement,
  CatechesisOpenClass,
  MyDependent,
  UploadAsset,
  UploadSource,
  applyCatechesis,
  getCatechesisOpenClasses,
  getClassDocRequirements,
  getMyDependents,
  getMyFamilyCatechesis,
  pickUploadAsset,
  submitCatechesisDeclaration,
  submitCatechesisDocument,
} from '../../src/services/catechesisService';
import { CATECHESIS_CONSENT_TEXT } from '../../src/constants/catechesisConsent';
import { AUTH_WEB_URL } from '../../src/components/auth/authPalette';
import { Button, Checkbox, Chip, ChoiceSheet, ErrorState, FONT_SIZE, IconButton, RadioOption } from '../../src/components/ui';
import { countLabel } from '../../src/types';
import { useModalAnimation } from '../../src/hooks/useReduceMotion';

const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

/** Máscara DD/MM/AAAA enquanto digita (aceita só dígitos e insere as barras). */
const maskBirthDate = (value: string) => {
  const digits = value.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
};

/** DD/MM/AAAA -> AAAA-MM-DD validada (null quando inválida/incompleta). */
const birthToIso = (value: string): string | null => {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!match) return null;
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) return null;
  return iso;
};

type Who = { kind: 'self' } | { kind: 'dependent'; id: string; name: string } | { kind: 'new' };

/** Documento resolvido AINDA NA INSCRIÇÃO: arquivo anexado ou declaração. */
type DocDraft =
  | { type: 'file'; asset: UploadAsset }
  | { type: 'declaration'; declaration: 'NOT_HAVE' | 'OTHER_DENOMINATION'; denomination?: string };

const NAME_PARTICLES = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);

/** Palavras do nome sem acento, caixa e partículas ("João Pedro da Silva" → joao, pedro, silva). */
const nameTokens = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token && !NAME_PARTICLES.has(token));

/** Mesmo primeiro e último nome: provável cadastro repetido do mesmo filho. */
const looksLikeSamePerson = (a: string, b: string) => {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  return ta.length > 0 && tb.length > 0 && ta[0] === tb[0] && ta[ta.length - 1] === tb[tb.length - 1];
};

/** Inscrição online na catequese (responsável ou o próprio adulto). */
export default function CatechesisApplyScreen() {
  const router = useRouter();
  const colors = useColors();
  const { activeCommunityId } = useCommunity();
  // Turmas abertas da comunidade em foco: bloqueia só se o plano DELA não
  // tem a catequese (403 dela, da própria chamada ou o /me/entitlements)
  const reloadOnRecheck = useRef<() => void>(() => undefined);
  const { locked: planLocked, track: trackPlan } = usePlanLock('catechesis', {
    communityId: activeCommunityId,
    onRecheck: () => reloadOnRecheck.current(),
  });
  // Reinscrição: chega com ?memberId= para já selecionar o catequizando
  const { memberId: presetMemberId } = useLocalSearchParams<{ memberId?: string }>();
  const styles = createStyles(colors);
  // Modais respeitam "Reduzir movimento" do celular
  const fadeAnimation = useModalAnimation('fade');

  const [classes, setClasses] = useState<CatechesisOpenClass[]>([]);
  const [dependents, setDependents] = useState<MyDependent[]>([]);
  // Quem JÁ está inscrito (ativa/aguardando/fila) não aparece para inscrever —
  // realocação é papel do coordenador
  const [enrolledMemberIds, setEnrolledMemberIds] = useState<Set<string>>(new Set());
  const [selfEnrolled, setSelfEnrolled] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Documentos da turma escolhida, resolvidos NA inscrição
  const [docReqs, setDocReqs] = useState<CatechesisDocRequirement[] | null>(null);
  const [docsDraft, setDocsDraft] = useState<Record<string, DocDraft>>({});
  const [denomFor, setDenomFor] = useState<string | null>(null);
  const [denomText, setDenomText] = useState('');
  const docReqsCache = useRef<Map<string, CatechesisDocRequirement[]>>(new Map());

  const [selectedClass, setSelectedClass] = useState<CatechesisOpenClass | null>(null);
  // Filtros de ano e etapa (na virada, 2026 e 2027 convivem na lista)
  const [yearFilter, setYearFilter] = useState<number | null>(null);
  const [stageFilter, setStageFilter] = useState<string | null>(null);
  // Defaults dos filtros só na primeira carga por comunidade — reexecuções do
  // load (refoco) não podem descartar a escolha do usuário
  const defaultsAppliedFor = useRef<string | null>(null);
  // Com filho já cadastrado, começa SEM escolha (reinscrever não pode virar
  // ficha nova por engano); sem dependentes, começa em "cadastrar filho(a)"
  const [who, setWho] = useState<Who | null>(null);
  // Arquivo do documento: escolher a origem (câmera, galeria ou PDF)
  const [attachFor, setAttachFor] = useState<string | null>(null);

  // Turma selecionada que sai da lista visível (filtro mudou) é desmarcada —
  // sem isso o envio ia para uma turma que o usuário nem está vendo
  useEffect(() => {
    setSelectedClass((prev) => {
      if (!prev) return prev;
      const visible =
        classes.some((k) => k.classId === prev.classId) &&
        (yearFilter === null || prev.year === yearFilter) &&
        (stageFilter === null || prev.stage.name === stageFilter);
      return visible ? prev : null;
    });
  }, [classes, yearFilter, stageFilter]);

  // Turma escolhida → carrega o que ela pede de documentos (rascunho zera)
  useEffect(() => {
    setDocsDraft({});
    if (!selectedClass) {
      setDocReqs(null);
      return;
    }
    const cached = docReqsCache.current.get(selectedClass.classId);
    if (cached) {
      setDocReqs(cached);
      return;
    }
    let alive = true;
    setDocReqs(null);
    getClassDocRequirements(selectedClass.classId)
      .then((reqs) => {
        docReqsCache.current.set(selectedClass.classId, reqs);
        if (alive) setDocReqs(reqs);
      })
      .catch(() => {
        // Sem os requisitos (rede), a inscrição segue — documentos ficam
        // para depois, pelo card da matrícula
        if (alive) setDocReqs([]);
      });
    return () => {
      alive = false;
    };
  }, [selectedClass?.classId]);
  const [childName, setChildName] = useState('');
  const [childBirth, setChildBirth] = useState('');
  const [consent, setConsent] = useState(false);
  /** Uso de imagem: exige resposta explícita (null = ainda não escolheu) */
  const [imageConsent, setImageConsent] = useState<boolean | null>(null);
  /** Leitura dos documentos por IA: só aparece se a paróquia ligou; começa desmarcada */
  const [aiDocConsent, setAiDocConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const [openClasses, myDependents, familyItems] = await Promise.all([
        getCatechesisOpenClasses(activeCommunityId),
        getMyDependents().catch(() => [] as MyDependent[]),
        getMyFamilyCatechesis().catch(() => []),
      ]);
      // Já inscritos (ativa/aguardando aprovação/fila) saem da lista de "quem"
      const effective = familyItems.filter((item) =>
        ['ACTIVE', 'PENDING_APPROVAL', 'WAITLISTED'].includes(item.status),
      );
      const enrolledIds = new Set(effective.map((item) => item.member.id));
      setEnrolledMemberIds(enrolledIds);
      setSelfEnrolled(effective.some((item) => item.member.isSelf));
      setClasses(openClasses);
      // Seleção re-resolvida contra a lista nova (turma pode ter saído)
      setSelectedClass((prev) => (prev ? openClasses.find((k) => k.classId === prev.classId) ?? null : null));
      // Padrão do filtro (só na primeira carga desta comunidade): o MAIOR ano
      // disponível — o ano novo, quando o coordenador já abriu as turmas dele
      if (defaultsAppliedFor.current !== (activeCommunityId ?? '')) {
        const years = [...new Set(openClasses.map((klass) => klass.year))];
        setYearFilter(years.length > 1 ? Math.max(...years) : null);
        setStageFilter(null);
        defaultsAppliedFor.current = activeCommunityId ?? '';
      }
      setDependents(myDependents);
      // Escolha já feita sobrevive ao recarregar (refoco)
      setWho((prev) => {
        if (prev) return prev;
        const preset = presetMemberId ? myDependents.find((dependent) => dependent.id === presetMemberId) : undefined;
        if (preset) return { kind: 'dependent', id: preset.id, name: preset.fullName };
        return myDependents.some((dependent) => !enrolledIds.has(dependent.id)) ? null : { kind: 'new' };
      });
      trackPlan(null);
    } catch (error: any) {
      if (trackPlan(error)) return;
      console.error('Erro ao carregar turmas abertas:', error);
      setClasses([]);
      setLoadError(error?.message ?? 'Não foi possível carregar as turmas.');
    } finally {
      setIsLoading(false);
    }
  }, [activeCommunityId, presetMemberId, trackPlan]);
  reloadOnRecheck.current = () => void load();

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // ---- documentos resolvidos na própria inscrição ----
  // Tamanho e formato conferidos antes (pickUploadAsset); o envio é depois da inscrição
  const attachFile = async (kind: string, source: UploadSource) => {
    const asset = await pickUploadAsset(source, 'documento');
    if (!asset) return;
    setDocsDraft((prev) => ({ ...prev, [kind]: { type: 'file', asset } }));
  };

  const handleConfirmDenomination = () => {
    if (!denomFor) return;
    const denomination = denomText.trim();
    if (denomination.length < 2) {
      Alert.alert('Denominação', 'Informe em qual igreja o batismo foi realizado.');
      return;
    }
    setDocsDraft((prev) => ({ ...prev, [denomFor]: { type: 'declaration', declaration: 'OTHER_DENOMINATION', denomination } }));
    setDenomFor(null);
    setDenomText('');
  };

  /** Rótulo curto do que foi escolhido para o requisito. */
  const draftLabel = (draft: DocDraft): string => {
    if (draft.type === 'file') return `Anexado: ${draft.asset.fileName ?? 'foto do documento'}`;
    return draft.declaration === 'NOT_HAVE' ? 'Declarado: não tem' : `Outra denominação: ${draft.denomination}`;
  };

  const doSubmit = async (target: Who) => {
    if (!selectedClass) return;
    setSubmitting(true);
    try {
      const result = await applyCatechesis({
        classId: selectedClass.classId,
        forMemberId: target.kind === 'dependent' ? target.id : undefined,
        newChild:
          target.kind === 'new'
            ? { fullName: childName.trim(), birthDate: birthToIso(childBirth) || undefined }
            : undefined,
        consentGiven: true,
        imageConsent: imageConsent === true,
        ...(selectedClass.aiDocCheckAvailable === true ? { aiDocCheckConsent: aiDocConsent } : {}),
      });
      // Fila de espera: o servidor só recebe documentos quando a vaga for
      // confirmada — nem tenta enviar (seria recusa certa)
      const waitlisted = result?.status === 'WAITLISTED';

      // Envia os documentos resolvidos na inscrição (um a um; falha não
      // derruba a inscrição — dá para reenviar pelo card depois)
      const failures: string[] = [];
      let sent = 0;
      if (!waitlisted) {
        for (const [kind, draft] of Object.entries(docsDraft)) {
          try {
            if (draft.type === 'file') {
              await submitCatechesisDocument(result.id, kind, draft.asset);
            } else {
              await submitCatechesisDeclaration(result.id, kind, draft.declaration, draft.denomination);
            }
            sent += 1;
          } catch {
            failures.push(kind);
          }
        }
      }

      const docsLine = sent > 0 ? ` Documentação enviada junto: ${countLabel(sent, 'item', 'itens')}.` : '';
      const failLine = failures.length
        ? ` Atenção: ${failures.join(', ')} ${failures.length === 1 ? 'não foi enviado' : 'não foram enviados'} — reenvie pelo cartão da matrícula, na tela Catequese.`
        : '';
      // Inscrição pela conta de quem precisa de responsável: o aceite e a
      // resposta de imagem dados aqui não valem (o servidor descarta)
      const consentLine = result?.consentPendingGuardian ? `\n\n${CATECHESIS_CONSENT_TEXT.appliedPendingGuardian}` : '';
      if (waitlisted) {
        Alert.alert(
          'Na fila de espera',
          `O pedido entrou na fila de espera da turma. A coordenação pode abrir uma vaga — você recebe o aviso por aqui. Os documentos da turma serão pedidos quando a vaga for confirmada.${consentLine}`,
          [{ text: 'OK', onPress: () => router.back() }],
        );
      } else {
        Alert.alert(
          'Inscrição enviada',
          `A coordenação da catequese vai confirmar a matrícula — você recebe o aviso por aqui.${docsLine}${failLine}${consentLine}`,
          [{ text: 'OK', onPress: () => router.back() }],
        );
      }
    } catch (error: any) {
      Alert.alert('Não foi possível inscrever', error?.message ?? 'Tente novamente.');
    } finally {
      setSubmitting(false);
    }
  };

  /** Turma escolhida aceita só pela fila de espera (documentos ficam para quando a vaga abrir) */
  const isWaitlistClass = selectedClass?.acceptingMode === 'WAITLIST';
  const availableDependents = dependents.filter((dependent) => !enrolledMemberIds.has(dependent.id));

  /** Documentos obrigatórios sem anexo/declaração: avisa, mas não trava. */
  const confirmDocsAndSubmit = (target: Who) => {
    // A família pode não estar com o papel em mãos agora
    const missingRequired = isWaitlistClass ? [] : (docReqs ?? []).filter((req) => req.required && !docsDraft[req.kind]);
    if (missingRequired.length) {
      Alert.alert(
        'Documento obrigatório pendente',
        `Falta anexar: ${missingRequired.map((req) => req.kind).join(', ')}. Você pode enviar agora ou depois, pelo cartão da matrícula.`,
        [
          { text: 'Voltar e anexar', style: 'cancel' },
          { text: 'Enviar mesmo assim', onPress: () => void doSubmit(target) },
        ],
        { cancelable: true },
      );
      return;
    }
    void doSubmit(target);
  };

  const handleSubmit = () => {
    if (!selectedClass) {
      Alert.alert('Escolha a turma', 'Toque numa turma para selecionar.');
      return;
    }
    if (!who) {
      Alert.alert('Quem vai participar', 'Escolha quem vai participar da catequese: um filho já cadastrado, você ou um filho novo.');
      return;
    }
    if (who.kind === 'new') {
      if (childName.trim().length < 5) {
        Alert.alert('Nome do catequizando', 'Informe o nome completo.');
        return;
      }
      if (childBirth.trim()) {
        const iso = birthToIso(childBirth);
        if (!iso) {
          Alert.alert('Data de nascimento', 'Data inválida — use DD/MM/AAAA (ou deixe em branco).');
          return;
        }
      }
    }
    if (!consent) {
      Alert.alert(
        'Consentimento necessário',
        'Autorize o tratamento dos dados do catequizando para concluir a inscrição.',
      );
      return;
    }
    if (imageConsent === null) {
      Alert.alert(
        'Uso de imagem',
        'Escolha se autoriza ou não o uso da imagem do catequizando — a inscrição vale nos dois casos.',
      );
      return;
    }
    // Nome novo parecido com um filho já cadastrado: pergunta antes de criar
    // outra ficha (o histórico ficaria na antiga)
    if (who.kind === 'new') {
      const twin = availableDependents.find((dependent) => looksLikeSamePerson(dependent.fullName, childName));
      if (twin) {
        Alert.alert(
          'Já está cadastrado?',
          `É ${twin.fullName}, que já está no cadastro da sua família? Usar o cadastro existente mantém o histórico (batismo, presença e documentos).`,
          [
            { text: 'Não, é outra pessoa', onPress: () => confirmDocsAndSubmit({ kind: 'new' }) },
            {
              text: 'Sim, usar o cadastro',
              onPress: () => {
                const existing: Who = { kind: 'dependent', id: twin.id, name: twin.fullName };
                setWho(existing);
                confirmDocsAndSubmit(existing);
              },
            },
          ],
          { cancelable: true },
        );
        return;
      }
    }
    confirmDocsAndSubmit(who);
  };

  if (planLocked) {
    return <PlanLockedScreen title="Inscrição na catequese" />;
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Voltar" style={styles.headerBtn} onPress={() => router.back()} hitSlop={10}>
          <FontAwesome5 name="arrow-left" size={17} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Inscrição na catequese</Text>
        <View style={styles.headerBtn} />
      </View>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {isLoading ? (
          <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 40 }} />
        ) : loadError ? (
          <ErrorState title="Não foi possível carregar as turmas" message={loadError} onRetry={() => void load()} compact />
        ) : classes.length === 0 ? (
          <View style={styles.empty}>
            <FontAwesome5 name="book-open" size={26} color={colors.textTertiary} />
            <Text style={styles.emptyText}>
              Nenhuma turma com inscrições abertas nesta comunidade no momento. Fale com a
              secretaria paroquial.
            </Text>
          </View>
        ) : (
          <>
            <Text style={styles.stepLabel}>1 · Escolha a turma</Text>
            {(() => {
              const years = [...new Set(classes.map((klass) => klass.year))].sort((a, b) => b - a);
              const stages = [...new Set(classes.map((klass) => klass.stage.name))];
              const visible = classes.filter(
                (klass) =>
                  (yearFilter === null || klass.year === yearFilter) &&
                  (stageFilter === null || klass.stage.name === stageFilter),
              );
              return (
                <>
                  {years.length > 1 && (
                    <View style={styles.filterRow}>
                      <Chip label="Todos os anos" selected={yearFilter === null} onPress={() => setYearFilter(null)} />
                      {years.map((year) => (
                        <Chip
                          key={year}
                          label={String(year)}
                          accessibilityLabel={`Ano ${year}`}
                          selected={yearFilter === year}
                          onPress={() => setYearFilter(year)}
                        />
                      ))}
                    </View>
                  )}
                  {stages.length > 1 && (
                    <View style={styles.filterRow}>
                      <Chip label="Todas as etapas" selected={stageFilter === null} onPress={() => setStageFilter(null)} />
                      {stages.map((stageName) => (
                        <Chip
                          key={stageName}
                          label={stageName}
                          accessibilityLabel={`Etapa: ${stageName}`}
                          selected={stageFilter === stageName}
                          onPress={() => setStageFilter(stageName)}
                        />
                      ))}
                    </View>
                  )}
                  {visible.length === 0 && (
                    <Text style={styles.emptyText}>Nenhuma turma neste ano/etapa — ajuste os filtros acima.</Text>
                  )}
                  {visible.map((klass) => {
                    // Cheia pelas vagas ocupadas: com fila, openSpots vem 0 mesmo havendo vaga (a vaga é da fila)
                    const full = klass.capacity !== null && klass.occupied >= klass.capacity;
                    // Fallback CONSERVADOR: sem o campo (backend antigo), turma
                    // cheia volta ao comportamento antigo (desabilitada) — não
                    // prometer fila que o servidor vai recusar
                    const mode = klass.acceptingMode ?? (full ? 'FULL_CLOSED' : 'OPEN');
                    const blocked = mode === 'FULL_CLOSED';
                    const selected = selectedClass?.classId === klass.classId;
                    return (
                      <TouchableOpacity
                        key={klass.classId}
                        style={[styles.classCard, selected && styles.classCardSelected, blocked && { opacity: 0.5 }]}
                        disabled={blocked}
                        activeOpacity={0.85}
                        onPress={() => setSelectedClass(klass)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: selected, disabled: blocked }}
                      >
                        <View style={{ flex: 1 }}>
                          <Text style={styles.className} numberOfLines={1}>
                            {klass.name}
                          </Text>
                          <Text style={styles.classMeta} numberOfLines={1}>
                            {klass.stage.name} · {klass.year}
                            {klass.weekday !== null && klass.weekday !== undefined
                              ? ` · ${WEEKDAYS[klass.weekday]}`
                              : ''}
                            {klass.time ? ` às ${klass.time}` : ''}
                            {klass.room ? ` · ${klass.room}` : ''}
                          </Text>
                          {blocked ? (
                            <Text style={[styles.classSpots, { color: colors.error }]}>
                              Turma cheia — não aceita mais inscrições neste ano
                            </Text>
                          ) : mode === 'WAITLIST' ? (
                            // Fila também quando há vaga mas já tem gente esperando (a vaga é da fila)
                            <Text style={[styles.classSpots, { color: colors.warning }]}>
                              {full ? 'Turma cheia — fila de espera' : 'Inscrição pela fila de espera'}
                              {klass.waitlistCount ? ` (${klass.waitlistCount} na fila)` : ''}
                            </Text>
                          ) : (
                            <Text style={styles.classSpots}>
                              {klass.openSpots === null
                                ? 'Vagas abertas'
                                : `${klass.openSpots} vaga${klass.openSpots === 1 ? '' : 's'}`}
                            </Text>
                          )}
                        </View>
                        {selected && <FontAwesome5 name="check-circle" size={18} color={colors.primary} />}
                      </TouchableOpacity>
                    );
                  })}
                </>
              );
            })()}

            <Text style={styles.stepLabel}>2 · Quem vai participar</Text>
            {/* Filhos já cadastrados primeiro: reinscrever usa a mesma ficha.
                Quem já está inscrito (ativa/aguardando/fila) não reaparece —
                trocar de turma é com a coordenação */}
            {availableDependents.map((dependent) => (
              <TouchableOpacity
                key={dependent.id}
                style={[styles.whoRow, who?.kind === 'dependent' && who.id === dependent.id && styles.whoSelected]}
                onPress={() => setWho({ kind: 'dependent', id: dependent.id, name: dependent.fullName })}
                accessibilityRole="radio"
                accessibilityState={{ checked: who?.kind === 'dependent' && who.id === dependent.id }}
              >
                <Text style={styles.whoText}>{dependent.fullName}</Text>
              </TouchableOpacity>
            ))}
            {!selfEnrolled && (
              <TouchableOpacity
                style={[styles.whoRow, who?.kind === 'self' && styles.whoSelected]}
                onPress={() => setWho({ kind: 'self' })}
                accessibilityRole="radio"
                accessibilityState={{ checked: who?.kind === 'self' }}
              >
                <Text style={styles.whoText}>Eu mesmo(a)</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={[styles.whoRow, styles.whoRowIcon, who?.kind === 'new' && styles.whoSelected]}
              onPress={() => setWho({ kind: 'new' })}
              accessibilityRole="radio"
              accessibilityState={{ checked: who?.kind === 'new' }}
            >
              <FontAwesome5 name="user-plus" size={13} color={colors.primary} />
              <Text style={styles.whoText}>
                {availableDependents.length > 0 ? 'Cadastrar outro(a) filho(a)' : 'Cadastrar filho(a)'}
              </Text>
            </TouchableOpacity>
            {who?.kind === 'new' && (
              <View style={styles.newChildBox}>
                <Text style={styles.fieldLabel}>Nome completo *</Text>
                <TextInput
                  style={styles.input}
                  value={childName}
                  onChangeText={setChildName}
                  placeholder="Nome do catequizando"
                  placeholderTextColor={colors.textTertiary}
                  accessibilityLabel="Nome completo do catequizando"
                />
                <Text style={styles.fieldLabel}>Nascimento (opcional)</Text>
                <TextInput
                  style={styles.input}
                  value={childBirth}
                  onChangeText={(value) => setChildBirth(maskBirthDate(value))}
                  placeholder="DD/MM/AAAA"
                  placeholderTextColor={colors.textTertiary}
                  keyboardType="number-pad"
                  maxLength={10}
                  accessibilityLabel="Data de nascimento, opcional, no formato dia, mês e ano"
                />
              </View>
            )}

            {selectedClass && (
              <>
                <Text style={styles.stepLabel}>3 · Documentos da turma</Text>
                {isWaitlistClass ? (
                  <Text style={styles.footNote}>
                    Inscrição pela fila de espera: os documentos da turma serão pedidos quando a vaga for
                    confirmada. Não precisa anexar nada agora.
                  </Text>
                ) : docReqs === null ? (
                  <Text style={styles.footNote}>Carregando o que a turma pede…</Text>
                ) : docReqs.length === 0 ? (
                  <Text style={styles.footNote}>
                    Não foi possível listar os documentos agora — dá para enviar depois pelo cartão da matrícula.
                  </Text>
                ) : (
                  <>
                    {docReqs.map((req) => {
                      const draft = docsDraft[req.kind];
                      return (
                        <View key={req.kind} style={styles.docReqRow}>
                          <Text style={styles.docReqName}>
                            {req.kind}
                            {req.required ? <Text style={styles.docReqRequired}> · obrigatório</Text> : null}
                          </Text>
                          {draft ? (
                            <View style={styles.docChosenRow}>
                              <Text style={styles.docChosenText} numberOfLines={1}>
                                {draftLabel(draft)}
                              </Text>
                              <IconButton
                                icon="times"
                                label={`Remover o que foi escolhido para ${req.kind}`}
                                color={colors.textSecondary}
                                iconSize={16}
                                onPress={() =>
                                  setDocsDraft((prev) => {
                                    const next = { ...prev };
                                    delete next[req.kind];
                                    return next;
                                  })
                                }
                              />
                            </View>
                          ) : (
                            <View style={styles.docBtnRow}>
                              <TouchableOpacity
                                style={styles.docBtn}
                                onPress={() => setAttachFor(req.kind)}
                                accessibilityRole="button"
                                accessibilityLabel={`Anexar ${req.kind}`}
                              >
                                <FontAwesome5 name="paperclip" size={12} color={colors.primary} />
                                <Text style={styles.docBtnText}>Anexar</Text>
                              </TouchableOpacity>
                              {req.allowNotHave && (
                                <TouchableOpacity
                                  style={styles.docBtn}
                                  onPress={() =>
                                    setDocsDraft((prev) => ({ ...prev, [req.kind]: { type: 'declaration', declaration: 'NOT_HAVE' } }))
                                  }
                                  accessibilityRole="button"
                                  accessibilityLabel={`Não tenho ${req.kind}`}
                                >
                                  <Text style={styles.docBtnText}>Não tenho</Text>
                                </TouchableOpacity>
                              )}
                              {req.allowOtherDenomination && (
                                <TouchableOpacity
                                  style={styles.docBtn}
                                  onPress={() => {
                                    setDenomText('');
                                    setDenomFor(req.kind);
                                  }}
                                  accessibilityRole="button"
                                >
                                  <Text style={styles.docBtnText}>Outra denominação</Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          )}
                        </View>
                      );
                    })}
                    <Text style={styles.footNote}>
                      O que faltar dá para enviar depois pelo cartão da matrícula, na tela Catequese.
                    </Text>
                  </>
                )}
              </>
            )}

            {/* Mesmo termo da tela "Termo da catequese" (um só texto vale nos dois caminhos) */}
            <Text style={styles.stepLabel}>4 · {CATECHESIS_CONSENT_TEXT.screenTitle}</Text>
            <Text style={styles.imageConsentTitle} accessibilityRole="header">{CATECHESIS_CONSENT_TEXT.dataTitle}</Text>
            <Text style={styles.imageConsentText}>{CATECHESIS_CONSENT_TEXT.dataBody}</Text>
            {/* Servidor antigo não diz se a paróquia usa a IA: mantém o aviso geral.
                Paróquia sem a conferência: nada sobre IA (ela não roda) */}
            {selectedClass && selectedClass.aiDocCheckAvailable === undefined && (
              <Text style={styles.imageConsentText}>{CATECHESIS_CONSENT_TEXT.aiDocNote}</Text>
            )}
            <Checkbox
              checked={consent}
              onChange={setConsent}
              label={CATECHESIS_CONSENT_TEXT.dataCheckbox(who?.kind === 'self')}
            />
            {selectedClass?.aiDocCheckAvailable === true && (
              <>
                <Checkbox
                  checked={aiDocConsent}
                  onChange={setAiDocConsent}
                  label={CATECHESIS_CONSENT_TEXT.aiDocConsentLabel}
                />
                <Text style={styles.footNote}>{CATECHESIS_CONSENT_TEXT.aiDocConsentHint}</Text>
              </>
            )}

            <Text style={styles.imageConsentTitle} accessibilityRole="header">{CATECHESIS_CONSENT_TEXT.imageTitle}</Text>
            <Text style={styles.imageConsentText}>{CATECHESIS_CONSENT_TEXT.imageBody}</Text>
            <RadioOption
              selected={imageConsent === true}
              onSelect={() => setImageConsent(true)}
              label={CATECHESIS_CONSENT_TEXT.imageYes}
              style={[styles.imageOption, imageConsent === true && styles.imageOptionOn]}
            />
            <RadioOption
              selected={imageConsent === false}
              onSelect={() => setImageConsent(false)}
              label={CATECHESIS_CONSENT_TEXT.imageNo}
              style={[styles.imageOption, imageConsent === false && styles.imageOptionOn]}
            />

            <Text style={styles.footNote}>{CATECHESIS_CONSENT_TEXT.rights}</Text>
            <View style={styles.links}>
              <TouchableOpacity
                onPress={() => void Linking.openURL(`${AUTH_WEB_URL}/privacidade`)}
                accessibilityRole="link"
                style={styles.linkHit}
              >
                <Text style={styles.link}>{CATECHESIS_CONSENT_TEXT.privacyLink}</Text>
              </TouchableOpacity>
              <Text style={styles.linkSep}>·</Text>
              <TouchableOpacity
                onPress={() => void Linking.openURL(`${AUTH_WEB_URL}/termos`)}
                accessibilityRole="link"
                style={styles.linkHit}
              >
                <Text style={styles.link}>{CATECHESIS_CONSENT_TEXT.termsLink}</Text>
              </TouchableOpacity>
            </View>

            <Button
              label={
                selectedClass && selectedClass.acceptingMode === 'WAITLIST'
                  ? 'Entrar na fila de espera'
                  : 'Enviar inscrição'
              }
              onPress={() => void handleSubmit()}
              loading={submitting}
              busyLabel="Enviando…"
              style={styles.submitBtn}
            />
            <Text style={styles.footNote}>
              A matrícula fica aguardando a confirmação da coordenação. Sem batismo registrado, a
              certidão fica como pendência para levar à secretaria.
            </Text>
          </>
        )}
      </ScrollView>
      </KeyboardAvoidingView>

      {/* Origem do arquivo (no Android o Alert mostraria só 3 botões) */}
      <ChoiceSheet
        visible={attachFor !== null}
        onClose={() => setAttachFor(null)}
        title={attachFor ? `Anexar ${attachFor}` : 'Anexar documento'}
        message="Fotografe, escolha da galeria ou anexe um PDF (até 8 MB)."
        options={(() => {
          const kind = attachFor ?? '';
          const pick = (source: UploadSource) => () => void attachFile(kind, source);
          return [
            { label: 'Tirar foto', icon: 'camera', onPress: pick('camera') },
            { label: 'Escolher da galeria', icon: 'images', onPress: pick('gallery') },
            { label: 'Arquivo PDF', icon: 'file-pdf', onPress: pick('file') },
          ];
        })()}
      />

      {/* Batismo em outra denominação: informar qual */}
      <Modal visible={!!denomFor} transparent animationType={fadeAnimation} onRequestClose={() => setDenomFor(null)}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Pressable style={styles.denomOverlay} onPress={() => setDenomFor(null)}>
            <Pressable style={styles.denomSheet} onPress={() => {}}>
              <Text style={styles.denomTitle}>Batismo em outra denominação</Text>
              <Text style={styles.footNote}>
                Informe em qual igreja cristã o batismo foi realizado — a coordenação aceita ou recusa.
              </Text>
              <TextInput
                style={[styles.input, { marginTop: 10 }]}
                placeholder="Ex.: Assembleia de Deus"
                placeholderTextColor={colors.textTertiary}
                accessibilityLabel="Igreja em que o batismo foi realizado"
                value={denomText}
                onChangeText={setDenomText}
                maxLength={80}
                autoFocus
              />
              <TouchableOpacity style={styles.primaryBtn} onPress={handleConfirmDenomination}>
                <Text style={styles.primaryBtnText}>Confirmar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.denomCancel} onPress={() => setDenomFor(null)}>
                <Text style={styles.denomCancelText}>Cancelar</Text>
              </TouchableOpacity>
            </Pressable>
          </Pressable>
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
    headerBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    headerTitle: { fontSize: 17, fontWeight: '800', color: colors.text },
    scroll: { padding: 16, paddingBottom: 40 },
    empty: { alignItems: 'center', gap: 12, marginTop: 48, paddingHorizontal: 24 },
    emptyText: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', lineHeight: 20 },
    stepLabel: {
      fontSize: 13,
      fontWeight: '800',
      color: colors.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginTop: 16,
      marginBottom: 8,
    },
    filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
    classCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      backgroundColor: colors.card,
      borderRadius: 12,
      borderWidth: 1.5,
      borderColor: colors.border,
      padding: 12,
      marginBottom: 8,
    },
    classCardSelected: { borderColor: colors.primary, backgroundColor: `${colors.primary}10` },
    className: { fontSize: 15, fontWeight: '700', color: colors.text },
    classMeta: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, marginTop: 2 },
    classSpots: { fontSize: FONT_SIZE.badge, fontWeight: '700', color: colors.primary, marginTop: 3 },
    whoRow: {
      backgroundColor: colors.card,
      borderRadius: 10,
      borderWidth: 1.5,
      borderColor: colors.border,
      paddingHorizontal: 14,
      paddingVertical: 12,
      marginBottom: 6,
    },
    whoRowIcon: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    whoSelected: { borderColor: colors.primary, backgroundColor: `${colors.primary}10` },
    whoText: { fontSize: 14.5, fontWeight: '600', color: colors.text },
    newChildBox: { marginTop: 4, marginBottom: 4, gap: 4 },
    fieldLabel: { fontSize: FONT_SIZE.caption, fontWeight: '700', color: colors.textSecondary, marginTop: 6 },
    input: {
      borderWidth: 1,
      borderColor: colors.inputBorder,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: colors.text,
      fontSize: 15,
      backgroundColor: colors.surface,
    },
    imageConsentTitle: { fontSize: 14, fontWeight: '800', color: colors.text, marginTop: 14 },
    imageConsentText: { fontSize: FONT_SIZE.caption, color: colors.textSecondary, lineHeight: 18, marginTop: 4, marginBottom: 8 },
    imageOption: {
      borderWidth: 1.5,
      borderColor: colors.inputBorder,
      borderRadius: 10,
      paddingHorizontal: 12,
      marginBottom: 8,
      backgroundColor: colors.card,
    },
    imageOptionOn: { borderColor: colors.primary, backgroundColor: colors.primary + '10' },
    links: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
    linkHit: { minHeight: 44, justifyContent: 'center' },
    link: { fontSize: 13, fontWeight: '700', color: colors.primary, textDecorationLine: 'underline' },
    linkSep: { color: colors.textTertiary },
    primaryBtn: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 14,
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 16,
    },
    primaryBtnText: { color: colors.onPrimary, fontSize: 15, fontWeight: '800' },
    submitBtn: { marginTop: 16 },
    footNote: { fontSize: FONT_SIZE.caption, color: colors.textTertiary, marginTop: 10, lineHeight: 17 },
    docReqRow: {
      backgroundColor: colors.card,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 12,
      marginBottom: 6,
    },
    docReqName: { fontSize: 14, fontWeight: '700', color: colors.text },
    docReqRequired: { color: colors.error, fontSize: FONT_SIZE.badge, fontWeight: '800' },
    docBtnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
    docBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      borderWidth: 1.5,
      borderColor: colors.primary,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 7,
      minHeight: 44,
    },
    docBtnText: { color: colors.primary, fontSize: 13, fontWeight: '700' },
    docChosenRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 },
    docChosenText: { flex: 1, fontSize: 13, fontWeight: '600', color: colors.success },
    denomOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.45)',
      justifyContent: 'center',
      padding: 24,
    },
    denomSheet: { backgroundColor: colors.card, borderRadius: 16, padding: 18 },
    denomTitle: { fontSize: 16.5, fontWeight: '800', color: colors.text },
    denomCancel: { alignItems: 'center', paddingVertical: 10, marginTop: 2 },
    denomCancelText: { color: colors.textSecondary, fontSize: 14, fontWeight: '600' },
  });
