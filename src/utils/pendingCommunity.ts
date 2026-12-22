import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Comunidade escolhida na página pública ("Participo desta comunidade") por
 * quem ainda não tem conta ou ainda não escolheu a comunidade. O assistente de
 * comunidade (select-community) lê uma vez e já abre com ela preenchida, sem a
 * pessoa ter de achá-la de novo por diocese e paróquia.
 *
 * Fica no AsyncStorage (o cadastro passa pela verificação por SMS e pode levar
 * um tempo) e vence em 24 horas.
 */
const KEY = '@parish:pending-community';
const TTL_MS = 24 * 60 * 60 * 1000;

export async function setPendingCommunity(communityId: string): Promise<void> {
  if (!communityId) return;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify({ communityId, at: Date.now() }));
  } catch {
    // sem armazenamento: o assistente abre vazio, como antes
  }
}

/** Devolve a comunidade guardada (e a apaga); null se não houver ou se venceu. */
export async function consumePendingCommunity(): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return null;
    await AsyncStorage.removeItem(KEY);
    const saved = JSON.parse(raw);
    const fresh = typeof saved?.at === 'number' && Date.now() - saved.at <= TTL_MS;
    return fresh && typeof saved?.communityId === 'string' && saved.communityId ? saved.communityId : null;
  } catch {
    return null;
  }
}
