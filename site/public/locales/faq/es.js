/** FAQ copy for zk-voting.org/faq (Spanish). {brand} is the display name. */

export default {
  "faq": {
    "meta": {
      "title": "Preguntas · {brand}",
      "description": "Preguntas sobre {brand}: boletas privadas, encuestas y votaciones, autoalojamiento, y lo que este proyecto no hace. No hay nada que depositar."
    },
    "navLabel": "Secciones de preguntas",
    "menu": "Secciones",
    "homeLink": "Inicio",
    "onThisPage": "En esta página",
    "pager": {
      "prev": "Anterior",
      "next": "Siguiente"
    },
    "group": {
      "start": "Primeros pasos",
      "faqs": "Preguntas frecuentes",
      "info": "Información"
    },
    "links": {
      "resources": "Recursos",
      "home": "Inicio",
      "faq": "Estas preguntas",
      "poll": "Encuesta y votación",
      "vision": "Visión",
      "host": "Autoalojar",
      "forum": "Foro de la comunidad",
      "demo": "Demostración de votación",
      "github": "Código fuente",
      "email": "Correo",
      "docs": "Guías del nodo"
    },
    "deploy": {
      "terminalLabel": "Inicio rápido de autoalojamiento",
      "terminalComment": "# ejecute su propio nodo",
      "title": "Cómo desplegar",
      "nav": "Cómo desplegar",
      "lede": "Ejecute el nodo usted mismo. No despliegue un fondo, un puente ni una venta de tokens. Esas piezas no están en este software.",
      "start": {
        "q": "¿Cómo arranco un nodo?",
        "a": "Descargue el código y ejecute un script. Le pide la dirección del sitio, crea las contraseñas, lo arranca todo con Docker y muestra un enlace. Lo demás se elige en el navegador. Este sitio web es solo la explicación. No es el nodo."
      },
      "platforms": {
        "q": "¿Qué plataformas?",
        "a": "Docker Compose, Coolify, Dokploy o CapRover. El nodo puede quedarse privado detrás de un sidecar de Tailscale."
      },
      "not": {
        "q": "¿Qué no debo desplegar?",
        "a": "No despliegue un fondo de préstamo, un puente para depósitos ni una venta de tokens. Este software no los incluye. Tampoco ponga un contrato propio en una red pública: las votaciones cívicas de todos los grupos están pensadas para compartir uno solo, y la página de configuración lo conoce."
      }
    },
    "welcome": {
      "title": "Bienvenida",
      "nav": "Bienvenida",
      "lede": "Notas para votantes, autoridades y quienes deciden si alojan un nodo. Esto no es un protocolo de préstamo. No hay nada que depositar.",
      "p1": "{brand} es una forma de código abierto y sin fines de lucro para que un grupo organice sus propias elecciones y encuestas. Una votación cívica es una persona, un voto, y solo se abre su total. Por separado, quien aloja un nodo puede hacer una señal consultiva con token en la red principal de Ethereum. Esa señal no es una votación cívica: el peso sale de un ERC-20 en un bloque finalizado, no hay registro, firmar es gratis y lo que elige cada persona sigue siendo público.",
      "p2": "Estas páginas siguen la página de inicio. Explican en qué se diferencia una encuesta de una votación, qué es público, qué está diseñado para seguir en privado y cómo un grupo aloja su propio nodo. No prometen que un despliegue cumpla un estatuto electoral.",
      "disclaimerTitle": "Aviso",
      "disclaimer": "Este sitio es información general. No es asesoría legal ni una certificación. {brand} está en desarrollo activo, y nadie ajeno al proyecto lo ha auditado todavía. No lo use hoy para una elección vinculante. Que se apruebe algo en una votación nunca ejecuta nada por sí solo."
    },
    "quick-links": {
      "title": "Enlaces rápidos",
      "nav": "Enlaces rápidos",
      "lede": "Las páginas y las salas que existen para este proyecto. No hay una pantalla para pedir prestado, ni una pantalla para prestar, ni un lugar donde depositar fondos.",
      "note": "Los mercados, las liquidaciones, las subastas de reservas, los programas de incentivos y los tramos de precio no forman parte de {brand}. Si una página le pide depositar o comprar un token, no es este proyecto."
    },
    "glossary": {
      "title": "Glosario",
      "nav": "Glosario",
      "lede": "Definiciones breves. Coinciden con la página de inicio y dejan fuera lo que este proyecto no hace.",
      "note": "Las definiciones están simplificadas y pueden no ser una especificación completa.",
      "civic": {
        "term": "Votación cívica",
        "def": "Una persona, un voto, con registro y voto secreto."
      },
      "signal": {
        "term": "Señal con token",
        "def": "Una encuesta consultiva ponderada por un ERC-20 en un bloque finalizado de Ethereum. No hay registro, y lo que elige cada persona sigue siendo público. No usa la L2 cívica."
      },
      "poll": {
        "term": "Encuesta",
        "def": "Una contienda cuyos votos cuenta el sitio. Publica los recuentos por opción y la participación hora a hora, con retraso, después de un umbral."
      },
      "vote": {
        "term": "Votación",
        "def": "Una votación cívica: una contienda que se cuenta en Ethereum. Nadie ve cómo va antes de que termine, y lo único que se abre es su total."
      },
      "roll": {
        "term": "Padrón",
        "def": "Las personas que pueden votar en una elección, como números. No contiene nombres, direcciones de cartera ni números de documento."
      },
      "commitment": {
        "term": "Entrada en el padrón",
        "def": "Un número que el dispositivo del propio votante crea para una elección. No es una dirección de cartera ni un número de documento, y en otra elección la misma persona tiene otro."
      },
      "revote": {
        "term": "Votar de nuevo",
        "def": "No es posible en una votación cívica: cada persona tiene una boleta, y es definitiva. Una encuesta puede permitirlo, si el sitio lo eligió así antes del inicio. Entonces cuenta la última boleta."
      },
      "gate": {
        "term": "Umbral",
        "def": "En una encuesta, los recuentos por opción permanecen ocultos hasta que 100 votantes hayan emitido su primera boleta, o llegue el fin programado, lo que ocurra primero."
      },
      "block": {
        "term": "Bloque horario",
        "def": "Un tramo publicado de los recuentos por opción de una encuesta. Una hora con menos de 10 boletas se fusiona hacia adelante hasta que un bloque tenga al menos 10. Un bloque publicado está diseñado para quedarse tal como se publicó."
      },
      "receipt": {
        "term": "Recibo",
        "def": "Muestra que una boleta fue aceptada. No muestra cómo votó usted."
      },
      "guardian": {
        "term": "Guardián",
        "def": "Alguien que tiene una parte de la clave de una votación cívica. Varios guardianes juntos abren el total cuando termina, y Ethereum no acepta nada más que un total con una prueba. El operador no tiene ninguna parte de la clave."
      },
      "l2": {
        "term": "L2 cívica",
        "def": "Lo que un grupo ejecuta para sus propias votaciones cívicas: un operador que recibe boletas cifradas, las suma y las lleva a Ethereum con una prueba. No es una cadena de propósito general."
      },
      "uuid": {
        "term": "Probador",
        "def": "El programa que demuestra que las boletas cifradas se sumaron correctamente. Funciona en el servidor del grupo o, para votaciones más grandes, en una máquina Linux aparte. Nunca ve cómo votó nadie."
      },
      "mock": {
        "term": "Cadena de práctica",
        "def": "Una pequeña cadena que viene con cada nodo, para hacer pruebas. Su contrato le cree al nodo, y las páginas lo dicen en cada votación de ese tipo."
      }
    },
    "general": {
      "title": "Cuestiones generales",
      "nav": "Cuestiones generales",
      "lede": "Qué es el proyecto, qué cuesta y qué se niega a afirmar.",
      "what": {
        "q": "¿Qué es {brand}?",
        "a": "Un sistema de votación de código abierto y sin fines de lucro que cualquier grupo puede ejecutar por sí mismo. Las pruebas de conocimiento cero muestran que solo han votado personas que están en el padrón, una vez cada una, y que el total es la suma de sus boletas. Lo que elige cada persona nunca se publica. Nadie ajeno al proyecto lo ha auditado todavía."
      },
      "features": {
        "q": "¿Cuáles son las funciones principales?",
        "a": "Autoalojamiento en el que todo se elige en el navegador, y una persona, un voto en una votación cívica que Ethereum comprueba. Encuestas que muestran cómo van hora a hora, después de un umbral. Aparte, una señal consultiva con token que no es un voto secreto. Motivos públicos cuando se rechaza a alguien. Recibos que no muestran cómo votó usted. Diez idiomas. Una licencia AGPL, ninguna tarifa para quien vota y ningún token de producto."
      },
      "who": {
        "q": "¿Para quién es?",
        "a": "Cualquier órgano que necesite un padrón, una boleta y un resultado que la gente pueda comprobar: ciudades, condados, sindicatos, cooperativas, consejos, escuelas, clubes y observadores."
      },
      "fees": {
        "q": "¿Cuáles son las tarifas?",
        "a": "A quien vota no se le cobra. No hay depósito, no hay comisión de apertura y no hay interés. Quien aloja paga sus propios servidores. En la L2 cívica, la clave de Ethereum del operador, con fondos mínimos, paga el envío de los lotes. En una señal con token, firmar una boleta es gratis. Delegar ese token es la transacción que cuesta gas."
      },
      "audit": {
        "q": "¿Se ha auditado?",
        "a": "No. Nadie ajeno al proyecto lo ha auditado todavía. El código es público bajo AGPL-3.0-or-later. Hasta entonces, las votaciones cívicas funcionan solo en una cadena de práctica o en una red de pruebas. No hay un programa de pago de recompensas por fallos."
      },
      "down": {
        "q": "¿Qué pasa si este sitio web cae?",
        "a": "Este sitio web solo explica el proyecto. La elección de un grupo se ejecuta en el nodo que ese grupo aloja. El software es de código abierto, así que otra persona puede servir las mismas páginas desde el repositorio. Un nodo también puede quedarse en una red privada."
      },
      "admin": {
        "q": "¿Alguien controla todas las elecciones?",
        "a": "No. Cada grupo ejecuta su propio nodo y es dueño de su padrón. Las autoridades de ese nodo crean votaciones, aprueban a personas y anotan un motivo público cuando rechazan a alguien. Nada de eso es una puerta trasera que muestre lo que eligió la gente, y en una votación cívica ninguna de ellas puede cambiar el resultado."
      }
    },
    "elections": {
      "title": "Elecciones",
      "nav": "Elecciones",
      "lede": "Una contienda con un padrón y una boleta. No un fondo de liquidez.",
      "what": {
        "q": "¿Qué es una elección aquí?",
        "a": "Una contienda con un padrón, una boleta y un resultado publicado. Quien la crea elige entre una encuesta y una votación cívica. Una vez que la gente vota, ya nada de ella puede cambiar."
      },
      "many": {
        "q": "¿Un nodo puede ejecutar muchas elecciones?",
        "a": "Sí. Una L2 cívica puede contener cualquier número de elecciones. Cualquiera puede ejecutar una L2 cívica, y no hay límite de cuántas existen."
      },
      "id": {
        "q": "¿Cómo se identifica una elección?",
        "a": "Por un número propio en el sitio. Una votación cívica tiene además un número en el contrato compartido, bajo el número de la L2 del grupo, así que dos grupos no comparten un registro solo por usar el mismo nombre."
      },
      "districts": {
        "q": "¿Los distritos pueden anidarse?",
        "a": "Sí. Una ciudad, un condado o un distrito puede ejecutar elecciones y referendos con distritos anidados, medidas y artículos. Esa estructura vive en el padrón del grupo. No es una cadena aparte."
      }
    },
    "registration": {
      "title": "Registro",
      "nav": "Registro",
      "lede": "Unirse a un padrón. No se deposita nada y no se presta nada.",
      "join": {
        "q": "¿Cómo participa alguien en una votación cívica?",
        "a": "Se registra con una passkey o con un código por correo; un sitio también puede ofrecer carteras de Ethereum. Una autoridad aprueba su solicitud. Registrarse para una elección no apunta a la persona a todas las contiendas del nodo."
      },
      "stored": {
        "q": "¿Qué se guarda en el padrón?",
        "a": "Un número que ha creado el dispositivo del propio votante para esta elección. No un nombre, ni una dirección de cartera, ni un número de documento."
      },
      "deposit": {
        "q": "¿El registro es un depósito?",
        "a": "No. No se bloquea, no se custodia ni se presta nada de valor. No hay garantía ni tramo de precio."
      },
      "token": {
        "q": "¿Un saldo de token me pone en el padrón?",
        "a": "No en una votación cívica. Una señal con token es aparte: tener el ERC-20 elegido en un bloque finalizado es la credencial, no hay registro y lo que elige cada persona sigue siendo público."
      }
    },
    "ballots": {
      "title": "Boletas",
      "nav": "Boletas",
      "lede": "Marcar una opción y demostrar que se le permitió marcarla.",
      "cast": {
        "q": "¿Cómo se emite una boleta?",
        "a": "El votante marca una opción. Su propio dispositivo sella la boleta, demuestra que es válida y que viene de alguien que está en el padrón, y la envía sin nombre. A quien vota no se le cobra nada por ello."
      },
      "change": {
        "q": "¿Puedo cambiar mi voto?",
        "a": "En una votación cívica, no: cada persona tiene una boleta, y es definitiva. Una encuesta puede permitirlo, si el sitio lo eligió así antes del inicio. Entonces cuenta la última boleta."
      },
      "proof": {
        "q": "¿Qué muestra la prueba?",
        "a": "Que la boleta viene de alguien que está en el padrón y aún no ha votado, y que está bien formada. No muestra quién es ni qué opción se marcó. Ethereum no acepta nada sin ella."
      },
      "back": {
        "q": "¿Qué recibo de vuelta?",
        "a": "Un recibo que muestra que su boleta está ahí. No muestra cómo votó usted."
      }
    },
    "polls": {
      "title": "Encuestas",
      "nav": "Encuestas",
      "lede": "Una contienda cuyos votos cuenta el sitio y que puede mostrar cómo va hora a hora, después de un umbral.",
      "what": {
        "q": "¿Qué es una encuesta?",
        "a": "Una contienda cuyos votos cuenta el sitio. Publica los recuentos por opción y la participación hora a hora, con retraso, después de un umbral. Se crea más rápido que una votación cívica, y su privacidad es más débil: el sitio podría abrir una boleta individual, aunque la boleta no dice de quién es."
      },
      "when": {
        "q": "¿Cuándo aparecen los recuentos por opción?",
        "a": "Cuando 100 votantes hayan emitido su primera boleta, o al llegar el fin programado, lo que ocurra primero. Cada hora se publica 30 minutos después de cerrarse."
      },
      "small": {
        "q": "¿Qué pasa si una hora es pequeña?",
        "a": "Una hora con menos de 10 boletas se fusiona hacia adelante hasta que un bloque tenga al menos 10."
      },
      "blocks": {
        "q": "¿Cambian los bloques horarios publicados?",
        "a": "No. Si se permite votar de nuevo, los cambios de boleta se ven solo en el recuento final."
      }
    },
    "votes": {
      "title": "Votaciones",
      "nav": "Votaciones",
      "lede": "Una votación cívica: se cuenta en Ethereum y queda sellada hasta que termina.",
      "what": {
        "q": "¿Qué es una votación?",
        "a": "Una votación cívica. Nadie ve cómo va antes de que termine, ni siquiera quien administra el sitio. Entonces solo se abre el total, y Ethereum verifica una prueba de él."
      },
      "read": {
        "q": "¿Cuándo se puede leer lo que se votó?",
        "a": "Al terminar, y solo el total. Cada guardián crea una parte de la clave en su propio navegador, y la clave completa nunca está en un solo lugar. Varios guardianes juntos abren el total. El operador no tiene ninguna parte de la clave. Con demasiado pocas boletas, el total queda cerrado para siempre."
      },
      "why": {
        "q": "¿Por qué elegir una votación en lugar de una encuesta?",
        "a": "Cuando la decisión es importante, o cuando un recuento en curso añadiría presión. Nadie tiene que creer a quien administra el sitio: un recuento incorrecto no tiene prueba."
      },
      "rank": {
        "q": "¿Una votación puede ser por orden de preferencia?",
        "a": "Una votación cívica, no: admite una sola respuesta por pregunta. El voto por orden de preferencia está disponible en las encuestas."
      }
    },
    "results": {
      "title": "Resultados",
      "nav": "Resultados",
      "lede": "Qué se ve mientras una contienda está abierta y qué se publica después del cierre.",
      "open": {
        "q": "¿Qué se publica mientras una contienda está abierta?",
        "a": "En una votación cívica, nada sobre cómo va. Cuántas boletas hay en Ethereum se puede leer allí. Una encuesta publica la participación hora a hora, y los recuentos por opción cuando 100 votantes hayan emitido su primera boleta o llegue el fin programado, lo que ocurra primero."
      },
      "deadline": {
        "q": "¿Qué ocurre cuando termina?",
        "a": "No se aceptan más boletas. El último lote de una votación cívica pasa a Ethereum. Después los guardianes abren sus partes y, en cuanto lo han hecho suficientes, Ethereum verifica una prueba del total. Una encuesta la cuenta el sitio."
      },
      "extra": {
        "q": "¿Qué pasa si desaparece un operador o un guardián?",
        "a": "Cualquiera puede continuar en lugar de un operador, con lo que hay en Ethereum. Una votación necesita solo a algunos de sus guardianes, por ejemplo tres de cinco. Si acuden demasiado pocos, el resultado queda cerrado."
      },
      "execute": {
        "q": "¿El recuento pone en práctica la decisión?",
        "a": "No. Que se apruebe algo en una votación nunca ejecuta nada por sí solo. Los resultados se pueden comprobar. Actuar sobre ellos queda en manos de la gente."
      },
      "check": {
        "q": "¿Cómo puede comprobarlo alguien de fuera?",
        "a": "En una votación cívica, Ethereum ha verificado una prueba de cada lote de boletas y del resultado. Cualquiera puede comprobar allí que es la votación que han firmado los guardianes, con un pequeño programa de código abierto y sin preguntar al sitio. El resultado de una encuesta viene con una prueba que comprueba el navegador."
      }
    },
    "privacy": {
      "title": "Privacidad",
      "nav": "Privacidad",
      "lede": "Lo secreto es qué elige cada persona. Lo público es el proceso.",
      "private": {
        "q": "¿Qué está diseñado para seguir en privado?",
        "a": "Lo que ha elegido cada persona. La boleta se sella en el dispositivo del propio votante, y en una votación cívica nunca se abre una boleta individual. Tampoco se sabe quién ha emitido cada boleta. Los recibos no muestran cómo votó usted."
      },
      "public": {
        "q": "¿Qué es público?",
        "a": "Cuántas personas fueron aprobadas o rechazadas, y por qué. El padrón de una votación cívica, como números sin nombres. Las preguntas, los horarios y el resultado con su prueba. Una encuesta publica además la participación y los recuentos por opción hora a hora, después de un umbral."
      },
      "delay": {
        "q": "¿Por qué esperar para publicar la participación?",
        "a": "Para que nadie pueda relacionar a una persona que sale de un lugar de votación con un número que sube en ese momento. El retraso es el calendario horario. Los recuentos no llevan relleno."
      },
      "signal": {
        "q": "¿Una señal con token es privada?",
        "a": "No. En una señal con token, lo que elige cada persona sigue siendo público. Para votar en secreto están las votaciones cívicas."
      }
    },
    "officers": {
      "title": "Autoridades",
      "nav": "Autoridades",
      "lede": "El grupo que aloja el nodo es dueño del padrón. Las autoridades tienen tareas, no una clave maestra.",
      "who": {
        "q": "¿Quién opera un nodo?",
        "a": "El grupo que lo aloja. Es dueño del nodo, del padrón y del registro. No hace falta una cuenta de proveedor para empezar, y no hay dependencia de un proveedor."
      },
      "jobs": {
        "q": "¿Qué hacen las autoridades?",
        "a": "Crean la votación, invitan a los guardianes, aprueban a personas y anotan un motivo público cuando rechazan o quitan a alguien. Pueden cancelar una votación antes de que empiece. Quien aloja también puede publicar sus propias páginas."
      },
      "read": {
        "q": "¿Puede una autoridad leer cómo votó la gente?",
        "a": "En una votación cívica, no: las boletas se sellan con la clave de los guardianes, y el operador no tiene ninguna parte de ella. Solo varios guardianes junto con el operador podrían abrir boletas individuales, y estas no dicen de quién son. En una encuesta, la clave la tiene el sitio."
      }
    },
    "dq": {
      "title": "Inhabilitación",
      "nav": "Inhabilitación",
      "lede": "Inhabilitar a alguien es un cambio público y codificado. No es una marca silenciosa.",
      "why": {
        "q": "¿Por qué se puede inhabilitar a una persona registrada?",
        "a": "Registrarse no es lo mismo que poder votar. Una autoridad puede inhabilitar a alguien con un código de motivo declarado, por ejemplo no tener la edad, no ser residente, un duplicado o una orden judicial. El código es público para que una depuración no pueda ocultarse."
      },
      "evidence": {
        "q": "¿Adónde va la evidencia?",
        "a": "La evidencia personal queda fuera de la cadena y fuera de las páginas públicas. El registro público es el código de motivo y un hash de la evidencia, para que una revisión posterior pueda cotejar un archivo sellado con lo que se anotó."
      },
      "barred": {
        "q": "¿Puede votar de todos modos una persona inhabilitada?",
        "a": "No. Solo las personas que están en el padrón pueden crear una prueba válida, y Ethereum no acepta ninguna boleta sin ella. Un padrón es definitivo poco antes del inicio."
      }
    },
    "receipts": {
      "title": "Recibos",
      "nav": "Recibos",
      "lede": "Muestra que su boleta está ahí. No muestra la opción que marcó.",
      "what": {
        "q": "¿Qué hay en un recibo?",
        "a": "Números que muestran que una boleta fue aceptada. Bastan para buscarla, pero no dicen qué opción se marcó. Si una pantalla dice qué opción eligió usted, eso es un fallo."
      },
      "check": {
        "q": "¿Cómo compruebo que se contó?",
        "a": "En el nodo que organizó la votación, abra la página de recibos y pegue el recibo, o use el archivo que le dio el nodo. La página dice si esa boleta fue aceptada. No muestra cómo votó nadie."
      },
      "pressure": {
        "q": "¿Alguien puede exigir mi recibo como prueba de lo que elegí?",
        "a": "Un recibo no muestra cómo votó usted, así que no puede satisfacer a quien exige una prueba de lo que eligió. Pero ningún software puede proteger a una persona a la que vigilan mientras vota, ni detener a quien quiera mostrar lo que sabe su propio dispositivo."
      }
    },
    "token": {
      "title": "No es un token",
      "nav": "No es un token",
      "lede": "No hay un token del proyecto, no hay recompensa por votar y no hay nada que depositar.",
      "product": {
        "q": "¿Hay un token de {brand}?",
        "a": "No. No hay token de producto, no hay nivel de pago y no hay recompensa por votar. La licencia es AGPL-3.0-or-later. El repositorio no es una forma de ganar dinero."
      },
      "signal": {
        "q": "Entonces, ¿qué es una señal con token?",
        "a": "Un modo consultivo opcional en la red principal de Ethereum. Quien aloja elige un ERC-20 ya existente. El peso sale de ese token en un bloque finalizado. Allí se lee el poder de voto delegado. No es un voto secreto, no usa el padrón cívico y el resultado no ejecuta nada."
      },
      "markets": {
        "q": "¿Hay programas de incentivos o fondos de liquidez?",
        "a": "No. No hay nada que depositar, prestar, pedir prestado, liquidar ni subastar. No envíe fondos a quien anuncie una venta de tokens con este nombre."
      }
    },
    "community": {
      "title": "Comunidad",
      "nav": "Comunidad",
      "lede": "Un foro y un repositorio público. No una ronda de subvenciones.",
      "talk": {
        "q": "¿Dónde habla la gente?",
        "a": "En el foro de la comunidad. Los grupos conversan sobre usos reales, cómo ejecutar un nodo y qué construir después."
      },
      "grants": {
        "q": "¿Hay un programa de subvenciones?",
        "a": "No hay subvenciones en tokens ni una votación de financiación. La contribución es la habitual del código abierto: leer el código, abrir una incidencia o enviar un parche."
      },
      "help": {
        "q": "¿Pueden ayudar a un grupo a ponerse en marcha?",
        "a": "Sí. Puede contratar al proyecto para una implementación local. Use la dirección de correo del pie del sitio."
      }
    },
    "runs": {
      "title": "Dónde se ejecuta",
      "nav": "Dónde se ejecuta",
      "lede": "Las votaciones cívicas se cuentan en Ethereum. No hay un puente entre mercados de préstamo, porque no hay mercados de préstamo.",
      "land": {
        "q": "¿Dónde llegan las boletas cívicas?",
        "a": "A la L2 propia del grupo, que las lleva por lotes, cada uno con una prueba, a un contrato compartido en Ethereum. Así, el resultado sobrevive a cualquier operador. No es una cadena de propósito general ni un puente para depósitos."
      },
      "signal": {
        "q": "¿Dónde llegan las señales con token?",
        "a": "Solo en la red principal de Ethereum. Ese modo necesita un RPC de la red principal de Ethereum. No usa la L2 cívica."
      },
      "addresses": {
        "q": "¿Dónde está el contrato?",
        "a": "Un solo contrato servirá a todos. Todavía no está en la red principal de Ethereum, porque no ha sido auditado. Su dirección se publicará en esta página, en el README del repositorio y en una versión firmada. Compare al menos dos de estas fuentes antes de fiarse de una dirección."
      },
      "rebuild": {
        "q": "¿Qué pasa si desaparece un nodo?",
        "a": "Los resultados que ya tiene Ethereum se quedan allí. Una votación en curso la puede continuar otra persona, con lo que hay en Ethereum; solo se pierden las boletas que aún no habían llegado allí. Las encuestas están en el servidor del propio grupo, así que este debería guardar copias de seguridad."
      }
    },
    "fits": {
      "title": "Cómo encaja",
      "nav": "Cómo encaja",
      "lede": "Muchas L2 cívicas independientes. Un contrato compartido en Ethereum.",
      "picture": {
        "q": "¿Cuál es el panorama?",
        "a": "Cualquiera puede ejecutar una L2 cívica, y no hay límite de cuántas existen. Cada L2 puede contener cualquier número de elecciones. Todas llevan sus lotes a un contrato compartido, en el que cada L2 tiene su propio número y ninguna puede tocar a otra."
      },
      "inside": {
        "q": "¿Qué ocurre dentro de una L2?",
        "a": "Quien vota lo hace gratis, en su propio dispositivo. El operador reúne las boletas cifradas en lotes, las suma y demuestra que lo hizo correctamente. Ethereum verifica cada prueba y guarda las sumas cifradas. Al terminar, los guardianes abren solo el total, y Ethereum también lo comprueba."
      },
      "drawing": {
        "q": "¿Dónde está el diagrama?",
        "a": "La página de inicio lo dibuja: una vista macro de muchas L2, una vista L2 de un equipo electoral y el recorrido de una boleta en una votación cívica."
      }
    },
    "roadmap": {
      "title": "Hoja de ruta",
      "nav": "Hoja de ruta",
      "lede": "Qué es cierto hoy, y qué no empezará a hacer más adelante un resultado.",
      "today": {
        "q": "¿Qué es cierto hoy?",
        "a": "Puede instalar un nodo, configurarlo en el navegador y organizar con él encuestas y votaciones cívicas, en una cadena de práctica o en una red de pruebas. En una red de pruebas cada recuento puede llevar su prueba; la cadena de práctica cree al nodo. Nada ha sido auditado por terceros. No lo use hoy para una elección vinculante."
      },
      "proving": {
        "q": "¿Qué hace falta antes de una elección vinculante?",
        "a": "Una auditoría hecha por profesionales, primero de los circuitos, y después el contrato compartido en la red principal de Ethereum. Hasta entonces, un nodo no puede elegir la red principal para votaciones cívicas. No hace falta ninguna ceremonia de configuración de confianza: las pruebas prescinden de ella."
      },
      "never": {
        "q": "¿Qué no hará un resultado?",
        "a": "No se ejecutará por sí solo. El recuento es evidencia. Actuar sobre él queda en manos de la gente. El proyecto tampoco añadirá un token de producto ni una tarifa para quien vota."
      }
    },
    "builder": {
      "title": "Kit para construir",
      "nav": "Kit para construir",
      "lede": "El repositorio es el kit de partida. Bifúrquelo y conserve la etiqueta de sin fines de lucro.",
      "repo": {
        "q": "¿Qué hay en el repositorio?",
        "a": "El nodo, el operador de la L2, el probador, los contratos y lo que se ejecuta en los dispositivos de los votantes, todo junto, bajo AGPL-3.0-or-later. Un grupo no debe depender de una compilación privada de un proveedor. Bifúrquelo y conserve la etiqueta de sin fines de lucro."
      },
      "read": {
        "q": "¿Qué debo leer primero?",
        "a": "El README en la raíz del repositorio y después las guías de autoalojamiento. Cada nodo en marcha sirve esas guías en /docs."
      },
      "agpl": {
        "q": "¿Qué pide la AGPL a quien aloja?",
        "a": "Si ejecuta un nodo modificado como servicio de red, ofrezca el código fuente correspondiente a quienes usan ese servicio."
      }
    }
  }
};
