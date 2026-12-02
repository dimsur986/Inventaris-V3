/**
 * ANESTHESIA ASSET MANAGEMENT SYSTEM (AAMS) - RSUA
 * Modul Manajemen User (backend-users.gs) - Kompatibel dengan Backend API v3
 *
 * FUNGSI YANG TERSEDIA:
 *  - createUser(data, adminUser)
 *  - deleteUser(data, adminUser)      -> Nonaktifkan user (Soft Delete)
 *  - reactivateUser(data, adminUser)  -> Aktifkan kembali user
 *  - resetPassword(data, adminUser)   -> Reset password oleh Admin (wajib ganti saat login)
 *  - changePassword(data, user)       -> Ganti password mandiri oleh User
 *  - bootstrapSetPassword()           -> Jalankan manual dari editor untuk set password awal Admin
 */

// ==========================================
// HELPER INTERNAL USER
// ==========================================

// Cari baris user di sheet USERS berdasarkan user_id atau username
function getUserRecord_(identifier) {
  const sheet = getSheet_(SHEET_NAMES.USERS);
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return null;

  const headers = values[0].map(h => String(h).trim());
  const iId = headers.indexOf('user_id');
  const iUser = headers.indexOf('username');
  const target = String(identifier || '').trim().toLowerCase();

  for (let i = 1; i < values.length; i++) {
    const matchId = iId !== -1 && String(values[i][iId]).trim().toLowerCase() === target;
    const matchUser = iUser !== -1 && String(values[i][iUser]).trim().toLowerCase() === target;
    if (matchId || matchUser) {
      return {
        sheet: sheet,
        headers: headers,
        values: values,
        rowIndex: i,
        row: values[i],
        obj: rowToObject_(headers, values[i])
      };
    }
  }
  return null;
}

// Perbarui password_hash, salt, dan (opsional) status must_change_password
function setUserPassword_(userId, newHash, newSalt, mustChange) {
  const rec = getUserRecord_(userId);
  if (!rec) return false;

  const colHash = rec.headers.indexOf('password_hash');
  const colSalt = rec.headers.indexOf('salt');
  const colMust = rec.headers.indexOf('must_change_password');

  if (colHash !== -1) setCellSafe_(rec.sheet.getRange(rec.rowIndex + 1, colHash + 1), newHash, true);
  if (colSalt !== -1) setCellSafe_(rec.sheet.getRange(rec.rowIndex + 1, colSalt + 1), newSalt, true);
  if (colMust !== -1 && mustChange !== undefined) {
    rec.sheet.getRange(rec.rowIndex + 1, colMust + 1).setValue(mustChange ? 'TRUE' : 'FALSE');
  }
  return true;
}

// Validasi kekuatan password minimal 8 karakter, kombinasi huruf & angka
function validatePasswordStrength_(password) {
  if (!password || password.length < 8 || password.length > 128) {
    fail_('Password harus terdiri dari 8 hingga 128 karakter.');
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    fail_('Password wajib mengandung kombinasi huruf dan angka.');
  }
}

// Hitung jumlah admin aktif saat ini (untuk mencegah admin terakhir dinonaktifkan)
function countActiveAdmins_() {
  const users = getSheetObjects(SHEET_NAMES.USERS);
  const roles = getSheetObjects(SHEET_NAMES.ROLES);

  return users.filter(u => {
    if (!isActive_(u.status_aktif)) return false;
    const role = roles.find(r => sameId_(r.role_id, u.role_id)) || {};
    return canManageUsers_(role);
  }).length;
}

