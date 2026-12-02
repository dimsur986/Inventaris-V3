/**
 * TEMPLATE backend untuk aksi "createUser" (Google Apps Script).
 *
 * PENTING — sesuaikan dengan backend Anda yang sudah ada:
 *  1. Nama sheet & urutan kolom (USERS_SHEET, header di bawah).
 *  2. Cara verifikasi token/sesi -> ganti getSessionUser_().
 *  3. Cara hash password -> HARUS sama dengan yang dipakai fungsi login,
 *     kalau tidak user baru tidak bisa masuk.
 *  4. Daftarkan di router doPost:  case 'createUser': return json_(createUser_(body));
 */

const USERS_SHEET = 'USERS';
// Contoh header sheet USERS:
// user_id | username | nama_lengkap | password_hash | salt | role_id | unit | status | created_at | created_by

function createUser_(body) {
  // 1) Otorisasi: hanya admin
  const session = getSessionUser_(body.token);          // <- sesuaikan
  if (!session) return { success: false, message: 'Sesi tidak valid. Silakan login ulang.' };
  if (!/admin/i.test(session.role_id || '')) {
    return { success: false, message: 'Anda tidak memiliki hak untuk menambah user.' };
  }

  // 2) Validasi input (jangan percaya validasi di browser saja)
  const d = body.data || {};
  const username = String(d.username || '').trim().toLowerCase();
  const nama = String(d.nama_lengkap || '').trim();
  const password = String(d.password || '');
  if (!nama) return { success: false, message: 'Nama lengkap wajib diisi.' };
  if (!/^[a-z0-9._-]{4,30}$/.test(username)) return { success: false, message: 'Format username tidak valid.' };
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return { success: false, message: 'Password minimal 8 karakter, mengandung huruf dan angka.' };
  }
  const allowedRoles = ['ROLE-ADMIN', 'ROLE-PETUGAS', 'ROLE-TEKNISI', 'ROLE-VIEWER']; // <- samakan dgn sheet ROLES
  if (allowedRoles.indexOf(d.role_id) === -1) return { success: false, message: 'Role tidak valid.' };

  // 3) Kunci agar dua admin tidak membuat username sama bersamaan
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
    const hash = hashPassword_(password, salt);          // <- samakan dgn login
    const userId = 'USR-' + Utilities.formatString('%04d', rows.length); // contoh penomoran

    const record = {
      user_id: userId, username: username, nama_lengkap: nama,
      password_hash: hash, salt: salt, role_id: d.role_id, unit: d.unit || '',
      status: 'Aktif', created_at: new Date(), created_by: session.username
    };
    sheet.appendRow(head.map(h => record[h] !== undefined ? record[h] : ''));
    return { success: true, message: 'User ' + username + ' berhasil ditambahkan.' };
  } finally {
    lock.releaseLock();
  }
}

function hashPassword_(password, salt) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + password, Utilities.Charset.UTF_8);
  return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

/**
 * Pastikan juga getInitialData mengembalikan daftar user TANPA kolom
 * password_hash dan salt, mis.:
 *   users: users.map(u => ({ user_id: u.user_id, username: u.username,
 *     nama_lengkap: u.nama_lengkap, role_id: u.role_id, unit: u.unit, status: u.status }))
 * dan sebaiknya hanya dikirim bila peminta adalah admin.
 */
