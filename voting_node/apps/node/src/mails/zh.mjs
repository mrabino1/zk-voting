// NOT FOR PROFIT — civic public good, not a commercial product.
// The words of the emails, in Simplified Chinese. See en.mjs for what the signs mean.

export default {
  'mail.signInCode.subject': '{brand}：您的登录验证码',
  'mail.signInCode.body': `您在 {brand} 的验证码：

{code}

验证码在 {minutes} 分钟内有效。如果您没有尝试登录，请忽略本邮件。`,

  'mail.pinReset.subject': '{brand}：设置新投票 PIN 的验证码',
  'mail.pinReset.body': `您设置新投票 PIN 的验证码：

{code}

验证码在 {minutes} 分钟内有效。如果您没有索取过，请忽略本邮件。`,

  'mail.lostDevice.subject': '{brand}：更换丢失设备的验证码',
  'mail.lostDevice.body': `您为“{election}”更换丢失设备的验证码：

{code}

验证码在 {minutes} 分钟内有效。此更改仍需工作人员批准。

如果您没有索取过，请忽略本邮件，并告知选举办公室。`,

  'mail.termsCopy.subject': '{brand}：您已同意的使用条款',
  'mail.termsCopy.body': `您已同意的使用条款以 PDF 形式附在本邮件中：版本 {version}，{date}。如果您日后想证明自己同意了什么，请保留本邮件。

[在网站上阅读]({url})

如果您没有同意过这些条款，请忽略本邮件。`,

  'mail.termsUpdated.subject': '{brand}：使用条款已更改',
  'mail.termsUpdated.body': `{brand} 的使用条款已更改。新的内容以 PDF 形式附在本邮件中：版本 {version}，{date}。

{changes}

[阅读新的使用条款]({url})

每次更改，您只会收到一封这样的邮件。`,

  'mail.receipt.subject': '{brand}：您的投票收据',
  'mail.receipt.body': `您索取了“{election}”的投票收据副本。它表明您投了票，但不显示您投了什么。

{receipt}

请将它粘贴到下面的页面，即可确认选票已被接受，或获取 PDF 格式的收据。

[查验收据]({url})

任何持有这份收据的人都可以这样做。如果您不需要，请删除本邮件。`,

  'mail.outcome.subject': '{brand}：“{election}”的结果',
  'mail.outcome.body': `“{election}”的投票已结束。正式结果以 PDF 形式附在本邮件中。

投票于 {opened} 开始，于 {closed} 结束。已接受的选票：{ballots} 张。

[查验 PDF 是不是真的]({url})

您收到本邮件，是因为您要求接收本次投票的结果。您可以在“我的办公桌”中停止接收。`,

  'mail.rollInvitation.subject': '{brand}：请登记参加“{election}”',
  'mail.rollInvitation.body': `您在可以参加“{election}”投票的人员名单上。

请用这个电子邮件地址登录，并申请登记。因为您在名单上，所以不需要任何人批准。

[登记]({url})

登记于 {closes} 截止。`,

  'mail.guardianInvitation.subject': '{brand}：您愿意担任“{election}”的守护者吗？',
  'mail.guardianInvitation.body': `诚邀您担任“{election}”投票的守护者（{seat}）。

守护者共同保管在投票结束时打开总数的密钥。任何一位守护者都无法单独打开，也没有人能看到单张选票。每一步只需在您的浏览器中花几分钟。

[接受邀请]({url})

{deadlines}

邀请在 {days} 天内有效。如果您没有料到会收到这份邀请，请忽略本邮件。`,

  'mail.apiKey.subject': '{brand}：您的账户有一个新的 API 密钥',
  'mail.apiKey.body': `{name}，您好：

您的 {brand} 账户中生成了一个 API 密钥。密钥本身不在本邮件中，也无法再次显示。

{key}

[查看您的密钥]({profileUrl})

如果这个密钥不是您生成的，其他人就能以您的身份进行操作。请登录并撤销它，然后尽快联系支持人员。

[联系支持人员]({supportUrl})`,

  'mail.role.subject': '{brand}：您现在是 {role}',
  'mail.role.body': `{name}，您好：

您现在是 {brand} 的 {role}。

{scope}

{duties}

[打开您的工作页面]({url})

授予者：{grantedBy}。`,
  'mail.role.platform_super_admin': '您负责运营本网站：它的设置、外观，以及谁可以管理它。请把这视为公众的托付。',
  'mail.role.platform_admin': '您负责批准选举工作人员，创建机构，并授予书记员、登记员等职务。',
  'mail.role.election_staff': '您负责为选举添加外部登记机构，它们可以对某位选民提出异议，例如因为年龄不符或已经去世。它们的意见会经过核实，绝不会与选票或收据保存在一起。',
  'mail.role.clerk': '您负责为您的机构创建投票和民意调查，并关闭其选民名册。',
  'mail.role.registrar': '您负责批准谁可以投票，并将他们列入选民名册。',
  'mail.role.disqualification_officer': '您负责将人员从选民名册中移除，并且每次都要给出公开的理由。任何内容都不会被悄悄删除。',
  'mail.role.tally_operator': '投票结束后，您负责公布计票结果。',

  // Sentences that the program adds, whatever the words above say.
  'mail.fixed.neverAsk': "{brand} 的任何人都绝不会向您索要这个验证码。",
  'mail.fixed.nobodyAsks': "任何人都不得询问您投了什么，本网站也绝不会询问。",
  'mail.fixed.guardianKey': "您的秘密密钥在您的浏览器中生成，并留在那里。切勿把它发送给任何人，并请妥善保管它的备份文件。",
  'mail.fixed.notAReceipt': "本邮件不是投票收据。邮件中绝不会写明任何人投了什么。",
  'mail.fixed.nfp': "非营利 — 公民公共产品。不是商业产品。",
};