// Update kolom last_login (best-effort, dipanggil dari loginUser di dalam lock)
function setUserLastLogin_(userId) {
  const rec = getUserRecord_(userId);
  if (!rec) return;
  const col = rec.headers.indexOf('last_login');
  if (col === -1) return;
  const cell = rec.sheet.getRange(rec.rowIndex + 1, col + 1);
  cell.setNumberFormat('@');
  cell.setValue(Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'));
}

// Tambahkan kolom yang dibutuhkan backend ke sheet USERS bila belum ada.
function ensureUsersColumns_() {
  const sheet = getSheet_(SHEET_NAMES.USERS);
  const headers = getHeaders_(SHEET_NAMES.USERS);
  ['must_change_password', 'created_by'].forEach(name => {
    if (headers.indexOf(name) === -1) {
      sheet.getRange(1, headers.length + 1).setValue(name);
      headers.push(name);
    }
  });
}

// ==========================================
// ENDPOINT MANAJEMEN USER (DIPANGGIL ROUTER)
// ==========================================

function createUser(data, adminUser) {
  requireFields(data, ['username', 'nama_lengkap', 'password', 'role_id']);

  const username = str_(data.username, 'Username', 30, true).toLowerCase();
  if (!/^[a-z0-9._-]{4,30}$/.test(username)) {
    fail_('Username harus 4-30 karakter (huruf kecil, angka, titik, garis bawah, atau strip).');
  }

  const nama = str_(data.nama_lengkap, 'Nama lengkap', 150, true);
  const password = String(data.password || '');
  validatePasswordStrength_(password);

  const roleId = str_(data.role_id, 'Role', 50, true);
  assertRowExists_(SHEET_NAMES.ROLES, 'role_id', roleId, 'Role');

  const unitTugas = str_(data.unit_tugas || data.unit, 'Unit tugas', 100);
  const nip = str_(data.nip, 'NIP', 30);
  ensureUsersColumns_();

  // Cek duplikasi username
  if (getUserRecord_(username)) {
    fail_('Username "' + username + '" sudah terdaftar.');
  }

  const headers = getHeaders_(SHEET_NAMES.USERS);
  const newId = generateNextId(SHEET_NAMES.USERS, 'USR-', 4);
  const salt = Utilities.getUuid().replace(/-/g, '');
  const hash = makePasswordHash_(password, salt);
  const mustChange = data.must_change_password !== undefined ? isTruthy_(data.must_change_password) : true;

  const record = {
    user_id: newId,
    username: username,
    nama_lengkap: nama,
    nip: nip,
    password_hash: hash,
    salt: salt,
    role_id: roleId,
    unit_tugas: unitTugas,
    status_aktif: 'Aktif',
    must_change_password: mustChange ? 'TRUE' : 'FALSE',
    created_at: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'),
    created_by: adminUser.user_id
  };

  // Susun baris mengikuti urutan header sheet USERS
  const row = headers.map(h => (record[h] !== undefined ? record[h] : ''));
  const textCols = ['username', 'nip', 'password_hash', 'salt']
    .map(colName => headers.indexOf(colName))
    .filter(idx => idx !== -1);

  appendRowSafe_(SHEET_NAMES.USERS, row, textCols);
  writeAuditLog(adminUser.user_id, adminUser.role_id, 'CREATE_USER', 'USERS', newId, 'Menambahkan user baru: ' + username + ' (' + roleId + ')');

  return { success: true, user_id: newId, message: 'User ' + username + ' berhasil ditambahkan.' };
}

function deleteUser(data, adminUser) {
  const targetId = str_(data.user_id || data.username, 'Target user', 50, true);
  const rec = getUserRecord_(targetId);
  if (!rec) fail_('User tidak ditemukan.');

  if (sameId_(rec.obj.user_id, adminUser.user_id)) {
    fail_('Anda tidak dapat menonaktifkan akun Anda sendiri.');
  }
  if (!isActive_(rec.obj.status_aktif)) {
    fail_('Akun user ini sudah dalam status Nonaktif.');
  }

  // Pastikan tidak menonaktifkan administrator terakhir
  const roles = getSheetObjects(SHEET_NAMES.ROLES);
  const targetRole = roles.find(r => sameId_(r.role_id, rec.obj.role_id)) || {};
  if (canManageUsers_(targetRole) && countActiveAdmins_() <= 1) {
    fail_('Tidak dapat menonaktifkan administrator terakhir.');
  }

  const colStatus = rec.headers.indexOf('status_aktif');
  if (colStatus === -1) throw new Error('Kolom status_aktif tidak ditemukan di sheet USERS.');

  rec.sheet.getRange(rec.rowIndex + 1, colStatus + 1).setValue('Nonaktif');
  writeAuditLog(adminUser.user_id, adminUser.role_id, 'DEACTIVATE_USER', 'USERS', rec.obj.user_id, 'Menonaktifkan akun: ' + rec.obj.username);

  return { success: true, message: 'Akun ' + rec.obj.nama_lengkap + ' berhasil dinonaktifkan.' };
}

function reactivateUser(data, adminUser) {
  const targetId = str_(data.user_id || data.username, 'Target user', 50, true);
  const rec = getUserRecord_(targetId);
  if (!rec) fail_('User tidak ditemukan.');

  if (isActive_(rec.obj.status_aktif)) {
    fail_('Akun user ini sudah aktif.');
  }

  const colStatus = rec.headers.indexOf('status_aktif');
  if (colStatus === -1) throw new Error('Kolom status_aktif tidak ditemukan di sheet USERS.');

  rec.sheet.getRange(rec.rowIndex + 1, colStatus + 1).setValue('Aktif');
  writeAuditLog(adminUser.user_id, adminUser.role_id, 'REACTIVATE_USER', 'USERS', rec.obj.user_id, 'Mengaktifkan kembali akun: ' + rec.obj.username);

  return { success: true, message: 'Akun ' + rec.obj.nama_lengkap + ' berhasil diaktifkan kembali.' };
}

function resetPassword(data, adminUser) {
  requireFields(data, ['new_password']);
  const targetId = str_(data.user_id || data.username, 'Target user', 50, true);
  const newPassword = String(data.new_password || '');
  validatePasswordStrength_(newPassword);

  const rec = getUserRecord_(targetId);
  if (!rec) fail_('User tidak ditemukan.');

  const newSalt = Utilities.getUuid().replace(/-/g, '');
  const newHash = makePasswordHash_(newPassword, newSalt);
  const mustChange = data.must_change_password !== undefined ? isTruthy_(data.must_change_password) : true;

  // Mengubah hash otomatis membatalkan token aktif user tersebut (tv berubah)
  setUserPassword_(rec.obj.user_id, newHash, newSalt, mustChange);
  clearFailedLogin(rec.obj.username);

  writeAuditLog(adminUser.user_id, adminUser.role_id, 'RESET_PASSWORD', 'USERS', rec.obj.user_id, 'Reset password untuk user: ' + rec.obj.username);
  return { success: true, message: 'Password untuk ' + rec.obj.nama_lengkap + ' berhasil direset.' };
}

function changePassword(data, user) {
  requireFields(data, ['old_password', 'new_password']);
  const oldPassword = String(data.old_password || '');
  const newPassword = String(data.new_password || '');

  if (oldPassword === newPassword) {
    fail_('Password baru tidak boleh sama dengan password lama.');
  }
  validatePasswordStrength_(newPassword);

  const rec = getUserRecord_(user.user_id);
  if (!rec || !isActive_(rec.obj.status_aktif)) fail_('Akun tidak ditemukan atau tidak aktif.');

  const check = verifyPassword_(oldPassword, rec.obj.salt, rec.obj.password_hash);
  if (!check.ok) {
    fail_('Password lama yang Anda masukkan salah.');
  }

  const newSalt = Utilities.getUuid().replace(/-/g, '');
  const newHash = makePasswordHash_(newPassword, newSalt);

  // Set must_change_password menjadi FALSE setelah user mengganti passwordnya
  setUserPassword_(rec.obj.user_id, newHash, newSalt, false);
  writeAuditLog(user.user_id, user.role_id, 'CHANGE_PASSWORD', 'USERS', user.user_id, 'User mengganti password sendiri');

  // Terbitkan token baru agar sesi user saat ini tidak terputus
  const updatedUser = Object.assign({}, rec.obj, { password_hash: newHash });
  return {
    success: true,
    token: issueToken_(updatedUser),
    message: 'Password berhasil diperbarui.'
  };
}

// ==========================================
// FUNGSI BOOTSTRAP MANUAL (JALANKAN DARI EDITOR)
// ==========================================

/**
 * Jalankan fungsi ini SEKALI secara manual dari editor Apps Script untuk
 * mengatur password awal akun Admin di sheet USERS.
 */
function bootstrapSetPassword() {
  const TARGET_USERNAME = 'admin.aams';   // <-- SESUAIKAN dengan username admin di sheet USERS
  const INITIAL_PASSWORD = 'Admin1234';   // <-- SESUAIKAN password awal (min 8 karakter, huruf+angka)

  ensureUsersColumns_();   // pastikan kolom must_change_password & created_by ada
  const rec = getUserRecord_(TARGET_USERNAME);
  if (!rec) {
    throw new Error('Username "' + TARGET_USERNAME + '" tidak ditemukan di sheet USERS.');
  }

  const salt = Utilities.getUuid().replace(/-/g, '');
  const hash = makePasswordHash_(INITIAL_PASSWORD, salt);
  setUserPassword_(rec.obj.user_id, hash, salt, true);

  Logger.log('Berhasil! Password untuk "' + TARGET_USERNAME + '" telah diatur. Wajib ganti password saat login pertama.');
}


/**
 * Jalankan SEKALI dari editor Apps Script pada spreadsheet yang skemanya masih draft.
 * - USERS : menambah must_change_password & created_by
 * - ROLES : menambah kolom izin per-aksi (can_manage_users, can_create_asset, can_transfer,
 *           can_loan, can_maintenance, can_calibrate, can_manage_requirements) dengan nilai awal
 *           yang mengikuti deskripsi tiap role. Kolom yang sudah ada TIDAK ditimpa.
 * Setelah dijalankan, sesuaikan nilai TRUE/FALSE di sheet ROLES bila perlu.
 */
function setupSchema() {
  ensureUsersColumns_();

  const defaults = {
    // [can_manage_users, can_create_asset, can_transfer, can_loan, can_maintenance, can_calibrate, can_manage_requirements]
    'ROL-01': [true,  true,  true,  true,  true,  true,  true ],
    'ROL-02': [false, false, false, false, false, false, false],
    'ROL-03': [false, true,  true,  true,  false, false, true ],
    'ROL-04': [false, false, true,  true,  true,  false, true ],
    'ROL-05': [false, false, false, false, true,  false, false],
    'ROL-06': [false, false, false, false, true,  false, false],
    'ROL-07': [false, false, false, false, false, true,  false]
  };
  const newCols = ['can_manage_users', 'can_create_asset', 'can_transfer', 'can_loan', 'can_maintenance', 'can_calibrate', 'can_manage_requirements'];

  const sheet = getSheet_(SHEET_NAMES.ROLES);
  const headers = getHeaders_(SHEET_NAMES.ROLES);
  const added = [];
  newCols.forEach(name => {
    if (headers.indexOf(name) === -1) {
      sheet.getRange(1, headers.length + 1).setValue(name);
      headers.push(name);
      added.push(name);
    }
  });

  const values = sheet.getDataRange().getValues();
  const iRole = headers.indexOf('role_id');
  for (let r = 1; r < values.length; r++) {
    const def = defaults[String(values[r][iRole]).trim()] || [false, false, false, false, false, false, false];
    newCols.forEach((name, k) => {
      if (added.indexOf(name) === -1) return;   // jangan timpa kolom yang sudah ada
      sheet.getRange(r + 1, headers.indexOf(name) + 1).setValue(def[k]);
    });
  }
  Logger.log('Skema siap. Kolom ROLES ditambahkan: ' + (added.join(', ') || '(tidak ada, sudah lengkap)'));
}

/**
 * OPSIONAL (hardening QR publik). Membuat kolom public_token di ASSETS dan mengisi token acak
 * untuk aset yang belum punya. Setelah ini QR publik wajib membawa token (&t=...), sehingga ID
 * aset tidak bisa ditebak. QR lama yang sudah dicetak harus dicetak ulang dari menu QR Code.
 */
function enablePublicQrTokens() {
  const sheet = getSheet_(SHEET_NAMES.ASSETS);
  const headers = getHeaders_(SHEET_NAMES.ASSETS);
  let col = headers.indexOf('public_token');
  if (col === -1) {
    col = headers.length;
    sheet.getRange(1, col + 1).setValue('public_token');
  }
  const last = sheet.getLastRow();
  if (last < 2) return;
  const iId = headers.indexOf('asset_id');
  const ids = sheet.getRange(2, iId + 1, last - 1, 1).getValues();
  const toks = sheet.getRange(2, col + 1, last - 1, 1).getValues();
  let n = 0;
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim() && !String(toks[i][0]).trim()) {
      toks[i][0] = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
      n++;
    }
  }
  sheet.getRange(2, col + 1, toks.length, 1).setNumberFormat('@').setValues(toks);
  Logger.log('Token QR dibuat untuk ' + n + ' aset.');
}
