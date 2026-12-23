// NOT FOR PROFIT — civic public good, not a commercial product.
// The words of the emails, in Vietnamese. See en.mjs for what the signs mean.
// The dates in {opened}, {closed} and {closes} begin with "lúc" already.

export default {
  'mail.signInCode.subject': '{brand}: mã đăng nhập của bạn',
  'mail.signInCode.body': `Mã của bạn cho {brand}:

{code}

Mã có hiệu lực trong {minutes} phút. Nếu bạn không định đăng nhập, hãy bỏ qua thư này.`,

  'mail.pinReset.subject': '{brand}: mã để đặt mã PIN bỏ phiếu mới',
  'mail.pinReset.body': `Mã để bạn đặt mã PIN bỏ phiếu mới:

{code}

Mã có hiệu lực trong {minutes} phút. Nếu bạn không yêu cầu mã, hãy bỏ qua thư này.`,

  'mail.lostDevice.subject': '{brand}: mã để thay thiết bị bị mất',
  'mail.lostDevice.body': `Mã để bạn thay thiết bị bị mất cho “{election}”:

{code}

Mã có hiệu lực trong {minutes} phút. Việc thay đổi vẫn phải được một nhân viên duyệt.

Nếu bạn không yêu cầu mã, hãy bỏ qua thư này và báo cho văn phòng bầu cử.`,

  'mail.termsCopy.subject': '{brand}: Điều khoản sử dụng bạn đã chấp nhận',
  'mail.termsCopy.body': `Điều khoản sử dụng bạn đã chấp nhận được đính kèm dưới dạng PDF: phiên bản {version}, ngày {date}. Hãy giữ thư này nếu bạn muốn sau này có thể cho thấy mình đã đồng ý với điều gì.

[Đọc trên trang web]({url})

Nếu bạn chưa hề chấp nhận các điều khoản này, hãy bỏ qua thư này.`,

  'mail.termsUpdated.subject': '{brand}: Điều khoản sử dụng đã thay đổi',
  'mail.termsUpdated.body': `Điều khoản sử dụng của {brand} đã thay đổi. Nội dung mới được đính kèm dưới dạng PDF: phiên bản {version}, ngày {date}.

{changes}

[Đọc Điều khoản mới]({url})

Bạn chỉ nhận thư này một lần cho mỗi lần thay đổi.`,

  'mail.receipt.subject': '{brand}: biên lai bỏ phiếu của bạn',
  'mail.receipt.body': `Bạn đã yêu cầu bản sao biên lai bỏ phiếu của mình cho “{election}”. Biên lai cho thấy bạn đã bỏ phiếu, không cho thấy bạn bỏ phiếu thế nào.

{receipt}

Hãy dán biên lai vào trang bên dưới để xem lá phiếu đã được chấp nhận, hoặc để nhận biên lai dưới dạng PDF.

[Kiểm tra biên lai]({url})

Ai có biên lai này cũng làm được như vậy. Hãy xóa thư này nếu bạn không cần đến nó.`,

  'mail.outcome.subject': '{brand}: kết quả của “{election}”',
  'mail.outcome.body': `Cuộc bỏ phiếu “{election}” đã kết thúc. Kết quả chính thức được đính kèm dưới dạng PDF.

Cuộc bỏ phiếu bắt đầu {opened} và kết thúc {closed}. Số lá phiếu được chấp nhận: {ballots}.

[Kiểm tra PDF có phải là bản thật]({url})

Bạn nhận được thư này vì đã yêu cầu nhận kết quả của cuộc bỏ phiếu này. Bạn có thể ngừng nhận trong mục Bàn của tôi.`,

  'mail.rollInvitation.subject': '{brand}: mời bạn đăng ký tham gia “{election}”',
  'mail.rollInvitation.body': `Bạn có trong danh sách những người được bỏ phiếu trong “{election}”.

Hãy đăng nhập bằng địa chỉ email này và xin đăng ký. Vì bạn đã có trong danh sách nên không cần ai duyệt nữa.

[Đăng ký]({url})

Đăng ký đóng {closes}.`,

  'mail.guardianInvitation.subject': '{brand}: bạn có nhận lời làm người giám hộ của “{election}” không?',
  'mail.guardianInvitation.body': `Bạn được mời làm người giám hộ của cuộc bỏ phiếu “{election}” ({seat}).

Những người giám hộ giữ chiếc khóa dùng để mở tổng số khi kết thúc. Không người giám hộ nào mở được một mình, và không ai có thể thấy riêng một lá phiếu. Mỗi bước chỉ mất vài phút trong trình duyệt của bạn.

[Nhận lời mời]({url})

{deadlines}

Lời mời có hiệu lực trong {days} ngày. Nếu lời mời này bất ngờ với bạn, hãy bỏ qua thư này.`,

  'mail.apiKey.subject': '{brand}: tài khoản của bạn có một khóa API mới',
  'mail.apiKey.body': `Xin chào {name},

Một khóa API đã được tạo trong tài khoản {brand} của bạn. Bản thân khóa không có trong thư này và không thể hiện lại lần nữa.

{key}

[Xem các khóa của bạn]({profileUrl})

Nếu bạn không tạo khóa này, người khác có thể hành động dưới danh nghĩa của bạn. Hãy đăng nhập, thu hồi khóa, và liên hệ bộ phận hỗ trợ càng sớm càng tốt.

[Liên hệ bộ phận hỗ trợ]({supportUrl})`,

  'mail.role.subject': '{brand}: giờ bạn là {role}',
  'mail.role.body': `Xin chào {name},

Giờ bạn là {role} trên {brand}.

{scope}

{duties}

[Mở nơi làm việc của bạn]({url})

Người giao vai trò: {grantedBy}.`,
  'mail.role.platform_super_admin': 'Bạn vận hành trang web này: các cài đặt, giao diện, và ai được quản trị nó. Hãy coi đây là việc công chúng giao phó.',
  'mail.role.platform_admin': 'Bạn duyệt nhân viên bầu cử, tạo các tổ chức, và trao các chức vụ như thư ký và nhân viên đăng ký.',
  'mail.role.election_staff': 'Bạn thêm vào một cuộc bầu cử các cơ quan đăng ký bên ngoài có thể phản đối một cử tri, ví dụ vì tuổi tác hoặc vì đã qua đời. Ý kiến của họ được kiểm tra và không bao giờ được lưu cùng lá phiếu hay biên lai.',
  'mail.role.clerk': 'Bạn tạo các cuộc bỏ phiếu và thăm dò cho tổ chức của mình, và đóng danh sách cử tri của chúng.',
  'mail.role.registrar': 'Bạn duyệt ai được bỏ phiếu và đưa họ vào danh sách cử tri.',
  'mail.role.disqualification_officer': 'Bạn đưa người ra khỏi danh sách cử tri, luôn kèm một lý do công khai. Không có gì bị âm thầm xóa bỏ.',
  'mail.role.tally_operator': 'Bạn công bố kết quả kiểm phiếu khi cuộc bỏ phiếu đã kết thúc.',

  // Sentences that the program adds, whatever the words above say.
  'mail.fixed.neverAsk': "Sẽ không bao giờ có ai từ {brand} hỏi bạn mã này.",
  'mail.fixed.nobodyAsks': "Không ai được phép hỏi bạn đã bỏ phiếu thế nào, và trang web này không bao giờ hỏi điều đó.",
  'mail.fixed.guardianKey': "Khóa bí mật của bạn được tạo trong trình duyệt của bạn và ở lại đó. Đừng bao giờ gửi nó cho bất kỳ ai, và hãy giữ an toàn tệp sao lưu của nó.",
  'mail.fixed.notAReceipt': "Thư này không phải là biên lai bỏ phiếu. Email không bao giờ ghi ai đó đã bỏ phiếu thế nào.",
  'mail.fixed.nfp': "PHI LỢI NHUẬN — lợi ích chung của cộng đồng. Không phải sản phẩm thương mại.",
};
