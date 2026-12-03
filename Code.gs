/**
 * ANESTHESIA ASSET MANAGEMENT SYSTEM (AAMS) - RSUA
 * Backend API (Google Apps Script) - REVISI v3 + notifikasi WhatsApp (lihat WhatsApp.gs)
 *
 * Dipasang berdampingan dengan backend-users.gs (satu proyek Apps Script).
 *
 * PERUBAHAN UTAMA v3
 *  1. Hak akses admin kini berbasis kolom ROLES.can_manage_users (bukan regex nama role).
 *     Bila kolom itu BELUM ada, sementara dipakai role_id persis 'ROL-01'.
 *  2. Password memakai PBKDF2-HMAC-SHA256 ("v2$iterasi$hex"). Hash lama (SHA-256 polos)
 *     tetap bisa login dan otomatis di-upgrade saat login berhasil.
 *  3. Token memuat versi password (tv): ganti/reset password otomatis mematikan token lama.
 *  4. Mode login demo DIHAPUS. Untuk akun awal pakai bootstrapSetPassword() (backend-users.gs).
 *  5. Semua input teks disanitasi dari formula injection (=, +, -, @) di semua sheet.
 *  6. Lock hanya untuk aksi tulis; baca/login/QR publik tidak mengantre.
 *  7. Error bisnis (fail_) ditampilkan apa adanya; error internal hanya mengirim kode referensi.
 *  8. Endpoint QR publik: field di-whitelist, rate limit, dan (opsional) token acak per aset
 *     bila sheet ASSETS punya kolom 'public_token'.
 *  9. Validasi status aset (tidak bisa dipinjam/dimutasi/dikalibrasi saat nonaktif, dsb),
 *     validasi tanggal ISO, validasi lokasi/kategori, batas panjang teks.
 * 10. ID memakai counter di Script Properties (tidak lagi memindai seluruh kolom ID).
 * 11. Audit log: akses ditolak, akun terkunci, dan nilai sebelum/sesudah pada updateAsset.
 * 12. Rumus sheet memakai nomor baris nyata (bukan INDIRECT) dan huruf kolom ASSETS dicari dari header.
 *
 * REVISI v3.1
 *  - Action baru deleteAsset (hak akses can_delete): menghapus alat dari daftar aktif (soft delete,
 *    baris tetap ada di sheet supaya riwayat kalibrasi/maintenance/mutasi tidak yatim) + audit log.
 *  - Kolom biaya/harga (ASSETS.harga_pengadaan, MAINTENANCE.biaya_perbaikan) TIDAK lagi dibaca,
 *    divalidasi, atau dikirim ke frontend/export. Kolomnya tetap ada di sheet (urutan kolom tidak
 *    berubah); baris baru diisi kosong pada posisi kolom tersebut.
 *  - Kartu QR publik: ditambah kategori, status kalibrasi, dan catatan singkat (lihat PUBLIC_SHOW_NOTES).
 *  - Referensi gedung/lantai lama ("Gedung Bedah Sentral Lantai 2") tidak dikirim ke frontend.
 *
 * REVISI v3.2 (landing QR publik: Cek Kondisi + Lapor Kendala & Mutasi, tanpa login)
 *  - Action publik baru publicReport (POST, tanpa token sesi): data.aksi 'Rusak' | 'Pindah Lokasi'.
 *    Dijaga public_token (bila kolom ada), rate limit tulis, validasi input. Sheet PUBLIC_REPORTS dibuat otomatis.
 *  - getPublicAssetByQR kini juga mengirim daftar lokasi, lokasi_id, tanggal kalibrasi terakhir, dan riwayat singkat.
 *
 * REVISI v3.3 (status Perbaikan: opsi "Tunggu Respon" + Teknisi manual)
 *  - Field baru di payload createAsset/updateAsset/createMaintenance/quickAction(lapor):
 *      data.tunggu_respon ('Ya' | '')  dan  data.teknisi_manual (teks bebas, maks. 100, boleh kosong).
 *  - Disimpan hanya bila kolomnya ada: ASSETS.tunggu_respon, ASSETS.teknisi_manual,
 *    MAINTENANCE.tunggu_respon, MAINTENANCE.teknisi_manual (header di sheet; posisi SETELAH kolom dasar).
 *  - Nilai di ASSETS dikosongkan otomatis saat alat tidak lagi 'Dalam Perbaikan'.
 *  - Kartu QR publik (getPublicAssetByQR) TIDAK mengirim kedua field ini.
 *
 * KOLOM BARU (opsional, tambahkan di sheet bila ingin memakai fiturnya)
 *  - ASSETS: tunggu_respon, teknisi_manual (v3.3)
 *  - MAINTENANCE: tunggu_respon, teknisi_manual (v3.3)
 *  - ROLES: can_manage_users (wajib disarankan), can_transfer, can_loan, can_maintenance,
 *           can_calibrate, can_manage_requirements, can_create_asset (bila kolom tidak ada -> fallback ke
 *           can_create / can_edit seperti sebelumnya)
 *  - USERS: must_change_password
 *  - ASSETS: public_token
 */

const SHEET_NAMES = {
  USERS: 'USERS',
  ROLES: 'ROLES',
  LOCATIONS: 'LOCATIONS',
  CATEGORIES: 'CATEGORIES',
  ASSETS: 'ASSETS',
  DOCS: 'ASSET_DOCUMENTS',
  CALIBRATION: 'CALIBRATION',
  MAINTENANCE: 'MAINTENANCE',
  TRANSFERS: 'TRANSFERS',
  LOANS: 'LOANS',
  USAGE: 'USAGE_LOGS',
  REQUIREMENTS: 'REQUIREMENTS',
  NOTIFICATIONS: 'NOTIFICATIONS',
  AUDIT: 'AUDIT_LOGS'
};

const TZ = 'Asia/Jakarta';
const TOKEN_TTL_MS = 8 * 60 * 60 * 1000;          // 8 jam
const LEGACY_ADMIN_ROLE_ID = 'ROL-01';         // fallback sementara bila kolom can_manage_users belum ada
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_LOCK_SECONDS = 5 * 60;
const PW_ITERATIONS_DEFAULT = 2000;                // naikkan lewat Script Property PW_ITERATIONS (lihat benchmarkPasswordHash)
const PUBLIC_MAX_PER_MINUTE = 120;                 // batas total permintaan QR publik per menit

// REVISI v3.2: laporan TULIS dari landing QR publik (tanpa login): aksi 'Rusak' dan 'Pindah Lokasi'.
const PUBLIC_REPORT_ACTIONS = ['Rusak', 'Pindah Lokasi'];
const PUBLIC_WRITE_PER_MINUTE = 30;                // batas total laporan publik per menit (semua alat)
const PUBLIC_WRITE_PER_ASSET = 5;                  // batas laporan publik per alat per 10 menit
const PUBLIC_REPORT_SHEET = 'PUBLIC_REPORTS';      // dibuat otomatis bila belum ada (jejak semua laporan publik)
const PUBLIC_REPORT_HEADERS = ['report_id', 'waktu', 'asset_id', 'aksi', 'pelapor', 'lokasi_asal_id', 'lokasi_tujuan', 'catatan', 'referensi_id', 'status'];
const PUBLIC_HISTORY_MAX = 3;                      // jumlah riwayat singkat yang tampil di kartu publik

// Action yang boleh lewat GET (tanpa kredensial, hanya baca).
const GET_ALLOWED_ACTIONS = ['getPublicAssetByQR'];

// Izin per action. Kunci pertama yang KOLOMNYA ADA di sheet ROLES dipakai; bila tidak ada
// satupun, akses ditolak. Dengan begitu kolom spesifik bersifat opsional (fallback ke yang lama).
const ACTION_PERMISSIONS = {
  createAsset:       ['can_create_asset', 'can_create'],
  updateAsset:       ['can_edit'],
  deactivateAsset:   ['can_delete'],
  deleteAsset:       ['can_delete'],
  createTransfer:    ['can_transfer', 'can_create'],
  createLoan:        ['can_loan', 'can_create'],
  returnLoan:        ['can_loan', 'can_edit'],
  createMaintenance: ['can_maintenance', 'can_create'],
  createCalibration: ['can_calibrate', 'can_create'],
  createUsageLog:    ['can_create'],
  saveRequirement:   ['can_manage_requirements', 'can_create'],

  // TAHAP 2: aksi cepat dari kartu QR publik (lihat QUICK_PRESETS). Izin disamakan dengan aksi
  // penuh yang dicerminkannya (bukan izin baru) supaya kolom ROLES yang sudah ada tetap berlaku.
  quickActionCek:    ['can_maintenance', 'can_create'],   // preset 'baik' (Kondisi Baik/Siap Pakai)
  quickActionLapor:  ['can_maintenance', 'can_create'],   // preset bermasalah (lewat createMaintenance)
  quickActionMutasi: ['can_transfer', 'can_create']       // preset 'pindah_lokasi' (lewat createTransfer)
};

// TAHAP 2: preset tombol besar di form aksi cepat (hasil scan QR). key = nilai yang dikirim
// frontend sebagai data.preset. kind menentukan jalur backend yang dipakai (lihat quickAction()).
const QUICK_PRESETS = {
  baik:              { kind: 'cek',    label: 'Kondisi Baik / Siap Pakai' },
  baterai_lemah:     { kind: 'lapor',  label: 'Baterai Lemah' },
  kebocoran_sirkuit: { kind: 'lapor',  label: 'Kebocoran Sirkuit' },
  perlu_kalibrasi:   { kind: 'lapor',  label: 'Perlu Kalibrasi' },
  pindah_lokasi:     { kind: 'mutasi', label: 'Pindah Lokasi' }
};

// Daftar nilai yang sah. null = tidak divalidasi. ISI sesuai dropdown frontend bila ingin ketat,
// mis. kondisi: ['Baik', 'Rusak Ringan', 'Rusak Berat'].
const ENUMS = {
  kondisi: null,
  jenis_maintenance: null,
  status_perbaikan: null
};

// Urutan kolom (indeks 0) sheet LOANS - sesuai urutan array di createLoan.
const LOAN_COL = {
  ID: 0, ASSET: 1, PEMINJAM: 2, UNIT: 3, LOK_ASAL: 4, LOK_TUJUAN: 5,
  TGL_PINJAM: 6, RENCANA_KEMBALI: 7, TGL_KEMBALI: 8, KONDISI_PINJAM: 9,
  KONDISI_KEMBALI: 10, PETUGAS_PINJAM: 11, PETUGAS_TERIMA: 12, STATUS: 13
};

// Kartu QR publik (tanpa login) HANYA mengirim field berikut (lihat getPublicAssetByQR):
//   asset_id, nomor_inventaris, nama_alat, nomor_seri, kategori, lokasi, kondisi, status_operasional,
//   status_kalibrasi, tanggal_kalibrasi_berikutnya, terakhir_dicek, terakhir_dicek_sumber, catatan,
//   (v3.2) lokasi_id, tanggal_kalibrasi_terakhir, riwayat[{tanggal,jenis,ringkas}] + daftar locations[{location_id,nama_lokasi}]
// DILARANG ditambahkan: harga/biaya, vendor, penanggung jawab, URL internal, public_token, data user/role.
const PUBLIC_SHOW_NOTES = true;      // false = kolom ASSETS.keterangan tidak pernah tampil di kartu publik
const PUBLIC_NOTE_MAX = 120;         // catatan singkat dipotong sampai panjang ini

// Kolom biaya/harga: tidak pernah dikirim ke frontend maupun export (kolom di sheet dibiarkan).
const COST_FIELDS = ['harga_pengadaan', 'biaya_perbaikan'];
// Referensi lokasi lama yang sudah dihapus dari tampilan aplikasi.
const LEGACY_BUILDING_RE = /Gedung\s+Bedah\s+Sentral(?:\s+Lantai\s*2)?/gi;
// Kolom ASSETS opsional untuk "waktu pengecekan terakhir" (diisi oleh aksi cepat di Tahap 2).
const LAST_CHECK_COL = 'terakhir_dicek';

function doGet(e) {
  return handleRequest(e, 'GET');
}

function doPost(e) {
  return handleRequest(e, 'POST');
}

// ==========================================
// ROUTER
// ==========================================

