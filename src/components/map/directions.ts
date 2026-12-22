import { Alert, Linking, Platform } from 'react-native';

/**
 * Abre o app de mapas do aparelho com a igreja como destino.
 *
 * - iOS: Apple Maps com rota até o ponto (o nome vai como rótulo).
 * - Android: intent `geo:` com o pino rotulado — o sistema oferece o app de
 *   mapas preferido (Google Maps, Waze…) e o botão de rota fica a um toque.
 * - Fallback: rota no OpenStreetMap na web (Google Maps nunca é link nem fonte — contrato).
 */
export function openDirectionsTo(lat: number, lng: number, name?: string | null) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
  const dest = `${lat},${lng}`;
  // Parênteses delimitam o rótulo no esquema geo:, então saem do nome
  const label = (name || '').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
  const web = `https://www.openstreetmap.org/directions?to=${encodeURIComponent(dest)}#map=17/${lat}/${lng}`;

  const url = Platform.select({
    ios: `maps://?daddr=${dest}${label ? `&q=${encodeURIComponent(label)}` : ''}`,
    android: `geo:${dest}?q=${dest}${label ? `(${encodeURIComponent(label)})` : ''}`,
    default: web,
  })!;

  Linking.openURL(url).catch(() => {
    Linking.openURL(web).catch(() => Alert.alert('Erro', 'Não foi possível abrir o mapa.'));
  });
}

/**
 * Rota pelo ENDEREÇO em texto — para a igreja com pino aproximado (o pino pode
 * estar no centro da cidade; o app de mapas acha a rua melhor pelo endereço).
 */
export function openDirectionsToAddress(address: string) {
  const query = address.replace(/\s+/g, ' ').trim();
  if (!query) return;
  const encoded = encodeURIComponent(query);
  const web = `https://www.openstreetmap.org/search?query=${encoded}`;

  const url = Platform.select({
    ios: `maps://?daddr=${encoded}`,
    android: `geo:0,0?q=${encoded}`,
    default: web,
  })!;

  Linking.openURL(url).catch(() => {
    Linking.openURL(web).catch(() => Alert.alert('Erro', 'Não foi possível abrir o mapa.'));
  });
}
