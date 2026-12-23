import { Alert, Linking } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import axios from 'axios';
import api, { getAccessToken, getErrorMessage } from '../config/api';

// ============================================
// CATEQUESE — app do catequista (Fase 1)
// ============================================

export interface MyCatechesisClass {
  classId: string;
  role: string;
  name: string;
  year: number;
  weekday?: number | null;
  time?: string | null;
  room?: string | null;
  status: string;
  stage: { id: string; name: string; sacramentType?: string | null };
  community: { id: string; name: string };
  activeEnrollments: number;
  sessionsCount: number;
  /** Pendências da turma — mesmas contagens do painel "Pendências da coordenação" */
  pendingApprovals?: number;
  unreadFamilyMessages?: number;
  documentsToReview?: number;
  sessionsWithoutAttendance?: number;
  /** Ocupação e vagas — só a visão da coordenação recebe (a lista /classes traz) */
  capacity?: number | null;
  occupied?: number;
  openSpots?: number | null;
  isFull?: boolean;
  completedCount?: number;
  /** Matrículas ativas que ainda devem documento (não conta como pendência de ação) */
  pendingDocumentsCount?: number;
  /** Catequizandos sem a mensalidade quitada */
  feesPendingCount?: number;
}

/** Soma das pendências de uma turma (0 quando o backend ainda não envia). */
export const classPendingTotal = (klass: MyCatechesisClass): number =>
  (klass.pendingApprovals ?? 0) +
  (klass.unreadFamilyMessages ?? 0) +
  (klass.documentsToReview ?? 0) +
  (klass.sessionsWithoutAttendance ?? 0);

/** Descrição curta das pendências ("1 inscrição para aprovar · 3 mensagens da família"). */
export const classPendingParts = (klass: MyCatechesisClass): string[] => {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [
    klass.pendingApprovals ? `${plural(klass.pendingApprovals, 'inscrição', 'inscrições')} para aprovar` : '',
    klass.unreadFamilyMessages ? `${plural(klass.unreadFamilyMessages, 'mensagem', 'mensagens')} da família` : '',
    klass.documentsToReview ? `${plural(klass.documentsToReview, 'documento', 'documentos')} para conferir` : '',
    klass.sessionsWithoutAttendance ? `${plural(klass.sessionsWithoutAttendance, 'chamada', 'chamadas')} em aberto` : '',
  ].filter(Boolean);
};

export interface CatechesisSessionSummary {
  id: string;
  date: string;
  topic?: string | null;
  /** Quantos catequizandos já têm chamada marcada neste encontro */
  marked: number;
  present: number;
  late: number;
}

export type CatechesisEnrollmentStatus =
  | 'ACTIVE'
  | 'TRANSFERRED'
  | 'COMPLETED'
  | 'DROPPED_OUT'
  | 'PENDING_APPROVAL'
  | 'WAITLISTED'
  | 'REJECTED';

export interface CatechesisStudentReport {
  enrollmentId: string;
  member: { id: string; fullName: string };
  status: CatechesisEnrollmentStatus;
  pendingDocuments?: string | null;
  rejectionReason?: string | null;
  /** Contato da família (mesmo dado da lista em PDF) — só para a equipe */
  contact?: { name: string | null; phone: string | null } | null;
  submittedDocs?: number;
  docsCount?: number;
  attendanceRate: number | null;
  sessions: number;
  /** Mensagens da família ainda não lidas pela equipe (Onda 4) */
  unreadMessages?: number;
}

export interface CatechesisClassReport {
  /** Identidade da turma (cabeçalho: nome · ano · dia/horário) */
  class?: { id: string; name: string; year: number; weekday?: number | null; time?: string | null; room?: string | null } | null;
  /** Equipe da turma (catequistas e auxiliares) */
  catechists: Array<{ memberId: string; fullName: string; role: string }>;
  total: number;
  active: number;
  dropouts: number;
  completed: number;
  /** Inscrições online aguardando aprovação */
  pending: number;
  students: CatechesisStudentReport[];
}

export interface SessionAttendanceStudent {
  enrollmentId: string;
  member: { id: string; fullName: string };
  /** null = chamada ainda não marcada para este catequizando */
  present: boolean | null;
  late: boolean;
  /** Falta justificada (present=false) */
  justified?: boolean;
  /** Atestado anexado à falta */
  hasCertificate?: boolean;
}

export interface SessionAttendance {
  sessionId: string;
  date: string;
  topic?: string | null;
  students: SessionAttendanceStudent[];
}

