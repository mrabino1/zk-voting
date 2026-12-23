// NOT FOR PROFIT — civic public good, not a commercial product.

export default {
  'mail.signInCode.subject': '{brand}: seu código para entrar',
  'mail.signInCode.body': `Seu código para {brand}:

{code}

Ele funciona por {minutes} minutos. Se você não tentou entrar, ignore esta mensagem.`,

  'mail.pinReset.subject': '{brand}: código para um novo PIN de voto',
  'mail.pinReset.body': `Seu código para definir um novo PIN de voto:

{code}

Ele funciona por {minutes} minutos. Se você não pediu isso, ignore esta mensagem.`,

  'mail.lostDevice.subject': '{brand}: código para substituir um dispositivo perdido',
  'mail.lostDevice.body': `Seu código para substituir um dispositivo perdido na votação “{election}”:

{code}

Ele funciona por {minutes} minutos. O escritório eleitoral ainda precisa aprovar a troca.

Se você não pediu isso, ignore esta mensagem e avise o escritório eleitoral.`,

  'mail.termsCopy.subject': '{brand}: os Termos de Uso que você aceitou',
  'mail.termsCopy.body': `Os Termos de Uso que você aceitou estão anexados em PDF: versão {version}, de {date}. Guarde esta mensagem se quiser poder mostrar mais tarde com o que concordou.

[Ler no site]({url})

Se você não os aceitou, ignore esta mensagem.`,

  'mail.termsUpdated.subject': '{brand}: os Termos de Uso mudaram',
  'mail.termsUpdated.body': `Os Termos de Uso de {brand} mudaram. O novo texto está anexado em PDF: versão {version}, de {date}.

{changes}

[Ler os novos Termos]({url})

Você recebe esta mensagem uma vez a cada mudança.`,

  'mail.receipt.subject': '{brand}: seu recibo de voto',
  'mail.receipt.body': `Você pediu uma cópia do seu recibo de voto de “{election}”. Ele mostra que você votou, não como.

{receipt}

Cole-o na página abaixo para ver que a cédula foi aceita ou para obter o recibo em PDF.

[Conferir o recibo]({url})

Quem tiver este recibo pode fazer o mesmo. Apague esta mensagem se não precisar dela.`,

  'mail.outcome.subject': '{brand}: o resultado de “{election}”',
  'mail.outcome.body': `A votação “{election}” terminou. O resultado oficial está anexado em PDF.

Ela começou em {opened} e terminou em {closed}. Cédulas aceitas: {ballots}.

[Conferir se o PDF é autêntico]({url})

Você recebe esta mensagem porque pediu o resultado desta votação. Em “Minha mesa” você pode desativar isso.`,

  'mail.rollInvitation.subject': '{brand}: registre-se para votar em “{election}”',
  'mail.rollInvitation.body': `Você está na lista de pessoas que podem votar em “{election}”.

Entre com este endereço de e-mail e peça seu registro. Como você está na lista, ninguém precisa aprová-lo.

[Registrar-me]({url})

O registro fecha em {closes}.`,

  'mail.guardianInvitation.subject': '{brand}: você quer ser guardião de “{election}”?',
  'mail.guardianInvitation.body': `Convidamos você a ser guardião da votação “{election}” ({seat}).

Os guardiões guardam a chave que abre o total no fim. Nenhum guardião consegue abri-lo sozinho, e ninguém consegue ver uma cédula isolada. Cada etapa leva alguns minutos no seu navegador.

[Aceitar o convite]({url})

{deadlines}

O convite vale por {days} dias. Se você não o esperava, ignore esta mensagem.`,

  'mail.apiKey.subject': '{brand}: uma nova chave de API na sua conta',
  'mail.apiKey.body': `Olá, {name}!

Uma chave de API foi criada na sua conta de {brand}. A chave em si não está nesta mensagem e não pode ser mostrada de novo.

{key}

[Ver suas chaves]({profileUrl})

Se você não criou esta chave, outra pessoa pode agir em seu nome. Entre na sua conta, revogue a chave e fale com o suporte o quanto antes.

[Falar com o suporte]({supportUrl})`,

  'mail.role.subject': '{brand}: agora você tem o cargo de {role}',
  'mail.role.body': `Olá, {name}!

Agora você tem o cargo de {role} em {brand}.

{scope}

{duties}

[Abrir seu local de trabalho]({url})

Concedido por {grantedBy}.`,
  'mail.role.platform_super_admin': 'Você administra este site: as configurações, a aparência e quem pode administrá-lo. Trate-o como algo que o público confiou a você.',
  'mail.role.platform_admin': 'Você aprova a equipe eleitoral, cria jurisdições e concede cargos, como os de escrivão eleitoral e registrador.',
  'mail.role.election_staff': 'Você adiciona a uma votação cadastros externos que podem avisar que alguém não pode votar, por exemplo por causa da idade ou por falecimento. O que eles dizem é conferido e nunca é guardado junto com uma cédula ou um recibo.',
  'mail.role.clerk': 'Você cria votações e enquetes para a sua jurisdição e fecha os cadastros de eleitores delas.',
  'mail.role.registrar': 'Você aprova quem pode votar e coloca essas pessoas no cadastro de eleitores.',
  'mail.role.disqualification_officer': 'Você tira pessoas do cadastro de eleitores, sempre com um motivo público. Nada é apagado em silêncio.',
  'mail.role.tally_operator': 'Você publica as contagens quando a votação termina.',

  // Sentences that the program adds, whatever the words above say.
  'mail.fixed.neverAsk': "Ninguém de {brand} jamais vai pedir este código a você.",
  'mail.fixed.nobodyAsks': "Ninguém tem o direito de perguntar como você votou, e este site nunca faz isso.",
  'mail.fixed.guardianKey': "Sua chave secreta é criada no seu navegador e fica lá. Nunca a envie a ninguém, e guarde o arquivo de backup dela em local seguro.",
  'mail.fixed.notAReceipt': "Esta mensagem não é um recibo de voto. Como alguém votou nunca aparece em um e-mail.",
  'mail.fixed.nfp': "SEM FINS LUCRATIVOS — bem público cívico. Não é um produto comercial.",
};
