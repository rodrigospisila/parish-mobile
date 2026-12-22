import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useAuth } from './AuthContext';
import { useCommunity } from './CommunityContext';
import { getEntitlements, isFeatureLocked, onPlanRequired, type PlanEntitlements } from '../services/planService';
import { isPlanRequiredError, isPlanScopeError } from '../utils/planErrors';
import { readCache, writeCache } from '../utils/offlineCache';

/**
 * Plano da comunidade no app (ux-app-14 / eng-acessos-23 / saas-implantacao-26).
 *
 * O backend decide o plano pela comunidade do RECURSO (turma, escala,
 * matrícula), pelo communityId explícito da rota ou, sem nenhum dos dois,
 * pelo usuário (comunidade principal + vínculos) — e as rotas "minhas"
 * (my-family, my-classes, my-assignments, swaps/mine) pela comunidade dos
 * recursos do próprio usuário (parish-backend plans/plan-routes.ts). O
 * GET /me/entitlements sem communityId só responde a regra "pelo usuário".
 * Por isso o app NÃO bloqueia por usuário inteiro:
 *
 * - telas de rota "minhas" ou de recurso (`usePlanLock(feature)`): só o 403
 *   PLAN_REQUIRED da própria chamada da tela mostra o estado calmo;
 * - telas de uma comunidade conhecida (`usePlanLock(feature, { communityId })`):
 *   também ficam bloqueadas quando um 403 recente veio DESSA comunidade, ou
 *   quando ela é a comunidade do /me/entitlements e o plano dela não libera
 *   (único caso em que o bloqueio antecipado é certo).
 *
 * Os bloqueios expiram: ao voltar para o app (depois de 30 s) e no
 * pull-to-refresh (`refresh()`) o app limpa os 403 guardados, refaz o
 * /me/entitlements e as telas bloqueadas pela própria chamada tentam de novo.
 *
 * Fora do modo "on" do PLAN_ENFORCEMENT o backend libera tudo em `features`,
 * então nada aparece bloqueado. Falha ao consultar = nada bloqueado (quem
 * decide é o backend). O app nunca mostra preço nem cobrança (regra das lojas).
 */

/**
 * Chaves dos recursos pagos, na ordem do backend (parish-backend
 * src/modules/plans/plan-rules.ts, PAID_FEATURES). No plano grátis ficam só
 * FREE_FEATURES: horários fixos (missa, confissão…), "não haverá", mapa,
 * localização, liturgia, santos e o cadastro de membros.
 */
export const PAID_FEATURES = [
  'pastorals',
  'schedules',
  'swaps',
  'catechesis',
  'formation',
  'rooms',
  'visitation',
  'documents',
  'events',
  'news',
  'prayer-requests',
  'clergy-messages',
  'planning',
  'sacraments',
  'sacrament-processes',
  'finance',
  'tithe',
  'dashboard',
] as const;

export type PaidFeature = (typeof PAID_FEATURES)[number];

/** Sempre liberados (referência; o que não é pago continua grátis). */
export const FREE_FEATURES = ['members', 'mass-schedules', 'masses', 'map', 'location', 'liturgy', 'saints'] as const;

/**
 * Recursos de nível PARÓQUIA: o backend libera quando QUALQUER comunidade da
 * paróquia tem acesso, então nem o /me/entitlements (tudo-ou-nada da
 * comunidade) nem um 403 guardado de outra chamada servem para esconder o
 * recurso antes da hora. Para estes, só o 403 da PRÓPRIA chamada da tela
 * bloqueia (`usePlanLock().track`) e uma carga bem-sucedida desbloqueia.
 */
export const PARISH_LEVEL_FEATURES: readonly PaidFeature[] = ['tithe', 'planning', 'formation'];

export const isParishLevelFeature = (feature: string): boolean =>
  (PARISH_LEVEL_FEATURES as readonly string[]).includes(feature);

/** Cache dos entitlements e validade de um 403 guardado */
const STALE_MS = 10 * 60 * 1000;
/** Volta ao app: reconsulta (e expira os bloqueios) se a última passou deste tempo */
const RECHECK_MIN_MS = 30 * 1000;
/**
 * Validade do 403 que a PRÓPRIA tela de um recurso de nível paróquia recebeu
 * (ex.: o dízimo): enquanto valer, atalhos e banners do recurso somem. Uma
 * carga bem-sucedida da tela apaga na hora.
 */
const PARISH_BLOCK_MS = 6 * 60 * 60 * 1000;

