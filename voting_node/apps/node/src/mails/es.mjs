// NOT FOR PROFIT — civic public good, not a commercial product.

export default {
  'mail.signInCode.subject': '{brand}: su código para iniciar sesión',
  'mail.signInCode.body': `Su código para {brand}:

{code}

Funciona durante {minutes} minutos. Si usted no intentó iniciar sesión, ignore este mensaje.`,

  'mail.pinReset.subject': '{brand}: código para un nuevo PIN de voto',
  'mail.pinReset.body': `Su código para definir un nuevo PIN de voto:

{code}

Funciona durante {minutes} minutos. Si usted no lo pidió, ignore este mensaje.`,

  'mail.lostDevice.subject': '{brand}: código para reemplazar un dispositivo perdido',
  'mail.lostDevice.body': `Su código para reemplazar un dispositivo perdido en la votación «{election}»:

{code}

Funciona durante {minutes} minutos. La oficina electoral todavía tiene que aprobar el cambio.

Si usted no lo pidió, ignore este mensaje y avise a la oficina electoral.`,

  'mail.termsCopy.subject': '{brand}: los Términos de uso que usted aceptó',
  'mail.termsCopy.body': `Los Términos de uso que usted aceptó van adjuntos en PDF: versión {version}, del {date}. Conserve este mensaje si quiere poder mostrar más adelante qué aceptó.

[Leerlos en el sitio]({url})

Si usted no los aceptó, ignore este mensaje.`,

  'mail.termsUpdated.subject': '{brand}: los Términos de uso han cambiado',
  'mail.termsUpdated.body': `Los Términos de uso de {brand} han cambiado. El texto nuevo va adjunto en PDF: versión {version}, del {date}.

{changes}

[Leer los nuevos Términos]({url})

Recibe este mensaje una vez por cada cambio.`,

  'mail.receipt.subject': '{brand}: su recibo de voto',
  'mail.receipt.body': `Usted pidió una copia de su recibo de voto de «{election}». Muestra que votó, no cómo.

{receipt}

Péguelo en la página de abajo para ver que la boleta fue aceptada o para obtener el recibo en PDF.

[Comprobar el recibo]({url})

Quien tenga este recibo puede hacer lo mismo. Borre este mensaje si no lo necesita.`,

  'mail.outcome.subject': '{brand}: el resultado de «{election}»',
  'mail.outcome.body': `La votación «{election}» ha terminado. El resultado oficial va adjunto en PDF.

Empezó el {opened} y terminó el {closed}. Boletas aceptadas: {ballots}.

[Comprobar que el PDF es auténtico]({url})

Recibe este mensaje porque pidió el resultado de esta votación. En «Mi escritorio» puede desactivarlo.`,

  'mail.rollInvitation.subject': '{brand}: regístrese para «{election}»',
  'mail.rollInvitation.body': `Usted está en la lista de personas que pueden votar en «{election}».

Inicie sesión con esta dirección de correo y pida su registro. Como está en la lista, nadie tiene que aprobarlo.

[Registrarme]({url})

El registro se cierra el {closes}.`,

  'mail.guardianInvitation.subject': '{brand}: ¿quiere ser guardián de «{election}»?',
  'mail.guardianInvitation.body': `Le invitamos a ser guardián de la votación «{election}» ({seat}).

Los guardianes tienen la clave que abre el total al final. Ningún guardián puede abrirlo solo, y nadie puede ver una boleta individual. Cada paso le lleva unos minutos en su navegador.

[Aceptar la invitación]({url})

{deadlines}

La invitación vale durante {days} días. Si no la esperaba, ignore este mensaje.`,

  'mail.apiKey.subject': '{brand}: una nueva clave de API en su cuenta',
  'mail.apiKey.body': `Hola, {name}:

Se ha creado una clave de API en su cuenta de {brand}. La clave en sí no está en este mensaje, y no se puede volver a mostrar.

{key}

[Ver sus claves]({profileUrl})

Si usted no creó esta clave, otra persona puede actuar en su nombre. Inicie sesión, revóquela y escriba a soporte lo antes posible.

[Escribir a soporte]({supportUrl})`,

  'mail.role.subject': '{brand}: ahora tiene el cargo de {role}',
  'mail.role.body': `Hola, {name}:

Ahora tiene el cargo de {role} en {brand}.

{scope}

{duties}

[Abrir su lugar de trabajo]({url})

Se lo concedió {grantedBy}.`,
  'mail.role.platform_super_admin': 'Usted administra este sitio: su configuración, su aspecto y quién puede administrarlo. Trátelo como algo que el público le ha confiado.',
  'mail.role.platform_admin': 'Usted aprueba al personal electoral, crea jurisdicciones y concede cargos, como los de secretario electoral y registrador.',
  'mail.role.election_staff': 'Usted añade a una votación registros externos que pueden avisar de que alguien no puede votar, por ejemplo por su edad o porque ha fallecido. Lo que dicen se comprueba y nunca se guarda junto con una boleta o un recibo.',
  'mail.role.clerk': 'Usted crea votaciones y encuestas para su jurisdicción y cierra sus padrones.',
  'mail.role.registrar': 'Usted aprueba quién puede votar y lo pone en el padrón.',
  'mail.role.disqualification_officer': 'Usted quita a personas del padrón, siempre con un motivo público. Nada se borra en silencio.',
  'mail.role.tally_operator': 'Usted publica los recuentos cuando la votación ha terminado.',

  // Sentences that the program adds, whatever the words above say.
  'mail.fixed.neverAsk': "Nadie de {brand} le pedirá nunca este código.",
  'mail.fixed.nobodyAsks': "Nadie tiene derecho a preguntarle cómo votó, y este sitio nunca lo hace.",
  'mail.fixed.guardianKey': "Su clave secreta se crea en su navegador y se queda ahí. No se la envíe nunca a nadie, y guarde su archivo de respaldo en un lugar seguro.",
  'mail.fixed.notAReceipt': "Este mensaje no es un recibo de voto. Cómo votó alguien nunca aparece en un correo.",
  'mail.fixed.nfp': "SIN FINES DE LUCRO — bien público cívico. No es un producto comercial.",
};