function handleRequest(e, method) {
  try {
    e = e || {};
    let payload = {};
    if (method === 'POST' && e.postData && e.postData.contents) {
      try {
        payload = JSON.parse(e.postData.contents);
      } catch (parseErr) {
        fail_('Format permintaan tidak valid.');
      }
    } else if (e.parameter) {
      payload = e.parameter;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail_('Format permintaan tidak valid.');

    const action = String(payload.action || '');
    const token = payload.token || '';
    if (payload.data === undefined || payload.data === null) payload.data = {};
    if (typeof payload.data !== 'object' || Array.isArray(payload.data)) fail_('Format data tidak valid.');

    if (method === 'GET' && GET_ALLOWED_ACTIONS.indexOf(action) === -1) {
      return jsonResponse({ success: false, message: 'Action ini hanya boleh diakses melalui POST.' });
    }

    // --- Endpoint publik (tanpa lock: hanya membaca / sudah mengunci seperlunya) ---
    if (action === 'login') {
      return jsonResponse(loginUser(payload.username, payload.password));
    }
    if (action === 'getPublicAssetByQR') {
      return jsonResponse(getPublicAssetByQR(payload.asset_id, payload.public_token));
    }
    // REVISI v3.2: laporan dari landing QR publik. Hanya POST (GET sudah ditolak di atas karena
    // tidak ada di GET_ALLOWED_ACTIONS). Dijaga public_token (bila ada), rate limit, dan validasi input.
    if (action === 'publicReport') {
      return jsonResponse(submitPublicReport_(payload.asset_id, payload.public_token, payload.data));
    }

    // --- Endpoint terproteksi ---
    const session = verifyToken(token);
    if (!session.valid) {
      return jsonResponse({ success: false, message: 'Sesi tidak valid atau telah berakhir. Silakan login ulang.' });
    }

    // Akun yang wajib ganti password hanya boleh memanggil changePassword.
    if (session.user.must_change_password && action !== 'changePassword') {
      return jsonResponse({ success: false, must_change_password: true, message: 'Anda wajib mengganti password terlebih dahulu.' });
    }

    const d = payload.data;
    const u = session.user;

    switch (action) {
      // Baca: tanpa lock
      case 'getInitialData':
        return jsonResponse(getInitialData(session));
      case 'getExportData':
        return jsonResponse(getExportData(d));

      // Tulis: dikunci
      case 'createAsset':
        requirePermission_(session, action);
        return jsonResponse(withLock_(() => createAsset(d, u)));
      case 'updateAsset':
        requirePermission_(session, action);
        return jsonResponse(withLock_(() => updateAsset(d, u)));
      case 'deactivateAsset':
        requirePermission_(session, action);
        return jsonResponse(withLock_(() => deactivateAsset(payload.asset_id, u)));
      case 'deleteAsset':
        requirePermission_(session, action);
        return jsonResponse(withLock_(() => deleteAsset(payload.asset_id || d.asset_id, u)));
      case 'createTransfer':
        requirePermission_(session, action);
        return jsonResponse(withLock_(() => createTransfer(d, u)));
      case 'createLoan':
        requirePermission_(session, action);
        return jsonResponse(withLock_(() => createLoan(d, u)));
      case 'returnLoan':
        requirePermission_(session, action);
        return jsonResponse(withLock_(() => returnLoan(d, u)));
      case 'createMaintenance': {
        requirePermission_(session, action);
        // Simpan ke Sheets (dengan lock). WhatsApp dikirim SETELAH lock dilepas dan tidak
        // membatalkan data yang sudah tersimpan bila gagal (lihat WhatsApp.gs).
        const saved = withLock_(() => createMaintenance(d, u));
        return jsonResponse(finalizeMaintenanceResponse_(saved, u));
      }
      // TAHAP 2: aksi cepat dari kartu QR publik ('baik' | 'baterai_lemah' | 'kebocoran_sirkuit' |
      // 'perlu_kalibrasi' | 'pindah_lokasi' di d.preset). Permission tergantung jenis preset, jadi
      // dicek di sini (bukan lewat satu requirePermission_(session, action) seperti aksi lain).
      case 'quickAction': {
        const preset = QUICK_PRESETS[str_(d.preset, 'Preset', 50, true)];
        if (!preset) fail_('Preset aksi cepat tidak dikenali.');
        const permAction = preset.kind === 'mutasi' ? 'quickActionMutasi'
          : (preset.kind === 'cek' ? 'quickActionCek' : 'quickActionLapor');
        requirePermission_(session, permAction);
        if (preset.kind === 'lapor') {
          // Sama seperti createMaintenance: simpan dalam lock, kirim WhatsApp SETELAH lock dilepas.
          const saved = withLock_(() => quickActionLapor_(d, preset, u));
          return jsonResponse(finalizeMaintenanceResponse_(saved, u));
        }
        if (preset.kind === 'mutasi') {
          return jsonResponse(withLock_(() => quickActionMutasi_(d, u)));
        }
        return jsonResponse(withLock_(() => quickActionCek_(d, u)));
      }
      case 'createCalibration':
        requirePermission_(session, action);
        return jsonResponse(withLock_(() => createCalibration(d, u)));
      case 'createUsageLog':
        requirePermission_(session, action);
        return jsonResponse(withLock_(() => createUsageLog(d, u)));
      case 'saveRequirement':
        requirePermission_(session, action);
        return jsonResponse(withLock_(() => saveRequirement(d, u)));

      // Manajemen user (backend-users.gs)
      case 'createUser':
        requireUserAdmin_(session);
        return jsonResponse(withLock_(() => createUser(d, u)));
      case 'deleteUser':
        requireUserAdmin_(session);
        return jsonResponse(withLock_(() => deleteUser(d, u)));
      case 'reactivateUser':
        requireUserAdmin_(session);
        return jsonResponse(withLock_(() => reactivateUser(d, u)));
      case 'removeUser':
        requireUserAdmin_(session);
        return jsonResponse(withLock_(() => removeUser(d, u)));

      // Manajemen lokasi (khusus admin)
      case 'createLocation':
        requireUserAdmin_(session);
        return jsonResponse(withLock_(() => createLocation(d, u)));
      case 'updateLocation':
        requireUserAdmin_(session);
        return jsonResponse(withLock_(() => updateLocation(d, u)));
      case 'deleteLocation':
        requireUserAdmin_(session);
        return jsonResponse(withLock_(() => deleteLocation(d, u)));
      case 'resetPassword':
        requireUserAdmin_(session);
        return jsonResponse(withLock_(() => resetPassword(d, u)));
      case 'changePassword':
        return jsonResponse(withLock_(() => changePassword(d, u)));

      default:
        return jsonResponse({ success: false, message: 'Action tidak dikenali: ' + action });
    }
  } catch (err) {
    if (err && err.isAppError) {
      return jsonResponse({ success: false, message: err.message });
    }
    // Error internal: detail hanya di log eksekusi, klien hanya menerima kode referensi.
    const ref = Utilities.getUuid().slice(0, 8).toUpperCase();
    console.error('[' + ref + '] ' + (err && err.stack ? err.stack : err));
    return jsonResponse({ success: false, message: 'Terjadi kesalahan pada server. Kode referensi: ' + ref });
  }
}

// ==========================================
// UTILITAS UMUM
// ==========================================

// Error "bisnis": pesannya aman ditampilkan ke pengguna.
function fail_(message) {
  const err = new Error(message);
  err.isAppError = true;
  throw err;
}

// Jalankan fn dengan script lock. TIDAK boleh disarangkan.
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    fail_('Server sedang sibuk memproses permintaan lain. Silakan coba beberapa saat lagi.');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function isTruthy_(v) {
  return v === true || String(v).trim().toUpperCase() === 'TRUE';
}

function isActive_(v) {
  return String(v).trim().toLowerCase() === 'aktif';
}

function sameId_(a, b) {
  return String(a === undefined || a === null ? '' : a).trim() === String(b === undefined || b === null ? '' : b).trim();
}

function bytesToHex_(bytes) {
  return bytes.map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');
}

function constantTimeEquals_(a, b) {
  a = String(a);
  b = String(b);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// String bersih + batas panjang.
function str_(v, label, max, required) {
  const s = (v === undefined || v === null) ? '' : String(v).trim();
  if (required && !s) fail_(label + ' wajib diisi.');
  const limit = max || 500;
  if (s.length > limit) fail_(label + ' maksimal ' + limit + ' karakter.');
  return s;
}

// Angka >= min (default 0). Kosong -> 0.
function num_(v, label, min) {
  if (v === undefined || v === null || String(v).trim() === '') return 0;
  const n = Number(v);
  if (!isFinite(n)) fail_(label + ' harus berupa angka.');
  if (n < (min === undefined ? 0 : min)) fail_(label + ' tidak boleh kurang dari ' + (min === undefined ? 0 : min) + '.');
  return n;
}

// Tanggal ISO yyyy-MM-dd (boleh diikuti 'T...'). Mengembalikan string yyyy-MM-dd atau ''.
function isoDate_(v, label, required) {
  if (v === undefined || v === null || String(v).trim() === '') {
    if (required) fail_(label + ' wajib diisi.');
    return '';
  }
  const raw = String(v).trim();
  if (!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(raw)) fail_('Format ' + label + ' harus yyyy-MM-dd.');
  const s = raw.slice(0, 10);
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) fail_(label + ' bukan tanggal yang valid.');
  return s;
}

function assertEnum_(value, list, label) {
  if (list && list.indexOf(value) === -1) fail_(label + ' tidak valid: ' + value);
  return value;
}

function requireFields(data, fields) {
  const missing = fields.filter(f => data[f] === undefined || data[f] === null || String(data[f]).trim() === '');
  if (missing.length) fail_('Data wajib belum lengkap: ' + missing.join(', '));
}

function formatDate(d) {
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  return Utilities.formatDate(dt, TZ, 'yyyy-MM-dd');
}

function todayIso_() {
  return formatDate(new Date());
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ==========================================
// HELPER SHEET
// ==========================================

function getSheet_(sheetName) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sheet) throw new Error('Sheet tidak ditemukan: ' + sheetName);
  return sheet;
}

function getHeaders_(sheetName) {
  const sheet = getSheet_(sheetName);
  if (sheet.getLastColumn() < 1) return [];
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(h => String(h).trim());
}

// Sel waktu murni (mis. 08:00) dibaca Sheets sebagai Date tahun 1899; tampilkan sebagai HH:mm.
function convertDateCell_(val) {
  if (val.getFullYear() < 1900) return Utilities.formatDate(val, TZ, 'HH:mm');
  return formatDate(val);
}

function rowToObject_(headers, row) {
  const obj = {};
  headers.forEach((h, idx) => {
    if (!h) return;
    let val = row[idx];
    if (val instanceof Date) val = convertDateCell_(val);
    obj[h] = val;
  });
  return obj;
}

function getSheetObjects(sheetName) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sheet) return [];
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return [];
  const headers = data[0].map(h => String(h).trim());
  return data.slice(1).map(row => rowToObject_(headers, row));
}

function assertRowExists_(sheetName, idHeader, value, label) {
  const found = getSheetObjects(sheetName).some(r => sameId_(r[idHeader], value));
  if (!found) fail_(label + ' tidak ditemukan: ' + value);
}

// --- Sanitasi sel (formula injection) ---
function isRiskyText_(v) {
  return typeof v === 'string' && /^[=+\-@\t\r]/.test(v);
}

// Tulis satu sel; teks berisiko / kolom teks dipaksa format '@' agar tidak dijalankan sebagai rumus.
function setCellSafe_(range, value, forceText) {
  if (forceText || isRiskyText_(value)) range.setNumberFormat('@');
  range.setValue(value);
}

/**
 * Tambah baris. Elemen array boleh berupa { formula: function(rowNum) { return '=...'; } }.
 * textCols = indeks kolom (0-based) yang selalu disimpan sebagai teks (nomor seri, jam, dst).
 */
function appendRowSafe_(sheetName, rowArray, textCols) {
  const sheet = getSheet_(sheetName);
  const rowNum = sheet.getLastRow() + 1;
  if (rowNum > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), rowNum - sheet.getMaxRows());
  const text = textCols || [];
  const isFormulaCell = c => c && typeof c === 'object' && typeof c.formula === 'function';

  const values = rowArray.map(c => {
    if (isFormulaCell(c)) return c.formula(rowNum);
    return (c === undefined || c === null) ? '' : c;
  });
  rowArray.forEach((c, idx) => {
    if (isFormulaCell(c)) return;
    if (text.indexOf(idx) !== -1 || isRiskyText_(c)) sheet.getRange(rowNum, idx + 1).setNumberFormat('@');
  });
  sheet.getRange(rowNum, 1, 1, values.length).setValues([values]);
}

// ID berurutan memakai counter di Script Properties. Pemindaian penuh hanya sekali (saat counter belum ada).
function parseTrailingNum_(idValue, prefix) {
  const s = String(idValue || '');
  if (!s.startsWith(prefix)) return 0;
  const n = parseInt(s.slice(prefix.length), 10);
  return isNaN(n) ? 0 : n;
}

