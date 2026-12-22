import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import api, { getErrorMessage, getStoredUser } from '../config/api';

/**
 * Fila de sincronização de ESCRITAS offline (roadmap 4.7 — camada de escrita).
 *
 * Complementa o offlineCache (leituras). Quando uma escrita idempotente falha
 * por FALTA DE REDE, ela entra na fila e é reenviada quando o app abre ou volta
 * ao primeiro plano (flushWriteQueue é chamado no _layout raiz).
 *
 * Regras:
 * - Apenas erros de REDE enfileiram (sem response). Erros do servidor (4xx/5xx)
 *   NUNCA enfileiram nem re-executam: a regra de negócio já rejeitou a ação.
 * - Uma resposta nova substitui a anterior do MESMO recurso ainda na fila
 *   (confirmar e depois recusar a mesma escala: só a recusa vai). Quem envia a
 *   resposta direto com sucesso chama `dropQueuedWrites` para a da fila não
 *   sobrescrevê-la depois.
 * - No flush, falha temporária do servidor (408, 429, 5xx, 401 com a renovação
 *   da sessão em espera) mantém o item e para; recusa definitiva (400, 403,
 *   404, 409...) descarta o item (poison-pill não trava a fila) e o devolve em
 *   `rejected` para a tela avisar a pessoa. Item com mais de 24 h (ou depois do
 *   `expiresAt`) também sai, em `rejected` com `reason: 'expired'`.
 * - Use somente para escritas seguras de repetir (confirmar/declinar escala).
 * - Cada ação guarda a conta que a fez (`userId`): no flush, ação de OUTRA
 *   conta é descartada em silêncio — nunca reenviada com o token de quem entrou
 *   depois (B24). O "Sair" e a sessão expirada também limpam a fila.
 */

const QUEUE_KEY = '@parish:write-queue:v1';

/** Validade máxima de um item na fila: resposta de dias atrás não vale mais */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface QueuedWrite {
  id: string;
  method: 'post' | 'patch' | 'put' | 'delete';
  path: string;
  body?: unknown;
  /** Descrição curta para exibir ao usuário (ex.: "Confirmar presença") */
  description: string;
  /** Título do que foi respondido (ex.: nome do evento), para o aviso de recusa */
  label?: string;
  createdAt: number;
  /** Momento (ms) depois do qual o item não é mais enviado (ex.: início da escala) */
  expiresAt?: number;
  /** Conta que fez a ação (itens de versões antigas não têm) */
  userId?: string;
}

/** Resposta da fila que não valeu (para avisar a pessoa) */
export interface RejectedWrite {
  description: string;
  label?: string;
  /** 'server' = o servidor recusou; 'expired' = ficou tempo demais sem internet */
  reason: 'server' | 'expired';
  /** Mensagem do servidor, em português (só quando `reason` é 'server') */
  message?: string;
}

export interface FlushResult {
  sent: number;
  discarded: number;
  remaining: number;
  /** Itens descartados que a pessoa precisa saber (não inclui os de outra conta) */
  rejected: RejectedWrite[];
}

let flushing = false;

