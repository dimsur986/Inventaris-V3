/**
 * BACKEND MANAJEMEN USER (Google Apps Script) — createUser & deleteUser
 *
 * CARA PASANG
 * 1) Tempel file ini di proyek Apps Script Anda (file baru).
 * 2) Di router doPost, tambahkan dua case ini (samakan nama pembungkus
 *    respons & variabel isi permintaan dengan case lain di kode Anda):
 *
 *      case 'createUser': return json_(createUser_(body));
 *      case 'deleteUser': return json_(deleteUser_(body));
 *
 * 3) Sesuaikan bagian bertanda  <-- SESUAIKAN
 * 4) Deploy ulang: Deploy > Manage deployments > pensil > New version > Deploy.
 *
 * Contoh header sheet USERS:
 * user_id | username | nama_lengkap | password_hash | salt | role_id | unit | status | created_at | created_by
 */

const USERS_SHEET = 'USERS';                                                   // <-- SESUAIKAN
const ALLOWED_ROLES = ['ROLE-ADMIN', 'ROLE-PETUGAS', 'ROLE-TEKNISI', 'ROLE-VIEWER']; // <-- SESUAIKAN (samakan dgn app.js)

/* ---------- Helper ---------- */

// Pastikan pemanggil adalah admin; kembalikan {session} atau {error}
function requireAdmin_(token) {
  const session = getSessionUser_(token);                                      // <-- SESUAIKAN dgn cara cek token Anda
  if (!session) return { error: { success: false, message: 'Sesi tidak valid. Silakan login ulang.' } };
  if (!/admin/i.test(session.role_id || '')) {
    return { error: { success: false, message: 'Anda tidak memiliki hak untuk mengelola user.' } };
  }
  return { session: session };
}

function hashPassword_(password, salt) {                                       // <-- HARUS sama dgn fungsi login
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + password, Utilities.Charset.UTF_8);
  return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

/* ---------- Tambah user ---------- */

function createUser_(body) {
  const auth = requireAdmin_(body.token);
  if (auth.error) return auth.error;

  const d = body.data || {};
  const username = String(d.username || '').trim().toLowerCase();
  const nama = String(d.nama_lengkap || '').trim();
  const password = String(d.password || '');
  if (!nama) return { success: false, message: 'Nama lengkap wajib diisi.' };
  if (!/^[a-z0-9._-]{4,30}$/.test(username)) return { success: false, message: 'Format username tidak valid.' };
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return { success: false, message: 'Password minimal 8 karakter, mengandung huruf dan angka.' };
  }
  if (ALLOWED_ROLES.indexOf(d.role_id) === -1) return { success: false, message: 'Role tidak valid.' };

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = SpreadsheetApp.getActive().getSheetByName(USERS_SHEET);
    const rows = sheet.getDataRange().getValues();
    const head = rows[0];
    const col = name => head.indexOf(name);

    if (rows.slice(1).some(r => String(r[col('username')]).toLowerCase() === username)) {
      return { success: false, message: 'Username sudah digunakan.' };
    }

    const salt = Utilities.getUuid();
    const record = {
      user_id: 'USR-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
      username: username, nama_lengkap: nama,
      password_hash: hashPassword_(password, salt), salt: salt,
      role_id: d.role_id, unit: d.unit || '', status: 'Aktif',
      created_at: new Date(), created_by: auth.session.username
    };
    sheet.appendRow(head.map(h => record[h] !== undefined ? record[h] : ''));
    return { success: true, message: 'User ' + username + ' berhasil ditambahkan.' };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- Hapus user ---------- */

function deleteUser_(body) {
  const auth = requireAdmin_(body.token);
  if (auth.error) return auth.error;

  const d = body.data || {};
  const targetUsername = String(d.username || '').trim().toLowerCase();
  const targetId = String(d.user_id || '').trim();
  if (!targetUsername && !targetId) return { success: false, message: 'User yang akan dihapus tidak ditentukan.' };

  // Admin tidak boleh menghapus akunnya sendiri
  if (targetUsername && targetUsername === String(auth.session.username).toLowerCase()) {
    return { success: false, message: 'Anda tidak dapat menghapus akun yang sedang dipakai.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = SpreadsheetApp.getActive().getSheetByName(USERS_SHEET);
    const rows = sheet.getDataRange().getValues();
    const head = rows[0];
    const iUser = head.indexOf('username'), iId = head.indexOf('user_id'),
          iRole = head.indexOf('role_id'), iStatus = head.indexOf('status');

    let rowIndex = -1;
    for (let i = 1; i < rows.length; i++) {
      const matchId = targetId && iId > -1 && String(rows[i][iId]) === targetId;
      const matchUser = targetUsername && String(rows[i][iUser]).toLowerCase() === targetUsername;
      if (matchId || matchUser) { rowIndex = i; break; }
    }
    if (rowIndex === -1) return { success: false, message: 'User tidak ditemukan.' };

    // Jaga agar selalu ada minimal satu admin aktif
    const isTargetAdmin = /admin/i.test(String(rows[rowIndex][iRole]));
    if (isTargetAdmin) {
      const activeAdmins = rows.slice(1).filter(r =>
        /admin/i.test(String(r[iRole])) && !/nonaktif/i.test(String(r[iStatus] || ''))).length;
      if (activeAdmins <= 1) return { success: false, message: 'Tidak dapat menghapus administrator terakhir.' };
    }

    const nama = rows[rowIndex][head.indexOf('nama_lengkap')];
    sheet.deleteRow(rowIndex + 1);   // +1 karena indeks sheet dimulai dari 1
    return { success: true, message: 'Akun ' + nama + ' berhasil dihapus.' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * CATATAN KEAMANAN untuk getInitialData:
 * kirim daftar user TANPA password_hash & salt, dan hanya untuk admin, mis.:
 *   users: isAdmin ? users.map(u => ({ user_id: u.user_id, username: u.username,
 *     nama_lengkap: u.nama_lengkap, role_id: u.role_id, unit: u.unit, status: u.status })) : []
 */