function generateNextId(sheetName, prefix, padLen) {
  const sheet = getSheet_(sheetName);
  const props = PropertiesService.getScriptProperties();
  const key = 'SEQ_' + sheetName + '_' + prefix;
  const lastRow = sheet.getLastRow();

  let cur = parseInt(props.getProperty(key), 10);
  if (isNaN(cur)) {
    cur = 0;
    if (lastRow >= 2) {
      sheet.getRange(2, 1, lastRow - 1, 1).getValues().forEach(r => {
        cur = Math.max(cur, parseTrailingNum_(r[0], prefix));
      });
    }
  }
  // Pengaman bila ada baris yang ditambahkan manual di bawah counter.
  if (lastRow >= 2) cur = Math.max(cur, parseTrailingNum_(sheet.getRange(lastRow, 1).getValue(), prefix));

  const next = cur + 1;
  props.setProperty(key, String(next));
  return prefix + String(next).padStart(padLen, '0');
}

// Audit log bersifat best-effort: kegagalan menulis log TIDAK membatalkan/menggagalkan aksi yang sudah terjadi.
function writeAuditLog(userId, roleId, action, modul, recordId, detail) {
  try {
    const logId = generateNextId(SHEET_NAMES.AUDIT, 'LOG-', 4);
    appendRowSafe_(SHEET_NAMES.AUDIT, [
      logId,
      Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'),
      userId,
      roleId,
      action,
      modul,
      recordId,
      String(detail === undefined || detail === null ? '' : detail).slice(0, 1000),
      'WebApp-AAMS'
    ]);
  } catch (err) {
    console.error('AUDIT_FAILURE: ' + (err && err.stack ? err.stack : err));
  }
}

function auditDenied_(user, what) {
  try {
    withLock_(() => writeAuditLog(user.user_id, user.role_id, 'ACCESS_DENIED', 'AUTH', '-', 'Ditolak: ' + what));
  } catch (err) {
    console.error('AUDIT_DENIED_FAILURE: ' + err);
  }
}

// ==========================================
// AUTENTIKASI, PASSWORD & HAK AKSES
// ==========================================

// --- Hash password ---
function legacySha256_(text) {
  const raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text);
  return bytesToHex_(raw);
}

function getPwIterations_() {
  const n = Number(PropertiesService.getScriptProperties().getProperty('PW_ITERATIONS'));
  if (!n || isNaN(n)) return PW_ITERATIONS_DEFAULT;
  return Math.min(Math.max(Math.floor(n), 1000), 100000);
}

// PBKDF2-HMAC-SHA256, panjang kunci 32 byte (satu blok).
function pbkdf2Hex_(password, salt, iterations) {
  const pw = Utilities.newBlob(String(password)).getBytes();
  const saltBytes = Utilities.newBlob(String(salt)).getBytes();
  let u = Utilities.computeHmacSha256Signature(saltBytes.concat([0, 0, 0, 1]), pw);
  const t = u.slice();
  for (let i = 1; i < iterations; i++) {
    u = Utilities.computeHmacSha256Signature(u, pw);
    for (let j = 0; j < t.length; j++) t[j] ^= u[j];
  }
  return bytesToHex_(t);
}

function makePasswordHash_(password, salt) {
  const iter = getPwIterations_();
  return 'v2$' + iter + '$' + pbkdf2Hex_(password, salt, iter);
}

// Mengembalikan { ok, needsUpgrade }.
function verifyPassword_(password, salt, stored) {
  stored = String(stored || '');
  salt = String(salt || '');
  password = String(password || '');
  if (!salt || !password) return { ok: false, needsUpgrade: false };

  if (stored.indexOf('v2$') === 0) {
    const parts = stored.split('$');
    const iter = Number(parts[1]);
    if (parts.length !== 3 || !iter || iter < 1) return { ok: false, needsUpgrade: false };
    const ok = constantTimeEquals_(pbkdf2Hex_(password, salt, iter), parts[2]);
    return { ok: ok, needsUpgrade: ok && iter < getPwIterations_() };
  }
  // Hash lama: SHA-256(salt + password). Bila cocok, minta di-upgrade.
  const ok = constantTimeEquals_(legacySha256_(salt + password), stored);
  return { ok: ok, needsUpgrade: ok };
}

// Jalankan manual dari editor untuk mengukur kecepatan, lalu atur Script Property PW_ITERATIONS.
// Target wajar: satu hash < 1 detik.
function benchmarkPasswordHash() {
  const tests = [1000, 2000, 5000, 10000];
  tests.forEach(n => {
    const start = Date.now();
    pbkdf2Hex_('contoh-password-1', 'garam-uji', n);
    Logger.log(n + ' iterasi: ' + (Date.now() - start) + ' ms');
  });
}

// Versi token: berubah bila password_hash berubah -> token lama otomatis tidak valid.
function tokenVersion_(passwordHash) {
  return legacySha256_('tv|' + String(passwordHash || '')).slice(0, 16);
}

// --- Secret HMAC token ---
// Jalankan initSecret() SEKALI dari editor pada instalasi baru. Sengaja tidak dibuat otomatis
// agar dua request bersamaan tidak membuat dua secret yang berbeda.
function getAppSecret() {
  const secret = PropertiesService.getScriptProperties().getProperty('APP_TOKEN_SECRET');
  if (!secret) throw new Error('APP_TOKEN_SECRET belum dibuat. Jalankan initSecret() sekali dari editor Apps Script.');
  return secret;
}

function initSecret() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('APP_TOKEN_SECRET')) {
    props.setProperty('APP_TOKEN_SECRET', Utilities.getUuid() + Utilities.getUuid());
  }
  Logger.log('APP_TOKEN_SECRET sudah siap di Script Properties.');
}

function signPayload(payloadB64) {
  const raw = Utilities.computeHmacSha256Signature(payloadB64, getAppSecret());
  return bytesToHex_(raw);
}

// --- Rate limit login (per username, via CacheService) ---
function loginAttemptKey(username) {
  // Di-hash agar panjang key selalu aman (batas CacheService 250 karakter).
  return 'login_attempts_' + legacySha256_(String(username).trim().toLowerCase()).slice(0, 32);
}

function isLoginLocked(username) {
  const count = Number(CacheService.getScriptCache().get(loginAttemptKey(username)) || 0);
  return count >= LOGIN_MAX_ATTEMPTS;
}

// Mengembalikan jumlah gagal saat ini.
function registerFailedLogin(username) {
  const cache = CacheService.getScriptCache();
  const key = loginAttemptKey(username);
  const count = Number(cache.get(key) || 0) + 1;
  cache.put(key, String(count), LOGIN_LOCK_SECONDS);
  return count;
}

function clearFailedLogin(username) {
  CacheService.getScriptCache().remove(loginAttemptKey(username));
}

function issueToken_(user) {
  const tokenPayload = {
    user_id: user.user_id,
    username: user.username,
    nama_lengkap: user.nama_lengkap,
    role_id: user.role_id,
    tv: tokenVersion_(user.password_hash),
    exp: Date.now() + TOKEN_TTL_MS
  };
  const payloadB64 = Utilities.base64Encode(JSON.stringify(tokenPayload));
  return payloadB64 + '.' + signPayload(payloadB64);
}

function loginUser(username, password) {
  username = String(username === undefined || username === null ? '' : username).trim();
  password = String(password === undefined || password === null ? '' : password);
  if (!username || !password) return { success: false, message: 'Username dan password wajib diisi.' };
  if (username.length > 100 || password.length > 128) return { success: false, message: 'Username atau password salah.' };

  if (isLoginLocked(username)) {
    return { success: false, message: 'Terlalu banyak percobaan gagal. Silakan coba lagi dalam beberapa menit.' };
  }

  const failLogin = function () {
    const count = registerFailedLogin(username);
    if (count === LOGIN_MAX_ATTEMPTS) {
      try {
        withLock_(() => writeAuditLog('-', '-', 'LOGIN_LOCKED', 'USERS', username.slice(0, 50), 'Akun terkunci sementara karena percobaan login gagal berulang'));
      } catch (err) {
        console.error('LOCK_AUDIT_FAILURE: ' + err);
      }
    }
    return { success: false, message: 'Username atau password salah.' };
  };

  const users = getSheetObjects(SHEET_NAMES.USERS);
  const user = users.find(u => String(u.username).trim().toLowerCase() === username.toLowerCase() && isActive_(u.status_aktif));
  if (!user) {
    pbkdf2Hex_(password, 'dummy-salt-timing', getPwIterations_());   // samakan waktu respons
    return failLogin();
  }

  const check = verifyPassword_(password, user.salt, user.password_hash);
  if (!check.ok) return failLogin();

  clearFailedLogin(username);

  let currentHash = user.password_hash;
  withLock_(() => {
    if (check.needsUpgrade) {
      try {
        const upgraded = makePasswordHash_(password, user.salt);
        setUserPassword_(user.user_id, upgraded, user.salt);
        currentHash = upgraded;
      } catch (err) {
        console.error('UPGRADE_HASH_FAILURE: ' + (err && err.stack ? err.stack : err));
      }
    }
    try { setUserLastLogin_(user.user_id); } catch (err) { console.error('LAST_LOGIN_FAILURE: ' + err); }
    writeAuditLog(user.user_id, user.role_id, 'LOGIN', 'USERS', user.user_id, 'Login berhasil ke sistem AAMS');
  });

  const roles = getSheetObjects(SHEET_NAMES.ROLES);
  const role = roles.find(r => sameId_(r.role_id, user.role_id)) || {};
  const mustChange = isTruthy_(user.must_change_password);

  return {
    success: true,
    token: issueToken_(Object.assign({}, user, { password_hash: currentHash })),
    must_change_password: mustChange,
    user: {
      user_id: user.user_id,
      username: user.username,
      nama_lengkap: user.nama_lengkap,
      unit_tugas: user.unit_tugas,
      role: role
    }
  };
}

function verifyToken(token) {
  try {
    token = String(token || '');
    const parts = token.split('.');
    if (parts.length !== 2) return { valid: false };

    if (!constantTimeEquals_(parts[1], signPayload(parts[0]))) return { valid: false };

    const decoded = JSON.parse(Utilities.newBlob(Utilities.base64Decode(parts[0])).getDataAsString());
    if (!decoded.exp || Date.now() > decoded.exp || !decoded.tv) return { valid: false };

    // Cek ulang ke sheet USERS: akun nonaktif ditolak, role selalu yang terbaru,
    // dan token mati bila password diganti/direset (tv berbeda).
    const current = getSheetObjects(SHEET_NAMES.USERS).find(u => sameId_(u.user_id, decoded.user_id));
    if (!current || !isActive_(current.status_aktif)) return { valid: false };
    if (!constantTimeEquals_(String(decoded.tv), tokenVersion_(current.password_hash))) return { valid: false };

    const roles = getSheetObjects(SHEET_NAMES.ROLES);
    const role = roles.find(r => sameId_(r.role_id, current.role_id)) || {};
    const user = Object.assign({}, decoded, {
      username: current.username,
      nama_lengkap: current.nama_lengkap,
      role_id: current.role_id,
      must_change_password: isTruthy_(current.must_change_password)
    });
    return { valid: true, user: user, role: role };
  } catch (e) {
    return { valid: false };
  }
}

// Izin berbasis kolom ROLES (lihat ACTION_PERMISSIONS).
function requirePermission_(session, action) {
  const keys = ACTION_PERMISSIONS[action] || [];
  const role = session.role || {};
  let key = null;
  for (let i = 0; i < keys.length; i++) {
    if (role[keys[i]] !== undefined) { key = keys[i]; break; }
  }
  if (!key || !isTruthy_(role[key])) {
    const needed = key || keys[0] || action;
    auditDenied_(session.user, action + ' (' + needed + ')');
    fail_('Akses ditolak: Anda tidak memiliki hak akses (' + needed + ').');
  }
}

// Admin pengelola user = kolom ROLES.can_manage_users bernilai TRUE.
// Selama kolom itu belum ada di sheet, fallback ke role_id persis LEGACY_ADMIN_ROLE_ID.
function canManageUsers_(role) {
  role = role || {};
  if (role.can_manage_users !== undefined) return isTruthy_(role.can_manage_users);
  return sameId_(role.role_id, LEGACY_ADMIN_ROLE_ID);
}

function requireUserAdmin_(session) {
  if (!session || !session.user || !canManageUsers_(session.role)) {
    if (session && session.user) auditDenied_(session.user, 'manajemen user');
    fail_('Akses ditolak: hanya administrator yang dapat mengelola user.');
  }
}

// ==========================================
// DATA RETRIEVAL & QR PUBLIC VIEW
// ==========================================

// Salinan baris tanpa kolom tertentu (dipakai agar kolom biaya/harga tidak pernah keluar dari server).
function omitFields_(rows, fields) {
  return rows.map(r => {
    const o = Object.assign({}, r);
    fields.forEach(f => { delete o[f]; });
    return o;
  });
}

