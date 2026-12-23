import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * true quando a pessoa ligou "Reduzir movimento" no celular (iOS: Acessibilidade
 * › Movimento; Android: Remover animações). Acompanha a troca com o app aberto.
 */
export function useReduceMotion(): boolean {
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReduceMotion(enabled);
      })
      .catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  return reduceMotion;
}

/**
 * `animationType` de Modal que respeita "Reduzir movimento":
 * `<Modal animationType={useModalAnimation()} …>` (slide) ou `useModalAnimation('fade')`.
 */
export function useModalAnimation(preferred: 'slide' | 'fade' = 'slide'): 'slide' | 'fade' | 'none' {
  return useReduceMotion() ? 'none' : preferred;
}
