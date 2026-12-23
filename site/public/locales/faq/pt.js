/** FAQ copy for zk-voting.org/faq (Portuguese, Brazil). {brand} is the display name. */

export default {
  "faq": {
    "meta": {
      "title": "Perguntas · {brand}",
      "description": "Perguntas sobre {brand}: cédulas privadas, enquetes e votações, auto-hospedagem, e o que este projeto não faz. Não há nada para depositar."
    },
    "navLabel": "Seções das perguntas",
    "menu": "Seções",
    "homeLink": "Início",
    "onThisPage": "Nesta página",
    "pager": {
      "prev": "Anterior",
      "next": "Próximo"
    },
    "group": {
      "start": "Primeiros passos",
      "faqs": "Perguntas frequentes",
      "info": "Informações"
    },
    "links": {
      "resources": "Recursos",
      "home": "Início",
      "faq": "Estas perguntas",
      "poll": "Enquete e votação",
      "vision": "Visão",
      "host": "Auto-hospedar",
      "forum": "Fórum da comunidade",
      "demo": "Demonstração de votação",
      "github": "Código-fonte",
      "email": "E-mail",
      "docs": "Guias do nó"
    },
    "deploy": {
      "terminalLabel": "Início rápido da auto-hospedagem",
      "terminalComment": "# opere o seu próprio nó",
      "title": "Como implantar",
      "nav": "Como implantar",
      "lede": "Opere o nó você mesmo. Não implante um pool, uma ponte nem uma venda de tokens. Essas peças não estão neste software.",
      "start": {
        "q": "Como inicio um nó?",
        "a": "Baixe o código e execute um script. Ele pergunta o endereço do site, cria as senhas, inicia tudo com o Docker e mostra um link. O resto você escolhe no navegador. Este site é só a explicação. Ele não é o nó."
      },
      "platforms": {
        "q": "Quais plataformas?",
        "a": "Docker Compose, Coolify, Dokploy ou CapRover. O nó pode ficar privado atrás de um sidecar Tailscale."
      },
      "not": {
        "q": "O que não devo implantar?",
        "a": "Não implante um pool de empréstimo, uma ponte para depósitos nem uma venda de tokens. Este software não os inclui. Também não coloque um contrato próprio em uma rede pública: a ideia é que as votações cívicas de todos os grupos compartilhem um só, e a página de configuração o conhece."
      }
    },
    "welcome": {
      "title": "Boas-vindas",
      "nav": "Boas-vindas",
      "lede": "Notas para eleitores, autoridades e quem decide se hospeda um nó. Isto não é um protocolo de empréstimo. Não há nada para depositar.",
      "p1": "{brand} é um modo de código aberto e sem fins lucrativos para um grupo realizar as próprias eleições e enquetes. Uma votação cívica é uma pessoa, um voto, e só o seu total é aberto. Em separado, quem hospeda um nó pode fazer um sinal consultivo com token na rede principal da Ethereum. Esse sinal não é uma votação cívica: o peso vem de um ERC-20 em um bloco finalizado, não há registro, assinar é grátis e a escolha continua pública.",
      "p2": "Estas páginas seguem a página inicial. Elas explicam como uma enquete difere de uma votação, o que é público, o que é projetado para permanecer privado e como um grupo hospeda o próprio nó. Elas não prometem que uma implantação satisfaça um estatuto eleitoral.",
      "disclaimerTitle": "Aviso",
      "disclaimer": "Este site é informação geral. Não é aconselhamento jurídico nem uma certificação. {brand} está em desenvolvimento ativo, e ninguém de fora do projeto o auditou ainda. Não use hoje para uma eleição vinculante. Aprovar algo em uma votação nunca executa nada automaticamente."
    },
    "quick-links": {
      "title": "Links rápidos",
      "nav": "Links rápidos",
      "lede": "As páginas e as salas que existem para este projeto. Não há tela de tomar emprestado, nem tela de emprestar, nem um lugar para depositar fundos.",
      "note": "Mercados, liquidações, leilões de reservas, programas de incentivo e faixas de preço não fazem parte de {brand}. Se uma página pedir para depositar ou comprar um token, não é este projeto."
    },
    "glossary": {
      "title": "Glossário",
      "nav": "Glossário",
      "lede": "Definições curtas. Elas acompanham a página inicial e deixam de fora o que este projeto não faz.",
      "note": "As definições são simplificadas e podem não ser uma especificação completa.",
      "civic": {
        "term": "Votação cívica",
        "def": "Uma pessoa, um voto, com registro e voto secreto."
      },
      "signal": {
        "term": "Sinal com token",
        "def": "Uma enquete consultiva ponderada por um ERC-20 num bloco finalizado da Ethereum. Não há registro, e a escolha continua pública. Ela não usa a L2 cívica."
      },
      "poll": {
        "term": "Enquete",
        "def": "Uma disputa cujos votos o site conta. Ela publica as contagens por opção e o comparecimento hora a hora, com atraso, depois de atingido um limiar."
      },
      "vote": {
        "term": "Votação",
        "def": "Uma votação cívica: uma disputa contada na Ethereum. Ninguém vê como ela está antes do fim, e a única coisa que se abre é o total."
      },
      "roll": {
        "term": "Cadastro de eleitores",
        "def": "As pessoas que podem votar em uma eleição, como números. Não contém nomes, endereços de carteira nem números de documento."
      },
      "commitment": {
        "term": "Entrada no cadastro",
        "def": "Um número que o dispositivo do próprio eleitor cria para uma eleição. Não é um endereço de carteira nem um número de documento, e em outra eleição a mesma pessoa tem outro."
      },
      "revote": {
        "term": "Votar de novo",
        "def": "Não é possível em uma votação cívica: cada pessoa tem uma cédula, e ela é definitiva. Uma enquete pode permitir isso, se o site tiver escolhido assim antes do início. Então vale a última cédula."
      },
      "gate": {
        "term": "Limiar",
        "def": "Numa enquete, as contagens ficam ocultas até que 100 eleitores tenham enviado sua primeira cédula ou chegue o fim previsto, o que vier primeiro."
      },
      "block": {
        "term": "Bloco por hora",
        "def": "Uma fatia publicada das contagens por opção de uma enquete. Uma hora com menos de 10 cédulas segue adiante até um bloco ter pelo menos 10. Um bloco publicado é projetado para ficar como foi publicado."
      },
      "receipt": {
        "term": "Recibo",
        "def": "Mostra que uma cédula foi aceita. Não mostra como você votou."
      },
      "guardian": {
        "term": "Guardião",
        "def": "Alguém que guarda uma parte da chave de uma votação cívica. Vários guardiões juntos abrem o total depois do fim, e a Ethereum não aceita nada além de um total com uma prova. O operador não tem nenhuma parte da chave."
      },
      "l2": {
        "term": "L2 cívica",
        "def": "O que um grupo opera para as próprias votações cívicas: um operador que recebe cédulas criptografadas, soma essas cédulas e as leva à Ethereum com uma prova. Não é uma cadeia de uso geral."
      },
      "uuid": {
        "term": "Provador",
        "def": "O programa que prova que as cédulas criptografadas foram somadas corretamente. Ele roda no servidor do grupo ou, para votações maiores, em uma máquina Linux separada. Ele nunca vê como alguém votou."
      },
      "mock": {
        "term": "Cadeia de treino",
        "def": "Uma pequena cadeia que vem com cada nó, para fazer testes. O contrato dela acredita no nó, e as páginas dizem isso em cada votação desse tipo."
      }
    },
    "general": {
      "title": "Geral",
      "nav": "Geral",
      "lede": "O que é o projeto, o que custa e o que ele se recusa a afirmar.",
      "what": {
        "q": "O que é {brand}?",
        "a": "Um sistema de votação de código aberto e sem fins lucrativos que qualquer grupo pode operar por si. Provas de conhecimento zero mostram que só votaram pessoas que estão no cadastro, uma vez cada uma, e que o total é a soma das cédulas delas. As escolhas individuais nunca são publicadas. Ninguém de fora do projeto o auditou ainda."
      },
      "features": {
        "q": "Quais são os recursos principais?",
        "a": "Auto-hospedagem em que tudo se escolhe no navegador, e uma pessoa, um voto em uma votação cívica que a Ethereum confere. Enquetes que mostram como estão hora a hora, depois de atingido um limiar. À parte, um sinal consultivo com token que não é um voto secreto. Motivos públicos quando alguém é recusado. Recibos que não mostram como você votou. Dez idiomas. Uma licença AGPL, nenhuma taxa para quem vota e nenhum token de produto."
      },
      "who": {
        "q": "Para quem é?",
        "a": "Qualquer órgão que precise de um cadastro de eleitores, de uma cédula e de um resultado que as pessoas possam conferir: cidades, condados, sindicatos, cooperativas, conselhos, escolas, clubes e observadores."
      },
      "fees": {
        "q": "Quais são as taxas?",
        "a": "Quem vota não é cobrado. Não há depósito, não há taxa de abertura e não há juros. Quem hospeda paga os próprios servidores. Na L2 cívica, a chave Ethereum do operador, com fundos mínimos, paga o envio dos lotes. Num sinal com token, assinar uma cédula é grátis. Delegar esse token é a transação que custa gás."
      },
      "audit": {
        "q": "Ele foi auditado?",
        "a": "Não. Ninguém de fora do projeto o auditou ainda. O código é público sob AGPL-3.0-or-later. Até lá, as votações cívicas rodam só em uma cadeia de treino ou em uma rede de testes. Não há um programa pago de recompensa por falhas."
      },
      "down": {
        "q": "E se este site sair do ar?",
        "a": "Este site só explica o projeto. A eleição de um grupo roda no nó que esse grupo hospeda. O software é de código aberto, então outra pessoa pode servir as mesmas páginas a partir do repositório. Um nó também pode ficar numa rede privada."
      },
      "admin": {
        "q": "Alguém controla todas as eleições?",
        "a": "Não. Cada grupo opera o próprio nó e é dono do próprio cadastro. As autoridades desse nó criam votações, aprovam pessoas e anotam um motivo público quando recusam alguém. Nada disso é uma porta dos fundos que mostre as escolhas, e em uma votação cívica nenhuma delas pode mudar o resultado."
      }
    },
    "elections": {
      "title": "Eleições",
      "nav": "Eleições",
      "lede": "Uma disputa com um cadastro e uma cédula. Não um pool de liquidez.",
      "what": {
        "q": "O que é uma eleição aqui?",
        "a": "Uma disputa com um cadastro, uma cédula e um resultado publicado. Quem a cria escolhe entre uma enquete e uma votação cívica. Depois que as pessoas votam, nada nela pode mudar."
      },
      "many": {
        "q": "Um nó pode realizar muitas eleições?",
        "a": "Sim. Uma L2 cívica pode conter qualquer número de eleições. Qualquer pessoa pode operar uma L2 cívica, e não há limite de quantas existem."
      },
      "id": {
        "q": "Como uma eleição é identificada?",
        "a": "Por um número próprio no site. Uma votação cívica tem também um número no contrato compartilhado, sob o número da L2 do grupo, então dois grupos não compartilham um registro só por usar o mesmo nome."
      },
      "districts": {
        "q": "Os distritos podem ser aninhados?",
        "a": "Sim. Uma cidade, um condado ou um distrito pode conduzir eleições e referendos com distritos aninhados, medidas e artigos. Essa estrutura fica no cadastro do grupo. Não é uma cadeia separada."
      }
    },
    "registration": {
      "title": "Registro",
      "nav": "Registro",
      "lede": "Entrar em um cadastro de eleitores. Nada é depositado e nada é emprestado.",
      "join": {
        "q": "Como alguém participa de uma votação cívica?",
        "a": "A pessoa se registra com uma passkey ou com um código por e-mail; um site também pode oferecer carteiras Ethereum. Uma autoridade aprova o pedido. Registrar-se para uma eleição não inclui a pessoa em todas as disputas do nó."
      },
      "stored": {
        "q": "O que é guardado no cadastro?",
        "a": "Um número que o dispositivo do próprio eleitor criou para esta eleição. Não um nome, nem um endereço de carteira, nem um número de documento."
      },
      "deposit": {
        "q": "O registro é um depósito?",
        "a": "Não. Nada de valor é bloqueado, custodiado ou emprestado. Não há garantia nem faixa de preço."
      },
      "token": {
        "q": "Um saldo de token me coloca no cadastro?",
        "a": "Não em uma votação cívica. Um sinal com token é separado: manter o ERC-20 escolhido num bloco finalizado é a credencial, não há registro e a escolha continua pública."
      }
    },
    "ballots": {
      "title": "Cédulas",
      "nav": "Cédulas",
      "lede": "Marcar uma opção e provar que você tinha permissão para marcá-la.",
      "cast": {
        "q": "Como uma cédula é enviada?",
        "a": "O eleitor marca uma opção. O próprio dispositivo dele sela a cédula, prova que ela é válida e vem de alguém que está no cadastro, e a envia sem nome. Quem vota não paga nada por isso."
      },
      "change": {
        "q": "Posso mudar meu voto?",
        "a": "Em uma votação cívica, não: cada pessoa tem uma cédula, e ela é definitiva. Uma enquete pode permitir isso, se o site tiver escolhido assim antes do início. Então vale a última cédula."
      },
      "proof": {
        "q": "O que a prova mostra?",
        "a": "Que a cédula vem de alguém que está no cadastro e ainda não votou, e que está bem formada. Ela não mostra quem é essa pessoa nem qual opção foi marcada. A Ethereum não aceita nada sem ela."
      },
      "back": {
        "q": "O que eu recebo de volta?",
        "a": "Um recibo que mostra que sua cédula está lá. Ele não mostra como você votou."
      }
    },
    "polls": {
      "title": "Enquetes",
      "nav": "Enquetes",
      "lede": "Uma disputa cujos votos o site conta e que pode mostrar como está hora a hora, depois de atingido um limiar.",
      "what": {
        "q": "O que é uma enquete?",
        "a": "Uma disputa cujos votos o site conta. Ela publica as contagens por opção e o comparecimento hora a hora, com atraso, depois de atingido um limiar. É mais rápida de criar do que uma votação cívica, e a privacidade é mais fraca: o site poderia abrir uma cédula isolada, embora a cédula não diga de quem é."
      },
      "when": {
        "q": "Quando aparecem as contagens por opção?",
        "a": "Quando 100 eleitores tiverem enviado sua primeira cédula, ou ao chegar o fim previsto, o que vier primeiro. Cada hora é publicada 30 minutos depois de fechar."
      },
      "small": {
        "q": "E se uma hora for pequena?",
        "a": "Uma hora com menos de 10 cédulas segue adiante até um bloco ter pelo menos 10."
      },
      "blocks": {
        "q": "Os blocos por hora publicados mudam?",
        "a": "Não. Se for permitido votar de novo, as trocas de cédula aparecem só na contagem final."
      }
    },
    "votes": {
      "title": "Votações",
      "nav": "Votações",
      "lede": "Uma votação cívica: contada na Ethereum e selada até o fim.",
      "what": {
        "q": "O que é uma votação?",
        "a": "Uma votação cívica. Ninguém vê como ela está antes do fim, nem mesmo quem administra o site. Então só o total é aberto, e a Ethereum confere uma prova dele."
      },
      "read": {
        "q": "Quando se pode ler o que foi votado?",
        "a": "Depois do fim, e só o total. Cada guardião cria uma parte da chave no próprio navegador, e a chave inteira nunca está em um só lugar. Vários guardiões juntos abrem o total. O operador não tem nenhuma parte da chave. Com cédulas de menos, o total fica fechado para sempre."
      },
      "why": {
        "q": "Por que escolher uma votação em vez de uma enquete?",
        "a": "Quando a decisão é importante, ou quando uma contagem em andamento aumentaria a pressão. Ninguém precisa acreditar em quem administra o site: uma contagem errada não tem prova."
      },
      "rank": {
        "q": "Uma votação pode ser por ordem de preferência?",
        "a": "Uma votação cívica, não: ela aceita uma só resposta por pergunta. O voto por ordem de preferência está disponível nas enquetes."
      }
    },
    "results": {
      "title": "Resultados",
      "nav": "Resultados",
      "lede": "O que fica visível enquanto uma disputa está aberta e o que é publicado depois do prazo final.",
      "open": {
        "q": "O que é publicado enquanto uma disputa está aberta?",
        "a": "Em uma votação cívica, nada sobre como ela está. Quantas cédulas há na Ethereum pode ser lido lá. Uma enquete publica o comparecimento hora a hora, e as contagens por opção quando 100 eleitores tiverem enviado sua primeira cédula ou chegar o fim previsto, o que vier primeiro."
      },
      "deadline": {
        "q": "O que acontece depois do fim?",
        "a": "Nenhuma cédula é mais aceita. O último lote de uma votação cívica vai para a Ethereum. Depois, os guardiões abrem suas partes e, assim que um número suficiente deles tiver feito isso, a Ethereum confere uma prova do total. Uma enquete é contada pelo site."
      },
      "extra": {
        "q": "E se um operador ou um guardião desaparecer?",
        "a": "Qualquer pessoa pode continuar no lugar de um operador, com o que está na Ethereum. Uma votação precisa só de alguns dos seus guardiões, por exemplo três de cinco. Se aparecerem guardiões de menos, o resultado fica fechado."
      },
      "execute": {
        "q": "A apuração executa a decisão?",
        "a": "Não. Aprovar algo em uma votação nunca executa nada automaticamente. Os resultados são verificáveis. Agir sobre eles fica com as pessoas."
      },
      "check": {
        "q": "Como alguém de fora pode conferir?",
        "a": "Em uma votação cívica, a Ethereum conferiu uma prova de cada lote de cédulas e do resultado. Qualquer pessoa pode conferir lá que é a votação que os guardiões assinaram, com um pequeno programa de código aberto e sem perguntar ao site. O resultado de uma enquete vem com uma prova que o navegador confere."
      }
    },
    "privacy": {
      "title": "Privacidade",
      "nav": "Privacidade",
      "lede": "A escolha é o segredo. O processo é a parte pública.",
      "private": {
        "q": "O que é projetado para permanecer privado?",
        "a": "O que cada pessoa escolheu. A cédula é selada no dispositivo do próprio eleitor, e em uma votação cívica nunca se abre uma cédula isolada. Também não se sabe quem enviou qual cédula. Os recibos não mostram como você votou."
      },
      "public": {
        "q": "O que é público?",
        "a": "Quantas pessoas foram aprovadas ou recusadas, e por quê. O cadastro de uma votação cívica, como números sem nomes. As perguntas, os horários e o resultado com sua prova. Uma enquete também publica o comparecimento e as contagens por opção hora a hora, depois de atingido um limiar."
      },
      "delay": {
        "q": "Por que esperar para publicar o comparecimento?",
        "a": "Para que ninguém possa ligar uma pessoa que sai de um local de votação a um número que sobe naquele momento. O atraso é o calendário por hora. As contagens não levam preenchimento."
      },
      "signal": {
        "q": "Um sinal com token é privado?",
        "a": "Não. Num sinal com token a escolha continua pública. Para votar em segredo, existem as votações cívicas."
      }
    },
    "officers": {
      "title": "Autoridades",
      "nav": "Autoridades",
      "lede": "O grupo que hospeda o nó é dono do cadastro. As autoridades têm tarefas, não uma chave mestra.",
      "who": {
        "q": "Quem opera um nó?",
        "a": "O grupo que o hospeda. Ele é dono do nó, do cadastro e dos registros. Não é preciso uma conta de fornecedor para começar, e não há aprisionamento de fornecedor."
      },
      "jobs": {
        "q": "O que fazem as autoridades?",
        "a": "Elas criam a votação, convidam guardiões, aprovam pessoas e anotam um motivo público quando recusam ou retiram alguém. Podem cancelar uma votação antes que ela comece. Quem hospeda também pode publicar as próprias páginas."
      },
      "read": {
        "q": "Uma autoridade pode ler como as pessoas votaram?",
        "a": "Em uma votação cívica, não: as cédulas são seladas com a chave dos guardiões, e o operador não tem nenhuma parte dela. Só vários guardiões junto com o operador poderiam abrir cédulas isoladas, e elas não dizem de quem são. Em uma enquete, a chave fica com o site."
      }
    },
    "dq": {
      "title": "Desqualificação",
      "nav": "Desqualificação",
      "lede": "Barrar alguém é uma mudança pública e codificada. Não é uma marca silenciosa.",
      "why": {
        "q": "Por que uma pessoa registrada pode ser barrada?",
        "a": "Registrar-se não é o mesmo que poder votar. Uma autoridade pode barrar alguém com um código de motivo declarado, por exemplo não ter a idade, não ser residente, uma duplicata ou uma ordem judicial. O código é público para que um expurgo não possa se esconder."
      },
      "evidence": {
        "q": "Para onde vai a evidência?",
        "a": "A evidência pessoal fica fora da cadeia e fora das páginas públicas. O registro público é o código do motivo e um hash da evidência, para que uma revisão posterior possa comparar um arquivo selado com o que foi anotado."
      },
      "barred": {
        "q": "Uma pessoa barrada pode votar mesmo assim?",
        "a": "Não. Só pessoas que estão no cadastro conseguem criar uma prova válida, e a Ethereum não aceita nenhuma cédula sem ela. Um cadastro é definitivo pouco antes do início."
      }
    },
    "receipts": {
      "title": "Recibos",
      "nav": "Recibos",
      "lede": "Mostra que a sua cédula está lá. Não mostra a opção que você marcou.",
      "what": {
        "q": "O que há num recibo?",
        "a": "Números que mostram que uma cédula foi aceita. Bastam para localizá-la, mas não dizem qual opção foi marcada. Se uma tela disser qual opção você escolheu, isso é uma falha."
      },
      "check": {
        "q": "Como confiro que ela foi contada?",
        "a": "No nó que realizou a votação, abra a página de recibos e cole o recibo, ou use o arquivo que o nó lhe deu. A página diz se essa cédula foi aceita. Ela não mostra como alguém votou."
      },
      "pressure": {
        "q": "Alguém pode exigir meu recibo como prova da minha escolha?",
        "a": "Um recibo não mostra como você votou, então não pode satisfazer quem exige uma prova da escolha. Mas nenhum software consegue proteger uma pessoa que é vigiada enquanto vota, nem impedir quem queira mostrar o que o próprio dispositivo sabe."
      }
    },
    "token": {
      "title": "Não é um token",
      "nav": "Não é um token",
      "lede": "Não há um token do projeto, não há recompensa por votar e não há nada para depositar.",
      "product": {
        "q": "Existe um token de {brand}?",
        "a": "Não. Não há token de produto, não há faixa paga e não há recompensa por votar. A licença é AGPL-3.0-or-later. O repositório não é um jeito de ganhar dinheiro."
      },
      "signal": {
        "q": "Então, o que é um sinal com token?",
        "a": "Um modo consultivo opcional na rede principal da Ethereum. Quem hospeda escolhe um ERC-20 já existente. O peso vem desse token num bloco finalizado. O poder de voto delegado é lido ali. Não é um voto secreto, não usa o cadastro cívico e o resultado não executa nada."
      },
      "markets": {
        "q": "Há programas de incentivo ou pools de liquidez?",
        "a": "Não. Não há nada para depositar, emprestar, tomar emprestado, liquidar ou leiloar. Não envie fundos a quem anuncie uma venda de tokens com este nome."
      }
    },
    "community": {
      "title": "Comunidade",
      "nav": "Comunidade",
      "lede": "Um fórum e um repositório público. Não uma rodada de subsídios.",
      "talk": {
        "q": "Onde as pessoas conversam?",
        "a": "No fórum da comunidade. Os grupos discutem usos reais, como operar um nó e o que construir em seguida."
      },
      "grants": {
        "q": "Há um programa de subsídios?",
        "a": "Não há subsídios em tokens nem uma votação de financiamento. A contribuição é a usual do código aberto: ler o código, abrir um relato ou enviar uma correção."
      },
      "help": {
        "q": "Vocês podem ajudar um grupo a entrar no ar?",
        "a": "Sim. É possível contratar o projeto para uma implementação local. Use o endereço de e-mail no rodapé do site."
      }
    },
    "runs": {
      "title": "Onde isso roda",
      "nav": "Onde isso roda",
      "lede": "As votações cívicas são contadas na Ethereum. Não há ponte entre mercados de empréstimo, porque não há mercados de empréstimo.",
      "land": {
        "q": "Onde chegam as cédulas cívicas?",
        "a": "Na L2 do próprio grupo, que as leva em lotes, cada um com uma prova, a um contrato compartilhado na Ethereum. Assim, o resultado sobrevive a qualquer operador. Não é uma cadeia de uso geral nem uma ponte para depósitos."
      },
      "signal": {
        "q": "Onde chegam os sinais com token?",
        "a": "Só na rede principal da Ethereum. Esse modo precisa de um RPC da rede principal da Ethereum. Ele não usa a L2 cívica."
      },
      "addresses": {
        "q": "Onde está o contrato?",
        "a": "Um só contrato vai servir a todos. Ele ainda não está na rede principal da Ethereum, porque não foi auditado. O endereço será publicado nesta página, no README do repositório e em uma versão assinada. Compare pelo menos duas dessas fontes antes de confiar em um endereço."
      },
      "rebuild": {
        "q": "E se um nó desaparecer?",
        "a": "Os resultados que a Ethereum já tem ficam lá. Uma votação em andamento pode ser continuada por outra pessoa, com o que está na Ethereum; só se perdem as cédulas que ainda não tinham chegado lá. As enquetes ficam no servidor do próprio grupo, então ele deve manter cópias de segurança."
      }
    },
    "fits": {
      "title": "Como isso se encaixa",
      "nav": "Como isso se encaixa",
      "lede": "Muitas L2 cívicas independentes. Um contrato compartilhado na Ethereum.",
      "picture": {
        "q": "Qual é o panorama?",
        "a": "Qualquer pessoa pode operar uma L2 cívica, e não há limite de quantas existem. Cada L2 pode conter qualquer número de eleições. Todas levam seus lotes a um contrato compartilhado, em que cada L2 tem seu próprio número e nenhuma pode mexer em outra."
      },
      "inside": {
        "q": "O que acontece dentro de uma L2?",
        "a": "Votar é grátis, e cada pessoa vota no próprio dispositivo. O operador reúne cédulas criptografadas em lotes, soma as cédulas e prova que fez isso corretamente. A Ethereum confere cada prova e guarda as somas criptografadas. Depois do fim, os guardiões abrem só o total, e a Ethereum também o confere."
      },
      "drawing": {
        "q": "Onde está o diagrama?",
        "a": "A página inicial o desenha: uma visão macro de muitas L2, uma visão da L2 de uma equipe eleitoral e o percurso de uma cédula em uma votação cívica."
      }
    },
    "roadmap": {
      "title": "Roteiro",
      "nav": "Roteiro",
      "lede": "O que é verdade hoje, e o que um resultado não vai passar a fazer depois.",
      "today": {
        "q": "O que é verdade hoje?",
        "a": "Você pode instalar um nó, configurá-lo no navegador e realizar enquetes e votações cívicas com ele, em uma cadeia de treino ou em uma rede de testes. Em uma rede de testes, cada contagem pode ter sua prova; a cadeia de treino acredita no nó. Nada foi auditado por terceiros. Não use hoje para uma eleição vinculante."
      },
      "proving": {
        "q": "O que falta antes de uma eleição vinculante?",
        "a": "Uma auditoria feita por profissionais, primeiro dos circuitos, e depois o contrato compartilhado na rede principal da Ethereum. Até lá, um nó não pode escolher a rede principal para votações cívicas. Nenhuma cerimônia de configuração confiável é necessária: as provas dispensam isso."
      },
      "never": {
        "q": "O que um resultado não fará?",
        "a": "Ele não vai se executar sozinho. A apuração é evidência. Agir sobre ela fica com as pessoas. O projeto também não vai acrescentar um token de produto nem uma taxa para quem vota."
      }
    },
    "builder": {
      "title": "Kit para construir",
      "nav": "Kit para construir",
      "lede": "O repositório é o kit inicial. Bifurque-o e mantenha o rótulo de sem fins lucrativos.",
      "repo": {
        "q": "O que há no repositório?",
        "a": "O nó, o operador da L2, o provador, os contratos e o que roda nos dispositivos dos eleitores, tudo junto, sob AGPL-3.0-or-later. Um grupo não deve depender de uma compilação privada de um fornecedor. Bifurque-o e mantenha o rótulo de sem fins lucrativos."
      },
      "read": {
        "q": "O que devo ler primeiro?",
        "a": "O README na raiz do repositório e depois os guias de auto-hospedagem. Cada nó em execução serve esses guias em /docs."
      },
      "agpl": {
        "q": "O que a AGPL pede a quem hospeda?",
        "a": "Se você opera um nó modificado como serviço de rede, ofereça o código-fonte correspondente às pessoas que usam esse serviço."
      }
    }
  }
};