function getInitialData(session) {
  const isAdmin = canManageUsers_(session.role);
  const u = session.user;
  const allUsers = getSheetObjects(SHEET_NAMES.USERS);
  const meRow = allUsers.find(x => sameId_(x.user_id, u.user_id)) || {};
  const data = {
    // Profil & role terbaru, supaya frontend selalu sinkron dengan sheet USERS/ROLES.
    me: {
      user_id: u.user_id,
      username: u.username,
      nama_lengkap: u.nama_lengkap,
      unit_tugas: meRow.unit_tugas || '',
      role: session.role
    },
    locations: omitFields_(getSheetObjects(SHEET_NAMES.LOCATIONS), ['gedung_lantai']),
    categories: getSheetObjects(SHEET_NAMES.CATEGORIES),
    assets: omitFields_(getSheetObjects(SHEET_NAMES.ASSETS).filter(a => isActive_(a.status_aktif)), COST_FIELDS),
    calibrations: getSheetObjects(SHEET_NAMES.CALIBRATION),
    maintenances: omitFields_(getSheetObjects(SHEET_NAMES.MAINTENANCE), COST_FIELDS),
    transfers: getSheetObjects(SHEET_NAMES.TRANSFERS),
    loans: getSheetObjects(SHEET_NAMES.LOANS),
    usage_logs: getSheetObjects(SHEET_NAMES.USAGE),
    requirements: getSheetObjects(SHEET_NAMES.REQUIREMENTS),
    notifications: getSheetObjects(SHEET_NAMES.NOTIFICATIONS),
    // Tidak pernah mengirim password_hash/salt. username, NIP & status hanya untuk admin.
    users: allUsers.map(x => {
      const item = {
        user_id: x.user_id,
        nama_lengkap: x.nama_lengkap,
        unit_tugas: x.unit_tugas,
        role_id: x.role_id
      };
      if (isAdmin) {
        item.username = x.username;
        item.nip = x.nip;
        item.status_aktif = x.status_aktif;
      }
      return item;
    })
  };
  // Daftar role dipakai halaman Manajemen User (dropdown & label role).
  if (isAdmin) data.roles = getSheetObjects(SHEET_NAMES.ROLES);
  return { success: true, data: data };
}

// ==========================================
// MANAJEMEN LOKASI (ADMIN)
// ==========================================

// Kolom keterangan bersifat opsional: dipakai bila sheet LOCATIONS memilikinya.
const LOCATION_DESC_COLS = ['keterangan', 'deskripsi'];

// Kolom di sheet lain yang menyimpan location_id (dipakai untuk mencegah penghapusan lokasi yang masih terpakai).
const LOCATION_REF_COLUMNS = [
  [SHEET_NAMES.ASSETS, ['location_id']],
  [SHEET_NAMES.TRANSFERS, ['lokasi_asal_id', 'lokasi_tujuan_id']],
  [SHEET_NAMES.LOANS, ['lokasi_asal_id', 'lokasi_tujuan_id']],
  [SHEET_NAMES.USAGE, ['location_id']],
  [SHEET_NAMES.REQUIREMENTS, ['location_id']]
];

function getLocationRecord_(locationId) {
  const sheet = getSheet_(SHEET_NAMES.LOCATIONS);
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return null;
  const headers = values[0].map(h => String(h).trim());
  const iId = headers.indexOf('location_id');
  if (iId === -1) throw new Error('Kolom location_id tidak ditemukan di sheet LOCATIONS.');
  for (let i = 1; i < values.length; i++) {
    if (sameId_(values[i][iId], locationId)) {
      return { sheet: sheet, headers: headers, rowIndex: i, obj: rowToObject_(headers, values[i]) };
    }
  }
  return null;
}

// ID baru mengikuti pola ID yang sudah ada (awalan & jumlah digit), mis. LOC-01 -> LOC-02.
function nextLocationId_() {
  let best = null;
  getSheetObjects(SHEET_NAMES.LOCATIONS).forEach(r => {
    const m = /^(.*?)(\d+)$/.exec(String(r.location_id || '').trim());
    if (!m) return;
    const n = parseInt(m[2], 10);
    if (!best || n > best.n) best = { prefix: m[1], n: n, pad: m[2].length };
  });
  if (!best) best = { prefix: 'LOC-', n: 0, pad: 2 };
  return best.prefix + String(best.n + 1).padStart(best.pad, '0');
}

function assertLocationNameFree_(name, exceptId) {
  const target = name.trim().toLowerCase();
  const dup = getSheetObjects(SHEET_NAMES.LOCATIONS).some(l =>
    String(l.nama_lokasi || '').trim().toLowerCase() === target && !sameId_(l.location_id, exceptId));
  if (dup) fail_('Nama lokasi "' + name + '" sudah ada.');
}

function createLocation(data, adminUser) {
  requireFields(data, ['nama_lokasi']);
  const nama = str_(data.nama_lokasi, 'Nama lokasi', 100, true);
  const ket = str_(data.keterangan, 'Keterangan', 300);
  assertLocationNameFree_(nama, '');

  const headers = getHeaders_(SHEET_NAMES.LOCATIONS);
  if (headers.indexOf('location_id') === -1 || headers.indexOf('nama_lokasi') === -1) {
    throw new Error('Sheet LOCATIONS wajib memiliki kolom location_id dan nama_lokasi.');
  }
  const newId = nextLocationId_();
  const descCol = LOCATION_DESC_COLS.filter(c => headers.indexOf(c) !== -1)[0];

  const record = { location_id: newId, nama_lokasi: nama };
  if (descCol) record[descCol] = ket;
  if (headers.indexOf('status_aktif') !== -1) record.status_aktif = 'Aktif';

  const row = headers.map(h => (record[h] !== undefined ? record[h] : ''));
  const textCols = ['location_id', 'nama_lokasi'].map(c => headers.indexOf(c));
  appendRowSafe_(SHEET_NAMES.LOCATIONS, row, textCols);
  writeAuditLog(adminUser.user_id, adminUser.role_id, 'CREATE_LOCATION', 'LOCATIONS', newId, 'Menambahkan lokasi: ' + nama);
  return { success: true, location_id: newId, message: 'Lokasi "' + nama + '" berhasil ditambahkan.' };
}

function updateLocation(data, adminUser) {
  requireFields(data, ['location_id', 'nama_lokasi']);
  const rec = getLocationRecord_(str_(data.location_id, 'Lokasi', 50, true));
  if (!rec) fail_('Lokasi tidak ditemukan.');
  const nama = str_(data.nama_lokasi, 'Nama lokasi', 100, true);
  assertLocationNameFree_(nama, rec.obj.location_id);

  const old = String(rec.obj.nama_lokasi || '');
  const colName = rec.headers.indexOf('nama_lokasi');
  if (colName === -1) throw new Error('Kolom nama_lokasi tidak ditemukan di sheet LOCATIONS.');
  setCellSafe_(rec.sheet.getRange(rec.rowIndex + 1, colName + 1), nama, true);

  const descCol = LOCATION_DESC_COLS.filter(c => rec.headers.indexOf(c) !== -1)[0];
  if (descCol && data.keterangan !== undefined) {
    const ket = str_(data.keterangan, 'Keterangan', 300);
    setCellSafe_(rec.sheet.getRange(rec.rowIndex + 1, rec.headers.indexOf(descCol) + 1), ket, true);
  }
  writeAuditLog(adminUser.user_id, adminUser.role_id, 'UPDATE_LOCATION', 'LOCATIONS', rec.obj.location_id, 'Ubah lokasi: "' + old + '" -> "' + nama + '"');
  return { success: true, message: 'Lokasi berhasil diperbarui.' };
}

function deleteLocation(data, adminUser) {
  requireFields(data, ['location_id']);
  const rec = getLocationRecord_(str_(data.location_id, 'Lokasi', 50, true));
  if (!rec) fail_('Lokasi tidak ditemukan.');

  // Lokasi yang masih dipakai data lain tidak boleh dihapus.
  const used = [];
  LOCATION_REF_COLUMNS.forEach(pair => {
    const rows = getSheetObjects(pair[0]);
    const n = rows.filter(r => pair[1].some(col => sameId_(r[col], rec.obj.location_id))).length;
    if (n > 0) used.push(pair[0] + ' (' + n + ' data)');
  });
  if (used.length) {
    fail_('Lokasi tidak dapat dihapus karena masih dipakai di: ' + used.join(', ') + '. Pindahkan data tersebut ke lokasi lain terlebih dahulu, atau cukup ubah namanya.');
  }

  rec.sheet.deleteRow(rec.rowIndex + 1);
  writeAuditLog(adminUser.user_id, adminUser.role_id, 'DELETE_LOCATION', 'LOCATIONS', rec.obj.location_id, 'Menghapus lokasi: ' + rec.obj.nama_lokasi);
  return { success: true, message: 'Lokasi "' + rec.obj.nama_lokasi + '" berhasil dihapus.' };
}

// ==========================================
// EXPORT LAPORAN (mengikuti persis isi sheet)
// ==========================================

// Sheet yang boleh diekspor + kolom rahasia yang tidak ikut diekspor.
const EXPORT_SHEETS = {
  ASSETS: SHEET_NAMES.ASSETS,
  CALIBRATION: SHEET_NAMES.CALIBRATION,
  MAINTENANCE: SHEET_NAMES.MAINTENANCE,
  REQUIREMENTS: SHEET_NAMES.REQUIREMENTS
};
const EXPORT_HIDDEN_COLS = ['public_token'].concat(COST_FIELDS);   // token rahasia + kolom biaya/harga tidak ikut diekspor

/**
 * Mengembalikan isi sheet apa adanya: urutan kolom & nama header sama dengan Google Sheet,
 * seluruh baris (termasuk aset nonaktif), angka tetap angka, tanggal menjadi yyyy-MM-dd.
 */
function getExportData(data) {
  const key = String((data && data.sheet) || '').trim().toUpperCase();
  const sheetName = EXPORT_SHEETS[key];
  if (!sheetName) fail_('Sheet tidak dikenali untuk export.');

  const sheet = getSheet_(sheetName);
  const values = sheet.getDataRange().getValues();
  if (values.length < 1) return { success: true, data: { sheet: sheetName, headers: [], rows: [] } };

  const allHeaders = values[0].map(h => String(h).trim());
  const keep = [];
  allHeaders.forEach((h, idx) => {
    if (h && EXPORT_HIDDEN_COLS.indexOf(h) === -1) keep.push(idx);
  });

  const rows = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const hasData = keep.some(i => String(row[i] === null || row[i] === undefined ? '' : row[i]).trim() !== '');
    if (!hasData) continue;   // lewati baris kosong
    rows.push(keep.map(i => {
      const v = row[i];
      if (v === null || v === undefined) return '';
      if (v instanceof Date) return isNaN(v.getTime()) ? '' : convertDateCell_(v);
      return v;
    }));
  }
  return { success: true, data: { sheet: sheetName, headers: keep.map(i => allHeaders[i]), rows: rows } };
}

function enforcePublicRateLimit_() {
  const cache = CacheService.getScriptCache();
  const key = 'pub_rl_' + Math.floor(Date.now() / 60000);
  const n = Number(cache.get(key) || 0) + 1;
  cache.put(key, String(n), 90);
  if (n > PUBLIC_MAX_PER_MINUTE) fail_('Terlalu banyak permintaan. Silakan coba lagi sebentar lagi.');
}

function pick_(obj, fields) {
  if (!obj) return null;
  const out = {};
  fields.forEach(f => { if (obj[f] !== undefined) out[f] = obj[f]; });
  return out;
}

// Baris terbaru berdasarkan kolom tanggal (ISO); bila sama, baris yang lebih bawah menang.
function pickLatest_(rows, dateKey) {
  let best = null;
  rows.forEach(r => {
    if (!best || String(r[dateKey] || '') >= String(best[dateKey] || '')) best = r;
  });
  return best;
}

// Ubah nilai sel (Date / teks) menjadi 'yyyy-MM-dd HH:mm' (atau 'yyyy-MM-dd' bila tanpa jam).
function toLocalStamp_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm');
  const t = String(v).trim();
  const m = t.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (!m) return '';
  return m[2] !== undefined ? m[1] + ' ' + ('0' + m[2]).slice(-2) + ':' + m[3] : m[1];
}