async function readQueue(): Promise<QueuedWrite[]> {
  try {
    const raw = await AsyncStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function currentUserId(): Promise<string | null> {
  try {
    const user = await getStoredUser();
    return typeof user?.id === 'string' ? user.id : null;
  } catch {
    return null;
  }
}

async function writeQueue(queue: QueuedWrite[]): Promise<void> {
  try {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // best-effort: falha ao persistir não pode quebrar o fluxo do app
  }
}

/** True quando o erro é de rede (sem resposta do servidor). */
export function isNetworkError(error: unknown): boolean {
  return axios.isAxiosError(error) && !error.response;
}

/**
 * Falha do servidor que passa sozinha: tempo esgotado, excesso de pedidos,
 * servidor reiniciando (5xx) ou sessão em renovação (401 — se a sessão
 * acabar de vez, o logout limpa a fila).
 */
function isTemporaryServerError(error: unknown): boolean {
  if (!axios.isAxiosError(error) || !error.response) return false;
  const status = error.response.status;
  return status === 401 || status === 408 || status === 429 || status >= 500;
}

/**
 * Recurso de um caminho = o caminho sem a última parte (a ação):
 * `/schedules/assignments/<id>/confirm` e `.../decline` são do mesmo recurso.
 */
function resourceOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/') + 1);
}

function isExpired(item: QueuedWrite, now: number): boolean {
  return now - item.createdAt > MAX_AGE_MS || (item.expiresAt !== undefined && now > item.expiresAt);
}

export async function enqueueWrite(
  write: Omit<QueuedWrite, 'id' | 'createdAt' | 'userId'>,
): Promise<QueuedWrite> {
  const userId = await currentUserId();
  const item: QueuedWrite = {
    ...write,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    ...(userId ? { userId } : {}),
  };
  const resource = resourceOf(item.path);
  // A resposta mais nova ao mesmo recurso substitui a anterior ainda na fila
  const queue = (await readQueue()).filter(
    (queued) => !(resource.length > 1 && queued.userId === item.userId && resourceOf(queued.path) === resource),
  );
  queue.push(item);
  await writeQueue(queue);
  return item;
}

/**
 * Tira da fila as respostas pendentes cujo caminho começa com `pathPrefix`
 * (ex.: `/schedules/assignments/<id>/`). Chamar depois de enviar a mesma
 * resposta direto com sucesso, para a da fila não sobrescrevê-la mais tarde.
 */
export async function dropQueuedWrites(pathPrefix: string): Promise<void> {
  if (!pathPrefix) return;
  const queue = await readQueue();
  const kept = queue.filter((item) => !item.path.startsWith(pathPrefix));
  if (kept.length !== queue.length) await writeQueue(kept);
}

export async function getQueue(): Promise<QueuedWrite[]> {
  return readQueue();
}

export async function getQueueLength(): Promise<number> {
  return (await readQueue()).length;
}

/**
 * Reenvia a fila em ordem (FIFO).
 * - sucesso → remove da fila
 * - erro de rede ou falha temporária do servidor → para o flush; mantém o restante
 * - recusa definitiva do servidor ou item vencido → descarta e devolve em `rejected`
 *
 * A fila é relida do disco a cada passo: `enqueueWrite`/`dropQueuedWrites`
 * podem mexer nela enquanto um envio está em andamento.
 */
export async function flushWriteQueue(): Promise<FlushResult> {
  if (flushing) return { sent: 0, discarded: 0, remaining: (await readQueue()).length, rejected: [] };
  flushing = true;
  try {
    let sent = 0;
    let discarded = 0;
    const rejected: RejectedWrite[] = [];
    const userId = await currentUserId();
    const removeFromQueue = async (id: string) => {
      await writeQueue((await readQueue()).filter((queued) => queued.id !== id));
    };

    // Ids já tratados: se a gravação no disco falhar, não reprocessa o mesmo item
    const handled = new Set<string>();
    let queue = await readQueue();
    while (queue.length > 0) {
      const item = queue[0];
      if (handled.has(item.id)) break;
      handled.add(item.id);
      if (item.userId && item.userId !== userId) {
        // Ação de outra conta deste aparelho: não vai com a sessão atual
        discarded++;
        await removeFromQueue(item.id);
      } else if (isExpired(item, Date.now())) {
        discarded++;
        rejected.push({ description: item.description, label: item.label, reason: 'expired' });
        await removeFromQueue(item.id);
      } else {
        try {
          await api.request({ method: item.method, url: item.path, data: item.body });
          sent++;
          await removeFromQueue(item.id);
        } catch (error) {
          if (isNetworkError(error) || isTemporaryServerError(error)) {
            // Continua offline ou o servidor está fora agora: tenta na próxima oportunidade
            break;
          }
          // Recusa definitiva do servidor: descarta para não travar os demais itens
          discarded++;
          rejected.push({
            description: item.description,
            label: item.label,
            reason: 'server',
            message: getErrorMessage(error),
          });
          await removeFromQueue(item.id);
        }
      }
      queue = await readQueue();
    }

    return { sent, discarded, remaining: queue.length, rejected };
  } finally {
    flushing = false;
  }
}

export async function clearWriteQueue(): Promise<void> {
  try {
    await AsyncStorage.removeItem(QUEUE_KEY);
  } catch {
    // ignore
  }
}
