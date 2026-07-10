const socket = io();
const SESSION_KEY = 'den_trang_ii_session_token';
const PASSWORD_MIN_LENGTH = 4;
const PASSWORD_MAX_LENGTH = 12;

let roomState = null;
let privateState = null;
let mySeat = null;
let profile = null;
let pendingAvatar;
let clearAvatar = false;
let adminLogsLoaded = false;
let adminUsersLoaded = false;
let adminUsersState = [];
let adminFraudAlertsState = [];
let leaderboardState = [];
let leaderboardMeta = { visible: true, publicEnabled: true, privileged: false, message: '' };
let adminSettingsLoaded = false;
let adminSettingsState = { leaderboardPublic: true, matchLogPublic: true };
let finalSummaryState = null;
let eventState = {
  event: { name: 'Đen Trắng Trong Tách Trà Có Trăng Và Sao', active: false, status: 'inactive', maxBet: 250000, feePercent: 5 },
  me: null,
  tokenLeaderboard: [],
  teaBlackWhiteLeaderboard: [],
  grantFeed: [],
  auditFeed: []
};
let eventCountdownTimer = null;
let accountCreationStatsLoaded = false;


const $ = (id) => document.getElementById(id);

function validatePasswordClient(value, label = 'Mật khẩu') {
  const length = String(value || '').length;
  if (length < PASSWORD_MIN_LENGTH) return `${label} cần ít nhất ${PASSWORD_MIN_LENGTH} ký tự.`;
  if (length > PASSWORD_MAX_LENGTH) return `${label} tối đa ${PASSWORD_MAX_LENGTH} ký tự.`;
  return '';
}

const authBox = $('authBox');
const dashboardBox = $('dashboardBox');
const gameBox = $('gameBox');
const authError = $('authError');
const joinError = $('joinError');
const bidError = $('bidError');
const profileError = $('profileError');
const profileSuccess = $('profileSuccess');
const passwordError = $('passwordError');
const passwordSuccess = $('passwordSuccess');
const adminError = $('adminError');
const adminSuccess = $('adminSuccess');
const adminLogError = $('adminLogError');
const adminUserError = $('adminUserError');
const backupError = $('backupError');
const backupSuccess = $('backupSuccess');
const adminAnnouncementError = $('adminAnnouncementError');
const adminAnnouncementSuccess = $('adminAnnouncementSuccess');
const eventRoomError = $('eventRoomError');
const eventRoomSuccess = $('eventRoomSuccess');
const grantTokenError = $('grantTokenError');
const grantTokenSuccess = $('grantTokenSuccess');
const teaRoleError = $('teaRoleError');
const teaRoleSuccess = $('teaRoleSuccess');
const managerRenameError = $('managerRenameError');
const managerRenameSuccess = $('managerRenameSuccess');
const eventSettingsError = $('eventSettingsError');
const eventSettingsSuccess = $('eventSettingsSuccess');

$('loginBtn').onclick = () => {
  authError.textContent = '';
  socket.emit('login', {
    username: $('loginUsername').value,
    password: $('loginPassword').value
  }, (res) => {
    if (!res.ok) return authError.textContent = res.error;
    handleAuthSuccess(res);
  });
};

$('registerBtn').onclick = () => {
  authError.textContent = '';
  const passwordCheck = validatePasswordClient($('registerPassword').value);
  if (passwordCheck) return authError.textContent = passwordCheck;
  socket.emit('registerAccount', {
    username: $('registerUsername').value,
    displayName: $('registerDisplayName').value,
    password: $('registerPassword').value,
    confirmPassword: $('registerConfirmPassword').value
  }, (res) => {
    if (!res.ok) return authError.textContent = res.error;
    handleAuthSuccess(res);
  });
};

$('createBtn').onclick = () => {
  joinError.textContent = '';
  socket.emit('createRoom', (res) => {
    if (!res.ok) return joinError.textContent = res.error;
    mySeat = res.seat;
    showGame();
  });
};

$('joinBtn').onclick = () => {
  joinError.textContent = '';
  socket.emit('joinRoom', { code: $('roomInput').value }, (res) => {
    if (!res.ok) return joinError.textContent = res.error;
    mySeat = res.seat;
    showGame();
  });
};

$('refreshEventBtn').onclick = () => loadEventState(true);
$('refreshAccountStatsBtn').onclick = () => loadAccountCreationStats(true);

$('createEventRoomBtn').onclick = () => {
  eventRoomError.textContent = '';
  eventRoomSuccess.textContent = '';
  socket.emit('createEventRoom', { wager: Number($('eventWagerInput').value) }, (res) => {
    if (!res.ok) return eventRoomError.textContent = res.error;
    mySeat = res.seat;
    eventRoomSuccess.textContent = `Đã tạo phòng Trà Nguyệt ${res.code}.`;
    showGame();
  });
};

$('joinEventRoomBtn').onclick = () => {
  eventRoomError.textContent = '';
  eventRoomSuccess.textContent = '';
  socket.emit('joinEventRoom', { code: $('eventRoomCodeInput').value }, (res) => {
    if (!res.ok) return eventRoomError.textContent = res.error;
    mySeat = res.seat;
    showGame();
  });
};

$('grantTokenBtn').onclick = () => {
  grantTokenError.textContent = '';
  grantTokenSuccess.textContent = '';
  socket.emit('grantTokens', {
    username: $('grantTokenUsername').value,
    amount: Number($('grantTokenAmount').value),
    reason: $('grantTokenReason').value
  }, (res) => {
    if (!res.ok) return grantTokenError.textContent = res.error;
    grantTokenSuccess.textContent = res.message || 'Đã thêm TeaCoin.';
    $('grantTokenAmount').value = '';
    $('grantTokenReason').value = '';
    loadEventState(false);
  });
};


$('deductTokenBtn').onclick = () => {
  grantTokenError.textContent = '';
  grantTokenSuccess.textContent = '';
  const reason = $('grantTokenReason').value.trim();
  if (!reason) return grantTokenError.textContent = 'Bắt buộc nhập lý do trừ TeaCoin.';
  socket.emit('deductTeaCoins', {
    username: $('grantTokenUsername').value,
    amount: Number($('grantTokenAmount').value),
    reason
  }, (res) => {
    if (!res.ok) return grantTokenError.textContent = res.error;
    grantTokenSuccess.textContent = res.message || 'Đã trừ TeaCoin.';
    $('grantTokenAmount').value = '';
    $('grantTokenReason').value = '';
    loadEventState(false);
  });
};

$('grantTeaRoleBtn').onclick = () => {
  teaRoleError.textContent = '';
  teaRoleSuccess.textContent = '';
  socket.emit('setTeaBlackWhiteRole', {
    username: $('teaRoleUsername').value,
    enabled: true
  }, (res) => {
    if (!res.ok) return teaRoleError.textContent = res.error;
    teaRoleSuccess.textContent = res.message || 'Đã cấp role Tea Black White.';
    loadEventState(false);
  });
};

$('removeTeaRoleBtn').onclick = () => {
  teaRoleError.textContent = '';
  teaRoleSuccess.textContent = '';
  socket.emit('setTeaBlackWhiteRole', {
    username: $('teaRoleUsername').value,
    enabled: false
  }, (res) => {
    if (!res.ok) return teaRoleError.textContent = res.error;
    teaRoleSuccess.textContent = res.message || 'Đã gỡ role Tea Black White.';
    loadEventState(false);
  });
};

$('managerRenameBtn').onclick = () => {
  managerRenameError.textContent = '';
  managerRenameSuccess.textContent = '';
  socket.emit('managerRenamePlayer', {
    username: $('managerRenameUsername').value,
    displayName: $('managerRenameDisplayName').value
  }, (res) => {
    if (!res.ok) return managerRenameError.textContent = res.error;
    managerRenameSuccess.textContent = res.message || 'Đã đổi tên.';
    $('managerRenameDisplayName').value = '';
    loadEventState(false);
  });
};

$('saveEventSettingsBtn').onclick = () => saveEventSettings();

$('copyBtn').onclick = async () => {
  if (!roomState) return;
  await navigator.clipboard.writeText(roomState.code);
  $('copyBtn').textContent = 'Đã copy';
  setTimeout(() => $('copyBtn').textContent = 'Copy mã', 1200);
};

$('leaveRoomBtn').onclick = () => {
  if (!roomState) return;
  const msg = roomState.isEvent && roomState.started
    ? 'Đây là ván cược đang diễn ra. Rời phòng sẽ bị xử thua và đối thủ nhận thưởng. Bạn chắc chắn muốn rời?'
    : roomState.started
      ? 'Ván đang diễn ra. Rời phòng sẽ đóng phòng cho cả hai người chơi. Bạn chắc chắn muốn rời?'
      : 'Rời phòng này? Phòng sẽ đóng và nếu muốn chơi tiếp cần tạo phòng mới.';
  if (!confirm(msg)) return;
  socket.emit('leaveRoom', (res) => {
    if (!res.ok) return alert(res.error);
    roomState = null;
    privateState = null;
    mySeat = null;
    showDashboard();
  });
};