// Waktu pengecekan terakhir satu aset.
// 1) Kolom ASSETS.terakhir_dicek (diisi aksi cek cepat) -> sumber 'cek'.
// 2) Bila kosong/kolom belum ada: aktivitas tercatat terbaru (maintenance, penggunaan, kalibrasi) -> sumber 'aktivitas'.
function getLastCheckInfo_(rec, assetId, calibrations, maintenances) {
  const idx = rec.headers.indexOf(LAST_CHECK_COL);
  if (idx !== -1) {
    const direct = toLocalStamp_(rec.row[idx]);
    if (direct) return { waktu: direct, sumber: 'cek' };
  }
  const candidates = [];
  maintenances.forEach(m => candidates.push(toLocalStamp_(m.waktu_lapor) || toLocalStamp_(m.tanggal_laporan)));
  calibrations.forEach(c => candidates.push(toLocalStamp_(c.tanggal_kalibrasi)));
  getSheetObjects(SHEET_NAMES.USAGE)
    .filter(u => sameId_(u.asset_id, assetId))
    .forEach(u => candidates.push(toLocalStamp_(String(u.tanggal || '').slice(0, 10) + (u.waktu_mulai ? ' ' + u.waktu_mulai : ''))));
  let best = '';
  candidates.forEach(c => { if (c && c > best) best = c; });   // string ISO dapat dibandingkan langsung
  return best ? { waktu: best, sumber: 'aktivitas' } : { waktu: '', sumber: '' };
}

function getPublicAssetByQR(assetId, publicToken) {
  enforcePublicRateLimit_();
  assetId = String(assetId || '').trim();
  const notFound = { success: false, message: 'Data alat tidak ditemukan atau sudah dinonaktifkan.' };
  if (!assetId || assetId.length > 50) return notFound;

  const rec = getAssetRecord_(assetId);
  if (!rec || !isActive_(rec.obj.status_aktif)) return notFound;

  // Bila sheet ASSETS punya kolom public_token, QR wajib membawa token yang cocok (tidak bisa ditebak/di-enumerasi).
  const tokenIdx = rec.headers.indexOf('public_token');
  if (tokenIdx !== -1) {
    const expected = String(rec.row[tokenIdx] || '');
    if (!expected || !constantTimeEquals_(expected, String(publicToken || ''))) return notFound;
  }
  const asset = rec.obj;

  const locations = getSheetObjects(SHEET_NAMES.LOCATIONS);
  const calibrations = getSheetObjects(SHEET_NAMES.CALIBRATION).filter(c => sameId_(c.asset_id, assetId));
  const maintenances = getSheetObjects(SHEET_NAMES.MAINTENANCE).filter(m => sameId_(m.asset_id, assetId));

  const loc = locations.find(l => sameId_(l.location_id, asset.location_id));
  const cat = getSheetObjects(SHEET_NAMES.CATEGORIES).find(c => sameId_(c.category_id, asset.category_id));
  const latestCal = pickLatest_(calibrations, 'tanggal_kalibrasi');
  const lastCheck = getLastCheckInfo_(rec, assetId, calibrations, maintenances);
  // Buang sisa referensi gedung lama + rapikan spasi/tanda baca di tepi teks.
  const clean = v => String(v === undefined || v === null ? '' : v)
    .replace(LEGACY_BUILDING_RE, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;\-]+|[\s,;\-]+$/g, '');
  let catatan = '';
  if (PUBLIC_SHOW_NOTES) {
    catatan = clean(asset.keterangan);
    if (catatan.length > PUBLIC_NOTE_MAX) catatan = catatan.slice(0, PUBLIC_NOTE_MAX - 1).trim() + '...';
  }

  const locName = id => {
    const l = locations.find(x => sameId_(x.location_id, id));
    return l ? clean(l.nama_lokasi) : clean(id);
  };
  const riwayat = buildPublicHistory_(maintenances, calibrations, assetId, locName, clean);
  // Daftar lokasi tujuan untuk form "Pindah Lokasi" (hanya id + nama).
  const lokasiList = locations
    .filter(l => l.location_id && l.nama_lokasi)
    .map(l => ({ location_id: String(l.location_id), nama_lokasi: clean(l.nama_lokasi) }));

  // WHITELIST eksplisit: hanya field di bawah ini yang keluar tanpa login.
  return {
    success: true,
    locations: lokasiList,
    asset: {
      lokasi_id: String(asset.location_id || ''),
      tanggal_kalibrasi_terakhir: latestCal ? String(latestCal.tanggal_kalibrasi || '') : '',
      riwayat: riwayat,
      asset_id: asset.asset_id,
      nomor_inventaris: asset.nomor_inventaris,
      nama_alat: asset.nama_alat,
      nomor_seri: asset.nomor_seri,
      kategori: cat ? cat.nama_kategori : '',
      lokasi: loc ? clean(loc.nama_lokasi) : asset.location_id,
      kondisi: asset.kondisi,
      status_operasional: asset.status_operasional,
      status_kalibrasi: latestCal ? String(latestCal.status_kalibrasi || '') : '',
      tanggal_kalibrasi_berikutnya: latestCal ? String(latestCal.tanggal_berikutnya || '') : '',
      terakhir_dicek: lastCheck.waktu,
      terakhir_dicek_sumber: lastCheck.sumber,
      catatan: catatan
    }
  };
}

// ------------------------------------------
// REVISI v3.2: RIWAYAT SINGKAT + LAPORAN DARI LANDING QR PUBLIK
// ------------------------------------------

// Riwayat singkat (maks. PUBLIC_HISTORY_MAX) gabungan laporan kerusakan, mutasi, dan kalibrasi.
// Tidak membawa nama petugas/pelapor/ID user. Deskripsi hanya tampil bila PUBLIC_SHOW_NOTES = true.
function buildPublicHistory_(maintenances, calibrations, assetId, locName, clean) {
  const cut = (t, n) => { t = clean(t); return t.length > n ? t.slice(0, n - 1).trim() + '...' : t; };
  const ev = [];
  maintenances.forEach(m => {
    const tgl = toLocalStamp_(m.waktu_lapor) || toLocalStamp_(m.tanggal_laporan);
    if (!tgl) return;
    const done = String(m.status_perbaikan || '') === 'Selesai diperbaiki';
    const detail = PUBLIC_SHOW_NOTES ? cut(m.deskripsi_kerusakan, 90) : '';
    ev.push({ tanggal: tgl, jenis: done ? 'Perbaikan selesai' : 'Laporan kendala', ringkas: detail || String(m.status_perbaikan || '') });
  });
  calibrations.forEach(c => {
    const tgl = toLocalStamp_(c.tanggal_kalibrasi);
    if (tgl) ev.push({ tanggal: tgl, jenis: 'Kalibrasi', ringkas: clean(c.hasil_kalibrasi) });
  });
  getSheetObjects(SHEET_NAMES.TRANSFERS)
    .filter(t => sameId_(t.asset_id, assetId))
    .forEach(t => {
      const tgl = toLocalStamp_(t.tanggal_mutasi);
      if (tgl) ev.push({ tanggal: tgl, jenis: 'Mutasi', ringkas: locName(t.lokasi_asal_id) + ' \u2192 ' + locName(t.lokasi_tujuan_id) });
    });
  ev.sort((a, b) => (a.tanggal < b.tanggal ? 1 : (a.tanggal > b.tanggal ? -1 : 0)));   // terbaru dulu
  return ev.slice(0, PUBLIC_HISTORY_MAX);
}

// Validasi alat + public_token (sama seperti getPublicAssetByQR). Mengembalikan record aset.
function getPublicAssetOrFail_(assetId, publicToken) {
  assetId = String(assetId || '').trim();
  const msg = 'Data alat tidak ditemukan atau sudah dinonaktifkan.';
  if (!assetId || assetId.length > 50) fail_(msg);
  const rec = getAssetRecord_(assetId);
  if (!rec || !isActive_(rec.obj.status_aktif)) fail_(msg);
  const tokenIdx = rec.headers.indexOf('public_token');
  if (tokenIdx !== -1) {
    const expected = String(rec.row[tokenIdx] || '');
    if (!expected || !constantTimeEquals_(expected, String(publicToken || ''))) fail_(msg);
  }
  return rec;
}

// Batas tulis: total per menit + per alat per 10 menit (CacheService; cukup untuk meredam spam, bukan jaminan mutlak).
function enforcePublicWriteLimit_(assetId) {
  const cache = CacheService.getScriptCache();
  const gKey = 'pub_wl_' + Math.floor(Date.now() / 60000);
  const g = Number(cache.get(gKey) || 0) + 1;
  cache.put(gKey, String(g), 90);
  if (g > PUBLIC_WRITE_PER_MINUTE) fail_('Terlalu banyak laporan masuk. Silakan coba lagi sebentar lagi.');
  const aKey = 'pub_wa_' + assetId + '_' + Math.floor(Date.now() / 600000);
  const a = Number(cache.get(aKey) || 0) + 1;
  cache.put(aKey, String(a), 700);
  if (a > PUBLIC_WRITE_PER_ASSET) fail_('Alat ini sudah menerima beberapa laporan dalam 10 menit terakhir. Coba lagi nanti atau hubungi petugas.');
}

// Jejak semua laporan publik. Sheet dibuat otomatis bila belum ada.
function appendPublicLog_(row) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(PUBLIC_REPORT_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(PUBLIC_REPORT_SHEET);
    sheet.getRange(1, 1, 1, PUBLIC_REPORT_HEADERS.length).setValues([PUBLIC_REPORT_HEADERS]);
    sheet.setFrozenRows(1);
  }
  const id = generateNextId(PUBLIC_REPORT_SHEET, 'PUB-', 4);
  appendRowSafe_(PUBLIC_REPORT_SHEET, [id].concat(row), [4, 7]);   // pelapor & catatan selalu teks
  return id;
}

/**
 * Laporan dari landing QR publik (tanpa login).
 * data = { aksi: 'Rusak' | 'Pindah Lokasi', pelapor, catatan, media?, lokasi_tujuan_id?, lokasi_manual? }
 *  - 'Rusak'         -> createMaintenance() (corrective, status alat jadi Dalam Perbaikan; WhatsApp ikut jalan)
 *  - 'Pindah Lokasi' -> createTransfer() bila lokasi tujuan ada di sheet LOCATIONS.
 *                       Bila lokasi diketik manual (tidak terdaftar): lokasi alat TIDAK diubah; permintaan
 *                       dicatat di PUBLIC_REPORTS dengan status 'Menunggu Verifikasi' untuk ditindak admin.
 */
function submitPublicReport_(assetId, publicToken, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail_('Format data tidak valid.');
  const rec = getPublicAssetOrFail_(assetId, publicToken);
  const asset = rec.obj;
  enforcePublicWriteLimit_(String(asset.asset_id));

  const aksi = String(data.aksi || '').trim();
  if (PUBLIC_REPORT_ACTIONS.indexOf(aksi) === -1) fail_('Jenis laporan tidak dikenali.');
  const pelapor = str_(data.pelapor, 'Nama pelapor', 100, true);
  const catatan = str_(data.catatan, 'Catatan', 500, aksi === 'Rusak');
  const waktu = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
  const tag = 'Pelapor: ' + pelapor + ' (via QR publik)';
  // Pelapor publik tidak punya akun: dicatat sebagai pengguna "PUBLIK"; nama asli ada di catatan.
  const user = { user_id: 'PUBLIK', role_id: 'PUBLIK', nama_lengkap: pelapor };

  if (aksi === 'Rusak') {
    const saved = withLock_(() => {
      const r = createMaintenance({
        asset_id: asset.asset_id,
        jenis_maintenance: 'Corrective',
        deskripsi_kerusakan: 'Rusak \u2014 ' + catatan + ' [' + tag + ']',
        media: data.media
      }, user);
      try {
        appendPublicLog_([waktu, asset.asset_id, aksi, pelapor, asset.location_id, '', catatan, r.maintenance_id, 'Diteruskan']);
      } catch (err) { console.error('PUBLIC_LOG_FAILURE: ' + (err && err.stack ? err.stack : err)); }
      writeAuditLog(user.user_id, user.role_id, 'PUBLIC_REPORT', 'MAINTENANCE', r.maintenance_id, 'Laporan Rusak via QR publik oleh ' + pelapor + ' untuk aset ' + asset.asset_id);
      return r;
    });
    // WhatsApp/media diproses SETELAH lock dilepas (sama seperti jalur createMaintenance).
    const fin = finalizeMaintenanceResponse_(saved, user) || {};
    return {
      success: fin.success !== false,
      message: 'Laporan kerusakan diterima dan tercatat. Status alat diubah menjadi "Dalam Perbaikan".',
      referensi: saved.maintenance_id,
      mediaStatus: fin.mediaStatus || '',
      waktu: waktu
    };
  }

  // --- Pindah Lokasi ---
  const tujuanId = str_(data.lokasi_tujuan_id, 'Lokasi tujuan', 50);
  const manual = str_(data.lokasi_manual, 'Lokasi manual', 100);
  if (!tujuanId && !manual) fail_('Pilih lokasi tujuan atau ketik lokasi baru.');

  if (tujuanId) {
    const res = withLock_(() => {
      const r = createTransfer({
        asset_id: asset.asset_id,
        lokasi_tujuan_id: tujuanId,
        catatan: 'Via QR publik. ' + tag + (catatan ? ' \u2014 ' + catatan : '')
      }, user);
      try {
        appendPublicLog_([waktu, asset.asset_id, aksi, pelapor, asset.location_id, tujuanId, catatan, r.transfer_id, 'Diterapkan']);
      } catch (err) { console.error('PUBLIC_LOG_FAILURE: ' + (err && err.stack ? err.stack : err)); }
      writeAuditLog(user.user_id, user.role_id, 'PUBLIC_REPORT', 'TRANSFERS', r.transfer_id, 'Mutasi via QR publik oleh ' + pelapor + ': ' + asset.asset_id + ' -> ' + tujuanId);
      return r;
    });
    return { success: true, message: 'Perpindahan lokasi berhasil dicatat. Lokasi alat sudah diperbarui.', referensi: res.transfer_id, waktu: waktu };
  }

  // Lokasi manual (belum terdaftar): hanya dicatat, menunggu verifikasi admin.
  const refId = withLock_(() => {
    const id = appendPublicLog_([waktu, asset.asset_id, aksi, pelapor, asset.location_id, 'MANUAL: ' + manual, catatan, '', 'Menunggu Verifikasi']);
    writeAuditLog(user.user_id, user.role_id, 'PUBLIC_REPORT', 'ASSETS', asset.asset_id, 'Permintaan mutasi manual ke "' + manual + '" oleh ' + pelapor);
    return id;
  });
  return {
    success: true,
    message: 'Permintaan pindah ke "' + manual + '" tercatat. Karena lokasi belum terdaftar, lokasi alat belum berubah dan menunggu verifikasi admin.',
    referensi: refId,
    waktu: waktu
  };
}