interface EntitlementsContextData {
  entitlements: PlanEntitlements | null;
  /** O recurso pago está bloqueado NESTA comunidade? (sem comunidade: nunca) */
  isLockedFor: (feature: PaidFeature, communityId: string | null | undefined) => boolean;
  /** Pull-to-refresh: expira os bloqueios por 403 e refaz o /me/entitlements */
  refresh: () => Promise<void>;
  /** Muda a cada reconsulta: as telas bloqueadas pela própria chamada tentam de novo */
  generation: number;
  /** usePlanLock: guarda (ou apaga) o 403 da tela de um recurso de nível paróquia */
  rememberParishLevel: (feature: PaidFeature, blocked: boolean) => void;
}

const EntitlementsContext = createContext<EntitlementsContextData>({
  entitlements: null,
  isLockedFor: () => false,
  refresh: async () => undefined,
  generation: 0,
  rememberParishLevel: () => undefined,
});

/** Cache em memória por usuário+comunidade (sobrevive à troca de tela) */
const memory = new Map<string, { data: PlanEntitlements; at: number }>();

const blockKey = (feature: string, communityId: string) => `${feature}|${communityId}`;

export function EntitlementsProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { activeCommunityId } = useCommunity();
  const cacheKey = user?.id ? `${user.id}:${user.communityId ?? '-'}:${activeCommunityId ?? '-'}` : null;

  const [entitlements, setEntitlements] = useState<PlanEntitlements | null>(null);
  /** 403 PLAN_REQUIRED recebidos: "feature|comunidade" → quando */
  const [serverBlocked, setServerBlocked] = useState<Map<string, number>>(new Map());
  const [generation, setGeneration] = useState(0);
  const keyRef = useRef(cacheKey);
  keyRef.current = cacheKey;
  const lastCheck = useRef(0);
  /** 403 da própria tela, por recurso de nível paróquia (paróquia da conta): "feature" → quando */
  const parishKey = user?.id ? `plan-parish-blocks:${user.id}:${user.parishId ?? '-'}` : null;
  const [parishBlocked, setParishBlocked] = useState<Record<string, number>>({});
  const parishBlockedRef = useRef(parishBlocked);
  parishBlockedRef.current = parishBlocked;

  useEffect(() => {
    setParishBlocked({});
    if (!parishKey) return;
    let cancelled = false;
    void readCache<Record<string, number>>(parishKey).then((stored) => {
      if (!cancelled && stored?.data) setParishBlocked(stored.data);
    });
    return () => {
      cancelled = true;
    };
  }, [parishKey]);

  const rememberParishLevel = useCallback(
    (feature: PaidFeature, blocked: boolean) => {
      if (!parishKey) return;
      const current = parishBlockedRef.current[feature];
      // Só grava o que muda (a tela chama a cada carga)
      if (!blocked && current === undefined) return;
      if (blocked && current !== undefined && Date.now() - current < PARISH_BLOCK_MS) return;
      const next = { ...parishBlockedRef.current };
      if (blocked) next[feature] = Date.now();
      else delete next[feature];
      parishBlockedRef.current = next;
      setParishBlocked(next);
      void writeCache(parishKey, next);
    },
    [parishKey],
  );

  const load = useCallback(async (key: string, force = false) => {
    lastCheck.current = Date.now();
    const hit = memory.get(key);
    if (hit) {
      setEntitlements(hit.data);
      if (!force && Date.now() - hit.at < STALE_MS) return;
    } else {
      const stored = await readCache<PlanEntitlements>(`entitlements:${key}`);
      if (stored && keyRef.current === key) setEntitlements(stored.data);
    }
    const fresh = await getEntitlements();
    if (keyRef.current !== key) return; // trocou de conta/comunidade no meio
    if (fresh) {
      memory.set(key, { data: fresh, at: Date.now() });
      void writeCache(`entitlements:${key}`, fresh);
      setEntitlements(fresh);
    }
  }, []);

  /** Expira os bloqueios, avisa as telas e refaz a consulta */
  const recheck = useCallback(
    async (key: string) => {
      setServerBlocked(new Map());
      setGeneration((value) => value + 1);
      await load(key, true);
    },
    [load],
  );

  // Login, troca de conta ou de comunidade: estado novo para a chave nova
  useEffect(() => {
    setServerBlocked(new Map());
    if (!cacheKey) {
      setEntitlements(null);
      return;
    }
    setEntitlements(memory.get(cacheKey)?.data ?? null);
    void load(cacheKey);
  }, [cacheKey, load]);

  // De volta ao app: os 403 guardados expiram e o plano é consultado de novo
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      const key = keyRef.current;
      if (state !== 'active' || !key) return;
      if (Date.now() - lastCheck.current < RECHECK_MIN_MS) return;
      void recheck(key);
    });
    return () => subscription.remove();
  }, [recheck]);

  // 403 PLAN_REQUIRED de qualquer requisição: vale só para a comunidade que o
  // servidor recusou (sem comunidade na resposta, só a tela da chamada decide)
  useEffect(
    () =>
      onPlanRequired((code, feature, communityId) => {
        // PLAN_SCOPE (comunidade fora do escopo) não marca nada: não fala do plano.
        // Recurso de nível paróquia também não: só a própria tela decide.
        if (code !== 'PLAN_REQUIRED' || !feature || !communityId || isParishLevelFeature(feature)) return;
        setServerBlocked((previous) => {
          const next = new Map(previous);
          next.set(blockKey(feature, communityId), Date.now());
          return next;
        });
      }),
    [],
  );

  const refresh = useCallback(async () => {
    const key = keyRef.current;
    if (!key) return;
    await recheck(key);
  }, [recheck]);

  const value = useMemo<EntitlementsContextData>(
    () => ({
      entitlements,
      isLockedFor: (feature, communityId) => {
        // Nível paróquia: o /me/entitlements não serve (ver PARISH_LEVEL_FEATURES); só o 403
        // recente da própria tela do recurso esconde atalhos e banners
        if (isParishLevelFeature(feature)) {
          const blockedAt = parishBlocked[feature];
          return blockedAt !== undefined && Date.now() - blockedAt < PARISH_BLOCK_MS;
        }
        if (!communityId) return false;
        const at = serverBlocked.get(blockKey(feature, communityId));
        if (at !== undefined && Date.now() - at < STALE_MS) return true;
        // Sem communityId o /me/entitlements avalia a comunidade principal e os
        // vínculos: recusado, a principal certamente não tem o recurso
        return entitlements?.communityId === communityId && isFeatureLocked(entitlements, feature);
      },
      refresh,
      generation,
      rememberParishLevel,
    }),
    [entitlements, serverBlocked, parishBlocked, refresh, generation, rememberParishLevel],
  );

  return <EntitlementsContext.Provider value={value}>{children}</EntitlementsContext.Provider>;
}

