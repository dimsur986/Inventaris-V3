/**
 * AAMS RSUA - Notifikasi WhatsApp otomatis + penanganan media bukti laporan.
 * File BARU: tambahkan sebagai file .gs kedua di proyek Apps Script yang sama dengan Code.gs.
 *
 * Dipanggil dari Code.gs (case 'createMaintenance') SETELAH data tersimpan di Google Sheets
 * dan SETELAH lock dilepas, sehingga gateway yang lambat tidak menahan antrean tulis.
 * Kegagalan WhatsApp/Drive TIDAK membatalkan log di Google Sheets.
 *
 * SCRIPT PROPERTIES (Project Settings > Script properties):
 *   WA_API_URL            wajib   endpoint kirim pesan dari gateway (https://...)
 *   WA_API_TOKEN          wajib   token/API key gateway
 *   WA_TARGET             opsional nomor tujuan; kosong = nomor uji coba (WA_DEFAULT_TARGET di bawah)
 *   WA_ENABLED            opsional 'false' untuk mematikan pengiriman
 *   WA_AUTH_HEADER        opsional nama header auth (default Authorization)
 *   WA_AUTH_PREFIX        opsional awalan token, mis. 'Bearer ' (default kosong)
 *   WA_PAYLOAD_FORMAT     opsional 'json' (default) atau 'form'
 *   WA_FIELD_TARGET       opsional nama field nomor tujuan (default target)
 *   WA_FIELD_MESSAGE      opsional nama field isi pesan (default message)
 *   WA_EXTRA_PARAMS_JSON  opsional parameter tambahan gateway, mis. {"countryCode":"62"}
 *   WA_DIRECT_MODE        opsional none (default) | multipart | json_base64
 *                         none = media selalu dikirim sebagai tautan Google Drive
 *   WA_FIELD_FILE         opsional nama field file bila DIRECT_MODE aktif (default file)
 *   WA_FIELD_FILENAME     opsional nama field nama file untuk json_base64 (default kosong)
 *   WA_DRIVE_FOLDER_ID    opsional folder Drive tujuan; kosong = folder dibuat otomatis
 *   WA_DRIVE_PUBLIC       opsional 'false' agar tautan tidak dibuka untuk "siapa saja yang punya link"
 */

const WA_DEFAULT_TARGET = '6282231237302';   // NOMOR UJI COBA. Ganti lewat Script Property WA_TARGET, bukan di sini.
const WA_MEDIA_LIMITS = {
  IMAGE_MAX_BYTES: 2 * 1024 * 1024,          // foto dikirim langsung bila <= 2 MB
  VIDEO_MAX_BYTES: 8 * 1024 * 1024,          // video dikirim langsung bila <= 8 MB
  UPLOAD_HARD_MAX_BYTES: 15 * 1024 * 1024,   // di atas ini ditolak (tidak disimpan)
  VIDEO_MAX_SECONDS: 10
};
const WA_MAX_TEXT = 600;
const WA_STATUS_VALUES = ['SIAP PAKAI', 'PERLU PERHATIAN', 'STOP PAKAI'];
const WA_MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

// ==========================================
// KONFIGURASI
// ==========================================

function getWaConfig_() {
  const p = PropertiesService.getScriptProperties();
  const g = function (k, d) {
    const v = p.getProperty(k);
    return (v === null || String(v).trim() === '') ? d : String(v).trim();
  };
  return {
    enabled: g('WA_ENABLED', 'true').toLowerCase() !== 'false',
    apiUrl: g('WA_API_URL', ''),
    token: g('WA_API_TOKEN', ''),
    authHeader: g('WA_AUTH_HEADER', 'Authorization'),
    authPrefix: p.getProperty('WA_AUTH_PREFIX') || '',
    target: g('WA_TARGET', WA_DEFAULT_TARGET),
    format: g('WA_PAYLOAD_FORMAT', 'json').toLowerCase(),
    fieldTarget: g('WA_FIELD_TARGET', 'target'),
    fieldMessage: g('WA_FIELD_MESSAGE', 'message'),
    extraJson: g('WA_EXTRA_PARAMS_JSON', '{}'),
    directMode: g('WA_DIRECT_MODE', 'none').toLowerCase(),
    fieldFile: g('WA_FIELD_FILE', 'file'),
    fieldFilename: g('WA_FIELD_FILENAME', ''),
    driveFolderId: g('WA_DRIVE_FOLDER_ID', ''),
    drivePublic: g('WA_DRIVE_PUBLIC', 'true').toLowerCase() !== 'false'
  };
}

