// NOT FOR PROFIT — civic public good, not a commercial product.

export default {
  'mail.signInCode.subject': '{brand}: ang code mo sa pag-sign in',
  'mail.signInCode.body': `Ang code mo para sa {brand}:

{code}

Gumagana ito sa loob ng {minutes} minuto. Kung hindi mo sinubukang mag-sign in, balewalain ang mensaheng ito.`,

  'mail.pinReset.subject': '{brand}: code para sa bagong PIN sa pagboto',
  'mail.pinReset.body': `Ang code mo para makapagtakda ng bagong PIN sa pagboto:

{code}

Gumagana ito sa loob ng {minutes} minuto. Kung hindi mo ito hiningi, balewalain ang mensaheng ito.`,

  'mail.lostDevice.subject': '{brand}: code para palitan ang nawalang device',
  'mail.lostDevice.body': `Ang code mo para palitan ang nawalang device para sa “{election}”:

{code}

Gumagana ito sa loob ng {minutes} minuto. Kailangan pa ring aprubahan ng isang opisyal ang pagbabago.

Kung hindi mo ito hiningi, balewalain ang mensaheng ito at sabihan ang tanggapan ng halalan.`,

  'mail.termsCopy.subject': '{brand}: ang Mga Tuntunin ng Paggamit na tinanggap mo',
  'mail.termsCopy.body': `Nakalakip bilang PDF ang Mga Tuntunin ng Paggamit na tinanggap mo: bersyon {version}, petsa {date}. Itago ang mensaheng ito kung gusto mong maipakita balang araw kung ano ang sinang-ayunan mo.

[Basahin ang mga ito sa site]({url})

Kung hindi mo tinanggap ang mga ito, balewalain ang mensaheng ito.`,

  'mail.termsUpdated.subject': '{brand}: nagbago ang Mga Tuntunin ng Paggamit',
  'mail.termsUpdated.body': `Nagbago ang Mga Tuntunin ng Paggamit ng {brand}. Nakalakip bilang PDF ang bagong teksto: bersyon {version}, petsa {date}.

{changes}

[Basahin ang bagong mga tuntunin]({url})

Isang beses mo lang matatanggap ang mensaheng ito sa bawat pagbabago.`,

  'mail.receipt.subject': '{brand}: ang resibo ng boto mo',
  'mail.receipt.body': `Humiling ka ng kopya ng resibo ng boto mo sa “{election}”. Ipinapakita nitong bumoto ka, hindi kung paano.

{receipt}

I-paste ito sa pahina sa ibaba para makitang tinanggap ang balota, o para makuha ang resibo bilang PDF.

[Suriin ang resibo]({url})

Magagawa rin iyon ng sinumang may hawak ng resibong ito. Burahin ang mensaheng ito kung hindi mo na ito kailangan.`,

  'mail.outcome.subject': '{brand}: ang resulta ng “{election}”',
  'mail.outcome.body': `Tapos na ang botohan sa “{election}”. Nakalakip bilang PDF ang opisyal na resulta.

Nagsimula ito noong {opened} at natapos noong {closed}. Mga tinanggap na balota: {ballots}.

[Suriin kung tunay ang PDF]({url})

Natanggap mo ito dahil hiniling mo ang resulta ng botohang ito. Maaari mo itong ihinto sa “Aking mesa”.`,

  'mail.rollInvitation.subject': '{brand}: magrehistro para sa “{election}”',
  'mail.rollInvitation.body': `Nasa listahan ka ng mga maaaring bumoto sa “{election}”.

Mag-sign in gamit ang email address na ito at hilinging mairehistro ka. Dahil nasa listahan ka, hindi na ito kailangang aprubahan ng sinuman.

[Magrehistro]({url})

Magsasara ang rehistro sa {closes}.`,

  'mail.guardianInvitation.subject': '{brand}: papayag ka bang maging tagapangalaga ng “{election}”?',
  'mail.guardianInvitation.body': `Iniimbitahan kang maging tagapangalaga ng botohang “{election}” ({seat}).

Hawak ng mga tagapangalaga ang susi na nagbubukas ng kabuuan sa pagtatapos. Walang tagapangalaga ang makapagbubukas nito nang mag-isa, at walang makakakita ng kahit isang balota. Ilang minuto lang ang bawat hakbang sa browser mo.

[Tanggapin ang imbitasyon]({url})

{deadlines}

Gumagana ang imbitasyon sa loob ng {days} araw. Kung hindi mo ito inaasahan, balewalain ang mensaheng ito.`,

  'mail.apiKey.subject': '{brand}: isang bagong API key sa account mo',
  'mail.apiKey.body': `Kumusta {name},

May ginawang API key sa {brand} account mo. Wala sa mensaheng ito ang mismong susi, at hindi na ito maipapakita ulit.

{key}

[Tingnan ang mga susi mo]({profileUrl})

Kung hindi ikaw ang gumawa ng susing ito, may ibang taong makakakilos sa pangalan mo. Mag-sign in, bawiin ito, at makipag-ugnayan sa suporta sa lalong madaling panahon.

[Makipag-ugnayan sa suporta]({supportUrl})`,

  'mail.role.subject': '{brand}: isa ka nang {role}',
  'mail.role.body': `Kumusta {name},

Isa ka nang {role} sa {brand}.

{scope}

{duties}

[Buksan ang pahina ng gawain mo]({url})

Ibinigay ito ni {grantedBy}.`,
  'mail.role.platform_super_admin': 'Ikaw ang nagpapatakbo ng site na ito: ang mga setting nito, ang itsura nito, at kung sino ang maaaring mangasiwa rito. Ituring itong tiwala ng publiko.',
  'mail.role.platform_admin': 'Inaaprubahan mo ang mga kawani ng halalan, gumagawa ka ng mga organisasyon, at nagbibigay ka ng mga tungkuling gaya ng clerk at registrar.',
  'mail.role.election_staff': 'Nagdaragdag ka sa isang halalan ng mga rehistro mula sa labas na maaaring tumutol sa isang botante, halimbawa dahil sa edad o pagkamatay. Sinusuri ang sinasabi ng mga ito, at hindi iyon kailanman itinatabi kasama ng balota o resibo.',
  'mail.role.clerk': 'Gumagawa ka ng mga botohan at poll para sa organisasyon mo, at isinasara mo ang mga listahan ng botante ng mga ito.',
  'mail.role.registrar': 'Inaaprubahan mo kung sino ang maaaring bumoto, at inilalagay mo sila sa listahan ng botante.',
  'mail.role.disqualification_officer': 'Nag-aalis ka ng mga tao sa listahan ng botante, at laging may pampublikong dahilan. Walang binubura nang palihim.',
  'mail.role.tally_operator': 'Inilalathala mo ang mga bilang kapag tapos na ang botohan.',

  // Sentences that the program adds, whatever the words above say.
  'mail.fixed.neverAsk': "Walang sinuman mula sa {brand} ang hihingi sa iyo ng code na ito kailanman.",
  'mail.fixed.nobodyAsks': "Walang may karapatang magtanong sa iyo kung paano ka bumoto, at hindi iyon kailanman itinatanong ng site na ito.",
  'mail.fixed.guardianKey': "Ginagawa sa browser mo ang lihim mong susi at nananatili ito roon. Huwag itong ipadala kaninuman kailanman, at itago sa ligtas na lugar ang backup file nito.",
  'mail.fixed.notAReceipt': "Hindi resibo ng boto ang mensaheng ito. Hindi kailanman nakasaad sa isang email kung paano bumoto ang sinuman.",
  'mail.fixed.nfp': "HINDI PARA SA TUBO — pampublikong kabutihang sibiko. Hindi komersyal na produkto.",
};