// ==========================================
// HELPER ASET
// ==========================================

// Satu kali baca sheet ASSETS -> { sheet, headers, values, rowIndex, row, obj } atau null.
function getAssetRecord_(assetId) {
  const sheet = getSheet_(SHEET_NAMES.ASSETS);
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return null;
  const headers = values[0].map(h => String(h).trim());
  let iId = headers.indexOf('asset_id');
  if (iId === -1) iId = 0;
  for (let i = 1; i < values.length; i++) {
    if (sameId_(values[i][iId], assetId)) {
      return { sheet: sheet, headers: headers, values: values, rowIndex: i, row: values[i], obj: rowToObject_(headers, values[i]) };
    }
  }
  return null;
}

// Melempar error bila aset tidak ada; opts.mustBeActive menolak aset nonaktif. Mengembalikan objek aset.
function assertAssetExists(assetId, opts) {
  const rec = getAssetRecord_(assetId);
  if (!rec) fail_('Alat tidak ditemukan: ' + assetId);
  if (opts && opts.mustBeActive && !isActive_(rec.obj.status_aktif)) {
    fail_('Alat sudah dinonaktifkan dan tidak dapat diproses.');
  }
  return rec.obj;
}

// v3.3: normalisasi flag "Tunggu Respon" -> 'Ya' | ''.
function tungguRespon_(v) {
  return /^(ya|true|1|on)$/i.test(String(v === undefined || v === null ? '' : v).trim()) ? 'Ya' : '';
}
const ASSETS_BASE_COLS = 21;   // jumlah kolom dasar sheet ASSETS (sesuai urutan array di createAsset)

// Ubah beberapa field aset sekaligus dengan satu kali baca sheet.
function updateAssetFields_(assetId, fields) {
  const rec = getAssetRecord_(assetId);
  if (!rec) return false;
  Object.keys(fields).forEach(name => {
    const col = rec.headers.indexOf(name);
    if (col === -1) return;
    setCellSafe_(rec.sheet.getRange(rec.rowIndex + 1, col + 1), fields[name], false);
  });
  return true;
}

function hasOpenLoan_(assetId) {
  const sheet = getSheet_(SHEET_NAMES.LOANS);
  const values = sheet.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (sameId_(values[i][LOAN_COL.ASSET], assetId) && String(values[i][LOAN_COL.STATUS]).trim() === 'Dipinjam') return true;
  }
  return false;
}

// Perubahan status operasional manual (lewat form edit) dibatasi; sisanya lewat alur peminjaman/penonaktifan.
function assertManualStatusChange_(current, next) {
  if (next === current) return;
  if (current === 'Dipinjam') fail_('Alat sedang dipinjam. Selesaikan pengembalian terlebih dahulu.');
  if (['Tersedia', 'Dalam Perbaikan'].indexOf(next) === -1) {
    fail_('Status operasional tidak dapat diubah manual menjadi "' + next + '". Gunakan menu peminjaman atau penonaktifan.');
  }
}

// ==========================================
// CRUD MASTER INVENTARIS & TRANSAKSI
// ==========================================

function createAsset(data, user) {
  requireFields(data, ['nomor_inventaris', 'nama_alat', 'category_id', 'location_id']);
  const nomorInv = str_(data.nomor_inventaris, 'Nomor inventaris', 100, true);
  const nama = str_(data.nama_alat, 'Nama alat', 200, true);
  const categoryId = str_(data.category_id, 'Kategori', 50, true);
  const locationId = str_(data.location_id, 'Lokasi', 50, true);
  assertRowExists_(SHEET_NAMES.CATEGORIES, 'category_id', categoryId, 'Kategori');
  assertRowExists_(SHEET_NAMES.LOCATIONS, 'location_id', locationId, 'Lokasi');

  const duplicate = getSheetObjects(SHEET_NAMES.ASSETS)
    .find(a => String(a.nomor_inventaris).trim().toLowerCase() === nomorInv.toLowerCase());
  if (duplicate) fail_('Nomor inventaris "' + nomorInv + '" sudah terdaftar.');

  const thisYear = new Date().getFullYear();
  const blankYear = data.tahun_pengadaan === undefined || data.tahun_pengadaan === null || data.tahun_pengadaan === '';
  const tahun = blankYear ? thisYear : Number(data.tahun_pengadaan);
  if (!Number.isInteger(tahun) || tahun < 1900 || tahun > thisYear + 1) fail_('Tahun pengadaan tidak valid.');

  const kondisi = assertEnum_(str_(data.kondisi || 'Baik', 'Kondisi', 50), ENUMS.kondisi, 'Kondisi');
  const statusOps = str_(data.status_operasional || 'Tersedia', 'Status operasional', 50);
  if (['Tersedia', 'Dalam Perbaikan'].indexOf(statusOps) === -1) {
    fail_('Status operasional awal harus "Tersedia" atau "Dalam Perbaikan".');
  }

  const newId = generateNextId(SHEET_NAMES.ASSETS, 'AST-', 4);
  const row = [
    newId,
    nomorInv,
    nama,
    categoryId,
    str_(data.merek, 'Merek', 100),
    str_(data.tipe_model, 'Tipe/model', 100),
    str_(data.nomor_seri, 'Nomor seri', 100),
    str_(data.spesifikasi, 'Spesifikasi', 2000),
    tahun,
    isoDate_(data.tanggal_pengadaan, 'Tanggal pengadaan', false),
    '',   // kolom harga_pengadaan: tidak lagi dipakai, dibiarkan kosong agar urutan kolom sheet tetap sama
    str_(data.vendor, 'Vendor', 200),
    locationId,
    kondisi,
    statusOps,
    str_(data.status_kewajiban_kalibrasi || 'Wajib', 'Status kewajiban kalibrasi', 50),
    str_(data.penanggung_jawab_id || user.user_id, 'Penanggung jawab', 50),
    str_(data.foto_url, 'URL foto', 1000),
    'AAMS|' + newId,
    str_(data.keterangan, 'Keterangan', 1000),
    'Aktif'
  ];

  // Token acak untuk QR publik, bila kolom public_token ada di sheet ASSETS.
  const tokenIdx = getHeaders_(SHEET_NAMES.ASSETS).indexOf('public_token');
  if (tokenIdx !== -1) {
    while (row.length <= tokenIdx) row.push('');
    row[tokenIdx] = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  }

  // v3.3: Tunggu Respon + Teknisi manual (hanya bila kolom ada & posisinya setelah kolom dasar).
  const inRepair = statusOps === 'Dalam Perbaikan';
  const optText = fillOptionalColumns_(SHEET_NAMES.ASSETS, row, ASSETS_BASE_COLS, {
    tunggu_respon: inRepair ? tungguRespon_(data.tunggu_respon) : '',
    teknisi_manual: inRepair ? str_(data.teknisi_manual, 'Teknisi', 100) : ''
  });
  appendRowSafe_(SHEET_NAMES.ASSETS, row, [1, 6].concat(optText));   // nomor inventaris & nomor seri selalu teks
  writeAuditLog(user.user_id, user.role_id, 'CREATE', 'ASSETS', newId, 'Menambahkan alat: ' + nama);
  return { success: true, asset_id: newId, message: 'Inventaris berhasil ditambahkan.' };
}

function updateAsset(data, user) {
  requireFields(data, ['asset_id']);
  const rec = getAssetRecord_(data.asset_id);
  if (!rec) fail_('Aset tidak ditemukan.');
  if (!isActive_(rec.obj.status_aktif)) fail_('Aset sudah dinonaktifkan dan tidak dapat diubah.');

  const changes = {};      // nama kolom -> nilai baru (hanya field yang dikirim)
  const textFields = ['nomor_inventaris', 'nomor_seri'];

  if (data.nomor_inventaris !== undefined) {
    const v = str_(data.nomor_inventaris, 'Nomor inventaris', 100, true);
    const iNo = rec.headers.indexOf('nomor_inventaris');
    const dup = rec.values.some((r, idx) => idx > 0 && idx !== rec.rowIndex && String(r[iNo]).trim().toLowerCase() === v.toLowerCase());
    if (dup) fail_('Nomor inventaris sudah digunakan alat lain.');
    changes.nomor_inventaris = v;
  }
  if (data.nama_alat !== undefined) changes.nama_alat = str_(data.nama_alat, 'Nama alat', 200, true);
  if (data.category_id !== undefined) {
    const v = str_(data.category_id, 'Kategori', 50, true);
    assertRowExists_(SHEET_NAMES.CATEGORIES, 'category_id', v, 'Kategori');
    changes.category_id = v;
  }
  if (data.location_id !== undefined) {
    const v = str_(data.location_id, 'Lokasi', 50, true);
    assertRowExists_(SHEET_NAMES.LOCATIONS, 'location_id', v, 'Lokasi');
    changes.location_id = v;
  }
  if (data.merek !== undefined) changes.merek = str_(data.merek, 'Merek', 100);
  if (data.tipe_model !== undefined) changes.tipe_model = str_(data.tipe_model, 'Tipe/model', 100);
  if (data.nomor_seri !== undefined) changes.nomor_seri = str_(data.nomor_seri, 'Nomor seri', 100);
  if (data.spesifikasi !== undefined) changes.spesifikasi = str_(data.spesifikasi, 'Spesifikasi', 2000);
  if (data.vendor !== undefined) changes.vendor = str_(data.vendor, 'Vendor', 200);
  if (data.keterangan !== undefined) changes.keterangan = str_(data.keterangan, 'Keterangan', 1000);
  if (data.status_kewajiban_kalibrasi !== undefined) changes.status_kewajiban_kalibrasi = str_(data.status_kewajiban_kalibrasi, 'Status kewajiban kalibrasi', 50);
  if (data.tanggal_pengadaan !== undefined) changes.tanggal_pengadaan = isoDate_(data.tanggal_pengadaan, 'Tanggal pengadaan', false);
  // Kolom harga_pengadaan sengaja tidak diproses (fitur biaya/harga dihapus); nilai lama di sheet tidak disentuh.
  if (data.tahun_pengadaan !== undefined) {
    const thisYear = new Date().getFullYear();
    const tahun = Number(data.tahun_pengadaan);
    if (!Number.isInteger(tahun) || tahun < 1900 || tahun > thisYear + 1) fail_('Tahun pengadaan tidak valid.');
    changes.tahun_pengadaan = tahun;
  }
  if (data.kondisi !== undefined) {
    changes.kondisi = assertEnum_(str_(data.kondisi, 'Kondisi', 50, true), ENUMS.kondisi, 'Kondisi');
  }
  if (data.status_operasional !== undefined) {
    const next = str_(data.status_operasional, 'Status operasional', 50, true);
    assertManualStatusChange_(String(rec.obj.status_operasional), next);
    changes.status_operasional = next;
  }
  // v3.3: Tunggu Respon + Teknisi hanya berlaku saat 'Dalam Perbaikan'; selain itu dikosongkan.
  const statusAkhir = changes.status_operasional !== undefined ? changes.status_operasional : String(rec.obj.status_operasional);
  if (statusAkhir === 'Dalam Perbaikan') {
    if (data.tunggu_respon !== undefined) changes.tunggu_respon = tungguRespon_(data.tunggu_respon);
    if (data.teknisi_manual !== undefined) changes.teknisi_manual = str_(data.teknisi_manual, 'Teknisi', 100);
  } else if (data.tunggu_respon !== undefined || data.teknisi_manual !== undefined || changes.status_operasional !== undefined) {
    changes.tunggu_respon = '';
    changes.teknisi_manual = '';
  }

  const diffs = [];
  Object.keys(changes).forEach(key => {
    const col = rec.headers.indexOf(key);
    if (col === -1) return;
    const oldVal = rec.obj[key] === undefined ? '' : rec.obj[key];
    if (String(oldVal) === String(changes[key])) return;
    setCellSafe_(rec.sheet.getRange(rec.rowIndex + 1, col + 1), changes[key], textFields.indexOf(key) !== -1);
    diffs.push(key + ': ' + String(oldVal).slice(0, 60) + ' -> ' + String(changes[key]).slice(0, 60));
  });

  if (!diffs.length) return { success: true, message: 'Tidak ada perubahan data.' };
  writeAuditLog(user.user_id, user.role_id, 'UPDATE', 'ASSETS', rec.obj.asset_id, 'Memperbarui alat ' + rec.obj.nama_alat + ' | ' + diffs.join('; '));
  return { success: true, message: 'Data inventaris berhasil diperbarui.' };
}