export interface FamilyCatechesisItem {
  enrollmentId: string;
  member: { id: string; fullName: string; isSelf: boolean };
  status: CatechesisEnrollmentStatus;
  pendingDocuments?: string | null;
  /** Fila de espera: posição por ordem de chegada (1 = próximo) */
  waitlistPosition?: number | null;
  attendanceRate: number | null;
  sessions: number;
  class: {
    id: string;
    name: string;
    year: number;
    weekday?: number | null;
    time?: string | null;
    room?: string | null;
    stage: { id: string; name: string; sacramentType?: string | null };
    community: { id: string; name: string };
  };
  nextSession: { date: string; topic?: string | null } | null;
  /** Agenda dos próximos encontros da turma (até 12) — só matrículas ativas */
  upcomingSessions?: Array<{ date: string; topic?: string | null }>;
  /** Taxas de material da turma com a situação desta matrícula (Fase 5) */
  fees?: Array<{
    id: string;
    description: string;
    amount: number;
    dueDate?: string | null;
    status: 'PENDING' | 'PAID' | 'WAIVED';
    paymentId?: string | null;
    paidAt?: string | null;
    method?: string | null;
  }>;
  /** Documentos enviados pelo app (mais recente primeiro) */
  documents?: Array<{
    id: string;
    kind: string;
    status: 'SUBMITTED' | 'VERIFIED' | 'REJECTED';
    reviewNotes?: string | null;
    /** Declaração sem arquivo: não tem o documento / batismo de outra denominação */
    declaration?: 'NOT_HAVE' | 'OTHER_DENOMINATION' | null;
    denomination?: string | null;
    /** Conferência automática (IA): resultado + o que foi LIDO do documento */
    autoCheckStatus?: 'MATCH' | 'MISMATCH' | 'UNREADABLE' | 'SKIPPED' | null;
    autoCheckNotes?: string | null;
    extractedName?: string | null;
    extractedBirthDate?: string | null;
    createdAt: string;
  }>;
  /** Quantos pareceres do catequista já foram registrados */
  assessmentsCount?: number;
  /** Motivo da recusa (matrículas REJECTED) */
  rejectionReason?: string | null;
  /** Mensagens da equipe ainda não lidas pela família (Onda 4) */
  unreadMessages?: number;
  /** Uso de imagem respondido (null = não respondido) */
  imageConsent?: boolean | null;
  /** Termo LGPD da matrícula ainda não registrado — o app pede o aceite (M8) */
  guardianConsentPending?: boolean;
  /**
   * Esta conta pode responder o termo. false = matrícula do próprio
   * catequizando que precisa de responsável (o servidor recusaria a resposta).
   * Servidor antigo não manda o campo.
   */
  canAnswerConsent?: boolean;
  /** Matrícula da própria conta, sem responsável e sem data de nascimento: o termo pede a data */
  consentNeedsBirthDate?: boolean;
  /** A paróquia ligou a conferência de documentos por IA (servidor antigo não manda) */
  aiDocCheckAvailable?: boolean;
  /** A família autorizou a leitura dos documentos por IA nesta matrícula */
  aiDocCheckConsent?: boolean;
}

const isOpenEnrollment = (item: FamilyCatechesisItem): boolean =>
  item.status === 'ACTIVE' || item.status === 'PENDING_APPROVAL' || item.status === 'WAITLISTED';

/**
 * Matrículas cujo termo ESTA conta deve responder (recusadas e concluídas
 * ficam de fora). Quem não pode responder vê isConsentAwaitingGuardian.
 */
export const isConsentPending = (item: FamilyCatechesisItem): boolean =>
  item.guardianConsentPending === true &&
  (item.canAnswerConsent !== false || item.consentNeedsBirthDate === true) &&
  isOpenEnrollment(item);

/** Termo pendente que cabe ao responsável ou à equipe — aviso sem ação para esta conta. */
export const isConsentAwaitingGuardian = (item: FamilyCatechesisItem): boolean =>
  item.guardianConsentPending === true &&
  item.canAnswerConsent === false &&
  item.consentNeedsBirthDate !== true &&
  isOpenEnrollment(item);

/** Termo já respondido por esta conta: ela pode mudar só a resposta do uso de imagem. */
export const canChangeImageConsent = (item: FamilyCatechesisItem): boolean =>
  item.guardianConsentPending !== true && item.canAnswerConsent !== false && isOpenEnrollment(item);

/** A paróquia usa a conferência por IA e esta conta responde pela matrícula: pode autorizar ou retirar. */
export const canAnswerAiDocCheck = (item: FamilyCatechesisItem): boolean =>
  item.aiDocCheckAvailable === true && item.canAnswerConsent === true && isOpenEnrollment(item);

/** Inscrição ainda não aprovada: a família pode cancelar. */
export const canCancelApplication = (item: FamilyCatechesisItem): boolean =>
  item.status === 'PENDING_APPROVAL' || item.status === 'WAITLISTED';

