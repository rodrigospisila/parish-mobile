import api, { getAccessToken } from '../config/api';

/**
 * Foto de perfil do usuário. A "versão" global força os componentes UserAvatar
 * a re-buscarem a imagem após trocar/remover a foto (o cache do RN Image é por
 * URL — mudar o ?t= invalida).
 */
let version = Date.now();
const listeners = new Set<(v: number) => void>();

export const getAvatarVersion = () => version;
export const onAvatarVersion = (listener: (v: number) => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const bumpAvatarVersion = () => {
  version = Date.now();
  listeners.forEach((listener) => listener(version));
};

export const avatarUrlFor = (userId: string, v: number) =>
  `${api.defaults.baseURL ?? ''}/users/${userId}/avatar?t=${v}`;

export const getAuthHeader = async (): Promise<Record<string, string>> => {
  const token = await getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
};

/**
 * A conta tem foto? (para só oferecer "Remover foto" quando houver). HEAD
 * evita baixar a imagem; sem foto a API responde 204 (?optional=1) ou 404
 * (servidor antigo). Sem resposta: null (a tela oferece a opção mesmo assim).
 */
export const hasAvatar = async (userId: string): Promise<boolean | null> => {
  try {
    const response = await api.head(`/users/${userId}/avatar`, { params: { optional: '1' } });
    return response.status === 200;
  } catch (error: any) {
    return error?.response ? false : null;
  }
};

/**
 * Para o <Image> que recebeu 401: ele baixa a foto fora do axios e, com o token
 * vencido (app reaberto depois de horas), não renova a sessão sozinho. O HEAD
 * passa pelo interceptor (que renova o token no 401) e devolve o cabeçalho
 * novo; null quando não há foto ou a sessão não pôde ser renovada.
 */
export const refreshAvatarAuthHeader = async (userId: string): Promise<Record<string, string> | null> =>
  (await hasAvatar(userId)) ? getAuthHeader() : null;

export const uploadMyAvatar = async (asset: {
  uri: string;
  mimeType?: string | null;
  fileName?: string | null;
}): Promise<void> => {
  const form = new FormData();
  form.append('file', {
    uri: asset.uri,
    type: asset.mimeType ?? 'image/jpeg',
    name: asset.fileName ?? 'avatar.jpg',
  } as any);
  await api.post('/users/me/avatar', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  bumpAvatarVersion();
};

export const deleteMyAvatar = async (): Promise<void> => {
  await api.delete('/users/me/avatar');
  bumpAvatarVersion();
};