export function useEntitlements(): EntitlementsContextData {
  return useContext(EntitlementsContext);
}

/**
 * Estado bloqueado de uma tela paga.
 *
 * - `track(error)`: a tela passa o resultado da sua chamada principal — `null`
 *   no sucesso (desbloqueia), o erro na falha (403 PLAN_REQUIRED bloqueia;
 *   403 PLAN_SCOPE — comunidade em foco fora do escopo do usuário — também
 *   vira estado calmo, só desta tela, sem marcar a comunidade principal;
 *   outro erro mantém o estado). Devolve true quando foi PLAN_REQUIRED ou
 *   PLAN_SCOPE;
 * - `scope`: o estado calmo veio de PLAN_SCOPE (texto "nesta comunidade");
 * - `communityId`: comunidade que a rota da tela usa (communityId explícito ou
 *   a principal, nas rotas decididas pelo usuário) — some o bloqueio guardado
 *   dela e o do /me/entitlements. Ignorado nos recursos de nível paróquia
 *   (dízimo, planejamento, formação): neles só a própria chamada decide;
 * - `onRecheck`: na reconsulta (volta ao app / pull-to-refresh), tela
 *   bloqueada pela própria chamada carrega de novo; sem ele, desbloqueia.
 */
export function usePlanLock(
  feature: PaidFeature,
  options: { communityId?: string | null; onRecheck?: () => void } = {},
): { locked: boolean; scope: boolean; track: (error: unknown) => boolean } {
  const { isLockedFor, generation, rememberParishLevel } = useEntitlements();
  const parishLevel = isParishLevelFeature(feature);
  const [ownLocked, setOwnLocked] = useState<false | 'plan' | 'scope'>(false);
  const ownLockedRef = useRef(ownLocked);
  ownLockedRef.current = ownLocked;
  const recheckRef = useRef(options.onRecheck);
  recheckRef.current = options.onRecheck;
  const seenGeneration = useRef(generation);

  useEffect(() => {
    if (generation === seenGeneration.current) return;
    seenGeneration.current = generation;
    if (!ownLockedRef.current) return;
    if (recheckRef.current) recheckRef.current();
    else setOwnLocked(false);
  }, [generation]);

  const track = useCallback(
    (error: unknown) => {
      if (error == null) {
        setOwnLocked(false);
        if (parishLevel) rememberParishLevel(feature, false);
        return false;
      }
      if (isPlanScopeError(error)) {
        setOwnLocked('scope');
        return true;
      }
      if (!isPlanRequiredError(error)) return false;
      setOwnLocked('plan');
      if (parishLevel) rememberParishLevel(feature, true);
      return true;
    },
    [feature, parishLevel, rememberParishLevel],
  );

  // Nível paróquia: a própria tela sempre tenta (o 403 guardado só esconde atalhos e banners)
  const lockedByCommunity = parishLevel ? false : isLockedFor(feature, options.communityId);
  return {
    locked: ownLocked !== false || lockedByCommunity,
    scope: ownLocked === 'scope' && !lockedByCommunity,
    track,
  };
}