/** Última resposta de termo enviada — o Início usa para recarregar o aviso. */
let familyCatechesisChangedAt = 0;
export const getFamilyCatechesisChangedAt = (): number => familyCatechesisChangedAt;

/**
 * Termo LGPD / uso de imagem de uma matrícula, respondido pelo responsável
 * (ou pelo próprio adulto). Retirar o consentimento é pela tela Privacidade.
 */
export const recordCatechesisConsent = async (
  enrollmentId: string,
  /**
   * Sem consentGiven = só muda a resposta de imagem (termo já aceito).
   * birthDate (AAAA-MM-DD): só quando consentNeedsBirthDate — o adulto informa o próprio nascimento.
   */
  dto: { consentGiven?: true; imageConsent: boolean; birthDate?: string },
): Promise<void> => {
  try {
    await api.patch(`/catechesis/enrollments/${enrollmentId}/consent`, dto);
    familyCatechesisChangedAt = Date.now();
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Autoriza (true) ou retira (false) a leitura dos documentos por IA; retirar vale para os próximos envios. */
export const setCatechesisAiDocCheckConsent = async (enrollmentId: string, consent: boolean): Promise<void> => {
  try {
    await api.patch(`/catechesis/enrollments/${enrollmentId}/consent`, { aiDocCheckConsent: consent });
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** A família cancela a inscrição que ainda aguarda aprovação ou está na fila (a equipe é avisada). */
export const cancelCatechesisApplication = async (enrollmentId: string): Promise<void> => {
  try {
    await api.patch(`/catechesis/enrollments/${enrollmentId}/cancel`, {});
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Catequese da FAMÍLIA: matrículas próprias e dos dependentes. */
export const getMyFamilyCatechesis = async (): Promise<FamilyCatechesisItem[]> => {
  try {
    const { data } = await api.get('/catechesis/my-family');
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Mensagem do catequista para as famílias da turma. */
export const notifyClassFamilies = async (
  classId: string,
  message: string,
): Promise<{ notified: number }> => {
  try {
    const { data } = await api.post(`/catechesis/classes/${classId}/notify`, { message });
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Turmas em que o usuário logado é catequista/auxiliar. */
export const getMyCatechesisClasses = async (): Promise<MyCatechesisClass[]> => {
  try {
    const { data } = await api.get('/catechesis/my-classes');
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export const getCatechesisClassReport = async (
  classId: string,
): Promise<CatechesisClassReport> => {
  try {
    const { data } = await api.get(`/catechesis/classes/${classId}/report`);
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export const getCatechesisSessions = async (
  classId: string,
): Promise<CatechesisSessionSummary[]> => {
  try {
    const { data } = await api.get(`/catechesis/classes/${classId}/sessions`);
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Encontro duplicado (mesma turma, mesmo dia) — POST de encontro devolveu 409. */
export class DuplicateSessionError extends Error {
  readonly duplicate = true;
}

/** Checagem por campo (instanceof em subclasse de Error não é confiável em todo runtime). */
export const isDuplicateSessionError = (error: unknown): boolean =>
  (error as { duplicate?: boolean } | null)?.duplicate === true;

export const createCatechesisSession = async (
  classId: string,
  date: string,
  topic?: string,
): Promise<{ id: string }> => {
  try {
    const { data } = await api.post(`/catechesis/classes/${classId}/sessions`, { date, topic });
    return data;
  } catch (error) {
    // 409 = já existe encontro da turma nesse dia: a tela oferece abrir o existente
    if (axios.isAxiosError(error) && error.response?.status === 409) {
      throw new DuplicateSessionError(getErrorMessage(error));
    }
    throw new Error(getErrorMessage(error));
  }
};

export const getSessionAttendance = async (sessionId: string): Promise<SessionAttendance> => {
  try {
    const { data } = await api.get(`/catechesis/sessions/${sessionId}/attendance`);
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export const markSessionAttendance = async (
  sessionId: string,
  entries: Array<{ enrollmentId: string; present: boolean; late?: boolean; justified?: boolean; clear?: boolean }>,
): Promise<void> => {
  try {
    await api.post(`/catechesis/sessions/${sessionId}/attendance`, { entries });
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

// ============================================
// ENVIO DE ARQUIVO (documento da matrícula e atestado)
// ============================================

/** Mesmos limites do servidor: 8 MB e só JPG, PNG, WebP ou PDF */
export const UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
export const UPLOAD_ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
/** Foto de 4–8 MB no 4G fraco passa dos 30 s do padrão da API */
const UPLOAD_TIMEOUT_MS = 120000;

const normalizeMime = (mimeType?: string | null) => {
  const type = (mimeType ?? '').toLowerCase();
  return type === 'image/jpg' ? 'image/jpeg' : type;
};

/**
 * Confere o arquivo ANTES de subir (o servidor só recusaria depois do envio).
 * Devolve o motivo da recusa em português, ou null quando pode enviar.
 */
export const uploadProblem = (asset: { mimeType?: string | null; size?: number | null }): string | null => {
  if (asset.size && asset.size > UPLOAD_MAX_BYTES) {
    return 'O arquivo passa de 8 MB. Tire outra foto ou escolha um arquivo menor.';
  }
  const type = normalizeMime(asset.mimeType);
  if (type && !UPLOAD_ACCEPTED_TYPES.includes(type)) {
    return 'Formato não aceito. Envie uma foto (JPG, PNG ou WebP) ou um arquivo PDF.';
  }
  return null;
};

export type UploadAsset = { uri: string; mimeType?: string | null; fileName?: string | null };
export type UploadSource = 'camera' | 'gallery' | 'file';

/**
 * Câmera ou fotos negadas: depois do primeiro "Não permitir" o sistema não
 * pergunta de novo, então o aviso leva direto aos Ajustes do celular.
 */
const alertPermissionDenied = (source: 'camera' | 'gallery') => {
  Alert.alert(
    source === 'camera' ? 'Sem acesso à câmera' : 'Sem acesso às fotos',
    source === 'camera'
      ? 'Para fotografar o documento, libere a câmera para o Parish nos Ajustes do celular.'
      : 'Para escolher o documento, libere o acesso às fotos para o Parish nos Ajustes do celular.',
    [
      { text: 'Agora não', style: 'cancel' },
      { text: 'Abrir Ajustes', onPress: () => void Linking.openSettings() },
    ],
    { cancelable: true },
  );
};

/**
 * Abre câmera, galeria ou seletor de arquivo e devolve o arquivo pronto para
 * enviar (null = cancelou ou foi recusado; o aviso já foi mostrado). A galeria
 * pede a versão "compatível": o iPhone entrega JPG em vez de HEIC, que o
 * servidor não aceita.
 */
export const pickUploadAsset = async (source: UploadSource, baseName: string): Promise<UploadAsset | null> => {
  let picked: UploadAsset & { size?: number | null };
  if (source === 'file') {
    const result = await DocumentPicker.getDocumentAsync({ type: UPLOAD_ACCEPTED_TYPES, copyToCacheDirectory: true });
    if (result.canceled || !result.assets?.length) return null;
    const asset = result.assets[0];
    picked = {
      uri: asset.uri,
      mimeType: asset.mimeType ?? 'application/pdf',
      fileName: asset.name ?? `${baseName}.pdf`,
      size: asset.size,
    };
  } else {
    const permission =
      source === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      alertPermissionDenied(source);
      return null;
    }
    const result =
      source === 'camera'
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.5 })
        : await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            quality: 0.5,
            preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
          });
    if (result.canceled || !result.assets?.length) return null;
    const asset = result.assets[0];
    picked = {
      uri: asset.uri,
      mimeType: asset.mimeType,
      fileName: asset.fileName ?? `${baseName}.jpg`,
      size: asset.fileSize,
    };
  }
  const problem = uploadProblem(picked);
  if (problem) {
    Alert.alert('Arquivo não enviado', problem);
    return null;
  }
  return { uri: picked.uri, mimeType: picked.mimeType, fileName: picked.fileName };
};

/** Anexa o atestado à falta — a marcação vira falta justificada na hora. */
export const attachAbsenceCertificate = async (
  sessionId: string,
  enrollmentId: string,
  asset: { uri: string; mimeType?: string | null; fileName?: string | null },
): Promise<void> => {
  try {
    const form = new FormData();
    form.append('file', {
      uri: asset.uri,
      type: normalizeMime(asset.mimeType) || 'image/jpeg',
      name: asset.fileName ?? 'atestado.jpg',
    } as any);
    await api.post(`/catechesis/sessions/${sessionId}/attendance/${enrollmentId}/certificate`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: UPLOAD_TIMEOUT_MS,
    });
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export interface AttendanceGridMark {
  sessionId: string;
  enrollmentId: string;
  present: boolean;
  late: boolean;
  justified: boolean;
  hasCertificate: boolean;
}

export interface AttendanceGrid {
  classId: string;
  sessions: Array<{ id: string; date: string; topic?: string | null }>;
  students: Array<{ enrollmentId: string; status: string; member: { id: string; fullName: string } }>;
  marks: AttendanceGridMark[];
}

/** Folha de presença da turma (alunos × encontros, como o formulário de papel). */
export const getAttendanceGrid = async (classId: string): Promise<AttendanceGrid> => {
  try {
    const { data } = await api.get(`/catechesis/classes/${classId}/attendance-grid`);
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

// ============================================
// INSCRIÇÃO ONLINE (Fase 3)
// ============================================

export interface CatechesisOpenClass {
  classId: string;
  name: string;
  year: number;
  weekday?: number | null;
  time?: string | null;
  room?: string | null;
  stage: { id: string; name: string; sacramentType?: string | null };
  community: { id: string; name: string };
  capacity: number | null;
  occupied: number;
  /** null = sem limite de vagas */
  openSpots: number | null;
  /** OPEN = tem vaga · WAITLIST = cheia com fila de espera · FULL_CLOSED = cheia e bloqueada */
  acceptingMode?: 'OPEN' | 'WAITLIST' | 'FULL_CLOSED';
  waitlistCount?: number;
  /** A paróquia ligou a conferência por IA: a inscrição oferece a autorização (servidor antigo não manda) */
  aiDocCheckAvailable?: boolean;
}

export interface MyDependent {
  id: string;
  fullName: string;
  birthDate?: string | null;
}

/** Turmas com inscrição aberta na comunidade (em foco ou principal). */
export const getCatechesisOpenClasses = async (
  communityId?: string,
): Promise<CatechesisOpenClass[]> => {
  try {
    const { data } = await api.get('/catechesis/open-classes', {
      params: communityId ? { communityId } : undefined,
    });
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Dependentes (filhos) do usuário logado. */
export const getMyDependents = async (): Promise<MyDependent[]> => {
  try {
    const { data } = await api.get('/members/me/dependents');
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Inscrição online: para si, um dependente ou um filho novo. */
export const applyCatechesis = async (dto: {
  classId: string;
  forMemberId?: string;
  newChild?: { fullName: string; birthDate?: string };
  consentGiven: boolean;
  /** Uso de imagem: true autoriza, false nega (resposta explícita do responsável) */
  imageConsent?: boolean;
  /** Leitura dos documentos por IA — só quando a turma traz aiDocCheckAvailable (servidor antigo recusaria o campo) */
  aiDocCheckConsent?: boolean;
}): Promise<{
  id: string;
  status?: string;
  /** true = o aceite e a imagem enviados não valem: o termo fica para o responsável ou a equipe */
  consentPendingGuardian?: boolean;
}> => {
  try {
    const { data } = await api.post('/catechesis/apply', dto);
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Aviso direcionado a UMA família (equipe da turma). */
export const notifyEnrollmentFamily = async (
  enrollmentId: string,
  message: string,
): Promise<{ notified: number }> => {
  try {
    const { data } = await api.post(`/catechesis/enrollments/${enrollmentId}/notify`, { message });
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export interface ClassFeeSummary {
  id: string;
  description: string;
  amount: number;
  dueDate?: string | null;
  collected: number;
  /** Pagamentos de quem saiu da turma (transferidos/desistentes) */
  othersCollected?: number;
  othersCount?: number;
  paidCount: number;
  waivedCount: number;
  pendingCount: number;
  students: Array<{
    enrollmentId: string;
    fullName: string;
    status: 'PAID' | 'WAIVED' | 'PENDING';
  }>;
}

/** Taxas da turma (leitura para a equipe; registrar pagamento é na web). */
export const getClassFees = async (classId: string): Promise<ClassFeeSummary[]> => {
  try {
    const { data } = await api.get(`/catechesis/classes/${classId}/fees`);
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Aprova uma inscrição pendente (catequista da turma ou coordenação). */
export const approveCatechesisEnrollment = async (enrollmentId: string): Promise<void> => {
  try {
    await api.patch(`/catechesis/enrollments/${enrollmentId}/approve`);
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Recusa uma inscrição pendente. */
export const rejectCatechesisEnrollment = async (
  enrollmentId: string,
  reason?: string,
): Promise<void> => {
  try {
    await api.patch(`/catechesis/enrollments/${enrollmentId}/reject`, { reason });
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

// ============================================
// PARECERES POR PERÍODO (Fase 5)
// ============================================

export type CatechesisRating = 'EXCELLENT' | 'GOOD' | 'REGULAR' | 'NEEDS_ATTENTION';

export const RATING_LABELS: Record<CatechesisRating, string> = {
  EXCELLENT: 'Ótimo',
  GOOD: 'Bom',
  REGULAR: 'Regular',
  NEEDS_ATTENTION: 'Precisa de atenção',
};

export interface CatechesisAssessment {
  id: string;
  period: string;
  rating?: CatechesisRating | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

/** Pareceres da matrícula (equipe da turma ou a própria família). */
export const getEnrollmentAssessments = async (
  enrollmentId: string,
): Promise<CatechesisAssessment[]> => {
  try {
    const { data } = await api.get(`/catechesis/enrollments/${enrollmentId}/assessments`);
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Parecer em LOTE: mesmo período/conceito/texto para vários da turma. */
export const upsertClassAssessmentsBatch = async (
  classId: string,
  dto: { period: string; rating?: CatechesisRating; notes: string; enrollmentIds: string[] },
): Promise<{ saved: number }> => {
  try {
    const { data } = await api.post(`/catechesis/classes/${classId}/assessments`, dto);
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Cria/atualiza o parecer do período (catequista da turma). */
export const upsertEnrollmentAssessment = async (
  enrollmentId: string,
  dto: { period: string; rating?: CatechesisRating; notes: string },
): Promise<void> => {
  try {
    await api.post(`/catechesis/enrollments/${enrollmentId}/assessments`, dto);
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

// ============================================
// ACOMPANHAMENTO DETALHADO (família)
// ============================================

export interface EnrollmentAttendanceItem {
  date: string;
  topic?: string | null;
  present: boolean;
  late: boolean;
}

/** Frequência detalhada por encontro (família ou equipe). */
export const getEnrollmentAttendance = async (
  enrollmentId: string,
): Promise<EnrollmentAttendanceItem[]> => {
  try {
    const { data } = await api.get(`/catechesis/enrollments/${enrollmentId}/attendance`);
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export interface AppNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  createdAt: string;
  /** Carga do push (ex.: data.kind) — servidor antigo não manda */
  data?: Record<string, unknown> | null;
}

/** Histórico de avisos recebidos (para reler o que chegou por push). */
export const getMyNotifications = async (type?: string): Promise<AppNotification[]> => {
  try {
    const { data } = await api.get('/notifications/mine', {
      params: type ? { type } : undefined,
    });
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

// ============================================
// DOCUMENTOS DA MATRÍCULA (envio pela família)
// ============================================

/** Documento que a turma pede na inscrição (padrões quando não configurado). */
export interface CatechesisDocRequirement {
  kind: string;
  required: boolean;
  allowNotHave: boolean;
  allowOtherDenomination: boolean;
  isDefault?: boolean;
}

export const getClassDocRequirements = async (
  classId: string,
): Promise<CatechesisDocRequirement[]> => {
  try {
    const { data } = await api.get(`/catechesis/classes/${classId}/doc-requirements`);
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Corrige o cadastro do catequizando conforme o LIDO do documento (nome e/ou
 * nascimento) — auditado; a conferência automática reexecuta em seguida. */
export const applyCatechesisDocCorrection = async (
  documentId: string,
): Promise<{ member: { id: string; fullName: string; birthDate?: string | null }; applied: string[] }> => {
  try {
    const { data } = await api.post(`/catechesis/documents/${documentId}/apply-correction`, {});
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Declaração SEM arquivo: "não tenho" ou batismo de outra denominação. */
export const submitCatechesisDeclaration = async (
  enrollmentId: string,
  kind: string,
  declaration: 'NOT_HAVE' | 'OTHER_DENOMINATION',
  denomination?: string,
): Promise<void> => {
  try {
    await api.post(`/catechesis/enrollments/${enrollmentId}/documents/declaration`, {
      kind,
      declaration,
      ...(denomination ? { denomination } : {}),
    });
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/**
 * Envia a foto do documento pedido (ex.: Certidão de nascimento). Pode passar
 * por conferência automática assistida por IA; depois de ACEITO pela equipe,
 * o arquivo fica guardado no prontuário da matrícula.
 */
export const submitCatechesisDocument = async (
  enrollmentId: string,
  kind: string,
  asset: { uri: string; mimeType?: string | null; fileName?: string | null },
): Promise<void> => {
  try {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', {
      uri: asset.uri,
      type: normalizeMime(asset.mimeType) || 'image/jpeg',
      name: asset.fileName ?? 'documento.jpg',
    } as any);
    await api.post(`/catechesis/enrollments/${enrollmentId}/documents`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: UPLOAD_TIMEOUT_MS,
    });
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

// ============================================
// PAPELADA EM PDF (Fase 4)
// ============================================

const attemptPdfDownload = async (url: string, target: string) => {
  const token = await getAccessToken();
  return FileSystem.downloadAsync(url, target, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
};

/**
 * Mensagem em português que a API devolveu no lugar do PDF (o corpo do erro
 * fica gravado no arquivo baixado). null = sem mensagem aproveitável.
 */
const pdfErrorMessage = async (uri: string, status: number): Promise<string | null> => {
  if (status >= 500) return null;
  try {
    const body = JSON.parse(await FileSystem.readAsStringAsync(uri));
    const message = Array.isArray(body?.message) ? body.message.join(', ') : body?.message;
    return typeof message === 'string' && message.trim() ? message : null;
  } catch {
    return null;
  } finally {
    FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
  }
};

/**
 * Baixa um PDF autenticado (catequese e dízimo) e abre a folha de compartilhamento
 * (salvar em Arquivos, enviar no WhatsApp, imprimir).
 */
export const downloadCatechesisPdf = async (path: string, filename: string): Promise<void> => {
  const base = api.defaults.baseURL ?? '';
  const target = `${FileSystem.cacheDirectory}${filename}`;
  let result = await attemptPdfDownload(`${base}${path}`, target);
  if (result.status === 401) {
    // downloadAsync não passa pelo interceptor do axios — força o refresh da
    // sessão com uma chamada leve e sempre liberada (fora do plano) e tenta
    // uma única vez com o token novo
    try {
      await api.get('/users/me');
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 401) {
        throw new Error('Sessão expirada — faça login novamente.');
      }
      throw new Error(getErrorMessage(error));
    }
    result = await attemptPdfDownload(`${base}${path}`, target);
  }
  if (result.status !== 200) {
    const message = await pdfErrorMessage(result.uri, result.status);
    throw new Error(message ?? 'Não foi possível gerar o documento — tente novamente.');
  }
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('Compartilhamento indisponível neste dispositivo.');
  }
  await Sharing.shareAsync(result.uri, { mimeType: 'application/pdf', dialogTitle: filename });
};

const pdfSlug = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'catequizando';

/** Recibo em PDF do pagamento da taxa (comprovante da família). */
export const shareFeeReceipt = (paymentId: string, description?: string) =>
  downloadCatechesisPdf(
    `/catechesis/fees/payments/${paymentId}/receipt.pdf`,
    // Descrição é texto livre ("Material 2025/2026"): slug evita '/' no caminho do cache
    `recibo-${description ? pdfSlug(description).slice(0, 40) : paymentId.slice(-8)}.pdf`,
  );

/** Certificado de conclusão do catequizando (família ou equipe). */
export const shareCatechesisCertificate = (enrollmentId: string, memberName?: string) =>
  downloadCatechesisPdf(
    `/catechesis/enrollments/${enrollmentId}/certificate.pdf`,
    `certificado-${memberName ? pdfSlug(memberName) : enrollmentId.slice(-8)}.pdf`,
  );

/** Declaração de matrícula/frequência (família ou equipe). */
export const shareCatechesisDeclaration = (enrollmentId: string, memberName?: string) =>
  downloadCatechesisPdf(
    `/catechesis/enrollments/${enrollmentId}/declaration.pdf`,
    `declaracao-${memberName ? pdfSlug(memberName) : enrollmentId.slice(-8)}.pdf`,
  );

// ===== Ferramentas da turma (equipe): as mesmas do painel web =====

/** Lista da turma em PDF (catequizandos, responsáveis, contatos, assinaturas). */
export const shareClassRoster = (classId: string, className?: string) =>
  downloadCatechesisPdf(
    `/catechesis/classes/${classId}/roster.pdf`,
    `lista-${className ? pdfSlug(className) : classId.slice(-8)}.pdf`,
  );

/**
 * Cria os encontros das datas informadas (AAAA-MM-DD) de uma vez; dias que já
 * têm encontro são pulados e as famílias recebem um único aviso-resumo.
 */
export const generateClassSessions = async (
  classId: string,
  dates: string[],
): Promise<{ created: number; skipped: number }> => {
  try {
    const { data } = await api.post(`/catechesis/classes/${classId}/generate-sessions`, { dates });
    return { created: Number(data?.created ?? 0), skipped: Number(data?.skipped ?? 0) };
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Define/limpa o tema de vários encontros de uma vez (tema vazio = limpar). */
export const updateClassSessionTopics = async (
  classId: string,
  items: { sessionId: string; topic: string }[],
): Promise<{ updated: number }> => {
  try {
    const { data } = await api.post(`/catechesis/classes/${classId}/sessions/topics`, { items });
    return { updated: Number(data?.updated ?? 0) };
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export interface SentNotice {
  title: string;
  body: string;
  sentAt: string;
  kind: 'message' | 'agenda' | 'session-moved' | 'family-message' | string;
}

/** Histórico do que a equipe já enviou às famílias da turma (só leitura). */
export const getClassSentNotices = async (classId: string): Promise<SentNotice[]> => {
  try {
    const { data } = await api.get(`/catechesis/classes/${classId}/sent-notices`);
    return Array.isArray(data) ? data : [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

// ============================================
// CONVERSA FAMÍLIA ↔ EQUIPE (Onda 4)
// ============================================

export interface CatechesisChatMessage {
  id: string;
  body: string;
  fromTeam: boolean;
  authorName: string;
  mine: boolean;
  createdAt: string;
  readAt?: string | null;
  /** Notificação criada para o outro lado (tick duplo; destaque quando readAt) */
  deliveredAt?: string | null;
}

export interface CatechesisChatThread {
  enrollmentId: string;
  isTeam: boolean;
  student: string;
  className: string;
  canWrite: boolean;
  /** Família: esta conta silenciou os avisos da conversa (equipe: sempre false; servidor antigo não manda) */
  muted?: boolean;
  messages: CatechesisChatMessage[];
}

/** Abre a conversa da matrícula (marca como lidas as mensagens do outro lado). */
export const getEnrollmentMessages = async (enrollmentId: string): Promise<CatechesisChatThread> => {
  try {
    const { data } = await api.get(`/catechesis/enrollments/${enrollmentId}/messages`);
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export const sendEnrollmentMessage = async (enrollmentId: string, body: string): Promise<CatechesisChatMessage> => {
  try {
    const { data } = await api.post(`/catechesis/enrollments/${enrollmentId}/messages`, { body });
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Denuncia uma mensagem recebida do outro lado (avisa a coordenação e a plataforma). */
export const reportEnrollmentMessage = async (
  messageId: string,
  reason?: string,
): Promise<{ reported: boolean; alreadyReported: boolean }> => {
  try {
    const { data } = await api.post(`/catechesis/messages/${messageId}/report`, reason ? { reason } : {});
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/** Família: silencia (ou volta a receber) os avisos no celular desta conversa; as mensagens continuam chegando. */
export const setEnrollmentMessagesMuted = async (
  enrollmentId: string,
  muted: boolean,
): Promise<{ enrollmentId: string; muted: boolean }> => {
  try {
    const { data } = await api.put(`/catechesis/enrollments/${enrollmentId}/messages/mute`, { muted });
    return data;
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

export interface ClassConversation {
  enrollmentId: string;
  student: string;
  lastMessage: { body: string; fromTeam: boolean; createdAt: string } | null;
  unread: number;
}

/** Conversas da turma (equipe): última mensagem e não lidas por catequizando. */
export const getClassConversations = async (classId: string): Promise<ClassConversation[]> => {
  try {
    const { data } = await api.get(`/catechesis/classes/${classId}/conversations`);
    return data ?? [];
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};

/**
 * Turmas da comunidade (coordenação): quem coordena mas não é catequista de
 * nenhuma turma ainda consegue abrir as turmas para aprovar/conversar.
 * Falha da lista sobe para a tela (sem rede não pode virar "nenhuma turma");
 * só o panorama de pendências cai para vazio.
 */
export const getCommunityCatechesisClasses = async (): Promise<MyCatechesisClass[]> => {
  try {
    const [{ data }, overview] = await Promise.all([
      api.get('/catechesis/classes'),
      // Pendências por turma (mesma fonte da visão da coordenação na web)
      api.get('/catechesis/community-overview').then((r) => r.data ?? []).catch(() => [] as any[]),
    ]);
    const pendingByClass = new Map<string, any>((overview as any[]).map((row) => [row.classId, row]));
    return (data ?? []).map((c: any) => {
      const pend = pendingByClass.get(c.id);
      return {
        classId: c.id,
        role: 'Coordenação',
        name: c.name,
        year: c.year,
        weekday: c.weekday,
        time: c.time,
        room: c.room,
        status: c.status,
        stage: c.stage,
        // A lista da API traz `communityId` na raiz; o filtro da aba compara `community.id`
        community: { id: c.community?.id ?? c.communityId, name: c.community?.name ?? '' },
        activeEnrollments: c._count?.enrollments ?? 0,
        sessionsCount: c._count?.sessions ?? 0,
        pendingApprovals: pend?.pendingApproval ?? c.pendingApprovalCount ?? 0,
        unreadFamilyMessages: pend?.unreadFamilyMessages ?? 0,
        documentsToReview: pend?.documentsToReview ?? c.docsToReviewCount ?? 0,
        sessionsWithoutAttendance: pend?.pastSessionsWithoutAttendance ?? 0,
        capacity: c.capacity ?? null,
        occupied: c.occupied ?? c._count?.enrollments ?? 0,
        openSpots: c.openSpots ?? null,
        isFull: Boolean(c.isFull),
        completedCount: c.completedCount ?? 0,
        pendingDocumentsCount: pend?.pendingDocumentsCount ?? 0,
        feesPendingCount: pend?.feesPendingCount ?? 0,
      };
    });
  } catch (error) {
    throw new Error(getErrorMessage(error));
  }
};
