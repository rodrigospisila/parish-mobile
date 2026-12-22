import React, { useRef, useState } from 'react';
import { Keyboard, StyleSheet, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { authService } from '../../src/services/authService';
import {
  AuthButton,
  AuthCard,
  AuthErrorBox,
  AuthField,
  AuthLink,
  AuthScreen,
  authErrorMessage,
  useAnnouncedError,
} from '../../src/components/auth';

/**
 * "E-mail ou celular" (mesma regra do login): com @ é e-mail; senão, precisa
 * ter DDD + número (10 ou 11 dígitos, ou 12–13 com o 55). O backend normaliza.
 * Conta criada por convite só com o celular não tem e-mail para digitar.
 */
const toResetTarget = (typed: string): { email: string } | { phone: string } | null => {
  const value = typed.trim();
  if (value.includes('@')) return { email: value };
  const digits = value.replace(/\D/g, '');
  if (digits.length >= 10 && digits.length <= 13) return { phone: value };
  return null;
};

/**
 * O código tem 64 letras e números. Quem copia o SMS ou o e-mail costuma colar a
 * mensagem inteira ("Código de redefinição Parish: … (vale por 30 min)."): fica só o código.
 */
const extractResetCode = (value: string): string => /[a-f0-9]{64}/i.exec(value)?.[0] ?? value;

/**
 * Recuperação de senha por autoatendimento (roadmap 1.4).
 * Etapa 1 solicita o código; etapa 2 redefine a senha com o código recebido.
 */
export default function ForgotPasswordScreen() {
  const router = useRouter();
  const [step, setStep] = useState<'request' | 'reset' | 'done'>('request');
  // Vem preenchido quando a pessoa já digitou o e-mail ou o celular no login/cadastro
  const params = useLocalSearchParams<{ login?: string; email?: string }>();
  const initialLogin = typeof params.login === 'string' ? params.login : params.email;
  const [email, setEmail] = useState(typeof initialLogin === 'string' ? initialLogin : '');
  const [token, setToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, showError, clearError] = useAnnouncedError();
  // Resposta do servidor ao pedir o código / ao salvar a nova senha
  const [notice, setNotice] = useState('');
  const passwordRef = useRef<TextInput>(null);
  const confirmRef = useRef<TextInput>(null);

  // Volta para o login que já está na pilha (sem empilhar um login duplicado)
  const goToLogin = () => router.dismissTo('/(auth)/login');

  const onEdit = (setter: (value: string) => void) => (value: string) => {
    setter(value);
    if (errorMessage) clearError();
  };

  const handleRequest = async () => {
    if (!email.trim()) {
      showError('Digite o e-mail ou o celular da sua conta.');
      return;
    }
    const target = toResetTarget(email);
    if (!target) {
      showError('Digite o e-mail ou o celular com DDD.');
      return;
    }
    Keyboard.dismiss();
    clearError();
    setIsLoading(true);
    try {
      const message = await authService.forgotPassword(target);
      setNotice(message);
      setToken('');
      setStep('reset');
    } catch (error: any) {
      showError(authErrorMessage(error, 'Não foi possível processar a solicitação. Tente novamente.'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleReset = async () => {
    if (!token.trim()) {
      showError('Cole ou digite o código que você recebeu.');
      return;
    }
    if (!newPassword) {
      showError('Digite a nova senha.');
      passwordRef.current?.focus();
      return;
    }
    if (newPassword.length < 8) {
      showError('A nova senha precisa ter pelo menos 8 caracteres.');
      passwordRef.current?.focus();
      return;
    }
    if (newPassword !== confirmPassword) {
      showError('As duas senhas não são iguais. Digite a mesma senha nos dois campos.');
      confirmRef.current?.focus();
      return;
    }
    Keyboard.dismiss();
    clearError();
    setIsLoading(true);
    try {
      const message = await authService.resetPassword(token.trim(), newPassword);
      setNotice(message);
      setStep('done');
    } catch (error: any) {
      const raw: string = error?.message || '';
      showError(
        // Servidor novo: "O código de redefinição está errado…"; antigo: "Token inválido…"
        error?.status === 400 && /código|token/i.test(raw)
          ? 'O código está errado ou já venceu. Confira o código ou peça outro.'
          : authErrorMessage(error, 'Não foi possível salvar a nova senha. Tente novamente.'),
      );
    } finally {
      setIsLoading(false);
    }
  };

  const backToRequest = () => {
    clearError();
    setNotice('');
    setStep('request');
  };

  // Cada pedido novo invalida o código anterior: quem já tem o código vai direto
  const goToCodeStep = () => {
    clearError();
    setNotice('');
    setStep('reset');
  };

  const footer = (
    <View style={styles.footer}>
      <AuthLink label="Voltar para o login" onPress={goToLogin} disabled={isLoading} />
    </View>
  );

  return (
    <AuthScreen
      subtitle="Vamos criar uma nova senha"
      onBack={() => (step === 'reset' && !isLoading ? backToRequest() : goToLogin())}
    >
      {step === 'request' && (
        <AuthCard
          icon="key"
          title="Esqueceu a senha?"
          subtitle="Digite o e-mail ou o celular da sua conta. Vamos mandar um código para você criar uma senha nova."
        >
          <AuthErrorBox message={errorMessage} />

          <AuthField
            label="E-mail ou celular"
            icon="user"
            placeholder="seu@email.com ou celular"
            hint="Celular com DDD, do jeito que você usa para entrar."
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            textContentType="username"
            returnKeyType="send"
            onSubmitEditing={handleRequest}
            value={email}
            onChangeText={onEdit(setEmail)}
            editable={!isLoading}
          />

          <AuthButton label="Enviar código" busyLabel="Enviando…" onPress={handleRequest} loading={isLoading} />
          <AuthLink
            label="Já tenho o código"
            onPress={goToCodeStep}
            disabled={isLoading}
            accessibilityRole="button"
            style={styles.centerLink}
          />
          {footer}
        </AuthCard>
      )}

      {step === 'reset' && (
        <AuthCard
          icon="lock"
          title="Crie a nova senha"
          subtitle="Digite o código que você recebeu e escolha uma senha nova."
        >
          <AuthErrorBox message={errorMessage} />
          <AuthErrorBox message={errorMessage ? '' : notice} tone="info" />

          <AuthField
            label="Código recebido"
            icon="hashtag"
            placeholder="Cole ou digite o código"
            hint="O código chega por SMS ou e-mail. Pode colar a mensagem inteira: o app pega só o código."
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => passwordRef.current?.focus()}
            value={token}
            onChangeText={onEdit((value) => setToken(extractResetCode(value)))}
            editable={!isLoading}
          />
          <AuthField
            inputRef={passwordRef}
            label="Nova senha"
            icon="lock"
            placeholder="Mínimo 8 caracteres"
            hint="Pelo menos 8 letras, números ou símbolos."
            secureToggle
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="new-password"
            textContentType="newPassword"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => confirmRef.current?.focus()}
            value={newPassword}
            onChangeText={onEdit(setNewPassword)}
            editable={!isLoading}
          />
          <AuthField
            inputRef={confirmRef}
            label="Repita a nova senha"
            icon="lock"
            placeholder="Digite a mesma senha"
            secureToggle
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="new-password"
            textContentType="newPassword"
            returnKeyType="done"
            onSubmitEditing={handleReset}
            value={confirmPassword}
            onChangeText={onEdit(setConfirmPassword)}
            editable={!isLoading}
          />

          <AuthButton label="Salvar nova senha" busyLabel="Salvando…" onPress={handleReset} loading={isLoading} />
          <AuthLink
            label="Não recebi — pedir outro código"
            onPress={backToRequest}
            disabled={isLoading}
            accessibilityRole="button"
            style={styles.centerLink}
          />
          {footer}
        </AuthCard>
      )}

      {step === 'done' && (
        <AuthCard
          icon="check"
          title="Senha alterada!"
          subtitle={notice || 'Senha redefinida com sucesso. Faça login com a nova senha.'}
        >
          <AuthButton label="Ir para o login" onPress={goToLogin} />
        </AuthCard>
      )}
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  centerLink: { alignSelf: 'center', marginTop: 8 },
  footer: { flexDirection: 'row', justifyContent: 'center', marginTop: 4 },
});
