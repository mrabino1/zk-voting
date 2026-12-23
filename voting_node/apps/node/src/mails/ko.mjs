// NOT FOR PROFIT — civic public good, not a commercial product.
// The words of the emails, in Korean. See en.mjs for what the signs mean.

export default {
  'mail.signInCode.subject': '{brand}: 로그인 코드',
  'mail.signInCode.body': `{brand}에서 사용할 코드:

{code}

이 코드는 {minutes}분 동안 유효합니다. 로그인을 시도하지 않았다면 이 메시지를 무시하세요.`,

  'mail.pinReset.subject': '{brand}: 새 투표 PIN을 설정하는 코드',
  'mail.pinReset.body': `새 투표 PIN을 설정하는 코드:

{code}

이 코드는 {minutes}분 동안 유효합니다. 코드를 요청하지 않았다면 이 메시지를 무시하세요.`,

  'mail.lostDevice.subject': '{brand}: 잃어버린 기기를 교체하는 코드',
  'mail.lostDevice.body': `“{election}” 투표에서 잃어버린 기기를 교체하는 코드:

{code}

이 코드는 {minutes}분 동안 유효합니다. 기기를 교체하려면 담당자의 승인도 받아야 합니다.

코드를 요청하지 않았다면 이 메시지를 무시하고 선거 사무소에 알리세요.`,

  'mail.termsCopy.subject': '{brand}: 동의하신 이용약관',
  'mail.termsCopy.body': `동의하신 이용약관을 PDF로 첨부합니다: 버전 {version}, {date}. 무엇에 동의했는지 나중에 보여 줄 수 있도록 하려면 이 메시지를 보관하세요.

[사이트에서 읽기]({url})

동의한 적이 없다면 이 메시지를 무시하세요.`,

  'mail.termsUpdated.subject': '{brand}: 이용약관이 바뀌었습니다',
  'mail.termsUpdated.body': `{brand}의 이용약관이 바뀌었습니다. 새 약관을 PDF로 첨부합니다: 버전 {version}, {date}.

{changes}

[새 약관 읽기]({url})

이 메시지는 약관이 바뀔 때마다 한 번만 보내 드립니다.`,

  'mail.receipt.subject': '{brand}: 투표 영수증',
  'mail.receipt.body': `“{election}” 투표 영수증의 사본을 요청하셨습니다. 이 영수증은 투표했다는 것을 보여 주며, 어떻게 투표했는지는 보여 주지 않습니다.

{receipt}

아래 페이지에 붙여 넣으면 투표지가 접수되었는지 확인하거나 영수증을 PDF로 받을 수 있습니다.

[영수증 확인]({url})

이 영수증을 가진 사람은 누구나 똑같이 할 수 있습니다. 필요 없다면 이 메시지를 삭제하세요.`,

  'mail.outcome.subject': '{brand}: “{election}” 결과',
  'mail.outcome.body': `“{election}” 투표가 끝났습니다. 공식 결과를 PDF로 첨부합니다.

투표는 {opened}에 시작되어 {closed}에 끝났습니다. 접수된 투표지: {ballots}장.

[PDF가 진본인지 확인]({url})

이 투표의 결과를 받겠다고 신청하셨기 때문에 이 메시지를 보내 드립니다. “내 데스크”에서 그만 받을 수 있습니다.`,

  'mail.rollInvitation.subject': '{brand}: “{election}”에 등록하세요',
  'mail.rollInvitation.body': `이 이메일 주소가 “{election}”에 투표할 수 있는 사람의 명단에 있습니다.

이 이메일 주소로 로그인해서 등록을 신청하세요. 명단에 있으므로 누구의 승인도 필요하지 않습니다.

[등록하기]({url})

등록은 {closes}에 마감됩니다.`,

  'mail.guardianInvitation.subject': '{brand}: “{election}”의 가디언이 되어 주시겠습니까?',
  'mail.guardianInvitation.body': `“{election}” 투표의 가디언으로 초대합니다({seat}).

가디언들은 투표가 끝났을 때 합계를 여는 키를 함께 보관합니다. 어느 가디언도 혼자서는 합계를 열 수 없고, 누구도 투표지 한 장 한 장을 볼 수 없습니다. 각 단계는 브라우저에서 몇 분이면 됩니다.

[초대 수락]({url})

{deadlines}

이 초대는 {days}일 동안 유효합니다. 예상하지 못한 초대라면 이 메시지를 무시하세요.`,

  'mail.apiKey.subject': '{brand}: 계정에 새 API 키가 생겼습니다',
  'mail.apiKey.body': `{name}님, 안녕하세요.

{brand} 계정에서 API 키가 만들어졌습니다. 키 자체는 이 메시지에 들어 있지 않으며, 다시 표시할 수도 없습니다.

{key}

[내 키 보기]({profileUrl})

직접 만든 키가 아니라면 다른 사람이 계정 주인 행세를 할 수 있습니다. 로그인해서 키를 폐기하고, 되도록 빨리 지원팀에 연락하세요.

[지원팀에 연락]({supportUrl})`,

  'mail.role.subject': '{brand}: 이제 {role} 역할을 맡으셨습니다',
  'mail.role.body': `{name}님, 안녕하세요.

이제 {brand}에서 {role} 역할을 맡으셨습니다.

{scope}

{duties}

[작업 페이지 열기]({url})

역할을 부여한 사람: {grantedBy}.`,
  'mail.role.platform_super_admin': '이 사이트를 운영합니다. 설정과 디자인, 그리고 누가 사이트를 관리할 수 있는지를 맡습니다. 공공이 맡긴 일로 여겨 주세요.',
  'mail.role.platform_admin': '선거 직원을 승인하고, 기관을 만들고, 서기나 등록관 같은 직책을 부여합니다.',
  'mail.role.election_staff': '나이나 사망 같은 이유로 유권자에게 이의를 제기할 수 있는 외부 등록 기관을 선거에 추가합니다. 그 기관의 의견은 확인을 거치며, 투표지나 영수증과 함께 저장되는 일은 절대 없습니다.',
  'mail.role.clerk': '담당 기관의 투표와 여론조사를 만들고, 그 선거인 명부를 마감합니다.',
  'mail.role.registrar': '누가 투표할 수 있는지 승인하고, 그 사람을 선거인 명부에 올립니다.',
  'mail.role.disqualification_officer': '선거인 명부에서 사람을 제외하며, 언제나 공개 사유를 밝힙니다. 아무것도 몰래 삭제되지 않습니다.',
  'mail.role.tally_operator': '투표가 끝나면 집계 결과를 발표합니다.',

  // Sentences that the program adds, whatever the words above say.
  'mail.fixed.neverAsk': "{brand}에서는 누구도 이 코드를 절대 묻지 않습니다.",
  'mail.fixed.nobodyAsks': "누구도 어떻게 투표했는지 물어서는 안 되며, 이 사이트는 절대 묻지 않습니다.",
  'mail.fixed.guardianKey': "비밀 키는 내 브라우저에서 만들어져 그곳에 남습니다. 절대 누구에게도 보내지 말고, 백업 파일을 안전하게 보관하세요.",
  'mail.fixed.notAReceipt': "이 메시지는 투표 영수증이 아닙니다. 누가 어떻게 투표했는지는 절대 이메일에 들어가지 않습니다.",
  'mail.fixed.nfp': "비영리 — 시민 공공재. 상업용 제품이 아닙니다.",
};
