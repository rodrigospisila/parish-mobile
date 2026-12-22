/**
 * Textos do TERMO DA CATEQUESE pedido ao responsável pelo app
 * (M8 da auditoria — art. 14 §1º da LGPD: consentimento específico e em
 * destaque de um dos pais ou responsável).
 *
 * ATENÇÃO: redação PROVISÓRIA, neutra, escrita pela equipe técnica. O texto
 * jurídico final é decisão do Rodrigo (e de quem assessorar a paróquia).
 * Troque só aqui: a tela app/catechesis/consent.tsx e o passo do termo da
 * inscrição (app/catechesis/apply.tsx) leem tudo deste arquivo — um só texto
 * vale nos dois caminhos.
 * Ao mudar o sentido do texto, suba também a versão da política no backend
 * (CURRENT_POLICY_VERSION), que é gravada junto com o aceite.
 */
export const CATECHESIS_CONSENT_TEXT = {
  screenTitle: 'Termo da catequese',
  /** Aviso no cartão da matrícula e no Início */
  pendingBanner: 'Termo da catequese pendente — toque para responder',
  pendingBannerShort: 'Termo da catequese pendente',
  /** Matrícula da própria conta que precisa de responsável: aviso sem ação */
  awaitingGuardian: 'Termo aguardando o responsável ou a equipe da catequese',
  /** Resposta do POST /catechesis/apply com consentPendingGuardian */
  appliedPendingGuardian:
    'O termo da catequese será pedido ao seu responsável ou à equipe da catequese — as respostas dadas aqui não valem por você.',

  intro: (childName: string, isSelf: boolean) =>
    isSelf
      ? 'Para participar da catequese, precisamos do seu consentimento para o uso dos seus dados.'
      : `Como responsável por ${childName}, precisamos do seu consentimento para o uso dos dados dele(a) na catequese.`,

  /** Adulto sem responsável e com o cadastro sem nascimento: a data é pedida junto com o termo */
  birthTitle: 'Sua data de nascimento',
  birthBody:
    'Seu cadastro está sem a data de nascimento. Informe-a para responder o termo. ' +
    'Se você for menor de idade, quem responde é o seu responsável.',
  birthPlaceholder: 'dd/mm/aaaa',
  missingBirth: 'Informe sua data de nascimento no formato dd/mm/aaaa.',

  dataTitle: 'Tratamento de dados',
  dataBody:
    'A paróquia usa nome, data de nascimento, contato da família, presença nos encontros, ' +
    'documentos dos sacramentos e anotações da equipe somente para organizar a catequese ' +
    '(turmas, encontros, chamada, avisos e certificados). Têm acesso a coordenação da ' +
    'catequese, a equipe da turma, a secretaria e o pároco. Os dados não são vendidos nem ' +
    'usados para propaganda.',
  /** Conferência automática de documentos (vale para o termo, a inscrição e o envio de documento) */
  aiDocNote:
    'Se a paróquia usar a conferência automática e a família autorizar, os documentos enviados ' +
    'podem ser lidos por um serviço de inteligência artificial (Anthropic, Estados Unidos) apenas ' +
    'para conferir nome e data de nascimento. A decisão é sempre da equipe da catequese.',
  /** Autorização da leitura por IA (só quando a paróquia ligou a conferência; nada vem marcado) */
  aiDocConsentLabel:
    'Permitir que os documentos sejam conferidos por inteligência artificial (Anthropic, Estados ' +
    'Unidos), só para conferir nome e data — a decisão é sempre da equipe.',
  aiDocConsentHint:
    'Sem a autorização, a equipe confere os documentos à mão. Dá para mudar depois no cartão da matrícula, na tela Catequese.',
  aiDocSwitchLabel: 'Conferência dos documentos por inteligência artificial',
  aiDocSwitchStatus: (granted: boolean) =>
    granted
      ? 'Autorizada: os documentos podem ser lidos por IA (Anthropic, Estados Unidos) só para conferir nome e data.'
      : 'Não autorizada: a equipe confere os documentos à mão.',
  dataCheckbox: (isSelf: boolean) =>
    isSelf
      ? 'Autorizo o tratamento dos meus dados para a catequese, nos termos acima.'
      : 'Sou o responsável e autorizo o tratamento dos dados do catequizando para a catequese, nos termos acima.',

  imageTitle: 'Uso de imagem',
  imageBody:
    'Nos encontros, celebrações e eventos podem ser feitas fotos e vídeos, usados nos murais ' +
    'e nos canais de comunicação da paróquia. Essa resposta é separada: a catequese vale nos dois casos.',
  imageYes: 'Autorizo o uso da imagem pela paróquia',
  imageNo: 'Não autorizo — a equipe será avisada para preservar a imagem em fotos e vídeos',
  previousImageAnswer: (granted: boolean) =>
    `Resposta registrada antes: ${granted ? 'autorizado' : 'não autorizado'}. Escolha de novo para confirmar ou mudar.`,

  rights:
    'A resposta sobre o uso de imagem pode ser mudada a qualquer momento em "Uso de imagem", no ' +
    'cartão da matrícula (tela Catequese). Para consultar, corrigir ou pedir a exclusão dos dados ' +
    'e retirar o consentimento, use Perfil → Privacidade ou fale com a secretaria da paróquia.',

  /** Termo já respondido: mudar só a resposta do uso de imagem */
  imageChangeIntro: (childName: string, isSelf: boolean) =>
    isSelf
      ? 'O termo da catequese já foi respondido. Aqui você pode mudar a sua resposta sobre o uso de imagem.'
      : `O termo da catequese de ${childName} já foi respondido. Aqui você pode mudar a resposta sobre o uso de imagem.`,
  imageChangeSubmit: 'Salvar resposta',
  imageChangeSuccess: 'Resposta salva. A coordenação da catequese já vê a mudança.',
  imageStatus: (granted: boolean | null | undefined) =>
    `Uso de imagem: ${granted === true ? 'autorizado' : granted === false ? 'não autorizado' : 'sem resposta'}`,
  privacyLink: 'Política de privacidade',
  termsLink: 'Termos de uso',

  submit: 'Enviar respostas',
  submitting: 'Enviando...',
  missingData: 'Marque a autorização do tratamento de dados para continuar.',
  missingImage: 'Responda se autoriza ou não o uso de imagem.',
  successTitle: 'Termo registrado',
  successBody: 'Obrigado! A coordenação da catequese já vê a resposta.',
  notFound: 'Não há termo para você responder nesta matrícula — ele já foi respondido ou cabe ao responsável ou à equipe da catequese.',
} as const;