// Jalankan SEKALI dari editor: membuat kerangka Script Properties (tidak menimpa yang sudah terisi).
// Setelah itu isi WA_API_URL dan WA_API_TOKEN lewat Project Settings.
function setupWhatsAppProperties() {
  const p = PropertiesService.getScriptProperties();
  const defaults = {
    WA_ENABLED: 'true', WA_API_URL: '', WA_API_TOKEN: '', WA_TARGET: WA_DEFAULT_TARGET,
    WA_AUTH_HEADER: 'Authorization', WA_PAYLOAD_FORMAT: 'json', WA_FIELD_TARGET: 'target',
    WA_FIELD_MESSAGE: 'message', WA_DIRECT_MODE: 'none', WA_DRIVE_PUBLIC: 'true'
  };
  Object.keys(defaults).forEach(function (k) {
    if (p.getProperty(k) === null) p.setProperty(k, defaults[k]);
  });
  Logger.log('Kerangka Script Properties siap. Isi WA_API_URL dan WA_API_TOKEN, lalu jalankan waSelfTest().');
}

// Uji kirim teks saja dari editor Apps Script (juga memicu dialog izin UrlFetchApp & DriveApp).
function waSelfTest() {
  const cfg = getWaConfig_();
  const res = sendWhatsApp_(cfg, '*TES AAMS RSUA*\nPesan uji coba dari Apps Script. Abaikan bila tidak relevan.', null);
  Logger.log(JSON.stringify({ target: maskNumber_(normalizeWaNumber_(cfg.target)), sent: res.sent, error: res.error, response: res.response }));
  DriveApp.getRootFolder();   // memastikan izin Drive diminta saat uji
}

// ==========================================
// PEMBANTU TEKS
// ==========================================

function normalizeWaNumber_(raw) {
  let n = String(raw || '').replace(/\D/g, '');
  if (n.indexOf('0') === 0) n = '62' + n.slice(1);
  else if (n.indexOf('8') === 0) n = '62' + n;
  if (n.length < 9 || n.length > 15) throw new Error('Nomor tujuan WhatsApp tidak valid.');
  return n;
}

function maskNumber_(n) {
  n = String(n || '');
  return n.length > 6 ? n.slice(0, 4) + '****' + n.slice(-3) : '***';
}

