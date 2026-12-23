// NOT FOR PROFIT — civic public good, not a commercial product.

export default {
  'mail.signInCode.subject': '{brand} : votre code de connexion',
  'mail.signInCode.body': `Votre code pour {brand} :

{code}

Il fonctionne pendant {minutes} minutes. Si vous n’avez pas essayé de vous connecter, ignorez ce message.`,

  'mail.pinReset.subject': '{brand} : code pour un nouveau PIN de vote',
  'mail.pinReset.body': `Votre code pour définir un nouveau PIN de vote :

{code}

Il fonctionne pendant {minutes} minutes. Si vous n’avez rien demandé, ignorez ce message.`,

  'mail.lostDevice.subject': '{brand} : code pour remplacer un appareil perdu',
  'mail.lostDevice.body': `Votre code pour remplacer un appareil perdu (vote « {election} ») :

{code}

Il fonctionne pendant {minutes} minutes. Le bureau électoral doit encore approuver le changement.

Si vous n’avez rien demandé, ignorez ce message et prévenez le bureau électoral.`,

  'mail.termsCopy.subject': '{brand} : les Conditions d’utilisation que vous avez acceptées',
  'mail.termsCopy.body': `Vous trouverez en pièce jointe, en PDF, les Conditions d’utilisation que vous avez acceptées : version {version}, du {date}. Gardez ce message si vous voulez pouvoir montrer plus tard ce que vous avez accepté.

[Les lire sur le site]({url})

Si vous ne les avez pas acceptées, ignorez ce message.`,

  'mail.termsUpdated.subject': '{brand} : les Conditions d’utilisation ont changé',
  'mail.termsUpdated.body': `Les Conditions d’utilisation de {brand} ont changé. Vous trouverez le nouveau texte en pièce jointe, en PDF : version {version}, du {date}.

{changes}

[Lire les nouvelles Conditions]({url})

Vous recevez ce message une fois pour chaque changement.`,

  'mail.receipt.subject': '{brand} : votre reçu de vote',
  'mail.receipt.body': `Vous avez demandé une copie de votre reçu de vote pour « {election} ». Il montre que vous avez voté, pas comment.

{receipt}

Collez-le sur la page ci-dessous pour voir que le bulletin a été accepté, ou pour obtenir le reçu en PDF.

[Vérifier le reçu]({url})

Toute personne qui a ce reçu peut faire de même. Supprimez ce message si vous n’en avez pas besoin.`,

  'mail.outcome.subject': '{brand} : le résultat de « {election} »',
  'mail.outcome.body': `Le vote « {election} » est terminé. Vous trouverez le résultat officiel en pièce jointe, en PDF.

Il a commencé le {opened} et s’est terminé le {closed}. Bulletins acceptés : {ballots}.

[Vérifier que le PDF est authentique]({url})

Vous recevez ce message parce que vous avez demandé le résultat de ce vote. Sous « Mon bureau », vous pouvez arrêter ces envois.`,

  'mail.rollInvitation.subject': '{brand} : inscrivez-vous au vote « {election} »',
  'mail.rollInvitation.body': `Vous êtes sur la liste des personnes qui peuvent voter dans « {election} ».

Connectez-vous avec cette adresse e-mail et demandez votre inscription. Comme vous êtes sur la liste, personne n’a besoin de l’approuver.

[M’inscrire]({url})

Les inscriptions ferment le {closes}.`,

  'mail.guardianInvitation.subject': '{brand} : voulez-vous être gardien du vote « {election} » ?',
  'mail.guardianInvitation.body': `Nous vous invitons à être gardien du vote « {election} » ({seat}).

Les gardiens détiennent la clé qui ouvre le total à la fin. Aucun gardien ne peut l’ouvrir seul, et personne ne peut voir un bulletin isolé. Chaque étape vous prend quelques minutes dans votre navigateur.

[Accepter l’invitation]({url})

{deadlines}

L’invitation est valable {days} jours. Si vous ne l’attendiez pas, ignorez ce message.`,

  'mail.apiKey.subject': '{brand} : une nouvelle clé API sur votre compte',
  'mail.apiKey.body': `Bonjour {name},

Une clé API a été créée sur votre compte {brand}. La clé elle-même n’est pas dans ce message, et elle ne peut plus être affichée.

{key}

[Voir vos clés]({profileUrl})

Si vous n’avez pas créé cette clé, quelqu’un d’autre peut agir en votre nom. Connectez-vous, révoquez-la et contactez l’assistance au plus vite.

[Contacter l’assistance]({supportUrl})`,

  'mail.role.subject': '{brand} : vous avez maintenant la fonction {role}',
  'mail.role.body': `Bonjour {name},

Vous avez maintenant la fonction {role} sur {brand}.

{scope}

{duties}

[Ouvrir votre espace de travail]({url})

Accordée par {grantedBy}.`,
  'mail.role.platform_super_admin': 'Vous gérez ce site : ses réglages, son apparence et les personnes qui peuvent l’administrer. Traitez-le comme un bien que le public vous a confié.',
  'mail.role.platform_admin': 'Vous approuvez le personnel électoral, créez des juridictions et accordez des fonctions, comme celles de greffier et de responsable des inscriptions.',
  'mail.role.election_staff': 'Vous ajoutez à un vote des registres extérieurs qui peuvent signaler qu’une personne ne peut pas voter, par exemple à cause de son âge ou de son décès. Ce qu’ils disent est vérifié, et n’est jamais gardé avec un bulletin ou un reçu.',
  'mail.role.clerk': 'Vous créez des votes et des sondages pour votre juridiction, et vous fermez leurs listes électorales.',
  'mail.role.registrar': 'Vous approuvez les personnes qui peuvent voter, et vous les mettez sur la liste électorale.',
  'mail.role.disqualification_officer': 'Vous retirez des personnes de la liste électorale, toujours avec un motif public. Rien n’est supprimé en silence.',
  'mail.role.tally_operator': 'Vous publiez les résultats du dépouillement quand le vote est terminé.',

  // Sentences that the program adds, whatever the words above say.
  'mail.fixed.neverAsk': "Personne de {brand} ne vous demandera jamais ce code.",
  'mail.fixed.nobodyAsks': "Personne n’a le droit de vous demander comment vous avez voté, et ce site ne le fait jamais.",
  'mail.fixed.guardianKey': "Votre clé secrète est créée dans votre navigateur et y reste. Ne l’envoyez jamais à personne, et gardez son fichier de sauvegarde en lieu sûr.",
  'mail.fixed.notAReceipt': "Ce message n’est pas un reçu de vote. La façon dont quelqu’un a voté n’est jamais dans un e-mail.",
  'mail.fixed.nfp': "SANS BUT LUCRATIF — bien public civique. Pas un produit commercial.",
};
