/** FAQ copy for zk-voting.org/faq (French). {brand} is the display name. */

export default {
  "faq": {
    "meta": {
      "title": "Questions · {brand}",
      "description": "Questions sur {brand} : bulletins privés, sondages et votes, auto-hébergement, et ce que ce projet ne fait pas. Il n’y a rien à déposer."
    },
    "navLabel": "Rubriques des questions",
    "menu": "Rubriques",
    "homeLink": "Accueil",
    "onThisPage": "Sur cette page",
    "pager": {
      "prev": "Précédent",
      "next": "Suivant"
    },
    "group": {
      "start": "Pour commencer",
      "faqs": "Questions fréquentes",
      "info": "Informations"
    },
    "links": {
      "resources": "Ressources",
      "home": "Accueil",
      "faq": "Ces questions",
      "poll": "Sondage et vote",
      "vision": "Perspective",
      "host": "Auto-héberger",
      "forum": "Forum communautaire",
      "demo": "Démo de vote",
      "github": "Code source",
      "email": "E-mail",
      "docs": "Guides du nœud"
    },
    "deploy": {
      "terminalLabel": "Démarrage rapide de l’auto-hébergement",
      "terminalComment": "# lancez votre propre nœud",
      "title": "Comment déployer",
      "nav": "Comment déployer",
      "lede": "Faites tourner le nœud vous-même. Ne déployez pas un pool, un pont ni une vente de jetons. Ces pièces ne sont pas dans ce logiciel.",
      "start": {
        "q": "Comment démarrer un nœud ?",
        "a": "Récupérez le code et lancez un script. Il demande l’adresse du site, crée les mots de passe, démarre le tout avec Docker et affiche un lien. Le reste se choisit dans le navigateur. Ce site web n’est que l’explication. Ce n’est pas le nœud."
      },
      "platforms": {
        "q": "Quelles plateformes ?",
        "a": "Docker Compose, Coolify, Dokploy ou CapRover. Le nœud peut rester privé derrière un sidecar Tailscale."
      },
      "not": {
        "q": "Que ne dois-je pas déployer ?",
        "a": "Ne déployez pas un pool de prêt, un pont pour les dépôts ni une vente de jetons. Ce logiciel ne les contient pas. Ne mettez pas non plus votre propre contrat sur un réseau public : les votes civiques de tous les groupes sont censés en partager un seul, et la page de configuration le connaît."
      }
    },
    "welcome": {
      "title": "Bienvenue",
      "nav": "Bienvenue",
      "lede": "Notes pour les votants, les responsables et les personnes qui décident d’héberger un nœud. Ceci n’est pas un protocole de prêt. Il n’y a rien à déposer.",
      "p1": "{brand} est un moyen open source et sans but lucratif pour qu’un groupe organise ses propres élections et sondages. Un vote civique, c’est une personne, une voix, et seul son total est ouvert. Séparément, un hôte peut organiser un signal consultatif par jeton sur le réseau principal Ethereum. Ce signal n’est pas un vote civique : le poids vient d’un ERC-20 à un bloc finalisé, il n’y a pas d’inscription, signer est gratuit et le choix reste public.",
      "p2": "Ces pages suivent la page d’accueil. Elles expliquent en quoi un sondage diffère d’un vote, ce qui est public, ce qui est conçu pour rester privé, et comment un groupe héberge son propre nœud. Elles ne promettent pas qu’un déploiement satisfait une loi électorale.",
      "disclaimerTitle": "Avertissement",
      "disclaimer": "Ce site est une information générale. Ce n’est pas un conseil juridique et ce n’est pas une certification. {brand} est en développement actif, et personne d’extérieur au projet ne l’a encore audité. Ne l’utilisez pas aujourd’hui pour une élection contraignante. L’adoption d’un vote ne déclenche jamais rien automatiquement."
    },
    "quick-links": {
      "title": "Liens rapides",
      "nav": "Liens rapides",
      "lede": "Les pages et les salles qui existent pour ce projet. Il n’y a pas d’écran d’emprunt, pas d’écran de prêt, et aucun endroit pour déposer des fonds.",
      "note": "Les marchés, les liquidations, les enchères de réserves, les programmes d’incitation et les paniers de prix ne font pas partie de {brand}. Si une page vous demande de déposer ou d’acheter un jeton, ce n’est pas ce projet."
    },
    "glossary": {
      "title": "Glossaire",
      "nav": "Glossaire",
      "lede": "Définitions courtes. Elles suivent la page d’accueil, et elles laissent de côté ce que ce projet ne fait pas.",
      "note": "Les définitions sont simplifiées et peuvent ne pas former une spécification complète.",
      "civic": {
        "term": "Vote civique",
        "def": "Une personne, une voix, avec inscription et bulletin secret."
      },
      "signal": {
        "term": "Signal par jeton",
        "def": "Un sondage consultatif pondéré par un ERC-20 à un bloc Ethereum finalisé. Il n’y a pas d’inscription, et le choix reste public. Il n’utilise pas la L2 civique."
      },
      "poll": {
        "term": "Sondage",
        "def": "Une consultation que le site compte lui-même. Elle publie les décomptes par choix et la participation heure par heure, avec un délai, après un seuil."
      },
      "vote": {
        "term": "Vote",
        "def": "Un vote civique : une consultation comptée sur Ethereum. Personne ne voit où il en est avant la fin, et seul son total est ouvert."
      },
      "roll": {
        "term": "Liste",
        "def": "Les personnes qui peuvent voter dans une élection, sous forme de numéros. Elle ne contient ni noms, ni adresses de portefeuille, ni numéros de document."
      },
      "commitment": {
        "term": "Entrée sur la liste",
        "def": "Un numéro que l’appareil de l’électeur crée lui-même pour une élection. Ce n’est ni une adresse de portefeuille ni un numéro de document, et dans une autre élection, la même personne en a un autre."
      },
      "revote": {
        "term": "Voter à nouveau",
        "def": "Impossible dans un vote civique : chaque personne a un bulletin, et il est définitif. Un sondage peut le permettre, si le site l’a choisi avant le début. C’est alors le dernier bulletin qui compte."
      },
      "gate": {
        "term": "Seuil",
        "def": "Pour un sondage, les décomptes restent masqués jusqu’à ce que 100 votants aient déposé leur premier bulletin ou que la fin prévue arrive, selon ce qui arrive en premier."
      },
      "block": {
        "term": "Bloc horaire",
        "def": "Une tranche publiée des décomptes par choix d’un sondage. Une heure de moins de 10 bulletins fusionne vers l’avant jusqu’à ce qu’un bloc en ait au moins 10. Un bloc publié est conçu pour rester tel qu’il a été publié."
      },
      "receipt": {
        "term": "Reçu",
        "def": "Montre qu’un bulletin a été accepté. Il ne montre pas comment vous avez voté."
      },
      "guardian": {
        "term": "Gardien",
        "def": "Quelqu’un qui détient une part de la clé d’un vote civique. Plusieurs gardiens ensemble ouvrent son total après la fin, et Ethereum n’accepte rien d’autre qu’un total accompagné d’une preuve. L’opérateur n’a aucune part de la clé."
      },
      "l2": {
        "term": "L2 civique",
        "def": "Ce qu’un groupe fait tourner pour ses propres votes civiques : un opérateur qui reçoit des bulletins chiffrés, les additionne et les envoie sur Ethereum avec une preuve. Ce n’est pas une chaîne généraliste."
      },
      "uuid": {
        "term": "Prouveur",
        "def": "Le programme qui prouve que les bulletins chiffrés ont été correctement additionnés. Il tourne sur le serveur du groupe ou, pour les votes plus grands, sur une machine Linux à part. Il ne voit jamais comment quelqu’un a voté."
      },
      "mock": {
        "term": "Chaîne d’essai",
        "def": "Une petite chaîne fournie avec chaque nœud, pour faire des essais. Son contrat croit le nœud sur parole, et les pages le disent pour chaque vote de ce genre."
      }
    },
    "general": {
      "title": "Généralités",
      "nav": "Généralités",
      "lede": "Ce qu’est le projet, ce qu’il coûte, et ce qu’il refuse d’affirmer.",
      "what": {
        "q": "Qu’est-ce que {brand} ?",
        "a": "Un système de vote open source et sans but lucratif que tout groupe peut faire tourner lui-même. Les preuves à divulgation nulle de connaissance montrent que seules des personnes de la liste ont voté, une fois chacune, et que le total est la somme de leurs bulletins. Les choix individuels ne sont jamais publiés. Personne d’extérieur au projet ne l’a encore audité."
      },
      "features": {
        "q": "Quelles sont les fonctions principales ?",
        "a": "L’auto-hébergement, où tout se choisit dans le navigateur, et une personne, une voix dans un vote civique qu’Ethereum vérifie. Des sondages qui montrent où ils en sont heure par heure, après un seuil. À part, un signal consultatif par jeton, qui n’est pas un vote secret. Des motifs publics quand quelqu’un est refusé. Des reçus qui ne montrent pas comment vous avez voté. Dix langues. Une licence AGPL, aucun frais pour les électeurs et aucun jeton de produit."
      },
      "who": {
        "q": "À qui ça s’adresse ?",
        "a": "Tout organe qui a besoin d’une liste, d’un bulletin et d’un résultat que les gens peuvent vérifier : villes, comtés, syndicats, coopératives, conseils, écoles, clubs et observateurs."
      },
      "fees": {
        "q": "Quels sont les frais ?",
        "a": "Les votants ne sont pas facturés. Il n’y a pas de dépôt, pas de frais d’ouverture et pas d’intérêt. Un hôte paie ses propres serveurs. Sur la L2 civique, la clé Ethereum de l’opérateur, financée au minimum, paie l’envoi des lots. Pour un signal par jeton, signer un bulletin est gratuit. Déléguer ce jeton est la transaction qui coûte du gaz."
      },
      "audit": {
        "q": "A-t-il été audité ?",
        "a": "Non. Personne d’extérieur au projet ne l’a encore audité. Le code est public sous AGPL-3.0-or-later. D’ici là, les votes civiques tournent uniquement sur une chaîne d’essai ou un réseau de test. Il n’y a pas de programme payant de primes aux bogues."
      },
      "down": {
        "q": "Que se passe-t-il si ce site web tombe ?",
        "a": "Ce site web explique seulement le projet. L’élection d’un groupe tourne sur le nœud que ce groupe héberge. Le logiciel est open source, donc quelqu’un d’autre peut servir les mêmes pages depuis le dépôt. Un nœud peut aussi rester sur un réseau privé."
      },
      "admin": {
        "q": "Quelqu’un contrôle-t-il chaque élection ?",
        "a": "Non. Chaque groupe fait tourner son propre nœud et possède sa liste. Les responsables de ce nœud créent des votes, approuvent des personnes et notent un motif public quand ils refusent quelqu’un. Rien de tout cela n’est une porte dérobée qui montre les choix, et dans un vote civique, aucun d’eux ne peut changer le résultat."
      }
    },
    "elections": {
      "title": "Élections",
      "nav": "Élections",
      "lede": "Une consultation avec une liste et un bulletin. Pas un pool de liquidité.",
      "what": {
        "q": "Qu’est-ce qu’une élection ici ?",
        "a": "Une consultation avec une liste, un bulletin et un résultat publié. La personne qui la crée choisit entre un sondage et un vote civique. Une fois que les gens votent, plus rien ne peut y être changé."
      },
      "many": {
        "q": "Un nœud peut-il faire tourner plusieurs élections ?",
        "a": "Oui. Une L2 civique peut contenir n’importe quel nombre d’élections. N’importe qui peut faire tourner une L2 civique, et il n’y a pas de limite au nombre qui existent."
      },
      "id": {
        "q": "Comment une élection est-elle identifiée ?",
        "a": "Par un numéro qui lui est propre sur le site. Un vote civique a aussi un numéro sur le contrat partagé, sous le numéro de la L2 du groupe ; deux groupes ne partagent donc pas un enregistrement du seul fait d’utiliser le même nom."
      },
      "districts": {
        "q": "Les circonscriptions peuvent-elles être imbriquées ?",
        "a": "Oui. Une ville, un comté ou une circonscription peut mener des élections et des référendums avec des circonscriptions imbriquées, des mesures et des articles. Cette structure vit sur la liste du groupe. Ce n’est pas une chaîne séparée."
      }
    },
    "registration": {
      "title": "Inscription",
      "nav": "Inscription",
      "lede": "Rejoindre une liste. Rien n’est déposé et rien n’est prêté.",
      "join": {
        "q": "Comment participer à un vote civique ?",
        "a": "La personne s’inscrit avec une passkey ou un code reçu par e-mail ; un site peut aussi proposer les portefeuilles Ethereum. Un responsable approuve sa demande. S’inscrire à une élection n’inscrit pas la personne à toutes les consultations du nœud."
      },
      "stored": {
        "q": "Qu’est-ce qui est stocké sur la liste ?",
        "a": "Un numéro que l’appareil de l’électeur a créé lui-même pour cette élection. Pas un nom, pas une adresse de portefeuille, et pas un numéro de document."
      },
      "deposit": {
        "q": "L’inscription est-elle un dépôt ?",
        "a": "Non. Rien de valeur n’est bloqué, mis sous séquestre ou prêté. Il n’y a ni collatéral ni panier de prix."
      },
      "token": {
        "q": "Un solde de jeton me met-il sur la liste ?",
        "a": "Pas pour un vote civique. Un signal par jeton est à part : détenir l’ERC-20 choisi à un bloc finalisé est le titre, il n’y a pas d’inscription et le choix reste public."
      }
    },
    "ballots": {
      "title": "Bulletins",
      "nav": "Bulletins",
      "lede": "Cocher un choix et prouver que vous aviez le droit de le cocher.",
      "cast": {
        "q": "Comment un bulletin est-il déposé ?",
        "a": "L’électeur coche un choix. Son propre appareil scelle le bulletin, prouve qu’il est valable et qu’il vient d’une personne de la liste, et l’envoie sans nom. Rien n’est facturé aux électeurs pour cela."
      },
      "change": {
        "q": "Puis-je changer mon vote ?",
        "a": "Pas dans un vote civique : chaque personne a un bulletin, et il est définitif. Un sondage peut le permettre, si le site l’a choisi avant le début. C’est alors le dernier bulletin qui compte."
      },
      "proof": {
        "q": "Que montre la preuve ?",
        "a": "Que le bulletin vient d’une personne qui est sur la liste et n’a pas encore voté, et qu’il est bien formé. Elle ne montre ni qui est cette personne, ni quelle option a été cochée. Ethereum n’accepte rien sans elle."
      },
      "back": {
        "q": "Que reçois-je en retour ?",
        "a": "Un reçu qui montre que votre bulletin est bien là. Il ne montre pas comment vous avez voté."
      }
    },
    "polls": {
      "title": "Sondages",
      "nav": "Sondages",
      "lede": "Une consultation que le site compte lui-même et qui peut montrer où elle en est heure par heure, après un seuil.",
      "what": {
        "q": "Qu’est-ce qu’un sondage ?",
        "a": "Une consultation que le site compte lui-même. Elle publie les décomptes par choix et la participation heure par heure, avec un délai, après un seuil. Un sondage est plus rapide à créer qu’un vote civique, et sa confidentialité est plus faible : le site pourrait ouvrir un bulletin isolé, même si le bulletin ne dit pas de qui il vient."
      },
      "when": {
        "q": "Quand les décomptes par choix apparaissent-ils ?",
        "a": "Dès que 100 votants ont déposé leur premier bulletin, ou à l’arrivée de la fin prévue, selon ce qui arrive en premier. Chaque heure est publiée 30 minutes après sa clôture."
      },
      "small": {
        "q": "Et si une heure est petite ?",
        "a": "Une heure de moins de 10 bulletins fusionne vers l’avant jusqu’à ce qu’un bloc en ait au moins 10."
      },
      "blocks": {
        "q": "Les blocs horaires publiés changent-ils ?",
        "a": "Non. S’il est permis de voter à nouveau, les remplacements ne se voient que dans le dépouillement final."
      }
    },
    "votes": {
      "title": "Votes",
      "nav": "Votes",
      "lede": "Un vote civique : compté sur Ethereum, et scellé jusqu’à sa fin.",
      "what": {
        "q": "Qu’est-ce qu’un vote ?",
        "a": "Un vote civique. Personne ne voit où il en est avant la fin, pas même la personne qui gère le site. Seul le total est alors ouvert, et Ethereum en vérifie une preuve."
      },
      "read": {
        "q": "Quand les choix peuvent-ils être lus ?",
        "a": "Après la fin, et seulement le total. Chaque gardien crée une part de la clé dans son propre navigateur, et la clé entière n’est jamais en un seul endroit. Plusieurs gardiens ensemble ouvrent le total. L’opérateur n’a aucune part de la clé. Avec trop peu de bulletins, le total reste fermé pour toujours."
      },
      "why": {
        "q": "Pourquoi choisir un vote plutôt qu’un sondage ?",
        "a": "Quand la décision est importante, ou quand un décompte en cours ajouterait de la pression. Personne n’est obligé de croire la personne qui gère le site : un décompte faux n’a pas de preuve."
      },
      "rank": {
        "q": "Un vote peut-il se faire par ordre de préférence ?",
        "a": "Pas un vote civique : il accepte une seule réponse par question. Le vote par ordre de préférence existe dans les sondages."
      }
    },
    "results": {
      "title": "Résultats",
      "nav": "Résultats",
      "lede": "Ce qui est visible pendant qu’une consultation est ouverte, et ce qui est publié après l’échéance.",
      "open": {
        "q": "Qu’est-ce qui est publié pendant qu’une consultation est ouverte ?",
        "a": "Pour un vote civique, rien qui dise où il en est. Le nombre de bulletins qui sont sur Ethereum peut y être lu. Un sondage publie la participation heure par heure, et les décomptes par choix dès que 100 votants ont déposé leur premier bulletin ou que la fin prévue arrive, selon ce qui arrive en premier."
      },
      "deadline": {
        "q": "Que se passe-t-il après la fin ?",
        "a": "Plus aucun bulletin n’est accepté. Le dernier lot d’un vote civique part sur Ethereum. Les gardiens ouvrent ensuite leurs parts et, dès qu’ils sont assez nombreux à l’avoir fait, Ethereum vérifie une preuve du total. Un sondage est compté par le site."
      },
      "extra": {
        "q": "Et si un opérateur ou un gardien disparaît ?",
        "a": "N’importe qui peut continuer à la place d’un opérateur, avec ce qui est sur Ethereum. Un vote n’a besoin que de certains de ses gardiens, par exemple trois sur cinq. S’ils sont trop peu nombreux à venir, le résultat reste fermé."
      },
      "execute": {
        "q": "Le dépouillement met-il la décision à exécution ?",
        "a": "Non. L’adoption d’un vote ne déclenche jamais rien automatiquement. Les résultats sont vérifiables. Y donner suite revient aux personnes."
      },
      "check": {
        "q": "Comment une personne extérieure peut-elle vérifier ?",
        "a": "Pour un vote civique, Ethereum a vérifié une preuve de chaque lot de bulletins et du résultat. Chacun peut y vérifier qu’il s’agit bien du vote que les gardiens ont signé, avec un petit programme open source et sans rien demander au site. Le résultat d’un sondage est fourni avec une preuve que le navigateur vérifie."
      }
    },
    "privacy": {
      "title": "Confidentialité",
      "nav": "Confidentialité",
      "lede": "Le choix est le secret. Le processus est la partie publique.",
      "private": {
        "q": "Qu’est-ce qui est conçu pour rester privé ?",
        "a": "Ce que chacun a choisi. Le bulletin est scellé sur l’appareil de l’électeur, et dans un vote civique, aucun bulletin isolé n’est jamais ouvert. On ne sait pas non plus qui a déposé quel bulletin. Les reçus ne montrent pas comment vous avez voté."
      },
      "public": {
        "q": "Qu’est-ce qui est public ?",
        "a": "Le nombre de personnes approuvées ou refusées, et les motifs. La liste d’un vote civique, sous forme de numéros sans noms. Les questions, les horaires, et le résultat avec sa preuve. Un sondage publie aussi la participation et les décomptes par choix heure par heure, après un seuil."
      },
      "delay": {
        "q": "Pourquoi attendre pour publier la participation ?",
        "a": "Pour que personne ne puisse rapprocher une personne qui quitte un bureau de vote d’un chiffre qui augmente à ce moment-là. Le délai, c’est le calendrier horaire. Les décomptes ne sont pas complétés par du remplissage."
      },
      "signal": {
        "q": "Un signal par jeton est-il privé ?",
        "a": "Non. Dans un signal par jeton, le choix reste public. Pour voter en secret, il y a les votes civiques."
      }
    },
    "officers": {
      "title": "Responsables",
      "nav": "Responsables",
      "lede": "Le groupe qui héberge le nœud possède la liste. Les responsables ont des tâches, pas une clé maîtresse.",
      "who": {
        "q": "Qui fait tourner un nœud ?",
        "a": "Le groupe qui l’héberge. Il possède le nœud, la liste et le registre. Aucun compte fournisseur n’est requis pour commencer, et il n’y a pas d’enfermement fournisseur."
      },
      "jobs": {
        "q": "Que font les responsables ?",
        "a": "Ils créent le vote, invitent des gardiens, approuvent des personnes et notent un motif public quand ils refusent ou retirent quelqu’un. Ils peuvent annuler un vote avant qu’il commence. Un hôte peut aussi publier ses propres pages."
      },
      "read": {
        "q": "Un responsable peut-il lire comment les gens ont voté ?",
        "a": "Pas dans un vote civique : les bulletins sont scellés avec la clé des gardiens, et l’opérateur n’en a aucune part. Seuls plusieurs gardiens, ensemble avec l’opérateur, pourraient ouvrir des bulletins isolés, et ceux-ci ne disent pas de qui ils viennent. Dans un sondage, c’est le site qui détient la clé."
      }
    },
    "dq": {
      "title": "Mise à l’écart",
      "nav": "Mise à l’écart",
      "lede": "Écarter quelqu’un est un changement public et codé. Ce n’est pas un drapeau silencieux.",
      "why": {
        "q": "Pourquoi une personne inscrite peut-elle être écartée ?",
        "a": "Être inscrit ne veut pas dire pouvoir voter. Un responsable peut écarter quelqu’un avec un code de motif énoncé, par exemple n’ayant pas l’âge, n’étant pas résident, un doublon ou une décision de justice. Le code est public pour qu’une purge ne puisse pas se cacher."
      },
      "evidence": {
        "q": "Où vont les éléments ?",
        "a": "Les éléments personnels restent hors de la chaîne et hors des pages publiques. Le registre public contient le code du motif et une empreinte des éléments, pour qu’un examen ultérieur puisse comparer un dossier scellé à ce qui a été enregistré."
      },
      "barred": {
        "q": "Une personne écartée peut-elle voter quand même ?",
        "a": "Non. Seules les personnes de la liste peuvent créer une preuve valable, et Ethereum n’accepte aucun bulletin sans elle. Une liste est définitive peu avant le début."
      }
    },
    "receipts": {
      "title": "Reçus",
      "nav": "Reçus",
      "lede": "Il montre que votre bulletin est bien là. Il ne montre pas l’option que vous avez cochée.",
      "what": {
        "q": "Qu’y a-t-il sur un reçu ?",
        "a": "Des numéros qui montrent qu’un bulletin a été accepté. Assez pour le retrouver, mais pas l’option qui a été cochée. Si un écran indique l’option que vous avez choisie, c’est un bogue."
      },
      "check": {
        "q": "Comment vérifier qu’il a été compté ?",
        "a": "Sur le nœud qui a organisé le vote, ouvrez la page des reçus et collez le reçu, ou utilisez le fichier que le nœud vous a donné. La page dit si ce bulletin a été accepté. Elle ne montre pas comment quelqu’un a voté."
      },
      "pressure": {
        "q": "Quelqu’un peut-il exiger mon reçu comme preuve de mon choix ?",
        "a": "Un reçu ne montre pas comment vous avez voté ; il ne peut donc pas satisfaire quelqu’un qui exige la preuve d’un choix. Mais aucun logiciel ne peut protéger une personne que l’on surveille pendant qu’elle vote, ni arrêter quelqu’un qui veut montrer ce que sait son propre appareil."
      }
    },
    "token": {
      "title": "Pas un jeton",
      "nav": "Pas un jeton",
      "lede": "Il n’y a pas de jeton du projet, pas de récompense pour voter, et rien à déposer.",
      "product": {
        "q": "Y a-t-il un jeton {brand} ?",
        "a": "Non. Il n’y a pas de jeton de produit, pas de palier payant et pas de récompense pour avoir voté. La licence est AGPL-3.0-or-later. Le dépôt n’est pas un moyen de gagner de l’argent."
      },
      "signal": {
        "q": "Alors, qu’est-ce qu’un signal par jeton ?",
        "a": "Un mode consultatif facultatif sur le réseau principal Ethereum. L’hôte choisit un ERC-20 déjà existant. Le poids vient de ce jeton à un bloc finalisé. Le pouvoir de vote délégué y est lu. Ce n’est pas un vote secret, il n’utilise pas la liste civique, et le résultat n’exécute rien."
      },
      "markets": {
        "q": "Y a-t-il des programmes d’incitation ou des pools de liquidité ?",
        "a": "Non. Il n’y a rien à déposer, prêter, emprunter, liquider ou mettre aux enchères. N’envoyez pas de fonds à quiconque annonce une vente de jetons sous ce nom."
      }
    },
    "community": {
      "title": "Communauté",
      "nav": "Communauté",
      "lede": "Un forum et un dépôt public. Pas un cycle de subventions.",
      "talk": {
        "q": "Où les gens discutent-ils ?",
        "a": "Sur le forum communautaire. Les groupes discutent d’usages réels, de faire tourner un nœud et de la suite à construire."
      },
      "grants": {
        "q": "Y a-t-il un programme de subventions ?",
        "a": "Pas de subventions en jetons et pas de vote de financement. La contribution est celle, ordinaire, du logiciel libre : lire le code, ouvrir un signalement ou envoyer un correctif."
      },
      "help": {
        "q": "Pouvez-vous aider un groupe à se lancer ?",
        "a": "Oui. Le projet peut être mandaté pour une mise en place locale. Utilisez l’adresse e-mail du pied de page."
      }
    },
    "runs": {
      "title": "Où cela tourne",
      "nav": "Où cela tourne",
      "lede": "Les votes civiques sont comptés sur Ethereum. Il n’y a pas de pont entre marchés de prêt, parce qu’il n’y a pas de marchés de prêt.",
      "land": {
        "q": "Où aboutissent les bulletins civiques ?",
        "a": "Sur la L2 du groupe, qui les envoie par lots, chacun avec une preuve, à un contrat partagé sur Ethereum. Le résultat survit donc à tout opérateur. Ce n’est pas une chaîne généraliste, et elle ne sert pas de pont pour des dépôts."
      },
      "signal": {
        "q": "Où aboutissent les signaux par jeton ?",
        "a": "Sur le réseau principal Ethereum seulement. Ce mode a besoin d’un RPC du réseau principal Ethereum. Il n’utilise pas la L2 civique."
      },
      "addresses": {
        "q": "Où se trouve le contrat ?",
        "a": "Un seul contrat servira à tout le monde. Il n’est pas encore sur le réseau principal Ethereum, car il n’a pas été audité. Son adresse sera publiée sur cette page, dans le README du dépôt et dans une version signée. Comparez au moins deux de ces sources avant de vous fier à une adresse."
      },
      "rebuild": {
        "q": "Et si un nœud disparaît ?",
        "a": "Les résultats qu’Ethereum a déjà y restent. Un vote en cours peut être continué par quelqu’un d’autre, avec ce qui est sur Ethereum ; seuls les bulletins qui n’y étaient pas encore arrivés sont perdus. Les sondages sont sur le serveur du groupe, qui devrait donc garder des sauvegardes."
      }
    },
    "fits": {
      "title": "Comment cela s’assemble",
      "nav": "Comment cela s’assemble",
      "lede": "De nombreuses L2 civiques indépendantes. Un contrat partagé sur Ethereum.",
      "picture": {
        "q": "Quelle est la vue d’ensemble ?",
        "a": "N’importe qui peut faire tourner une L2 civique, et il n’y a pas de limite à leur nombre. Chaque L2 peut contenir n’importe quel nombre d’élections. Toutes envoient leurs lots à un contrat partagé, où chaque L2 a son propre numéro et où aucune ne peut toucher à une autre."
      },
      "inside": {
        "q": "Que se passe-t-il dans une L2 ?",
        "a": "Les électeurs votent gratuitement, sur leur propre appareil. L’opérateur met les bulletins chiffrés en lots, les additionne et prouve qu’il l’a fait correctement. Ethereum vérifie chaque preuve et garde les sommes chiffrées. Après la fin, les gardiens n’ouvrent que le total, et Ethereum le vérifie aussi."
      },
      "drawing": {
        "q": "Où est le schéma ?",
        "a": "La page d’accueil le dessine : une vue d’ensemble de nombreuses L2, une vue L2 d’une équipe électorale, et le parcours d’un bulletin dans un vote civique."
      }
    },
    "roadmap": {
      "title": "Feuille de route",
      "nav": "Feuille de route",
      "lede": "Ce qui est vrai aujourd’hui, et ce qu’un résultat ne se mettra pas à faire plus tard.",
      "today": {
        "q": "Qu’est-ce qui est vrai aujourd’hui ?",
        "a": "Vous pouvez installer un nœud, le configurer dans le navigateur et organiser avec lui des sondages et des votes civiques, sur une chaîne d’essai ou un réseau de test. Sur un réseau de test, chaque décompte peut avoir sa preuve ; la chaîne d’essai croit le nœud sur parole. Rien n’a été audité par des tiers. Ne l’utilisez pas aujourd’hui pour une élection contraignante."
      },
      "proving": {
        "q": "Que faut-il avant une élection contraignante ?",
        "a": "Un audit par des professionnels, les circuits d’abord, puis le contrat partagé sur le réseau principal Ethereum. D’ici là, un nœud ne peut pas choisir le réseau principal pour des votes civiques. Aucune cérémonie de configuration de confiance n’est nécessaire : les preuves s’en passent."
      },
      "never": {
        "q": "Que ne fera pas un résultat ?",
        "a": "Il ne s’exécutera pas tout seul. Le dépouillement est un élément de preuve. Y donner suite revient aux personnes. Le projet n’ajoutera pas non plus un jeton de produit ni des frais pour les votants."
      }
    },
    "builder": {
      "title": "Kit pour bâtir",
      "nav": "Kit pour bâtir",
      "lede": "Le dépôt est le kit de départ. Faites-en un fork, et gardez la mention sans but lucratif.",
      "repo": {
        "q": "Qu’y a-t-il dans le dépôt ?",
        "a": "Le nœud, l’opérateur de la L2, le prouveur, les contrats et ce qui tourne sur les appareils des électeurs, ensemble, sous AGPL-3.0-or-later. Un groupe n’est pas censé dépendre d’une compilation privée d’un fournisseur. Faites-en un fork et gardez la mention sans but lucratif."
      },
      "read": {
        "q": "Que dois-je lire d’abord ?",
        "a": "Le README à la racine du dépôt, puis les guides d’auto-hébergement. Chaque nœud en marche sert ces guides sur /docs."
      },
      "agpl": {
        "q": "Que demande l’AGPL à un hôte ?",
        "a": "Si vous faites tourner un nœud modifié comme service réseau, offrez le code source correspondant aux personnes qui utilisent ce service."
      }
    }
  }
};