// Teks dari pengguna: buang karakter kontrol, hilangkan penanda format WhatsApp (* _ ~ `) agar
// tidak merusak layout, rapikan spasi, batasi panjang. Aman untuk dimasukkan ke payload JSON.
function waText_(v, max) {
  let s = (v === undefined || v === null) ? '' : String(v);
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u2028\u2029\uFEFF]/g, ' ');
  s = s.replace(/[*_~`]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  const limit = max || WA_MAX_TEXT;
  if (s.length > limit) s = s.slice(0, limit - 1).trim() + '…';
  return s;
}

function waDate_(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return '';
  return Number(m[3]) + ' ' + WA_MONTHS_ID[Number(m[2]) - 1] + ' ' + m[1];
}

function waNowWib_() {
  const now = new Date();
  const iso = Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
  return waDate_(iso) + ', ' + Utilities.formatDate(now, TZ, 'HH:mm') + ' WIB';
}

// ==========================================
// MEDIA: validasi -> Drive
// ==========================================

function sniffMime_(bytes) {
  if (!bytes || bytes.length < 12) return '';
  const b = bytes.map(function (x) { return x & 0xFF; });
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    return brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  }
  if (b[0] === 0x1A && b[1] === 0x45 && b[2] === 0xDF && b[3] === 0xA3) return 'video/webm';
  return '';
}

function getOrCreateMediaFolder_(cfg) {
  if (cfg.driveFolderId) return DriveApp.getFolderById(cfg.driveFolderId);
  const p = PropertiesService.getScriptProperties();
  const saved = p.getProperty('WA_DRIVE_FOLDER_ID_AUTO');
  if (saved) {
    try { return DriveApp.getFolderById(saved); } catch (e) { /* folder terhapus: buat ulang */ }
  }
  const folder = DriveApp.createFolder('AAMS_Bukti_Laporan_Alat');
  p.setProperty('WA_DRIVE_FOLDER_ID_AUTO', folder.getId());
  return folder;
}

/**
 * Memproses data.media dari frontend: { name, mime, base64, duration_sec }.
 * Tidak pernah melempar error: hasilnya selalu objek status agar log laporan tetap tersimpan.
 * Mengembalikan { status, message, driveUrl, direct:{blob,kind,size}|null }
 *   status: 'none' | 'saved' | 'rejected' | 'drive_failed'
 */
function processMaintenanceMedia_(media, recordId, assetId, cfg) {
  const out = { status: 'none', message: '', driveUrl: '', direct: null };
  if (!media || typeof media !== 'object' || !media.base64) return out;

  try {
    const bytes = Utilities.base64Decode(String(media.base64));
    const size = bytes.length;
    if (!size) { out.status = 'rejected'; out.message = 'File media kosong.'; return out; }
    if (size > WA_MEDIA_LIMITS.UPLOAD_HARD_MAX_BYTES) {
      out.status = 'rejected';
      out.message = 'Ukuran media melebihi ' + Math.round(WA_MEDIA_LIMITS.UPLOAD_HARD_MAX_BYTES / 1048576) + ' MB setelah kompres. Media tidak disimpan.';
      return out;
    }

    const mime = sniffMime_(bytes);   // dipercaya dari isi file, bukan dari klaim klien
    if (!mime) { out.status = 'rejected'; out.message = 'Jenis file media tidak dikenali (hanya foto JPG/PNG/WebP atau video MP4/WebM/MOV).'; return out; }
    const kind = mime.indexOf('video/') === 0 ? 'video' : 'foto';

    if (kind === 'video') {
      const dur = Number(media.duration_sec);
      if (!isFinite(dur) || dur <= 0) { out.status = 'rejected'; out.message = 'Durasi video tidak terbaca. Media tidak disimpan.'; return out; }
      if (dur > WA_MEDIA_LIMITS.VIDEO_MAX_SECONDS + 0.5) {
        out.status = 'rejected';
        out.message = 'Durasi video melebihi ' + WA_MEDIA_LIMITS.VIDEO_MAX_SECONDS + ' detik. Media tidak disimpan.';
        return out;
      }
    }

    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' }[mime];
    const stamp = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss');
    const fileName = String(recordId) + '_' + String(assetId) + '_' + stamp + '.' + ext;
    const blob = Utilities.newBlob(bytes, mime, fileName);

    // Kandidat kirim langsung (diputuskan sekarang, dipakai nanti saat kirim WA).
    if (canSendDirect_(cfg, mime, size)) out.direct = { blob: blob, kind: kind, size: size };

    try {
      const file = getOrCreateMediaFolder_(cfg).createFile(blob);
      if (cfg.drivePublic) file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      out.driveUrl = file.getUrl();
      out.status = 'saved';
    } catch (driveErr) {
      console.error('DRIVE_UPLOAD_FAILURE: ' + (driveErr && driveErr.stack ? driveErr.stack : driveErr));
      out.status = 'drive_failed';
      out.message = 'Media gagal disimpan ke Google Drive.';
    }
    return out;
  } catch (err) {
    console.error('MEDIA_PROCESS_FAILURE: ' + (err && err.stack ? err.stack : err));
    out.status = 'rejected';
    out.message = 'Media tidak dapat diproses.';
    out.direct = null;
    return out;
  }
}

function canSendDirect_(cfg, mime, size) {
  if (cfg.directMode !== 'multipart' && cfg.directMode !== 'json_base64') return false;
  if (mime === 'image/jpeg' || mime === 'image/png') return size <= WA_MEDIA_LIMITS.IMAGE_MAX_BYTES;
  if (mime === 'video/mp4') return size <= WA_MEDIA_LIMITS.VIDEO_MAX_BYTES;
  return false;   // webm/mov/webp: kebanyakan gateway WA tidak menerima -> pakai tautan Drive
}

// ==========================================
// PESAN
// ==========================================

function lookupName_(sheetName, idHeader, idValue, nameHeaders) {
  try {
    const row = getSheetObjects(sheetName).find(function (r) { return sameId_(r[idHeader], idValue); });
    if (!row) return String(idValue || '');
    for (let i = 0; i < nameHeaders.length; i++) {
      if (row[nameHeaders[i]]) return String(row[nameHeaders[i]]);
    }
    return String(idValue || '');
  } catch (e) {
    return String(idValue || '');
  }
}

function latestCalibration_(assetId) {
  try {
    const rows = getSheetObjects(SHEET_NAMES.CALIBRATION).filter(function (r) { return sameId_(r.asset_id, assetId); });
    if (!rows.length) return null;
    rows.sort(function (a, b) { return String(b.tanggal_kalibrasi).localeCompare(String(a.tanggal_kalibrasi)); });
    return rows[0];
  } catch (e) {
    return null;
  }
}

// Status kesiapan: bisa ditentukan eksplisit dari form (status_kesiapan), bila tidak diturunkan dari data aset.
function deriveReadiness_(asset, selesai, explicit) {
  const ex = String(explicit || '').trim().toUpperCase();
  if (WA_STATUS_VALUES.indexOf(ex) !== -1) return ex;
  const kondisi = String(asset.kondisi || '').trim().toLowerCase();
  if (kondisi === 'rusak berat') return 'STOP PAKAI';
  if (selesai && kondisi === 'baik') return 'SIAP PAKAI';
  return 'PERLU PERHATIAN';
}

/** c = konteks dari createMaintenance. mediaLine = teks baris Bukti Media atau '' bila disembunyikan. */
function buildMaintenanceMessage_(c, mediaLine) {
  const L = [];
  L.push('*LAPORAN ALAT — INSTALASI ANESTESI*');
  L.push('Status Kesiapan: *' + c.readiness + '*');
  L.push('');
  const row = function (label, val, required) {
    const t = waText_(val, c.maxText);
    if (t) L.push('• *' + label + ':* ' + t);
    else if (required) L.push('• *' + label + ':* -');
  };
  row('Nama Alat', c.asset.nama_alat, true);
  row('Kode Aset', c.asset.asset_id, true);
  row('No. Inventaris', c.asset.nomor_inventaris, false);
  row('Serial Number (SN)', c.asset.nomor_seri, true);
  row('Lokasi', c.lokasi, true);
  row('Shift', c.shift, false);
  row('Jenis/Kategori', c.jenis + (c.statusPerbaikan ? ' — ' + c.statusPerbaikan : ''), true);
  if (c.tungguRespon) row('Status Respon', 'Tunggu Respon (menunggu respon)', false);   // v3.3
  row('Teknisi', c.teknisi, false);                                                      // v3.3
  row('Detail Kerusakan/Catatan', c.detail, true);

  const cal = c.calibration;
  if (cal) {
    const parts = [];
    if (cal.tanggal_kalibrasi) parts.push('Terakhir ' + waDate_(cal.tanggal_kalibrasi));
    if (cal.tanggal_berikutnya) parts.push('Berikutnya ' + waDate_(cal.tanggal_berikutnya));
    if (parts.length) row('Kalibrasi Terakhir / Berikutnya', parts.join(' / '), false);
  }
  row('Waktu Lapor', c.waktuLapor, true);
  row('Pelapor', c.pelapor, true);
  if (mediaLine) L.push('• *Bukti Media:* ' + mediaLine);   // tautan tidak disanitasi agar tetap valid

  L.push('');
  L.push('Mohon tindak lanjut sesuai prosedur Instalasi Anestesi.');
  return L.join('\n');
}

// ==========================================
// PENGIRIMAN
// ==========================================

function sendWhatsApp_(cfg, message, directMedia) {
  const res = { sent: false, response: '', error: '', mode: 'text' };
  try {
    if (!cfg.enabled) { res.error = 'Pengiriman WhatsApp dinonaktifkan (WA_ENABLED=false).'; return res; }
    if (!cfg.apiUrl || !cfg.token) { res.error = 'Konfigurasi gateway WhatsApp belum lengkap (WA_API_URL / WA_API_TOKEN).'; return res; }
    if (!/^https:\/\//i.test(cfg.apiUrl)) { res.error = 'WA_API_URL harus diawali https://'; return res; }

    let extra = {};
    try { extra = JSON.parse(cfg.extraJson || '{}') || {}; } catch (e) { res.error = 'WA_EXTRA_PARAMS_JSON bukan JSON yang valid.'; return res; }

    const body = Object.assign({}, extra);
    body[cfg.fieldTarget] = normalizeWaNumber_(cfg.target);
    body[cfg.fieldMessage] = message;

    const headers = {};
    headers[cfg.authHeader] = cfg.authPrefix + cfg.token;
    const options = { method: 'post', headers: headers, muteHttpExceptions: true, followRedirects: true };

    if (directMedia && cfg.directMode === 'multipart') {
      body[cfg.fieldFile] = directMedia.blob;           // Blob dalam payload objek => multipart/form-data
      options.payload = body;
      res.mode = 'direct-multipart';
    } else if (directMedia && cfg.directMode === 'json_base64') {
      body[cfg.fieldFile] = Utilities.base64Encode(directMedia.blob.getBytes());
      if (cfg.fieldFilename) body[cfg.fieldFilename] = directMedia.blob.getName();
      options.contentType = 'application/json';
      options.payload = JSON.stringify(body);
      res.mode = 'direct-json';
    } else if (cfg.format === 'form') {
      options.payload = body;                           // application/x-www-form-urlencoded
    } else {
      options.contentType = 'application/json';
      options.payload = JSON.stringify(body);           // JSON.stringify menangani escape karakter khusus
    }

    const resp = UrlFetchApp.fetch(cfg.apiUrl, options);
    const code = resp.getResponseCode();
    const text = resp.getContentText() || '';
    res.response = text.slice(0, 300);

    let apiFailed = false;
    try {
      const j = JSON.parse(text);
      if (j && (j.status === false || j.success === false || j.error === true || (j.status && String(j.status).toLowerCase() === 'error'))) apiFailed = true;
    } catch (e) { /* respons bukan JSON: andalkan kode HTTP */ }

    if (code >= 200 && code < 300 && !apiFailed) res.sent = true;
    else res.error = 'Gateway menolak pengiriman (HTTP ' + code + ').';
    return res;
  } catch (err) {
    console.error('WA_SEND_FAILURE: ' + (err && err.stack ? err.stack : err));
    res.error = 'Gagal menghubungi gateway WhatsApp.';
    return res;
  }
}

/**
 * Dipanggil dari Code.gs setelah createMaintenance selesai dan lock dilepas.
 * ctx = { asset, selesai, jenis, statusPerbaikan, detail, shift, recordId, media(hasil processMaintenanceMedia_), explicitStatus }
 */
function sendMaintenanceWhatsApp_(ctx, user) {
  const cfg = getWaConfig_();
  const media = ctx.media || { status: 'none', driveUrl: '', direct: null };

  const c = {
    asset: ctx.asset,
    readiness: deriveReadiness_(ctx.asset, ctx.selesai, ctx.explicitStatus),
    lokasi: lookupName_(SHEET_NAMES.LOCATIONS, 'location_id', ctx.asset.location_id, ['nama_lokasi', 'nama_ruangan', 'nama', 'location_name']),
    shift: ctx.shift,
    jenis: ctx.jenis,
    statusPerbaikan: ctx.statusPerbaikan,
    tungguRespon: ctx.tungguRespon === true,   // v3.3
    teknisi: ctx.teknisi,                      // v3.3
    detail: ctx.detail,
    calibration: latestCalibration_(ctx.asset.asset_id),
    waktuLapor: waNowWib_(),
    pelapor: (user.nama_lengkap || '') + (user.username ? ' (' + user.username + ')' : ''),
    maxText: WA_MAX_TEXT
  };

  const linkLine = media.driveUrl || '';
  let result;
  if (media.direct) {
    result = sendWhatsApp_(cfg, buildMaintenanceMessage_(c, 'Terlampir langsung (' + media.direct.kind + ')'), media.direct);
    if (!result.sent && linkLine) {
      // Gateway menolak unggah langsung: kirim ulang sebagai teks + tautan Drive.
      result = sendWhatsApp_(cfg, buildMaintenanceMessage_(c, linkLine), null);
      result.mode = 'link-fallback';
    }
  } else {
    result = sendWhatsApp_(cfg, buildMaintenanceMessage_(c, linkLine), null);
    if (linkLine) result.mode = 'link';
  }

  try {
    withLock_(function () {
      writeAuditLog(user.user_id, user.role_id, result.sent ? 'WA_SENT' : 'WA_FAILED', 'MAINTENANCE', ctx.recordId,
        (result.sent ? 'WhatsApp terkirim' : 'WhatsApp gagal: ' + result.error) + ' | mode ' + result.mode + ' | tujuan ' + maskNumber_(cfg.target));
    });
  } catch (err) {
    console.error('WA_AUDIT_FAILURE: ' + err);
  }
  return result;
}

// Dipanggil dari handleRequest: menyatukan hasil simpan + WA + media menjadi satu respons.
function finalizeMaintenanceResponse_(res, user) {
  const ctx = res.__wa;
  delete res.__wa;
  let wa;
  try {
    wa = sendMaintenanceWhatsApp_(ctx, user);
  } catch (err) {
    console.error('WA_FINALIZE_FAILURE: ' + (err && err.stack ? err.stack : err));
    wa = { sent: false, response: '', error: 'Gagal memproses pengiriman WhatsApp.', mode: '' };
  }
  res.waSent = !!wa.sent;
  res.waResponse = wa.response || '';
  res.waError = wa.sent ? '' : (wa.error || '');
  res.waMode = wa.mode || '';

  const m = ctx.media || {};
  res.mediaStatus = m.status || 'none';
  res.mediaUrl = m.driveUrl || '';
  res.mediaMessage = m.message || '';

  const notes = [];
  if (!wa.sent) notes.push('WhatsApp belum terkirim: ' + (wa.error || 'penyebab tidak diketahui'));
  if (m.message) notes.push(m.message);
  if (notes.length) res.message = res.message + ' (' + notes.join(' | ') + ')';
  return res;
}