$('startBtn').onclick = () => {
  socket.emit('startGame', (res) => {
    if (!res.ok) alert(res.error);
  });
};

$('restartBtn').onclick = () => {
  socket.emit('restartGame', (res) => {
    if (!res.ok) alert(res.error);
  });
};

$('bidBtn').onclick = submitBid;
$('bidInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submitBid();
});

function canChangeProfileMedia() {
  return !!(profile?.type === 'user' && (profile.isAdmin || profile.isVip));
}

function vipAvatarMessage() {
  return 'Chỉ có tài khoản VIP mới có quyền thay đổi avatar';
}

$('avatarFile').onchange = async (e) => {
  profileError.textContent = '';
  if (profile?.type !== 'user') {
    profileError.textContent = 'Bạn cần đăng nhập bằng tài khoản để sửa hồ sơ.';
    e.target.value = '';
    return;
  }
  if (!canChangeProfileMedia()) {
    profileError.textContent = vipAvatarMessage();
    e.target.value = '';
    return;
  }
  try {
    pendingAvatar = await readImageFile(e.target.files[0], 256 * 1024);
    clearAvatar = false;
    profileSuccess.textContent = 'Đã chọn avatar mới, bấm Lưu thay đổi.';
  } catch (err) {
    profileError.textContent = err.message;
    e.target.value = '';
  }
};

$('clearAvatarBtn').onclick = () => {
  if (profile?.type !== 'user') return profileError.textContent = 'Bạn cần đăng nhập bằng tài khoản để sửa hồ sơ.';
  if (!canChangeProfileMedia()) return profileError.textContent = vipAvatarMessage();
  pendingAvatar = undefined;
  clearAvatar = true;
  $('avatarFile').value = '';
  profileSuccess.textContent = 'Sẽ xóa avatar khi bạn bấm Lưu thay đổi.';
};

$('saveProfileBtn').onclick = () => {
  profileError.textContent = '';
  profileSuccess.textContent = '';
  if (profile?.type !== 'user') {
    profileError.textContent = 'Bạn cần đăng nhập bằng tài khoản để sửa hồ sơ.';
    return;
  }
  const payload = {
    displayName: $('displayNameInput').value
  };

  if (canChangeProfileMedia()) {
    payload.clearAvatar = clearAvatar;
    if (pendingAvatar !== undefined) payload.avatar = pendingAvatar;
  }

  socket.emit('updateProfile', payload, (res) => {
    if (!res.ok) return profileError.textContent = res.error;
    profile = res.profile;
    pendingAvatar = undefined;
    clearAvatar = false;
    $('avatarFile').value = '';
    profileSuccess.textContent = 'Đã lưu hồ sơ.';
    renderProfile();
  });
};

$('changePasswordBtn').onclick = () => {
  passwordError.textContent = '';
  passwordSuccess.textContent = '';
  const passwordCheck = validatePasswordClient($('newPasswordInput').value, 'Mật khẩu mới');
  if (passwordCheck) return passwordError.textContent = passwordCheck;
  socket.emit('changePassword', {
    oldPassword: $('oldPasswordInput').value,
    newPassword: $('newPasswordInput').value,
    confirmPassword: $('confirmPasswordInput').value
  }, (res) => {
    if (!res.ok) return passwordError.textContent = res.error;
    passwordSuccess.textContent = res.message || 'Đã đổi mật khẩu.';
    $('oldPasswordInput').value = '';
    $('newPasswordInput').value = '';
    $('confirmPasswordInput').value = '';
  });
};

$('refreshAdminLogsBtn').onclick = () => {
  loadAdminLogs(true);
};

$('refreshAdminUsersBtn').onclick = () => {
  loadAdminUsers(true);
};

$('saveAdminSettingsBtn').onclick = () => {
  saveAdminSettings();
};

$('downloadBackupBtn').onclick = () => {
  downloadAccountsBackup();
};

$('restoreBackupBtn').onclick = () => {
  restoreAccountsBackup();
};

$('adminAnnouncementInput').addEventListener('input', () => {
  $('adminAnnouncementCounter').textContent = `${$('adminAnnouncementInput').value.length}/240`;
});

$('adminAnnouncementInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) sendAdminAnnouncement();
});

$('sendAdminAnnouncementBtn').onclick = () => {
  sendAdminAnnouncement();
};


$('createAccountBtn').onclick = () => {
  adminError.textContent = '';
  adminSuccess.textContent = '';
  const passwordCheck = validatePasswordClient($('newPassword').value);
  if (passwordCheck) return adminError.textContent = passwordCheck;
  socket.emit('createAccount', {
    username: $('newUsername').value,
    displayName: $('newDisplayName').value,
    password: $('newPassword').value,
    isAdmin: $('newIsAdmin').checked,
    isManager: $('newIsManager').checked,
    isStaff: $('newIsStaff').checked,
    isVip: $('newIsVip').checked
  }, (res) => {
    if (!res.ok) return adminError.textContent = res.error;
    adminSuccess.textContent = res.message || 'Đã tạo tài khoản.';
    $('newUsername').value = '';
    $('newDisplayName').value = '';
    $('newPassword').value = '';
    $('newIsAdmin').checked = false;
    $('newIsManager').checked = false;
    $('newIsStaff').checked = false;
    $('newIsVip').checked = false;
    loadAdminUsers(false);
  });
};

$('refreshLeaderboardBtn').onclick = () => loadLeaderboard(true);

$('adminUserList').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  if (btn.dataset.action === 'view-history') viewPlayerHistory(id);
  if (btn.dataset.action === 'toggle-vip') toggleVip(id, btn.dataset.value === 'true');
  if (btn.dataset.action === 'toggle-tea-black-white') toggleTeaBlackWhite(id, btn.dataset.value === 'true');
  if (btn.dataset.action === 'toggle-staff') toggleStaff(id, btn.dataset.value === 'true');
  if (btn.dataset.action === 'toggle-manager') toggleManager(id, btn.dataset.value === 'true');
  if (btn.dataset.action === 'set-streak') setWinStreak(id, btn.dataset.name, btn.dataset.current);
  if (btn.dataset.action === 'delete-account') deleteAccount(id, btn.dataset.username);
  if (btn.dataset.action === 'unlock-account') unlockAccount(id, btn.dataset.username);
  if (btn.dataset.action === 'reset-password') resetUserPassword(id, btn.dataset.username);
});


function loadEventState(showMessage = false) {
  if (showMessage) $('eventStatusText').textContent = 'Đang tải thông tin event...';
  socket.emit('getEventState', {}, (res) => {
    if (!res.ok) {
      $('eventStatusText').textContent = res.error;
      return;
    }
    eventState = {
      event: res.event || {},
      me: res.me || null,
      tokenLeaderboard: res.tokenLeaderboard || [],
      teaBlackWhiteLeaderboard: res.teaBlackWhiteLeaderboard || [],
      grantFeed: res.grantFeed || [],
      auditFeed: res.auditFeed || []
    };
    renderEventState();
  });
}

function loadAccountCreationStats(showMessage = false) {
  const errorEl = $('accountStatsError');
  if (showMessage && errorEl) errorEl.textContent = 'Đang tải thống kê tài khoản...';
  socket.emit('getAccountCreationStats', {}, (res) => {
    if (!res.ok) {
      if (errorEl) errorEl.textContent = res.error;
      return;
    }
    if (errorEl) errorEl.textContent = '';
    accountCreationStatsLoaded = true;
    renderAccountCreationStats(res);
  });
}

function formatAccountCreatedAt(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Không rõ';
  return date.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
}