function deactivateAsset(assetId, user) {
  assetId = str_(assetId, 'ID alat', 50, true);
  const rec = getAssetRecord_(assetId);
  if (!rec) fail_('Aset tidak ditemukan.');
  if (!isActive_(rec.obj.status_aktif)) fail_('Aset sudah dinonaktifkan sebelumnya.');
  if (String(rec.obj.status_operasional) === 'Dipinjam' || hasOpenLoan_(assetId)) {
    fail_('Alat masih dalam peminjaman. Selesaikan pengembalian sebelum menonaktifkan.');
  }
  updateAssetFields_(assetId, { status_aktif: 'Nonaktif', status_operasional: 'Nonaktif' });
  writeAuditLog(user.user_id, user.role_id, 'DEACTIVATE', 'ASSETS', assetId, 'Menonaktifkan aset ' + rec.obj.nama_alat);
  return { success: true, message: 'Aset berhasil dinonaktifkan.' };
}

// Hapus alat dari daftar aktif. SOFT DELETE: baris tetap ada di sheet ASSETS (status_aktif = 'Nonaktif')
// supaya riwayat kalibrasi, maintenance, mutasi, dan penggunaan tidak kehilangan rujukan, dan dapat
// dipulihkan manual lewat sheet bila salah hapus. QR publik alat ini otomatis menjadi "tidak ditemukan".
function deleteAsset(assetId, user) {
  assetId = str_(assetId, 'ID alat', 50, true);
  const rec = getAssetRecord_(assetId);
  if (!rec) fail_('Aset tidak ditemukan.');
  if (!isActive_(rec.obj.status_aktif)) fail_('Aset sudah dihapus sebelumnya.');
  if (String(rec.obj.status_operasional) === 'Dipinjam' || hasOpenLoan_(assetId)) {
    fail_('Alat masih dalam peminjaman. Selesaikan pengembalian sebelum menghapus.');
  }
  updateAssetFields_(assetId, { status_aktif: 'Nonaktif', status_operasional: 'Nonaktif' });
  writeAuditLog(user.user_id, user.role_id, 'DELETE', 'ASSETS', assetId,
    'Menghapus aset ' + rec.obj.nama_alat + ' (' + rec.obj.nomor_inventaris + ')');
  return {
    success: true,
    asset_id: assetId,
    message: 'Alat "' + rec.obj.nama_alat + '" (' + rec.obj.nomor_inventaris + ') berhasil dihapus.'
  };
}

function createTransfer(data, user) {
  requireFields(data, ['asset_id', 'lokasi_tujuan_id']);
  const asset = assertAssetExists(data.asset_id, { mustBeActive: true });
  const tujuan = str_(data.lokasi_tujuan_id, 'Lokasi tujuan', 50, true);
  assertRowExists_(SHEET_NAMES.LOCATIONS, 'location_id', tujuan, 'Lokasi tujuan');
  if (sameId_(tujuan, asset.location_id)) fail_('Lokasi tujuan sama dengan lokasi alat saat ini.');

  // Kondisi mengikuti kondisi alat sekarang kecuali petugas mengisinya (versi lama otomatis menimpa jadi "Baik").
  const kondisiSebelum = str_(data.kondisi_sebelum || asset.kondisi || 'Baik', 'Kondisi sebelum', 50);
  const kondisiSesudah = assertEnum_(str_(data.kondisi_sesudah || asset.kondisi || 'Baik', 'Kondisi sesudah', 50), ENUMS.kondisi, 'Kondisi sesudah');

  const newId = generateNextId(SHEET_NAMES.TRANSFERS, 'TRF-', 3);
  const row = [
    newId,
    asset.asset_id,
    str_(data.lokasi_asal_id || asset.location_id, 'Lokasi asal', 50),
    tujuan,
    isoDate_(data.tanggal_mutasi, 'Tanggal mutasi', false) || todayIso_(),
    str_(data.petugas_serah_id || user.user_id, 'Petugas serah', 50),
    str_(data.petugas_terima_id, 'Petugas terima', 50),
    kondisiSebelum,
    kondisiSesudah,
    'Disetujui',
    user.user_id,
    str_(data.catatan, 'Catatan', 1000)
  ];
  appendRowSafe_(SHEET_NAMES.TRANSFERS, row);
  updateAssetFields_(asset.asset_id, { location_id: tujuan, kondisi: kondisiSesudah });

  writeAuditLog(user.user_id, user.role_id, 'TRANSFER', 'TRANSFERS', newId, 'Mutasi aset ' + asset.asset_id + ' ke ' + tujuan);
  return { success: true, transfer_id: newId, message: 'Mutasi alat berhasil dicatat.' };
}

function createLoan(data, user) {
  requireFields(data, ['asset_id', 'nama_peminjam']);
  const asset = assertAssetExists(data.asset_id, { mustBeActive: true });
  if (asset.status_operasional === 'Dipinjam') {
    fail_('Alat sedang dalam status dipinjam. Satu alat tidak boleh dipinjamkan ganda.');
  }
  if (asset.status_operasional === 'Dalam Perbaikan') {
    fail_('Alat sedang dalam perbaikan dan tidak dapat dipinjamkan.');
  }

  const lokasiTujuan = str_(data.lokasi_tujuan_id, 'Lokasi tujuan', 50);
  if (lokasiTujuan) assertRowExists_(SHEET_NAMES.LOCATIONS, 'location_id', lokasiTujuan, 'Lokasi tujuan');
  const tanggalPinjam = isoDate_(data.tanggal_pinjam, 'Tanggal pinjam', false) || todayIso_();
  const rencana = isoDate_(data.rencana_kembali, 'Rencana kembali', false);
  if (rencana && rencana < tanggalPinjam) fail_('Rencana kembali tidak boleh lebih awal dari tanggal pinjam.');

  const newId = generateNextId(SHEET_NAMES.LOANS, 'LON-', 3);
  const row = [
    newId,
    asset.asset_id,
    str_(data.nama_peminjam, 'Nama peminjam', 100, true),
    str_(data.unit_peminjam, 'Unit peminjam', 100),
    asset.location_id,
    lokasiTujuan,
    tanggalPinjam,
    rencana,
    '',
    asset.kondisi,
    '',
    user.user_id,
    '',
    'Dipinjam'
  ];
  appendRowSafe_(SHEET_NAMES.LOANS, row);
  updateAssetFields_(asset.asset_id, { status_operasional: 'Dipinjam' });

  writeAuditLog(user.user_id, user.role_id, 'LOAN', 'LOANS', newId, 'Peminjaman aset ' + asset.asset_id + ' oleh ' + row[LOAN_COL.PEMINJAM]);
  return { success: true, loan_id: newId, message: 'Peminjaman alat berhasil dicatat.' };
}

function returnLoan(data, user) {
  requireFields(data, ['loan_id']);
  const sheet = getSheet_(SHEET_NAMES.LOANS);
  const values = sheet.getDataRange().getValues();

  for (let i = 1; i < values.length; i++) {
    if (!sameId_(values[i][LOAN_COL.ID], data.loan_id)) continue;

    if (String(values[i][LOAN_COL.STATUS]).trim() === 'Dikembalikan') {
      fail_('Peminjaman ini sudah dikembalikan sebelumnya.');
    }
    const assetId = values[i][LOAN_COL.ASSET];
    const borrowed = values[i][LOAN_COL.TGL_PINJAM];
    const borrowedIso = borrowed instanceof Date ? formatDate(borrowed) : String(borrowed).slice(0, 10);
    const tanggalKembali = isoDate_(data.tanggal_kembali_aktual, 'Tanggal kembali', false) || todayIso_();
    if (/^\d{4}-\d{2}-\d{2}$/.test(borrowedIso) && tanggalKembali < borrowedIso) {
      fail_('Tanggal kembali tidak boleh lebih awal dari tanggal pinjam.');
    }
    const kondisiKembali = assertEnum_(str_(data.kondisi_kembali || 'Baik', 'Kondisi kembali', 50), ENUMS.kondisi, 'Kondisi kembali');

    sheet.getRange(i + 1, LOAN_COL.TGL_KEMBALI + 1).setValue(tanggalKembali);
    setCellSafe_(sheet.getRange(i + 1, LOAN_COL.KONDISI_KEMBALI + 1), kondisiKembali, false);
    sheet.getRange(i + 1, LOAN_COL.PETUGAS_TERIMA + 1).setValue(user.user_id);
    sheet.getRange(i + 1, LOAN_COL.STATUS + 1).setValue('Dikembalikan');

    // Status kembali "Tersedia" hanya bila alat memang masih "Dipinjam"
    // (tidak menimpa status Dalam Perbaikan / Nonaktif).
    const rec = getAssetRecord_(assetId);
    if (rec) {
      const fields = { kondisi: kondisiKembali };
      if (String(rec.obj.status_operasional) === 'Dipinjam') fields.status_operasional = 'Tersedia';
      updateAssetFields_(assetId, fields);
    }

    writeAuditLog(user.user_id, user.role_id, 'RETURN', 'LOANS', data.loan_id, 'Pengembalian aset ' + assetId);
    return { success: true, message: 'Pengembalian alat berhasil diproses.' };
  }
  fail_('Transaksi peminjaman tidak ditemukan.');
}

// Kolom opsional di sheet MAINTENANCE (tambahkan header di sheet bila ingin menyimpannya):
//   shift, waktu_lapor. Hanya dipakai bila posisinya SETELAH 13 kolom dasar.
const MAINTENANCE_BASE_COLS = 13;

function fillOptionalColumns_(sheetName, row, baseLen, values) {
  const headers = getHeaders_(sheetName);
  const textCols = [];
  Object.keys(values).forEach(name => {
    const idx = headers.indexOf(name);
    if (idx >= baseLen) {
      while (row.length <= idx) row.push('');
      row[idx] = values[name];
      textCols.push(idx);
    }
  });
  return textCols;
}

// ==========================================
// TAHAP 2: AKSI CEPAT DARI KARTU QR PUBLIK
// ==========================================

// Preset 'baik': tidak membuat baris MAINTENANCE dan TIDAK mengirim WhatsApp (berbeda dari
// createMaintenance yang selalu memicu WA). Hanya menandai waktu cek + merapikan status alat.
function quickActionCek_(data, user) {
  requireFields(data, ['asset_id']);
  const asset = assertAssetExists(data.asset_id, { mustBeActive: true });
  const catatan = str_(data.catatan, 'Catatan', 500);
  const stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');

  const fields = {};
  fields[LAST_CHECK_COL] = stamp;   // diabaikan oleh updateAssetFields_ bila kolom belum ada di sheet
  if (String(asset.kondisi) !== 'Baik') fields.kondisi = 'Baik';
  if (String(asset.status_operasional) === 'Dalam Perbaikan') {
    fields.status_operasional = 'Tersedia';
    fields.tunggu_respon = '';     // v3.3
    fields.teknisi_manual = '';
  }
  updateAssetFields_(asset.asset_id, fields);

  writeAuditLog(user.user_id, user.role_id, 'QUICK_CHECK', 'ASSETS', asset.asset_id,
    'Cek kondisi cepat: Kondisi Baik / Siap Pakai' + (catatan ? ' — ' + catatan : ''));
  return { success: true, message: 'Pengecekan kondisi berhasil dicatat.', terakhir_dicek: stamp };
}