function formatDailyDate(dateKey) {
  const match = String(dateKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dateKey || 'Không rõ';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function renderAccountCreationStats(data = {}) {
  const accounts = Array.isArray(data.accounts) ? data.accounts : [];
  const daily = Array.isArray(data.daily) ? data.daily : [];
  $('totalAccountCount').textContent = Number(data.totalAccounts || accounts.length).toLocaleString('vi-VN');
  $('accountCreationRows').innerHTML = accounts.length ? accounts.map((account) => `
    <tr>
      <td><b>@${escapeHtml(account.username || '')}</b>${account.isTeaBlackWhite ? '<span class="tea-account-role">🍵</span>' : ''}</td>
      <td>${escapeHtml(account.displayName || '')}</td>
      <td>${escapeHtml(formatAccountCreatedAt(account.createdAt))}</td>
    </tr>
  `).join('') : '<tr><td colspan="3" class="muted">Chưa có tài khoản.</td></tr>';

  $('dailyAccountRows').innerHTML = daily.length ? daily.map((item) => `
    <tr><td>${escapeHtml(formatDailyDate(item.date))}</td><td><b>${Number(item.count || 0).toLocaleString('vi-VN')}</b></td></tr>
  `).join('') : '<tr><td colspan="2" class="muted">Chưa có dữ liệu theo ngày.</td></tr>';
}

function toLocalInputValue(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const offset = d.getTimezoneOffset();
  return new Date(d.getTime() - offset * 60000).toISOString().slice(0, 16);
}

function localInputToIso(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

function saveEventSettings() {
  if (!profile?.isAdmin) return;
  eventSettingsError.textContent = '';
  eventSettingsSuccess.textContent = '';
  socket.emit('updateEventSettings', {
    eventEnabled: $('eventEnabledInput').checked,
    eventName: $('eventNameInput').value,
    eventStartAt: localInputToIso($('eventStartInput').value),
    eventEndAt: localInputToIso($('eventEndInput').value),
    eventMaxBet: Number($('eventMaxBetInput').value)
  }, (res) => {
    if (!res.ok) return eventSettingsError.textContent = res.error;
    eventSettingsSuccess.textContent = res.message || 'Đã lưu cài đặt event.';
    loadEventState(false);
  });
}

function loadLeaderboard(showMessage = false) {
  if (showMessage) $('leaderboardStatus').textContent = 'Đang tải bảng xếp hạng...';
  socket.emit('getLeaderboard', {}, (res) => {
    if (!res.ok) {
      $('leaderboardStatus').textContent = res.error;
      return;
    }
    leaderboardMeta = {
      visible: res.visible !== false,
      publicEnabled: res.publicEnabled !== false,
      privileged: !!res.privileged,
      message: res.message || ''
    };
    $('leaderboardStatus').textContent = leaderboardMeta.message || '';
    leaderboardState = res.leaderboard || [];
    renderLeaderboard();
  });
}

function loadAdminSettings(showMessage = false) {
  if (!profile?.isAdmin) return;
  const status = $('adminSettingsStatus');
  if (showMessage && status) status.textContent = 'Đang tải cài đặt...';
  socket.emit('getAdminSettings', {}, (res) => {
    if (!res.ok) {
      if (status) status.textContent = res.error;
      return;
    }
    adminSettingsState = res.settings || adminSettingsState;
    renderAdminSettings();
    if (status) status.textContent = '';
  });
}

function saveAdminSettings() {
  if (!profile?.isAdmin) return;
  const status = $('adminSettingsStatus');
  if (status) status.textContent = 'Đang lưu...';
  socket.emit('updateAdminSettings', {
    leaderboardPublic: $('adminLeaderboardPublic').checked,
    matchLogPublic: $('adminMatchLogPublic').checked
  }, (res) => {
    if (!res.ok) {
      if (status) status.textContent = res.error;
      return;
    }
    adminSettingsState = res.settings || adminSettingsState;
    renderAdminSettings();
    loadLeaderboard(false);
    if (status) status.textContent = res.message || 'Đã lưu cài đặt.';
  });
}


function sendAdminAnnouncement() {
  if (!profile?.isAdmin) return;
  adminAnnouncementError.textContent = '';
  adminAnnouncementSuccess.textContent = '';
  const message = $('adminAnnouncementInput').value.trim();
  if (!message) {
    adminAnnouncementError.textContent = 'Nhập nội dung thông báo trước đã.';
    return;
  }
  socket.emit('adminAnnouncement', { message }, (res) => {
    if (!res.ok) return adminAnnouncementError.textContent = res.error;
    adminAnnouncementSuccess.textContent = res.message || 'Đã gửi thông báo tới toàn bộ người chơi.';
    $('adminAnnouncementInput').value = '';
    $('adminAnnouncementCounter').textContent = '0/240';
  });
}

function renderAdminSettings() {
  if (!$('adminLeaderboardPublic')) return;
  $('adminLeaderboardPublic').checked = adminSettingsState.leaderboardPublic !== false;
  $('adminMatchLogPublic').checked = adminSettingsState.matchLogPublic !== false;
}


function downloadAccountsBackup() {
  if (!profile?.isAdmin) return;
  backupError.textContent = '';
  backupSuccess.textContent = 'Đang tạo file backup...';
  socket.emit('downloadAccountsBackup', {}, (res) => {
    if (!res.ok) {
      backupSuccess.textContent = '';
      backupError.textContent = res.error;
      return;
    }
    const text = JSON.stringify(res.backup || {}, null, 2);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.filename || `accounts-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    backupSuccess.textContent = 'Đã tải file backup tài khoản.';
  });
}

function restoreAccountsBackup() {
  if (!profile?.isAdmin) return;
  backupError.textContent = '';
  backupSuccess.textContent = '';
  const file = $('restoreBackupFile').files[0];
  if (!file) {
    backupError.textContent = 'Chọn file backup .json trước.';
    return;
  }
  if (!confirm('Khôi phục backup sẽ thay thế dữ liệu tài khoản hiện tại và đóng toàn bộ phòng đang mở. Bạn chắc chắn muốn tiếp tục?')) return;
  if (file.size > 25 * 1024 * 1024) {
    backupError.textContent = 'File backup quá nặng. Tối đa 25MB.';
    return;
  }

  backupSuccess.textContent = 'Đang đọc file backup...';
  const reader = new FileReader();
  reader.onload = () => {
    backupSuccess.textContent = 'Đang khôi phục dữ liệu...';
    socket.emit('restoreAccountsBackup', { backupText: String(reader.result || '') }, (res) => {
      if (!res.ok) {
        backupSuccess.textContent = '';
        backupError.textContent = res.error;
        return;
      }
      if (res.sessionToken) localStorage.setItem(SESSION_KEY, res.sessionToken);
      if (res.profile) profile = res.profile;
      $('restoreBackupFile').value = '';
      backupSuccess.textContent = res.message || 'Đã khôi phục backup.';
      renderProfile();
      loadAdminUsers(false);
      loadAdminLogs(false);
      loadLeaderboard(false);
    });
  };
  reader.onerror = () => {
    backupSuccess.textContent = '';
    backupError.textContent = 'Không đọc được file backup.';
  };
  reader.readAsText(file);
}

function loadAdminUsers(showMessage = false) {
  if (!profile?.isAdmin) return;
  adminUserError.textContent = showMessage ? 'Đang tải danh sách tài khoản...' : '';
  socket.emit('getAdminUsers', {}, (res) => {
    if (!res.ok) {
      adminUserError.textContent = res.error;
      return;
    }
    adminUserError.textContent = '';
    adminUsersState = res.users || [];
    adminFraudAlertsState = res.alerts || adminFraudAlertsState || [];
    renderAdminUsers(adminUsersState);
    renderAdminAlerts(adminFraudAlertsState);
  });
}

function loadAdminLogs(showMessage = false) {
  if (!profile?.isAdmin) return;
  adminLogError.textContent = showMessage ? 'Đang tải lịch sử đấu...' : '';
  const limit = Number($('adminLogLimit').value) || 100;
  socket.emit('getAdminLogs', { limit }, (res) => {
    if (!res.ok) {
      adminLogError.textContent = res.error;
      return;
    }
    adminLogError.textContent = '';
    renderAdminLogs(res.logs || []);
  });
}

function renderAdminUsers(users) {
  const el = $('adminUserList');
  if (!el) return;
  if (!users.length) {
    el.innerHTML = '<li class="muted">Chưa có tài khoản.</li>';
    return;
  }

  el.innerHTML = users.map((u) => {
    const status = u.online ? '<span class="online-dot"></span>Online' : 'Offline';
    const ip = u.lastIp || 'Chưa có';
    const lockIp = u.lockedIp || u.lastIp || '';
    const wld = u.stats ? `${u.stats.wins || 0}/${u.stats.losses || 0}/${u.stats.draws || 0}` : '0/0/0';
    const disableDelete = profile?.id === u.id ? 'disabled title="Không thể xóa chính mình"' : '';
    const vipActionText = u.isVip ? 'Gỡ VIP' : 'Cấp VIP';
    const nextVipValue = u.isVip ? 'false' : 'true';
    const teaBwActionText = u.isTeaBlackWhite ? 'Gỡ Tea Black White' : 'Cấp Tea Black White';
    const nextTeaBwValue = u.isTeaBlackWhite ? 'false' : 'true';
    const staffActionText = u.isStaff ? 'Gỡ Tea Staff' : 'Cấp Tea Staff';
    const nextStaffValue = u.isStaff ? 'false' : 'true';
    const managerActionText = u.isManager ? 'Gỡ Tea Manager' : 'Cấp Tea Manager';
    const nextManagerValue = u.isManager ? 'false' : 'true';
    const lockedMeta = u.isLocked
      ? `<span class="badge locked-badge">🔒 Đang khóa</span><span class="badge">Lý do: ${escapeHtml(u.lockReason || 'Nghi ngờ gian lận')}</span><span class="badge">IP khóa: ${escapeHtml(lockIp || 'Không rõ')}</span>`
      : '';
    const unlockBtn = u.isLocked
      ? `<button class="secondary small-btn unlock-btn" data-action="unlock-account" data-id="${escapeHtml(u.id)}" data-username="${escapeHtml(u.username)}">Mở khóa</button>`
      : '';
    return `
      <li class="admin-user-row ${u.isAdmin ? 'admin-user-special' : ''} ${u.isVip ? 'vip-user-special' : ''} ${u.isLocked ? 'locked-user-row' : ''}">
        ${renderUserMini({ ...u, online: !!u.online })}
        <div class="admin-user-meta">
          ${renderRoleBadges(u)} ${renderEventRoleBadges(u)}
          <span class="badge">${status}</span>
          <span class="badge">IP: ${escapeHtml(ip)}</span>
          <span class="badge">10 ván: ${escapeHtml(wld)}</span>
          <span class="badge">Chuỗi: ${Number(u.currentWinStreak || 0)}</span>
          <span class="badge">Cao nhất: ${Number(u.bestWinStreak || 0)}</span>
          <span class="badge token-badge">🍃 ${formatToken(u.tokenBalance || 0)} TeaCoin</span>
          ${lockedMeta}
        </div>
        <div class="admin-actions">
          <button class="small-btn" data-action="view-history" data-id="${escapeHtml(u.id)}">Xem lịch sử</button>
          <button class="secondary small-btn" data-action="set-streak" data-id="${escapeHtml(u.id)}" data-name="${escapeHtml(u.displayName)}" data-current="${Number(u.currentWinStreak || 0)}">Sửa chuỗi</button>
          <button class="secondary small-btn tea-bw-admin-btn" data-action="toggle-tea-black-white" data-id="${escapeHtml(u.id)}" data-value="${nextTeaBwValue}">${teaBwActionText}</button>
          <button class="secondary small-btn" data-action="toggle-vip" data-id="${escapeHtml(u.id)}" data-value="${nextVipValue}">${vipActionText}</button>
          <button class="secondary small-btn" data-action="toggle-staff" data-id="${escapeHtml(u.id)}" data-value="${nextStaffValue}">${staffActionText}</button>
          <button class="secondary small-btn" data-action="toggle-manager" data-id="${escapeHtml(u.id)}" data-value="${nextManagerValue}">${managerActionText}</button>
          ${unlockBtn}
          <button class="secondary small-btn" data-action="reset-password" data-id="${escapeHtml(u.id)}" data-username="${escapeHtml(u.username)}">Đặt lại mật khẩu</button>
          <button class="secondary small-btn danger-btn" data-action="delete-account" data-id="${escapeHtml(u.id)}" data-username="${escapeHtml(u.username)}" ${disableDelete}>Xóa tài khoản</button>
        </div>
      </li>
    `;
  }).join('');
}


function renderAdminAlerts(alerts) {
  const el = $('adminFraudAlertList');
  if (!el) return;
  alerts = Array.isArray(alerts) ? alerts : [];
  if (!alerts.length) {
    el.innerHTML = '<li class="muted">Chưa có cảnh báo IP trùng.</li>';
    return;
  }

  el.innerHTML = alerts.map((a) => {
    const time = new Date(a.at || a.updatedAt || Date.now()).toLocaleString('vi-VN');
    const status = a.resolvedAt ? `Đã xử lý bởi ${escapeHtml(a.resolvedBy || 'admin')}` : 'Đang mở';
    const users = (a.users || []).map((u) => {
      const lock = u.isLocked ? ' 🔒' : '';
      const role = u.isAdmin ? ' ADMIN' : u.isVip ? ' VIP' : '';
      return `${escapeHtml(u.displayName || u.username)} (@${escapeHtml(u.username)})${role}${lock}`;
    }).join('<br>');
    return `
      <li class="admin-log-item fraud-alert-item ${a.resolvedAt ? 'resolved-alert' : 'open-alert'}">
        <div><b>⚠️ IP trùng: ${escapeHtml(a.ip || 'Không rõ')}</b> <span class="badge">${escapeHtml(status)}</span></div>
        <div class="muted small">${escapeHtml(time)} | Tổng tài khoản: ${Number(a.totalAccounts || 0)} | Đã khóa: ${Number(a.lockedCount || 0)}</div>
        <div class="small">${escapeHtml(a.message || '')}</div>
        <div class="muted small">${users || 'Không có danh sách tài khoản'}</div>
      </li>
    `;
  }).join('');
}

function setWinStreak(userId, name, current) {
  if (!userId) return;
  const value = prompt(`Nhập chuỗi thắng mới cho ${name || 'tài khoản này'}:`, String(current || 0));
  if (value === null) return;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 999) {
    adminUserError.textContent = 'Chuỗi thắng phải là số nguyên từ 0 đến 999.';
    return;
  }
  adminUserError.textContent = '';
  adminSuccess.textContent = '';
  socket.emit('adminSetWinStreak', { userId, currentWinStreak: number }, (res) => {
    if (!res.ok) {
      adminUserError.textContent = res.error;
      return;
    }
    adminSuccess.textContent = res.message || 'Đã chỉnh chuỗi thắng.';
    loadAdminUsers(false);
    loadLeaderboard(false);
  });
}

function toggleVip(userId, nextValue) {
  if (!userId) return;
  const action = nextValue ? 'cấp VIP cho' : 'gỡ VIP của';
  if (!confirm(`Bạn chắc chắn muốn ${action} tài khoản này?`)) return;
  adminUserError.textContent = '';
  socket.emit('toggleVip', { userId, isVip: nextValue }, (res) => {
    if (!res.ok) {
      adminUserError.textContent = res.error;
      return;
    }
    adminSuccess.textContent = res.message || 'Đã cập nhật VIP.';
    loadAdminUsers(false);
    loadLeaderboard(false);
  });
}

function toggleTeaBlackWhite(userId, nextValue) {
  adminError.textContent = '';
  socket.emit('toggleTeaBlackWhite', { userId, isTeaBlackWhite: nextValue }, (res) => {
    if (!res.ok) return adminError.textContent = res.error;
    adminSuccess.textContent = res.message || 'Đã cập nhật role Tea Black White.';
    loadAdminUsers();
    loadEventState(false);
  });
}

function toggleStaff(userId, nextValue) {
  adminUserError.textContent = '';
  socket.emit('toggleStaff', { userId, isStaff: nextValue }, (res) => {
    if (!res.ok) return adminUserError.textContent = res.error;
    adminSuccess.textContent = res.message || 'Đã cập nhật Tea Staff.';
    loadAdminUsers(false);
  });
}

function toggleManager(userId, nextValue) {
  adminUserError.textContent = '';
  socket.emit('toggleManager', { userId, isManager: nextValue }, (res) => {
    if (!res.ok) return adminUserError.textContent = res.error;
    adminSuccess.textContent = res.message || 'Đã cập nhật Tea Manager.';
    loadAdminUsers(false);
  });
}

function resetUserPassword(userId, username) {
  if (!userId) return;
  const value = prompt(`Nhập mật khẩu mới cho @${username || 'tài khoản này'} (4-12 ký tự):`);
  if (value === null) return;
  const passwordCheck = validatePasswordClient(value, 'Mật khẩu mới');
  if (passwordCheck) {
    adminUserError.textContent = passwordCheck;
    return;
  }
  if (!confirm(`Đặt lại mật khẩu cho @${username}? Tài khoản này sẽ phải đăng nhập lại.`)) return;
  adminUserError.textContent = '';
  adminSuccess.textContent = '';
  socket.emit('adminSetUserPassword', { userId, newPassword: value }, (res) => {
    if (!res.ok) {
      adminUserError.textContent = res.error;
      return;
    }
    adminSuccess.textContent = res.message || 'Đã đặt lại mật khẩu.';
    loadAdminUsers(false);
  });
}

function unlockAccount(userId, username) {
  if (!userId) return;
  if (!confirm(`Mở khóa tài khoản @${username}?`)) return;
  adminUserError.textContent = '';
  adminSuccess.textContent = '';
  socket.emit('unlockAccount', { userId }, (res) => {
    if (!res.ok) {
      adminUserError.textContent = res.error;
      return;
    }
    adminSuccess.textContent = res.message || 'Đã mở khóa tài khoản.';
    loadAdminUsers(false);
  });
}

function deleteAccount(userId, username) {
  if (!userId) return;
  if (!confirm(`Xóa tài khoản @${username}? Hành động này không thể hoàn tác.`)) return;
  adminUserError.textContent = '';
  socket.emit('deleteAccount', { userId }, (res) => {
    if (!res.ok) {
      adminUserError.textContent = res.error;
      return;
    }
    adminUserError.textContent = '';
    adminSuccess.textContent = res.message || 'Đã xóa tài khoản.';
    loadAdminUsers(false);
    loadAdminLogs(false);
    $('adminHistoryTitle').textContent = 'Chọn một tài khoản để xem lịch sử';
    $('adminHistoryList').innerHTML = '';
  });
}

function viewPlayerHistory(userId) {
  if (!userId) return;
  $('adminHistoryTitle').textContent = 'Đang tải lịch sử...';
  $('adminHistoryList').innerHTML = '';
  socket.emit('getPlayerHistory', { userId, limit: 100 }, (res) => {
    if (!res.ok) {
      $('adminHistoryTitle').textContent = res.error;
      return;
    }
    renderPlayerHistory(res.user, res.history || []);
  });
}

function renderPlayerHistory(user, history) {
  const ip = user.lastIp || 'Chưa có';
  $('adminHistoryTitle').textContent = `${user.displayName} (@${user.username}) — IP gần nhất: ${ip}`;
  const el = $('adminHistoryList');
  if (!history.length) {
    el.innerHTML = '<li class="muted">Tài khoản này chưa có lịch sử đấu.</li>';
    return;
  }
  el.innerHTML = history.map((g) => {
    const label = resultLabel(g.result);
    const time = new Date(g.at).toLocaleString('vi-VN');
    return `
      <li class="admin-log-item">
        <div><b>${label}</b><span class="muted"> | ${escapeHtml(time)} | Phòng ${escapeHtml(g.roomCode || '')}</span></div>
        <div>Đối thủ: <span class="badge">${escapeHtml(g.opponent || 'Không rõ')}${g.opponentUsername ? ` @${escapeHtml(g.opponentUsername)}` : ''}</span></div>
        <div>Tỉ số của người chơi: <b>${escapeHtml(g.score || '')}</b></div>
      </li>
    `;
  }).join('');
}

function renderAdminLogs(logs) {
  const el = $('adminLogList');
  if (!logs.length) {
    el.innerHTML = '<li class="muted">Chưa có ván đấu nào.</li>';
    return;
  }

  el.innerHTML = logs.map((log) => {
    const time = new Date(log.at).toLocaleString('vi-VN');
    const players = (log.players || []).map(p => {
      const result = resultLabel(p.result);
      const ip = p.ip ? ` · IP ${escapeHtml(p.ip)}` : '';
      return `<div><span class="badge">${renderRoleBadges(p)} ${escapeHtml(p.name)}${p.username ? ` @${escapeHtml(p.username)}` : ''}</span> ${result} · ${Number(p.wins || 0)} điểm thắng${ip}</div>`;
    }).join('');
    const rounds = (log.rounds || []).map(r => {
      const ps = (r.players || []).map(p => `${escapeHtml(p.name || '')}: ${Number(p.bid || 0)} điểm`).join(' | ');
      return `<div class="muted small">Vòng ${Number(r.round || 0)}: ${ps}</div>`;
    }).join('');
    return `
      <li class="admin-log-item">
        <div><b>Phòng ${escapeHtml(log.roomCode || '')}</b><span class="muted"> | ${escapeHtml(time)}</span></div>
        <div>Kết quả: <b>${escapeHtml(log.finalScore || '')}</b> | Người thắng: <b>${escapeHtml(log.winnerName || 'Hòa')}</b></div>
        ${players}
        ${rounds}
      </li>
    `;
  }).join('');
}

function resultLabel(result) {
  if (result === 'win') return 'Thắng';
  if (result === 'loss') return 'Thua';
  return 'Hòa';
}

function formatActor(actor) {
  if (!actor) return 'Không rõ';
  if (actor.type === 'user') return `${actor.name} (@${actor.username})`;
  if (actor.type === 'system') return 'Hệ thống';
  return actor.name || 'Không rõ';
}

function eventLabel(event) {
  const map = {
    login_user: 'Đăng nhập tài khoản',
    register_account: 'Tự tạo tài khoản',
    resume_session: 'Tự đăng nhập lại',
    reconnect_room: 'Đăng nhập lại vào ván',
    create_account: 'Tạo tài khoản',
    change_password: 'Đổi mật khẩu',
    update_profile: 'Sửa hồ sơ',
    create_room: 'Tạo phòng',
    join_room: 'Vào phòng',
    start_game: 'Bắt đầu ván',
    restart_game: 'Chơi lại',
    submit_bid: 'Gửi điểm',
    round_result: 'Kết quả vòng',
    game_finished: 'Kết thúc ván',
    disconnect: 'Thoát game',
    update_admin_settings: 'Cập nhật cài đặt hiển thị',
    admin_set_win_streak: 'Admin chỉnh chuỗi thắng'
  };
  return map[event] || event;
}

function formatDetails(details) {
  const clean = { ...details };
  delete clean.action;
  delete clean.roomCode;
  const pairs = Object.entries(clean).filter(([, v]) => v !== '' && v !== null && v !== undefined);
  if (!pairs.length) return '';
  return pairs.map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`).join('\n');
}

function submitBid() {
  bidError.textContent = '';
  socket.emit('submitBid', { bid: $('bidInput').value }, (res) => {
    if (!res.ok) return bidError.textContent = res.error;
    $('bidInput').value = '';
  });
}

socket.on('profileState', (state) => {
  profile = state;
  if (!authBox.classList.contains('hidden')) showDashboard();
  renderProfile();
});

socket.on('roomState', (state) => {
  roomState = state;
  renderGame();
});

socket.on('privateState', (state) => {
  privateState = state;
  mySeat = state.yourSeat;
  renderGame();
});

socket.on('adminBattleLogsState', (state) => {
  if (!profile?.isAdmin) return;
  renderAdminLogs(state?.logs || []);
});

socket.on('adminUsersState', (state) => {
  if (!profile?.isAdmin) return;
  adminUsersState = state?.users || [];
  adminFraudAlertsState = state?.alerts || adminFraudAlertsState || [];
  renderAdminUsers(adminUsersState);
  renderAdminAlerts(adminFraudAlertsState);
});

socket.on('adminFraudAlertsState', (state) => {
  if (!profile?.isAdmin) return;
  adminFraudAlertsState = state?.alerts || [];
  renderAdminAlerts(adminFraudAlertsState);
});

socket.on('adminFraudAlert', (alertData) => {
  if (!profile?.isAdmin || !alertData) return;
  adminFraudAlertsState = [alertData, ...adminFraudAlertsState.filter(a => a.id !== alertData.id)].slice(0, 50);
  renderAdminAlerts(adminFraudAlertsState);
  alert(alertData.message || 'Có cảnh báo IP trùng.');
});


socket.on('leaderboardState', (state) => {
  leaderboardMeta = {
    visible: state?.visible !== false,
    publicEnabled: state?.publicEnabled !== false,
    privileged: !!state?.privileged,
    message: state?.message || ''
  };
  leaderboardState = state?.leaderboard || [];
  renderLeaderboard();
});

socket.on('eventState', (state) => {
  eventState = {
    event: state?.event || {},
    me: state?.me || null,
    tokenLeaderboard: state?.tokenLeaderboard || [],
    teaBlackWhiteLeaderboard: state?.teaBlackWhiteLeaderboard || [],
    grantFeed: state?.grantFeed || [],
    auditFeed: state?.auditFeed || []
  };
  if (profile && state?.me) profile.tokenBalance = Number(state.me.tokenBalance || 0);
  renderEventState();
  if (profile) renderProfileTokenOnly();
});

socket.on('adminSettingsState', (state) => {
  if (!profile?.isAdmin) return;
  adminSettingsState = state?.settings || adminSettingsState;
  renderAdminSettings();
});


socket.on('roomEffect', (effect) => {
  showRoomEffect(effect);
});


socket.on('adminAnnouncement', (data) => {
  showAdminAnnouncement(data);
});

socket.on('playerMoveNotice', (data) => {
  showPlayerMoveNotice(data);
});


socket.on('gameEnded', (data) => {
  finalSummaryState = data?.summary || null;
  roomState = null;
  privateState = null;
  mySeat = null;
  loadLeaderboard(false);
  loadEventState(false);
  showDashboard();
  renderFinalSummary();
});

socket.on('roomClosed', (data) => {
  roomState = null;
  privateState = null;
  mySeat = null;
  showDashboard();
  if (data?.message) alert(data.message);
});


socket.on('passwordResetByAdmin', ({ message } = {}) => {
  alert(message || 'Mật khẩu của bạn đã được admin đặt lại. Hãy đăng nhập lại.');
  localStorage.removeItem(SESSION_KEY);
  location.reload();
});

socket.on('accountDeleted', (data) => {
  localStorage.removeItem(SESSION_KEY);
  alert(data?.message || 'Tài khoản của bạn đã bị admin xóa.');
  location.reload();
});

socket.on('accountLocked', (data) => {
  localStorage.removeItem(SESSION_KEY);
  alert(data?.message || 'Tài khoản của bạn đã bị khóa tạm thời.');
  location.reload();
});

socket.on('accountsRestored', (data) => {
  alert(data?.message || 'Admin vừa khôi phục dữ liệu tài khoản. Trang sẽ tải lại.');
  location.reload();
});

socket.on('kickedByReconnect', (data) => {
  roomState = null;
  privateState = null;
  mySeat = null;
  alert(data?.message || 'Tài khoản này đã đăng nhập ở thiết bị khác.');
  showDashboard();
});

socket.on('connect', () => {
  const token = localStorage.getItem(SESSION_KEY);
  if (token) autoResumeSession(token);
});

function handleAuthSuccess(res) {
  profile = res.profile;
  if (res.sessionToken) localStorage.setItem(SESSION_KEY, res.sessionToken);
  renderProfile();
  applyPremiumExperience();
  loadLeaderboard(false);
  loadEventState(false);
  if (res.rejoined) {
    mySeat = res.rejoined.seat;
    showGame();
  } else {
    showDashboard();
  }
}

function autoResumeSession(token) {
  if (!token) return;
  socket.emit('resumeSession', { token }, (res) => {
    if (!res.ok) {
      localStorage.removeItem(SESSION_KEY);
      if (!profile) authError.textContent = '';
      return;
    }
    handleAuthSuccess(res);
  });
}

function showDashboard() {
  authBox.classList.add('hidden');
  dashboardBox.classList.remove('hidden');
  gameBox.classList.add('hidden');
  renderLeaderboard();
  renderEventState();
  renderFinalSummary();
}

function showGame() {
  authBox.classList.add('hidden');
  dashboardBox.classList.add('hidden');
  gameBox.classList.remove('hidden');
}

function renderProfile() {
  if (!profile) return;

  $('profileName').textContent = profile.displayName;
  $('profileMeta').innerHTML = `${escapeHtml(profile.username)} ${renderRoleBadges(profile)}`;

  setAvatar($('myAvatar'), profile.displayName, profile.avatar || '');
  document.body.style.backgroundImage = '';
  applyPremiumExperience();

  $('profileEditCard').classList.remove('hidden');
  $('accountStatsBlock').classList.remove('hidden');
  $('displayNameInput').value = profile.displayName;

  const mediaAllowed = canChangeProfileMedia();
  $('avatarFile').disabled = !mediaAllowed;
  $('clearAvatarBtn').disabled = !mediaAllowed;
  const vipNotice = $('vipAvatarNotice');
  if (vipNotice) vipNotice.classList.toggle('hidden', mediaAllowed);

  const statData = profile.stats || { total: 0, wins: 0, losses: 0, draws: 0, winRate: 0, recent: [] };
  $('statRate').textContent = `${statData.winRate || 0}%`;
  $('statTotal').textContent = statData.total || 0;
  $('statWLD').textContent = `${statData.wins || 0}/${statData.losses || 0}/${statData.draws || 0}`;
  renderProfileTokenOnly();

  if (!statData.recent || !statData.recent.length) {
    $('recentList').innerHTML = '<li class="muted">Chưa có ván nào được lưu.</li>';
  } else {
    $('recentList').innerHTML = statData.recent.map((g) => {
      const label = g.result === 'win' ? 'Thắng' : g.result === 'loss' ? 'Thua' : 'Hòa';
      const date = new Date(g.at).toLocaleString('vi-VN');
      return `<li>${label} vs ${escapeHtml(g.opponent)} | tỉ số ${escapeHtml(g.score)} | ${escapeHtml(date)}</li>`;
    }).join('');
  }

  $('adminPanel').classList.toggle('hidden', !profile.isAdmin);
  $('passwordPanel').classList.remove('hidden');

  renderLeaderboard();
  renderEventState();

  if (profile.isAdmin && !adminLogsLoaded) {
    adminLogsLoaded = true;
    loadAdminLogs(false);
  }
  if (profile.isAdmin && !adminUsersLoaded) {
    adminUsersLoaded = true;
    loadAdminUsers(false);
  }
  if (profile.isAdmin && !adminSettingsLoaded) {
    adminSettingsLoaded = true;
    loadAdminSettings(false);
  }
}

function renderGame() {
  if (!roomState) return;

  const hasAdmin = roomState.players.some(p => p?.isAdmin);
  const hasVip = roomState.players.some(p => p?.isVip);
  gameBox.classList.toggle('room-has-admin', hasAdmin);
  gameBox.classList.toggle('room-has-vip', hasVip);

  $('roomCode').textContent = roomState.code;
  const eventMeta = $('eventRoomMeta');
  if (roomState.isEvent && roomState.event) {
    eventMeta.classList.remove('hidden');
    eventMeta.textContent = `🍵 Phòng Trà Nguyệt · 🍃 ${formatToken(roomState.event.wager)} TeaCoin/người · Thưởng dự kiến 🍃 ${formatToken(roomState.event.estimatedPrize)} TeaCoin`;
  } else {
    eventMeta.classList.add('hidden');
    eventMeta.textContent = '';
  }

  renderPlayer(0);
  renderPlayer(1);
  renderStatus();
  renderPrivate();
  renderLastRound();
  renderLog();
}

function renderPlayer(seat) {
  const p = roomState.players[seat];
  const card = $(`p${seat}Card`);
  card.classList.toggle('me', mySeat === seat);
  card.classList.toggle('player-admin', !!p.isAdmin);
  card.classList.toggle('player-vip', !!p.isVip && !p.isAdmin);
  setAvatar($(`p${seat}Avatar`), p.name || `P${seat + 1}`, p.avatar);
  const medal = p.badge?.icon ? `<span class="rank-badge" title="${escapeHtml(p.badge.label || '')}">${p.badge.icon}</span>` : '';
  const roleBadges = `${renderRoleBadges(p)} ${roomState.isEvent ? renderEventRoleBadges(p) : ''}`.trim();
  $(`p${seat}Name`).innerHTML = p.name
    ? `${medal} ${roleBadges} ${escapeHtml(p.name)}${mySeat === seat ? ' <span class="muted">(Bạn)</span>' : ''}`
    : `Đang chờ người chơi ${seat + 1}`;
  $(`p${seat}Remain`).textContent = p.name ? (p.remaining === null ? 'Ẩn' : p.remaining) : '-';
  $(`p${seat}Tier`).textContent = p.tier || '-';
  $(`p${seat}Wins`).textContent = p.wins || 0;
  [`p${seat}Remain`, `p${seat}Tier`, `p${seat}Wins`].forEach((id) => {
    const el = $(id);
    el.classList.toggle('admin-score-glow', !!p.isAdmin);
    el.classList.toggle('vip-score-glow', !!p.isVip && !p.isAdmin);
  });
  $(`p${seat}Sub`).textContent = p.submittedThisRound ? 'Đã gửi điểm vòng này' : 'Chưa gửi';
}

function renderStatus() {
  const p0 = roomState.players[0]?.name;
  const p1 = roomState.players[1]?.name;
  const isHost = mySeat === 0;

  $('startBtn').classList.add('hidden');
  $('restartBtn').classList.add('hidden');

  if (!roomState.started) {
    $('statusTitle').textContent = 'Phòng chờ';
    $('statusText').textContent = roomState.isEvent
      ? (p1 ? `Đủ 2 người. Khi bắt đầu, mỗi người sẽ bị khóa ${formatToken(roomState.event?.wager || 0)} TeaCoin.` : 'Gửi mã phòng Trà Nguyệt cho đối thủ. TeaCoin chưa bị trừ khi đang chờ.')
      : (p1 ? 'Đủ 2 người. Chủ phòng có thể bắt đầu.' : 'Gửi mã phòng cho bạn để vào chơi.');
    if (isHost && p0 && p1) $('startBtn').classList.remove('hidden');
    return;
  }

  if (roomState.finished) {
    $('statusTitle').textContent = 'Kết thúc ván';
    const a = roomState.players[0].wins;
    const b = roomState.players[1].wins;
    let text = `Tỉ số ${a}-${b}. `;
    if (a > b) text += `${roomState.players[0].name} thắng chung cuộc.`;
    else if (b > a) text += `${roomState.players[1].name} thắng chung cuộc.`;
    else text += 'Hai người hòa.';
    $('statusText').textContent = text + ' Nếu dùng tài khoản, kết quả đã được lưu vào 10 ván gần nhất.';
    return;
  }

  const firstName = roomState.players[roomState.firstSeat].name;
  const secondSeat = roomState.firstSeat === 0 ? 1 : 0;
  const secondName = roomState.players[secondSeat].name;

  $('statusTitle').textContent = `Vòng ${roomState.round}/${roomState.maxRounds} · Đạt ${roomState.targetWins || 5} điểm thắng vòng là thắng`;
  if (roomState.phase === 'waiting_first') {
    $('statusText').textContent = `Lượt ${firstName} đi trước.`;
  } else {
    $('statusText').textContent = `${firstName} đã gửi. Tới lượt ${secondName}.`;
  }
}

function renderPrivate() {
  if (!privateState || !roomState.started || roomState.finished) {
    $('privateInfo').textContent = 'Chưa có thông tin riêng.';
    $('bidBtn').disabled = true;
    $('bidInput').disabled = true;
    return;
  }

  const opp = privateState.opponentPublicInfo;

  let text = `Bạn còn ${privateState.yourRemaining} điểm, mốc ${privateState.yourTier}. `;
  if (opp) text += `Đối thủ vừa gửi: ${opp.color}, mốc còn lại ${opp.tier}.`;
  else text += 'Chưa có thông tin lượt này từ đối thủ.';

  if (privateState.yourBidSubmitted) text += ` Bạn đã gửi điểm vòng này.`;
  else if (privateState.canSubmit) text += ` Đang tới lượt bạn.`;
  else text += ` Chưa tới lượt bạn.`;

  $('privateInfo').textContent = text;
  $('bidBtn').disabled = !privateState.canSubmit;
  $('bidInput').disabled = !privateState.canSubmit;
  $('bidInput').max = privateState.yourRemaining;
}

function renderLastRound() {
  const lr = roomState.lastRound;
  if (!lr) {
    $('lastRound').textContent = 'Chưa có.';
    return;
  }

  const html = `
    <p><b>${escapeHtml(lr.resultText)}</b></p>
    ${lr.players.map(p => `
      <p>
        <span class="badge">${escapeHtml(p.name)}</span>
        ${escapeHtml(p.color)}, mốc ${escapeHtml(p.tier)}${p.remaining === null ? '' : `, còn ${p.remaining} điểm`}
      </p>
    `).join('')}
  `;
  $('lastRound').innerHTML = html;
}

function renderLog() {
  $('logList').innerHTML = roomState.log.map(item => `<li>${escapeHtml(item)}</li>`).join('');
}

function renderUserMini(user, options = {}) {
  const status = user.online ? '<span class="online-dot"></span>Online' : 'Offline';
  const eventBadges = options.showEventRoles ? renderEventRoleBadges(user) : '';
  return `
    <div class="mini-user ${user.isAdmin ? 'mini-admin' : ''} ${user.isVip ? 'mini-vip' : ''}">
      <div class="avatar small-avatar" style="${user.avatar ? `background-image:url('${user.avatar.replaceAll("'", "%27")}')` : ''}">${user.avatar ? '' : escapeHtml(String(user.displayName || '?').charAt(0).toUpperCase())}</div>
      <div class="mini-user-info">
        <b>${renderRoleBadges(user)} ${eventBadges} ${escapeHtml(user.displayName)}</b>
        <span class="muted">@${escapeHtml(user.username)} · ${status} · chuỗi ${Number(user.currentWinStreak || 0)}</span>
      </div>
    </div>
  `;
}

function renderLeaderboard() {
  const el = $('leaderboardList');
  if (!el) return;
  if (!leaderboardMeta.visible) {
    $('leaderboardStatus').textContent = leaderboardMeta.message || 'Bảng xếp hạng đang được admin tắt.';
    el.innerHTML = '<li class="muted">Bảng xếp hạng đang được admin tắt. Chỉ VIP/Admin mới xem được.</li>';
    return;
  }
  $('leaderboardStatus').textContent = leaderboardMeta.publicEnabled ? '' : 'Bảng xếp hạng đang tắt với người thường. Bạn xem được vì là VIP/Admin.';
  if (!leaderboardState.length) {
    el.innerHTML = '<li class="muted">Chưa ai có chuỗi thắng từ 3 trở lên.</li>';
    return;
  }
  el.innerHTML = leaderboardState.map((u, idx) => `
    <li class="leaderboard-row">
      <span class="rank">${u.badge?.icon || `#${idx + 1}`}</span>
      ${renderUserMini(u)}
      <div class="streak-box"><b>${Number(u.currentWinStreak || 0)}</b><span>chuỗi hiện tại</span></div>
      <div class="streak-box"><b>${Number(u.bestWinStreak || 0)}</b><span>cao nhất</span></div>
    </li>
  `).join('');
}

function renderFinalSummary() {
  const card = $('finalSummaryCard');
  if (!card) return;
  if (!finalSummaryState) {
    card.classList.add('hidden');
    return;
  }

  card.classList.remove('hidden');
  const s = finalSummaryState;
  const time = s.at ? new Date(s.at).toLocaleString('vi-VN') : '';
  $('finalSummaryTitle').textContent = s.winnerSeat === null
    ? `Kết quả phòng ${s.roomCode || ''} — Hòa`
    : `Kết quả phòng ${s.roomCode || ''} — ${s.winnerName || ''} thắng`;
  let meta = `Tỉ số ${s.finalScore || ''}${time ? ` | ${time}` : ''}. Hai người chơi đã được đưa ra khỏi phòng, muốn chơi tiếp hãy tạo phòng mới.`;
  if (s.isEvent && s.eventSettlement) {
    const e = s.eventSettlement;
    if (e.type === 'winner') meta += ` Người thắng nhận ${formatToken(e.prize)} TeaCoin, phí quỹ mùa ${formatToken(e.fee)} TeaCoin.`;
    if (e.type === 'refund') meta += ' Ván hòa/đóng phòng nên hệ thống đã hoàn đủ TeaCoin cược.';
  }
  $('finalSummaryMeta').textContent = meta;

  if (s.matchLogVisible === false) {
    $('finalRoundList').innerHTML = `<li class="admin-log-item muted">${escapeHtml(s.matchLogMessage || 'Log sau trận đấu đang được admin tắt.')}</li>`;
    return;
  }

  const rounds = Array.isArray(s.rounds) ? s.rounds : [];
  $('finalRoundList').innerHTML = rounds.length ? rounds.map((r) => {
    const players = (r.players || []).map((p) => `
      <div>
        <span class="badge">${renderRoleBadges(p)} ${escapeHtml(p.name || 'Không rõ')}</span>
        bỏ <b>${Number(p.bid || 0)}</b> điểm · ${escapeHtml(p.color || '')} · còn ${Number(p.remaining || 0)} điểm · mốc ${escapeHtml(p.tier || '')}
      </div>
    `).join('');
    return `
      <li class="admin-log-item">
        <div><b>Vòng ${Number(r.round || 0)}</b> — ${escapeHtml(r.resultText || '')} <span class="muted">| Tỉ số sau vòng: ${escapeHtml(r.scoreAfterRound || '')}</span></div>
        ${players}
      </li>
    `;
  }).join('') : '<li class="muted">Không có dữ liệu từng vòng.</li>';
}


function formatToken(value) {
  return Math.max(0, Number(value || 0)).toLocaleString('vi-VN');
}

function renderProfileTokenOnly() {
  if ($('profileTokenBalance')) $('profileTokenBalance').textContent = formatToken(profile?.tokenBalance || eventState?.me?.tokenBalance || 0);
}

function renderEventState() {
  const e = eventState?.event || {};
  const me = eventState?.me || {};
  if (!$('eventTitle')) return;
  $('eventTitle').textContent = e.name || 'Đen Trắng Trong Tách Trà Có Trăng Và Sao';
  $('eventStatusText').textContent = e.message || 'Chưa có thông tin event.';
  $('eventMyBalance').textContent = formatToken(me.tokenBalance || profile?.tokenBalance || 0);
  $('eventMaxBet').textContent = formatToken(e.maxBet || 250000);
  $('eventWagerInput').max = Number(e.maxBet || 250000);
  $('eventWagerInput').disabled = !e.active;
  $('createEventRoomBtn').disabled = !e.active;
  $('joinEventRoomBtn').disabled = !e.active;
  $('eventRoomCodeInput').disabled = !e.active;

  $('seasonFundBox').classList.toggle('hidden', !me.canViewFund);
  if (me.canViewFund) $('seasonFundValue').textContent = formatToken(e.seasonFund || 0);
  $('tokenOperatorPanel').classList.toggle('hidden', !(me.canGrant || me.canDeduct));
  $('teaRolePanel').classList.toggle('hidden', !me.canGrantTeaBlackWhite);
  $('removeTeaRoleBtn').classList.toggle('hidden', !me.canRemoveTeaBlackWhite);
  $('grantTokenBtn').classList.toggle('hidden', !me.canGrant);
  $('deductTokenBtn').classList.toggle('hidden', !me.canDeduct);
  $('managerRenamePanel').classList.toggle('hidden', !me.canRename);
  $('eventAdminSettings').classList.toggle('hidden', !me.canManage);
  $('eventAuditPanel').classList.toggle('hidden', !me.canViewFund);
  $('accountCreationPanel').classList.toggle('hidden', !me.canViewAccountStats);
  if (me.canViewAccountStats && !accountCreationStatsLoaded) loadAccountCreationStats(false);

  if (me.canManage) {
    $('eventEnabledInput').checked = !!e.enabled;
    $('eventNameInput').value = e.name || 'Đen Trắng Trong Tách Trà Có Trăng Và Sao';
    $('eventMaxBetInput').value = Number(e.maxBet || 250000);
    if (document.activeElement !== $('eventStartInput')) $('eventStartInput').value = toLocalInputValue(e.startAt);
    if (document.activeElement !== $('eventEndInput')) $('eventEndInput').value = toLocalInputValue(e.endAt);
  }

  const leaders = eventState.tokenLeaderboard || [];
  $('tokenLeaderboardList').innerHTML = leaders.length ? leaders.map((u) => `
    <li class="leaderboard-row token-row">
      <span class="rank">${u.rank <= 3 ? ['🥇','🥈','🥉'][u.rank - 1] : `#${u.rank}`}</span>
      ${renderUserMini({ ...u, online: false }, { showEventRoles: true })}
      <div class="streak-box token-box"><b>🍃 ${formatToken(u.tokenBalance)}</b><span>TeaCoin</span></div>
    </li>
  `).join('') : '<li class="muted">Chưa có dữ liệu TeaCoin.</li>';

  const teaPlayers = eventState.teaBlackWhiteLeaderboard || [];
  $('teaBlackWhiteLeaderboardList').innerHTML = teaPlayers.length ? teaPlayers.map((u) => `
    <li class="leaderboard-row token-row tea-bw-row">
      <span class="rank">${u.rank <= 3 ? ['🥇','🥈','🥉'][u.rank - 1] : `#${u.rank}`}</span>
      ${renderUserMini({ ...u, online: false }, { showEventRoles: true })}
      <div class="streak-box token-box"><b>🍃 ${formatToken(u.tokenBalance)}</b><span>TeaCoin</span></div>
    </li>
  `).join('') : '<li class="muted">Chưa có người chơi mang role Tea Black White.</li>';

  const grants = eventState.grantFeed || [];
  $('publicGrantFeed').innerHTML = grants.length ? grants.map((t) => {
    const time = new Date(t.at).toLocaleString('vi-VN');
    const isDeduct = t.type === 'deduct';
    const action = isDeduct ? 'đã trừ' : 'đã thêm';
    const sign = isDeduct ? '−' : '+';
    return `<li class="admin-log-item tea-ledger-item ${isDeduct ? 'tea-ledger-minus' : 'tea-ledger-plus'}"><b>${escapeHtml(t.actor?.role || 'TEA STAFF')} ${escapeHtml(t.actor?.displayName || '')}</b> ${action} <b>${sign}${formatToken(Math.abs(t.amount))} TeaCoin</b> ${isDeduct ? 'của' : 'cho'} <b>${escapeHtml(t.target?.displayName || t.target?.username || '')}</b><div class="muted small">${escapeHtml(time)}${t.reason ? ` · Lý do: ${escapeHtml(t.reason)}` : ''}</div></li>`;
  }).join('') : '<li class="muted">Chưa có giao dịch TeaCoin công khai.</li>';

  const audit = eventState.auditFeed || [];
  if (me.canViewFund) {
    $('eventAuditList').innerHTML = audit.length ? audit.map((t) => {
      const labels = {
        grant: 'Thêm TeaCoin', deduct: 'Trừ TeaCoin', rename: 'Đổi tên trong event', tea_role_grant: 'Cấp Tea Black White', tea_role_revoke: 'Gỡ Tea Black White', wager_lock: 'Khóa cược', wager_payout: 'Trả thưởng', wager_refund: 'Hoàn cược', season_fee: 'Phí quỹ mùa'
      };
      const time = new Date(t.at).toLocaleString('vi-VN');
      const target = t.target?.displayName ? ` → ${t.target.displayName}` : '';
      return `<li class="admin-log-item"><b>${escapeHtml(labels[t.type] || t.type)}</b>${escapeHtml(target)} · ${t.amount ? formatToken(Math.abs(t.amount)) + ' TeaCoin' : ''}<div class="muted small">${escapeHtml(time)} · ${escapeHtml(t.actor?.displayName || 'Hệ thống')}${t.reason ? ` · ${escapeHtml(t.reason)}` : ''}</div></li>`;
    }).join('') : '<li class="muted">Chưa có log event.</li>';
  }

  updateEventCountdown();
  if (!eventCountdownTimer) eventCountdownTimer = setInterval(updateEventCountdown, 1000);
}

function updateEventCountdown() {
  const e = eventState?.event || {};
  const now = Date.now();
  let target = null;
  let prefix = '';
  if (e.status === 'upcoming' && e.startAt) { target = Date.parse(e.startAt); prefix = 'Bắt đầu sau: '; }
  if (e.status === 'active' && e.endAt) { target = Date.parse(e.endAt); prefix = 'Kết thúc sau: '; }
  if (!target || !Number.isFinite(target)) {
    $('eventCountdown').textContent = e.status === 'active' ? 'Event đang diễn ra.' : (e.message || '');
    return;
  }
  const ms = Math.max(0, target - now);
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  $('eventCountdown').textContent = `${prefix}${days ? `${days} ngày ` : ''}${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(seconds).padStart(2,'0')}`;
}

function isPrivilegedProfile() {
  return profile?.type === 'user' && (profile.isAdmin || profile.isVip);
}

function applyPremiumExperience() {
  const privileged = isPrivilegedProfile();
  const isAdmin = !!profile?.isAdmin;
  const isVipOnly = !!profile?.isVip && !isAdmin;
  document.body.classList.toggle('mystic-theme', privileged);
  document.body.classList.toggle('admin-mystic-theme', privileged && isAdmin);
  document.body.classList.toggle('vip-mystic-theme', privileged && isVipOnly);

  const layer = $('mysticLayer');
  if (layer) layer.classList.toggle('hidden', !privileged);
}

function renderRoleBadges(user) {
  const badges = [];
  if (user?.isAdmin) badges.push('<span class="role-badge role-admin">🛡️ ADMIN</span>');
  if (user?.isVip) badges.push('<span class="role-badge role-vip">💎 VIP</span>');
  return badges.join(' ');
}

function renderEventRoleBadges(user) {
  const badges = [];
  if (user?.isManager) badges.push('<span class="role-badge role-manager">🌙 TEA MANAGER</span>');
  if (user?.isStaff) badges.push('<span class="role-badge role-staff">🍃 TEA STAFF</span>');
  if (user?.isTeaBlackWhite) badges.push('<span class="role-badge role-tea-black-white">🍵 TEA BLACK WHITE</span>');
  return badges.join(' ');
}


function showAdminAnnouncement(data = {}) {
  const layer = $('announcementLayer');
  if (!layer) return;
  const box = document.createElement('div');
  box.className = 'admin-announcement-toast';
  const sender = data.senderName || 'Admin';
  const message = data.message || '';
  const time = data.at ? new Date(data.at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '';
  box.innerHTML = `
    <button class="admin-announcement-close" type="button" aria-label="Tắt thông báo">×</button>
    <div class="admin-announcement-title">🛡️ Admin ${escapeHtml(sender)} thông báo</div>
    <div class="admin-announcement-message">${escapeHtml(message)}</div>
    ${time ? `<div class="admin-announcement-time">${escapeHtml(time)}</div>` : ''}
  `;
  layer.appendChild(box);
  requestAnimationFrame(() => box.classList.add('show'));
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    box.classList.remove('show');
    setTimeout(() => box.remove(), 450);
  };
  const closeBtn = box.querySelector('.admin-announcement-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      close();
    });
  }
  box.addEventListener('click', close);
  setTimeout(close, 8500);
}


function showPlayerMoveNotice(data = {}) {
  const layer = $('announcementLayer');
  if (!layer || !data) return;
  const box = document.createElement('div');
  const color = String(data.color || '').toUpperCase();
  const isWhite = color === 'TRẮNG';
  const playerText = data.playerLabel || (Number.isInteger(data.seat) ? `Người chơi ${data.seat + 1}` : 'Người chơi');
  const name = data.playerName ? ` (${data.playerName})` : '';
  const tierText = data.tier || data.remainingTier || '-';
  box.className = `move-notice-toast ${isWhite ? 'move-white' : 'move-black'}`;
  box.innerHTML = `
    <button class="move-notice-close" type="button" aria-label="Tắt thông báo">×</button>
    <div class="move-notice-title">Vòng ${Number(data.round || roomState?.round || 0)}</div>
    <div class="move-notice-main"><b>${escapeHtml(playerText)}</b>${escapeHtml(name)} đã đi <b>${escapeHtml(color || '-')}</b> · mốc <b>${escapeHtml(tierText)}</b></div>
  `;
  layer.appendChild(box);
  requestAnimationFrame(() => box.classList.add('show'));
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    box.classList.remove('show');
    setTimeout(() => box.remove(), 350);
  };
  const closeBtn = box.querySelector('.move-notice-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      close();
    });
  }
  box.addEventListener('click', close);
  setTimeout(close, 5200);
}

function showRoomEffect(effect) {
  if (!effect || !$('effectLayer')) return;
  const layer = $('effectLayer');
  const div = document.createElement('div');
  div.className = `room-effect-pop ${effect.type === 'admin' ? 'admin-pop' : 'vip-pop'}`;
  div.innerHTML = `
    <div class="effect-burst"></div>
    <div class="effect-icons">${escapeHtml(effect.icons || '')}</div>
    <div class="effect-title">${escapeHtml(effect.labels || '')}</div>
    <div class="effect-message">${escapeHtml(effect.message || '')}</div>
  `;
  layer.appendChild(div);
  document.body.classList.add(effect.type === 'admin' ? 'admin-entry-flash' : 'vip-entry-flash');
  setTimeout(() => div.remove(), 3200);
  setTimeout(() => {
    document.body.classList.remove('admin-entry-flash');
    document.body.classList.remove('vip-entry-flash');
  }, 1800);
}

function setAvatar(el, name, image) {
  const initial = String(name || '?').trim().charAt(0).toUpperCase() || '?';
  if (image) {
    el.textContent = '';
    el.style.backgroundImage = `url("${image}")`;
  } else {
    el.textContent = initial;
    el.style.backgroundImage = '';
  }
}

function readImageFile(file, maxBytes) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve(undefined);
    if (!file.type.startsWith('image/')) return reject(new Error('Chỉ được chọn file ảnh.'));
    if (file.size > maxBytes) return reject(new Error(`Ảnh quá nặng. Tối đa ${Math.round(maxBytes / 1024 / 1024)}MB.`));
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Không đọc được file ảnh.'));
    reader.readAsDataURL(file);
  });
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