// Preset bermasalah (Baterai Lemah / Kebocoran Sirkuit / Perlu Kalibrasi): dibungkus langsung ke
// createMaintenance() yang sudah ada supaya aturan validasi, media, dan WhatsApp tetap satu jalur.
function quickActionLapor_(data, preset, user) {
  const catatan = str_(data.catatan, 'Catatan', 500);
  return createMaintenance({
    asset_id: data.asset_id,
    jenis_maintenance: 'Corrective',
    deskripsi_kerusakan: preset.label + (catatan ? ' — ' + catatan : ''),
    tunggu_respon: data.tunggu_respon,     // v3.3
    teknisi_manual: data.teknisi_manual,   // v3.3
    media: data.media
  }, user);
}

// Preset 'pindah_lokasi': dibungkus langsung ke createTransfer() yang sudah ada.
function quickActionMutasi_(data, user) {
  requireFields(data, ['lokasi_tujuan_id']);
  const catatan = str_(data.catatan, 'Catatan', 500);
  return createTransfer({
    asset_id: data.asset_id,
    lokasi_tujuan_id: data.lokasi_tujuan_id,
    catatan: catatan
  }, user);
}

function createMaintenance(data, user) {
  requireFields(data, ['asset_id']);
  const asset = assertAssetExists(data.asset_id, { mustBeActive: true });

  const jenis = assertEnum_(str_(data.jenis_maintenance || 'Corrective', 'Jenis maintenance', 50), ENUMS.jenis_maintenance, 'Jenis maintenance');
  const statusPerbaikan = assertEnum_(str_(data.status_perbaikan || 'Dalam perbaikan', 'Status perbaikan', 50), ENUMS.status_perbaikan, 'Status perbaikan');
  const selesai = statusPerbaikan === 'Selesai diperbaiki';

  const tanggalLaporan = isoDate_(data.tanggal_laporan, 'Tanggal laporan', false) || todayIso_();
  let tanggalSelesai = isoDate_(data.tanggal_selesai, 'Tanggal selesai', false);
  if (selesai && !tanggalSelesai) tanggalSelesai = todayIso_();
  if (tanggalSelesai && tanggalSelesai < tanggalLaporan) fail_('Tanggal selesai tidak boleh lebih awal dari tanggal laporan.');

  if (!selesai && String(asset.status_operasional) === 'Dipinjam') {
    fail_('Alat sedang dipinjam. Selesaikan pengembalian sebelum mencatat perbaikan.');
  }

  const deskripsi = str_(data.deskripsi_kerusakan, 'Deskripsi kerusakan', 2000);
  const tindakan = str_(data.tindakan_perbaikan, 'Tindakan perbaikan', 2000);
  const shift = str_(data.shift, 'Shift', 30);
  const tunggu = selesai ? '' : tungguRespon_(data.tunggu_respon);          // v3.3
  const teknisiManual = str_(data.teknisi_manual, 'Teknisi', 100);          // v3.3 (boleh kosong)

  const newId = generateNextId(SHEET_NAMES.MAINTENANCE, 'MNT-', 3);

  // Media bukti (opsional). Gagal/ditolak -> laporan tetap tersimpan, status dikembalikan ke klien.
  const media = processMaintenanceMedia_(data.media, newId, asset.asset_id, getWaConfig_());
  const dokumentasiUrl = media.driveUrl || str_(data.dokumentasi_url, 'URL dokumentasi', 1000);

  const row = [
    newId,
    asset.asset_id,
    jenis,
    tanggalLaporan,
    isoDate_(data.jadwal_pm, 'Jadwal PM', false),
    deskripsi,
    user.user_id,
    str_(data.teknisi_id, 'Teknisi', 50),
    tindakan,
    '',   // kolom biaya_perbaikan: tidak lagi dipakai, dibiarkan kosong agar urutan kolom sheet tetap sama
    tanggalSelesai,
    statusPerbaikan,
    dokumentasiUrl
  ];
  const optText = fillOptionalColumns_(SHEET_NAMES.MAINTENANCE, row, MAINTENANCE_BASE_COLS, {
    shift: shift,
    waktu_lapor: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'),
    tunggu_respon: tunggu,
    teknisi_manual: teknisiManual
  });
  appendRowSafe_(SHEET_NAMES.MAINTENANCE, row, optText);

  if (selesai) {
    const fields = { kondisi: 'Baik' };
    if (String(asset.status_operasional) === 'Dalam Perbaikan') fields.status_operasional = 'Tersedia';
    fields.tunggu_respon = '';      // v3.3: perbaikan selesai -> bersihkan penanda di ASSETS
    fields.teknisi_manual = '';
    updateAssetFields_(asset.asset_id, fields);
  } else {
    const fields = { status_operasional: 'Dalam Perbaikan', tunggu_respon: tunggu };
    if (teknisiManual) fields.teknisi_manual = teknisiManual;   // kosong -> teknisi lama tidak ditimpa
    if (jenis === 'Corrective') fields.kondisi = 'Rusak Ringan';
    updateAssetFields_(asset.asset_id, fields);
  }

  writeAuditLog(user.user_id, user.role_id, 'MAINTENANCE', 'MAINTENANCE', newId, 'Maintenance (' + jenis + ') aset ' + asset.asset_id);

  // Konteks untuk WhatsApp.gs (dibaca ulang agar status aset sudah yang terbaru).
  const fresh = getAssetRecord_(asset.asset_id);
  return {
    success: true,
    maintenance_id: newId,
    message: 'Data maintenance berhasil disimpan.',
    __wa: {
      recordId: newId,
      asset: fresh ? fresh.obj : asset,
      selesai: selesai,
      jenis: jenis,
      statusPerbaikan: statusPerbaikan,
      tungguRespon: tunggu === 'Ya',      // v3.3 (opsional dipakai WhatsApp.gs)
      teknisi: teknisiManual,
      detail: deskripsi || tindakan,
      shift: shift,
      explicitStatus: data.status_kesiapan,
      media: media
    }
  };
}

function createCalibration(data, user) {
  requireFields(data, ['asset_id', 'tanggal_kalibrasi', 'tanggal_berikutnya']);
  const asset = assertAssetExists(data.asset_id, { mustBeActive: true });
  const tgl = isoDate_(data.tanggal_kalibrasi, 'Tanggal kalibrasi', true);
  const next = isoDate_(data.tanggal_berikutnya, 'Tanggal kalibrasi berikutnya', true);
  if (next < tgl) fail_('Tanggal kalibrasi berikutnya tidak boleh lebih awal dari tanggal kalibrasi.');

  const newId = generateNextId(SHEET_NAMES.CALIBRATION, 'CAL-', 3);
  const row = [
    newId,
    asset.asset_id,
    tgl,
    next,
    str_(data.nomor_sertifikat, 'Nomor sertifikat', 100),
    str_(data.penyedia_kalibrasi, 'Penyedia kalibrasi', 200),
    str_(data.hasil_kalibrasi || 'Laik Pakai', 'Hasil kalibrasi', 100),
    str_(data.sertifikat_url, 'URL sertifikat', 1000),
    user.user_id,
    str_(data.catatan, 'Catatan', 1000),
    // Status jatuh tempo: kolom K membaca tanggal berikutnya di kolom D pada baris yang sama.
    { formula: r => '=IF(D' + r + '<TODAY(),"Terlambat",IF(D' + r + '-TODAY()<=7,"H-7",IF(D' + r + '-TODAY()<=14,"H-14",IF(D' + r + '-TODAY()<=30,"H-30","Valid"))))' }
  ];
  appendRowSafe_(SHEET_NAMES.CALIBRATION, row, [4]);   // nomor sertifikat selalu teks
  writeAuditLog(user.user_id, user.role_id, 'CALIBRATION', 'CALIBRATION', newId, 'Input sertifikat kalibrasi aset ' + asset.asset_id);
  return { success: true, calibration_id: newId, message: 'Riwayat kalibrasi berhasil ditambahkan.' };
}

function createUsageLog(data, user) {
  requireFields(data, ['asset_id', 'location_id']);
  const asset = assertAssetExists(data.asset_id, { mustBeActive: true });
  const locationId = str_(data.location_id, 'Lokasi', 50, true);
  assertRowExists_(SHEET_NAMES.LOCATIONS, 'location_id', locationId, 'Lokasi');

  const jam = (v, label) => {
    const s = str_(v, label, 5);
    if (s && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(s)) fail_(label + ' harus berformat HH:mm.');
    return s;
  };

  const newId = generateNextId(SHEET_NAMES.USAGE, 'USG-', 3);
  const row = [
    newId,
    asset.asset_id,
    locationId,
    isoDate_(data.tanggal, 'Tanggal', false) || todayIso_(),
    jam(data.waktu_mulai, 'Waktu mulai'),
    jam(data.waktu_selesai, 'Waktu selesai'),
    user.user_id,
    str_(data.keperluan, 'Keperluan', 500),
    assertEnum_(str_(data.kondisi_sebelum || 'Baik', 'Kondisi sebelum', 50), ENUMS.kondisi, 'Kondisi sebelum'),
    assertEnum_(str_(data.kondisi_sesudah || 'Baik', 'Kondisi sesudah', 50), ENUMS.kondisi, 'Kondisi sesudah'),
    str_(data.catatan, 'Catatan', 1000)
  ];
  appendRowSafe_(SHEET_NAMES.USAGE, row, [4, 5]);   // jam disimpan sebagai teks "08:00"
  writeAuditLog(user.user_id, user.role_id, 'USAGE', 'USAGE_LOGS', newId, 'Pencatatan penggunaan aset ' + asset.asset_id);
  return { success: true, usage_id: newId, message: 'Riwayat penggunaan berhasil dicatat.' };
}

// Nomor kolom -> huruf (1 = A).
function colLetter_(idx) {
  let n = idx + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function saveRequirement(data, user) {
  requireFields(data, ['location_id', 'category_id', 'nama_jenis_alat']);
  const locationId = str_(data.location_id, 'Lokasi', 50, true);
  const categoryId = str_(data.category_id, 'Kategori', 50, true);
  assertRowExists_(SHEET_NAMES.LOCATIONS, 'location_id', locationId, 'Lokasi');
  assertRowExists_(SHEET_NAMES.CATEGORIES, 'category_id', categoryId, 'Kategori');
  const nama = str_(data.nama_jenis_alat, 'Nama jenis alat', 200, true);

  // Huruf kolom ASSETS dicari dari header (tidak lagi di-hardcode), jadi aman bila kolom bergeser.
  const assetHeaders = getHeaders_(SHEET_NAMES.ASSETS);
  const rng = name => {
    const i = assetHeaders.indexOf(name);
    if (i === -1) throw new Error('Kolom sheet ASSETS tidak ditemukan: ' + name);
    const L = colLetter_(i);
    return "'" + SHEET_NAMES.ASSETS + "'!$" + L + ':$' + L;
  };
  const rLoc = rng('location_id'), rCat = rng('category_id'), rKond = rng('kondisi'),
        rOps = rng('status_operasional'), rAktif = rng('status_aktif');

  const newId = generateNextId(SHEET_NAMES.REQUIREMENTS, 'REQ-', 3);
  const row = [
    newId,
    locationId,
    categoryId,
    nama,
    Math.floor(num_(data.jumlah_kebutuhan, 'Jumlah kebutuhan')),
    { formula: r => '=COUNTIFS(' + rLoc + ',B' + r + ',' + rCat + ',C' + r + ',' + rAktif + ',"Aktif")' },
    { formula: r => '=COUNTIFS(' + rLoc + ',B' + r + ',' + rCat + ',C' + r + ',' + rKond + ',"Baik",' + rOps + ',"Tersedia",' + rAktif + ',"Aktif")' },
    { formula: r => '=F' + r + '-G' + r },
    { formula: r => '=MAX(0,E' + r + '-G' + r + ')' },
    str_(data.prioritas || 'Sedang', 'Prioritas', 50),
    Math.floor(num_(data.usulan_pengadaan, 'Usulan pengadaan')),
    str_(data.alasan_kebutuhan, 'Alasan kebutuhan', 1000),
    'Menunggu Persetujuan',
    user.user_id
  ];
  appendRowSafe_(SHEET_NAMES.REQUIREMENTS, row);
  writeAuditLog(user.user_id, user.role_id, 'REQUIREMENT', 'REQUIREMENTS', newId, 'Menetapkan kebutuhan alat: ' + nama);
  return { success: true, requirement_id: newId, message: 'Standar kebutuhan alat berhasil disimpan.' };
}
