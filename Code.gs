/**
 * ANESTHESIA ASSET MANAGEMENT SYSTEM (AAMS) - RSUA
 * Frontend Controller (Synced with Backend v3)
 * Tahap 1: kartu ringkas QR publik, login cepat, returnTo (deep link aset + aksi)
 *
 * REVISI (app.js?v=10)
 *  1. Tombol "Hapus" per baris Master Inventaris + dialog konfirmasi + action backend deleteAsset.
 *  2. Referensi "Gedung Bedah Sentral Lantai 2" dihapus dari tampilan (kartu lokasi, kartu QR publik).
 *  3. Field biaya/harga dihapus dari form alat, form maintenance, dan export.
 *  4. Kartu QR publik dirapikan (kategori, status kalibrasi, catatan, layout HP).
 *
 * REVISI (app.js?v=11)
 *  5. Kartu label QR baru (horizontal 2 kolom, QR utuh + quiet zone) dipakai di preview tab QR dan cetak.
 *  6. Master Inventaris: checkbox pilih alat, Pilih Semua, Bersihkan Pilihan, Cetak Terpilih, Cetak Semua.
 *  7. Pratinjau cetak label A4 (grid 2 kolom, 10 label/halaman) + peringatan jumlah label banyak.
 *
 * REVISI (app.js?v=12)
 *  8. Landing QR publik tanpa login: identitas unit + dua tombol (Cek Kondisi, Lapor Kendala & Mutasi).
 *  9. Lapor: "Rusak" (catatan + foto/video) dan "Pindah Lokasi" -> action publik publicReport (Apps Script).
 *
 * REVISI (app.js?v=13)
 * 10. Status "Perbaikan": opsi "Tunggu Respon" + kolom teks manual "Teknisi" di form Alat, form Maintenance,
 *     dan Aksi Cepat (preset kendala). Nilai dikirim sebagai data.tunggu_respon ('Ya' | '') dan data.teknisi_manual.
 * 11. Tampil di tabel Master Inventaris, tabel lokasi, tabel Maintenance, dan modal Detail Alat.
 *     Landing QR publik TIDAK diubah.
 */

const GAS_WEBAPP_URL = 'https://script.google.com/macros/s/AKfycbxQ3Ur9ZbsXVa-fBHl2EvczrJfTnIStk57DjGK_FnwhXHwaRC2LHMMn1rTgj1p6acv7Ow/exec';

const API_TIMEOUT_MS = 90000;   // batas tunggu satu request ke Apps Script (upload media bisa lama)

// Baca localStorage dengan aman: data rusak / penyimpanan diblokir tidak boleh mematikan seluruh aplikasi.
function storedGet_(key) {
  try { return localStorage.getItem(key); } catch (_) { return null; }
}
function storedJson_(key) {
  try { return JSON.parse(storedGet_(key) || 'null'); } catch (_) { return null; }
}

let STATE = {
  token: storedGet_('aams_token') || '',
  user: storedJson_('aams_user'),
  mustChangePassword: storedGet_('aams_must_change_pw') === '1',
  data: {
    locations: [],
    categories: [],
    assets: [],
    calibrations: [],
    maintenances: [],
    transfers: [],
    loans: [],
    usage_logs: [],
    requirements: [],
    notifications: [],
    users: []
  },
  assetPage: 1,
  assetPageSize: 10,
  qrScanner: null,
  charts: {},
  selectedAssets: new Set(),   // asset_id yang dicentang untuk cetak label (bertahan antar halaman/filter)
  assetFilteredIds: [],        // asset_id hasil filter aktif (semua halaman)
  assetPageIds: []             // asset_id yang tampil di halaman tabel saat ini
};

let forcePasswordModalOpen = false;

// ==========================================
// UI HELPERS: TOAST, LOADING, GRAFIK
// ==========================================

const TOAST_ICONS = { success: '✓', error: '✕', warning: '!', info: 'i' };

function showToast(message, type = 'success', duration = 4000) {
  let box = document.getElementById('toastContainer');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toastContainer';
    box.setAttribute('aria-live', 'polite');
    document.body.appendChild(box);
  }
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  toast.innerHTML = `<span class="toast-icon">${TOAST_ICONS[type] || 'i'}</span><span class="toast-msg"></span><button class="toast-close" aria-label="Tutup">&times;</button>`;
  toast.querySelector('.toast-msg').textContent = message || '';
  const remove = () => { toast.classList.add('leaving'); setTimeout(() => toast.remove(), 250); };
  toast.querySelector('.toast-close').addEventListener('click', remove);
  box.appendChild(toast);
  if (duration) setTimeout(remove, duration);
}

function notify(res) {
  const waProblem = res.success && (res.waSent === false || (res.mediaStatus && ['rejected', 'drive_failed'].includes(res.mediaStatus)));
  const type = !res.success ? 'error' : (waProblem ? 'warning' : 'success');
  let msg = res.message || (res.success ? 'Berhasil.' : 'Terjadi kesalahan.');
  if (res.success && res.waSent === true) msg += ' Notifikasi WhatsApp terkirim.';
  showToast(msg, type, waProblem ? 9000 : 4000);
}

function setLoading(btn, on, text) {
  if (!btn) return;
  if (on) {
    if (btn.dataset.loading) return;
    btn.dataset.loading = '1';
    btn.dataset.label = btn.innerHTML;
    btn.disabled = true;
    btn.classList.add('is-loading');
    btn.innerHTML = `<span class="spinner"></span>${text || 'Memproses...'}`;
  } else if (btn.dataset.loading) {
    delete btn.dataset.loading;
    btn.disabled = false;
    btn.classList.remove('is-loading');
    btn.innerHTML = btn.dataset.label;
  }
}

let pendingRequests = 0;
const busyButtons = new Set();
document.addEventListener('submit', e => {
  const btn = e.target.querySelector('button[type="submit"]');
  if (btn) { setLoading(btn, true, 'Menyimpan...'); busyButtons.add(btn); }
}, true);
function releaseBusyButtons() {
  busyButtons.forEach(b => setLoading(b, false));
  busyButtons.clear();
}

function drawChart(id, config) {
  if (STATE.charts[id]) STATE.charts[id].destroy();
  STATE.charts[id] = new Chart(document.getElementById(id), config);
}

function renderCharts(assetsForCondition, assetsForLocation) {
  if (typeof Chart === 'undefined') return;

  const conds = ['Baik', 'Rusak Ringan', 'Rusak Berat'];
  drawChart('chartCondition', {
    type: 'doughnut',
    data: {
      labels: conds,
      datasets: [{
        data: conds.map(c => assetsForCondition.filter(a => a.kondisi === c).length),
        backgroundColor: ['#0D9488', '#F59E0B', '#DC2626'],
        borderColor: '#fff', borderWidth: 3
      }]
    },
    options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: 'bottom' } } }
  });

  const locs = STATE.data.locations;
  document.getElementById('chartLocation').parentElement.style.height = Math.max(320, locs.length * 36 + 60) + 'px';
  drawChart('chartLocation', {
    type: 'bar',
    data: {
      labels: locs.map(l => l.nama_lokasi),
      datasets: [{
        label: 'Total alat',
        data: locs.map(l => assetsForLocation.filter(a => a.location_id === l.location_id).length),
        backgroundColor: '#1769B5', borderRadius: 6, maxBarThickness: 26
      }]
    },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { x: { beginAtZero: true, ticks: { precision: 0 } }, y: { grid: { display: false } } }
    }
  });
}

// ==========================================
// INITIALIZATION & ROUTING
// ==========================================

document.addEventListener('DOMContentLoaded', () => {
  const urlParams = new URLSearchParams(window.location.search);
  const qrAssetId = urlParams.get('qr');
  const qrToken = urlParams.get('t') || '';

  if (qrAssetId) {
    document.getElementById('loginScreen').classList.add('hidden');
    renderPublicQrPage(qrAssetId, qrToken);
    return;
  }

  clearReturnTo_();
  ensureEventsBound_();

  if (STATE.token && STATE.user) {
    showAppShell();
    if (STATE.mustChangePassword) {
      openChangePasswordModal(true);
    } else {
      loadAllData();
    }
  } else {
    document.getElementById('loginScreen').classList.remove('hidden');
  }
});

let eventsBound = false;
function ensureEventsBound_() {
  if (eventsBound) return;
  eventsBound = true;
  bindEvents();
}

function bindEvents() {
  document.getElementById('loginForm').addEventListener('submit', handleLogin);
  document.getElementById('btnLogout').addEventListener('click', handleLogout);
  document.getElementById('btnRefreshData').addEventListener('click', loadAllData);
  document.getElementById('toggleSidebar').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });

  document.getElementById('sidebarOverlay').addEventListener('click', () => {
    document.getElementById('sidebar').classList.remove('open');
  });

  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
      btn.classList.add('active');
      const tabId = btn.getAttribute('data-tab');
      document.getElementById('tab-' + tabId).classList.remove('hidden');
      document.getElementById('pageTitle').textContent = btn.querySelector('.nav-label').textContent;
      document.getElementById('sidebar').classList.remove('open');
    });
  });

  ['dashFilterLocation', 'dashFilterCategory', 'dashFilterCondition'].forEach(id => {
    document.getElementById(id).addEventListener('change', renderDashboard);
  });
  ['assetSearch', 'assetFilterCategory', 'assetFilterLocation', 'assetFilterCondition'].forEach(id => {
    document.getElementById(id).addEventListener('input', () => {
      STATE.assetPage = 1;
      renderAssetsTable();
    });
  });

  document.getElementById('btnCloseModal').addEventListener('click', closeModal);
  document.getElementById('btnOpenAddAsset').addEventListener('click', () => openAssetFormModal());
  document.getElementById('btnOpenAddCal').addEventListener('click', openCalibrationModal);
  document.getElementById('btnOpenAddMnt').addEventListener('click', openMaintenanceModal);
  document.getElementById('btnQuickReport').addEventListener('click', openQuickReport);
  document.getElementById('btnOpenAddTrf').addEventListener('click', openTransferModal);
  document.getElementById('btnOpenAddLoan').addEventListener('click', openLoanModal);
  document.getElementById('btnOpenAddUsage').addEventListener('click', openUsageModal);
  document.getElementById('btnOpenAddReq').addEventListener('click', openRequirementModal);
  document.getElementById('btnOpenAddUser').addEventListener('click', openUserModal);
  document.getElementById('userSearch').addEventListener('input', renderUsersTable);
  document.getElementById('btnOpenAddLoc').addEventListener('click', () => openLocationModal());
  document.getElementById('locAdminSearch').addEventListener('input', renderLocationsAdminTable);

  bindTableActionDelegation_();

  document.getElementById('qrAssetSelect').addEventListener('change', generateSelectedAssetQR);
  bindAssetPrintEvents();
  window.addEventListener('afterprint', () => {
    document.body.classList.remove('print-labels');
    const pageStyle = document.getElementById('qrPrintPageSize');
    if (pageStyle) pageStyle.remove();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (isLabelPreviewOpen()) closeLabelPreview(); else closeModal();
  });
  document.getElementById('btnStartScan').addEventListener('click', startQrScanner);
  document.getElementById('btnStopScan').addEventListener('click', stopQrScanner);
}

// Delegasi aksi baris tabel agar aman terhadap karakter khusus pada ID
function bindTableActionDelegation_() {
  document.querySelector('#assetsTable tbody').addEventListener('click', e => {
    const btn = e.target.closest('[data-asset-act]');
    if (!btn) return;
    const id = btn.getAttribute('data-id') || '';
    const act = btn.getAttribute('data-asset-act');
    if (act === 'detail') openAssetDetailModal(id);
    else if (act === 'edit') openAssetFormModal(id);
    else if (act === 'delete') confirmDeleteAsset(id);
  });

  document.querySelector('#loansTable tbody').addEventListener('click', e => {
    const btn = e.target.closest('[data-loan-return]');
    if (!btn) return;
    processReturnLoan(btn.getAttribute('data-loan-return') || '');
  });

  document.querySelector('#requirementsTable tbody').addEventListener('click', e => {
    const btn = e.target.closest('[data-req-delete]');
    if (!btn) return;
    confirmDeleteRequirement(btn.getAttribute('data-req-delete') || '');
  });

  document.querySelector('#usersTable tbody').addEventListener('click', e => {
    const btn = e.target.closest('[data-user-act]');
    if (!btn) return;
    const id = btn.getAttribute('data-id') || '';
    const act = btn.getAttribute('data-user-act');
    if (act === 'reset') openResetPasswordModal(id);
    else if (act === 'toggle') toggleUserStatus(id, btn.getAttribute('data-activate') === '1');
    else if (act === 'remove') removeUserAccount(id);
  });

  document.querySelector('#locAdminTable tbody').addEventListener('click', e => {
    const btn = e.target.closest('[data-loc-act]');
    if (!btn) return;
    const id = btn.getAttribute('data-id') || '';
    const act = btn.getAttribute('data-loc-act');
    if (act === 'edit') openLocationModal(id);
    else if (act === 'remove') removeLocation(id);
  });
}

// ==========================================
// API CLIENT
// ==========================================

async function apiCall(action, payload = {}) {
  pendingRequests++;
  document.body.classList.add('is-loading');
  const indicator = document.getElementById('syncIndicator');
  if (indicator) {
    indicator.textContent = 'Memproses...';
    indicator.className = 'badge badge-warn';
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
    let res, raw;
    try {
      res = await fetch(GAS_WEBAPP_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, token: STATE.token, ...payload }),
        signal: ctrl.signal
      });
      raw = await res.text();
    } finally {
      clearTimeout(timer);
    }
    let json;
    try {
      json = JSON.parse(raw);
    } catch (_) {
      // Biasanya halaman login Google / halaman error: Web App belum "Anyone" atau URL /exec salah.
      const e = new Error('Respons server bukan JSON.');
      e.code = 'NON_JSON';
      e.httpStatus = res.status;
      throw e;
    }
    if (indicator) {
      indicator.textContent = 'Tersinkronisasi';
      indicator.className = 'badge badge-success';
    }
    if (json && json.must_change_password && action !== 'changePassword') {
      STATE.mustChangePassword = true;
      localStorage.setItem('aams_must_change_pw', '1');
      showAppShell();
      openChangePasswordModal(true);
    }
    return json;
  } catch (err) {
    if (indicator) {
      indicator.textContent = 'Gagal Koneksi';
      indicator.className = 'badge badge-danger';
    }
    throw err;
  } finally {
    pendingRequests--;
    if (!pendingRequests) document.body.classList.remove('is-loading');
    releaseBusyButtons();
  }
}

function storeSession_(res) {
  STATE.token = res.token;
  STATE.user = res.user;
  STATE.mustChangePassword = Boolean(res.must_change_password);
  localStorage.setItem('aams_token', res.token);
  localStorage.setItem('aams_user', JSON.stringify(res.user));
  localStorage.setItem('aams_must_change_pw', STATE.mustChangePassword ? '1' : '0');
}

async function handleLogin(e) {
  e.preventDefault();
  const username = document.getElementById('loginUsername').value.trim();
  const password = document.getElementById('loginPassword').value;
  const errBox = document.getElementById('loginError');
  errBox.classList.add('hidden');

  try {
    const res = await apiCall('login', { username, password });
    if (!res.success) {
      errBox.textContent = res.message;
      errBox.classList.remove('hidden');
      return;
    }
    storeSession_(res);

    showAppShell();

    if (STATE.mustChangePassword) {
      openChangePasswordModal(true, password);
      showToast('Anda wajib mengganti password terlebih dahulu.', 'warning', 5000);
    } else {
      loadAllData().then(ok => { if (ok) resumeReturnTo_(); });
    }
  } catch (err) {
    if (err && err.code === 'NON_JSON') {
      errBox.textContent = 'Server membalas dengan halaman, bukan data. Pastikan Web App di-deploy dengan akses "Anyone", memakai versi terbaru, dan GAS_WEBAPP_URL berakhiran /exec.';
    } else if (err && err.name === 'AbortError') {
      errBox.textContent = 'Server terlalu lama merespons. Coba lagi beberapa saat.';
    } else {
      errBox.textContent = 'Tidak dapat terhubung ke server Apps Script. Periksa koneksi internet dan URL Web App.';
    }
    errBox.classList.remove('hidden');
  }
}

function openChangePasswordModal(forced = false, prefetchedOldPassword = '') {
  forcePasswordModalOpen = Boolean(forced);
  const closeBtn = document.getElementById('btnCloseModal');
  if (closeBtn) closeBtn.classList.toggle('hidden', forcePasswordModalOpen);

  openModal('Wajib Ganti Password', `
    <form id="formChangePassword" autocomplete="off">
      <p class="text-muted" style="margin-bottom:12px;">
        Demi keamanan akun, ganti password awal Anda sebelum menggunakan sistem.
      </p>
      <div class="form-group">
        <label>Password Saat Ini *</label>
        <input type="password" name="old_password" value="${escapeHtml(prefetchedOldPassword)}" required />
      </div>
      <div class="form-group">
        <label>Password Baru *</label>
        <input type="password" name="new_password" minlength="8" autocomplete="new-password" required />
        <small class="text-muted">Minimal 8 karakter, kombinasi huruf dan angka.</small>
      </div>
      <div class="form-group">
        <label>Konfirmasi Password Baru *</label>
        <input type="password" name="confirm_password" minlength="8" autocomplete="new-password" required />
      </div>
      <div id="changePwError" class="alert-error hidden"></div>
      <button type="submit" class="btn btn-primary btn-block">Simpan Password Baru</button>
    </form>
  `);

  document.getElementById('formChangePassword').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target).entries());
    const errBox = document.getElementById('changePwError');
    errBox.classList.add('hidden');

    const fail = msg => {
      errBox.textContent = msg;
      errBox.classList.remove('hidden');
      releaseBusyButtons();
    };

    if (fd.new_password.length < 8 || !/[A-Za-z]/.test(fd.new_password) || !/\d/.test(fd.new_password)) {
      return fail('Password baru minimal 8 karakter dan mengandung huruf serta angka.');
    }
    if (fd.new_password !== fd.confirm_password) {
      return fail('Konfirmasi password baru tidak sama.');
    }

    try {
      const res = await apiCall('changePassword', {
        data: { old_password: fd.old_password, new_password: fd.new_password }
      });
      if (!res.success) {
        return fail(res.message || 'Gagal mengganti password.');
      }
      if (res.token) {
        STATE.token = res.token;
        localStorage.setItem('aams_token', res.token);
      }
      STATE.mustChangePassword = false;
      localStorage.setItem('aams_must_change_pw', '0');
      forcePasswordModalOpen = false;
      if (closeBtn) closeBtn.classList.remove('hidden');
      closeModal();
      showToast(res.message || 'Password berhasil diganti.', 'success');
      loadAllData().then(ok => { if (ok) resumeReturnTo_(); });
    } catch (err) {
      fail('Tidak dapat terhubung ke server.');
    }
  });
}

function handleLogout() {
  forcePasswordModalOpen = false;
  localStorage.removeItem('aams_token');
  localStorage.removeItem('aams_user');
  localStorage.removeItem('aams_must_change_pw');
  location.reload();
}

function showAppShell() {
  document.getElementById('loginScreen').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  document.getElementById('currentUserName').textContent = STATE.user?.nama_lengkap || '-';
  document.getElementById('currentUserRole').textContent = STATE.user?.role?.nama_role || STATE.user?.role_id || '';
  document.getElementById('navGroupAdmin').classList.toggle('hidden', !isAdmin());
  applyPermissions();
}

async function loadAllData(evt) {
  if (STATE.mustChangePassword) {
    openChangePasswordModal(true);
    return false;
  }
  const btn = document.getElementById('btnRefreshData');
  setLoading(btn, true, 'Memuat...');
  let res;
  try {
    res = await apiCall('getInitialData');
  } catch (err) {
    showToast('Gagal memuat data. Periksa koneksi internet Anda.', 'error');
    return false;
  } finally {
    setLoading(btn, false);
  }
  if (!res.success) {
    if (res.must_change_password) return false;
    showToast(res.message, 'error');
    if (String(res.message).includes('Sesi')) handleLogout();
    return false;
  }
  STATE.data = res.data;
  if (res.data.me) {
    STATE.user = res.data.me;
    localStorage.setItem('aams_user', JSON.stringify(STATE.user));
    showAppShell();
  }
  populateFilterDropdowns();
  renderDashboard();
  renderAssetsTable();
  renderLocationsView();
  renderCalibrationTable();
  renderMaintenanceTable();
  renderTransfersTable();
  renderLoansTable();
  renderUsageTable();
  renderRequirementsTable();
  renderUsersTable();
  renderLocationsAdminTable();
  if (evt && evt.type === 'click') showToast('Data berhasil diperbarui.', 'success', 2500);
  return true;
}

// ==========================================
// RENDER MODULES
// ==========================================

function getLocationName(id) {
  const found = STATE.data.locations.find(l => l.location_id === id);
  return found ? found.nama_lokasi : id;
}

function getCategoryName(id) {
  const found = STATE.data.categories.find(c => c.category_id === id);
  return found ? found.nama_kategori : id;
}

function getAssetName(id) {
  const found = STATE.data.assets.find(a => a.asset_id === id);
  return found ? `${found.nama_alat} (${found.nomor_inventaris})` : id;
}

function populateFilterDropdowns() {
  const locOptions = '<option value="">Semua Lokasi</option>' +
    STATE.data.locations.map(l => `<option value="${esc(l.location_id)}">${esc(l.nama_lokasi)}</option>`).join('');
  const catOptions = '<option value="">Semua Kategori</option>' +
    STATE.data.categories.map(c => `<option value="${esc(c.category_id)}">${esc(c.nama_kategori)}</option>`).join('');

  document.getElementById('dashFilterLocation').innerHTML = locOptions;
  document.getElementById('assetFilterLocation').innerHTML = locOptions;
  document.getElementById('dashFilterCategory').innerHTML = catOptions;
  document.getElementById('assetFilterCategory').innerHTML = catOptions;

  document.getElementById('qrAssetSelect').innerHTML = '<option value="">-- Pilih Alat --</option>' +
    STATE.data.assets.map(a => `<option value="${esc(a.asset_id)}">${esc(a.nomor_inventaris)} — ${esc(a.nama_alat)}</option>`).join('');
}

function renderDashboard() {
  const locF = document.getElementById('dashFilterLocation').value;
  const catF = document.getElementById('dashFilterCategory').value;
  const condF = document.getElementById('dashFilterCondition').value;

  const filtered = STATE.data.assets.filter(a => {
    if (locF && a.location_id !== locF) return false;
    if (catF && a.category_id !== catF) return false;
    if (condF && a.kondisi !== condF) return false;
    return true;
  });

  const total = filtered.length;
  const tersedia = filtered.filter(a => a.status_operasional === 'Tersedia').length;
  const digunakan = filtered.filter(a => a.status_operasional === 'Digunakan').length;
  const dipinjam = filtered.filter(a => a.status_operasional === 'Dipinjam').length;
  const rusak = filtered.filter(a => String(a.kondisi).startsWith('Rusak')).length;
  const perbaikan = filtered.filter(a => a.status_operasional === 'Dalam Perbaikan').length;
  const CAL_DUE = ['Terlambat', 'H-7', 'H-14', 'H-30'];
  const activeIds = new Set(STATE.data.assets.map(a => a.asset_id));
  const latestCals = Object.values(latestByAsset(STATE.data.calibrations, 'tanggal_kalibrasi')).filter(c => activeIds.has(c.asset_id));
  const calDue = latestCals.filter(c => CAL_DUE.includes(c.status_kalibrasi)).length;
  const totalShortage = STATE.data.requirements.reduce((sum, r) => sum + Math.max(0, safeReqNum_(r.jumlah_kekurangan, 0)), 0);

  const kpiItems = [
    { label: 'Total Inventaris', val: total, cls: '' },
    { label: 'Tersedia', val: tersedia, cls: 'success' },
    { label: 'Sedang Digunakan', val: digunakan, cls: '' },
    { label: 'Dipinjam', val: dipinjam, cls: 'warn' },
    { label: 'Rusak', val: rusak, cls: 'danger' },
    { label: 'Dalam Perbaikan', val: perbaikan, cls: 'warn' },
    { label: 'Jatuh Tempo Kalibrasi', val: calDue, cls: 'danger' },
    { label: 'Kekurangan Unit', val: totalShortage, cls: 'warn' }
  ];

  document.getElementById('dashboardKpis').innerHTML = kpiItems.map(k => `
    <div class="kpi-card ${k.cls}">
      <div class="kpi-label">${k.label}</div>
      <div class="kpi-value">${k.val}</div>
    </div>
  `).join('');

  const byCond = STATE.data.assets.filter(a => (!locF || a.location_id === locF) && (!catF || a.category_id === catF));
  const byLoc = STATE.data.assets.filter(a => (!catF || a.category_id === catF) && (!condF || a.kondisi === condF));
  renderCharts(byCond, byLoc);

  const alerts = [];
  latestCals.forEach(c => {
    if (CAL_DUE.includes(c.status_kalibrasi)) {
      alerts.push(`<div class="alert-item ${c.status_kalibrasi === 'Terlambat' ? 'danger' : ''}">
        <strong>[Kalibrasi ${esc(c.status_kalibrasi)}]</strong> ${esc(getAssetName(c.asset_id))} — Jatuh tempo: ${esc(c.tanggal_berikutnya)}
      </div>`);
    }
  });
  STATE.data.requirements.forEach(r => {
    const kurang = Math.max(0, safeReqNum_(r.jumlah_kekurangan, 0));
    if (kurang > 0) {
      alerts.push(`<div class="alert-item">
        <strong>[Kekurangan ${esc(kurang)} Unit]</strong> ${esc(r.nama_jenis_alat)} di ${esc(getLocationName(r.location_id))}
      </div>`);
    }
  });
  document.getElementById('dashAlertsList').innerHTML = alerts.length ? alerts.join('') : '<p class="text-muted">Tidak ada peringatan kritis saat ini.</p>';
}

function getFilteredAssets() {
  const q = document.getElementById('assetSearch').value.toLowerCase();
  const catF = document.getElementById('assetFilterCategory').value;
  const locF = document.getElementById('assetFilterLocation').value;
  const condF = document.getElementById('assetFilterCondition').value;

  return STATE.data.assets.filter(a => {
    if (catF && a.category_id !== catF) return false;
    if (locF && a.location_id !== locF) return false;
    if (condF && a.kondisi !== condF) return false;
    if (q) {
      const hay = [a.asset_id, a.nomor_inventaris, a.nama_alat, a.merek, a.tipe_model, a.nomor_seri].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderAssetsTable() {
  const filtered = getFilteredAssets();

  const totalPages = Math.max(1, Math.ceil(filtered.length / STATE.assetPageSize));
  if (STATE.assetPage > totalPages) STATE.assetPage = totalPages;
  const start = (STATE.assetPage - 1) * STATE.assetPageSize;
  const paged = filtered.slice(start, start + STATE.assetPageSize);
  STATE.assetFilteredIds = filtered.map(a => a.asset_id);
  STATE.assetPageIds = paged.map(a => a.asset_id);

  document.querySelector('#assetsTable tbody').innerHTML = !paged.length
    ? '<tr><td colspan="9" class="empty-row">Tidak ada alat yang cocok.</td></tr>'
    : paged.map(a => `
    <tr class="${STATE.selectedAssets.has(a.asset_id) ? 'row-selected' : ''}">
      <td class="col-select"><input type="checkbox" class="asset-select" data-id="${esc(a.asset_id)}" aria-label="Pilih ${esc(a.nama_alat)}" ${STATE.selectedAssets.has(a.asset_id) ? 'checked' : ''} /></td>
      <td><strong>${esc(a.nomor_inventaris)}</strong><br><small>${esc(a.asset_id)}</small></td>
      <td>${esc(a.nama_alat)}</td>
      <td>${esc(getCategoryName(a.category_id))}</td>
      <td>${esc(a.merek)} ${esc(a.tipe_model)}<br><small>SN: ${esc(a.nomor_seri || '-')}</small></td>
      <td>${esc(getLocationName(a.location_id))}</td>
      <td><span class="badge ${a.kondisi === 'Baik' ? 'badge-success' : 'badge-danger'}">${esc(a.kondisi)}</span></td>
      <td><span class="badge badge-info">${esc(a.status_operasional)}</span>${repairBadgesHtml_(a)}</td>
      <td>
        <div class="action-group">
          <button type="button" class="btn btn-secondary btn-sm" data-asset-act="detail" data-id="${esc(a.asset_id)}">Detail</button>
          ${can('updateAsset') ? `<button type="button" class="btn btn-primary btn-sm" data-asset-act="edit" data-id="${esc(a.asset_id)}">Edit</button>` : ''}
          ${can('deleteAsset') ? `<button type="button" class="btn btn-danger btn-sm" data-asset-act="delete" data-id="${esc(a.asset_id)}">Hapus</button>` : ''}
        </div>
      </td>
    </tr>
  `).join('');

  document.getElementById('assetsPagination').innerHTML = `
    <span>Menampilkan ${paged.length} dari ${filtered.length} alat</span>
    <div>
      <button type="button" class="btn btn-secondary btn-sm" ${STATE.assetPage <= 1 ? 'disabled' : ''} onclick="changeAssetPage(-1)">Sebelumnya</button>
      <span style="margin: 0 8px;">Hal ${STATE.assetPage} / ${totalPages}</span>
      <button type="button" class="btn btn-secondary btn-sm" ${STATE.assetPage >= totalPages ? 'disabled' : ''} onclick="changeAssetPage(1)">Berikutnya</button>
    </div>
  `;
  updateAssetSelectionUi();
}

// ==========================================
// HAPUS ALAT
// ==========================================

function confirmDeleteAsset(assetId) {
  if (!can('deleteAsset')) return showToast('Anda tidak memiliki hak akses untuk menghapus alat.', 'error');
  const a = STATE.data.assets.find(x => x.asset_id === assetId);
  if (!a) return showToast('Alat tidak ditemukan atau sudah dihapus.', 'warning');

  openModal('Konfirmasi Hapus Alat', `
    <p style="margin-bottom:12px;">Anda yakin ingin menghapus alat berikut?</p>
    <dl class="detail-grid">
      <dt>Nama Alat</dt><dd><strong>${esc(a.nama_alat)}</strong></dd>
      <dt>No. Inventaris</dt><dd><strong>${esc(a.nomor_inventaris)}</strong></dd>
      <dt>ID Alat</dt><dd>${esc(a.asset_id)}</dd>
      <dt>Lokasi</dt><dd>${esc(getLocationName(a.location_id) || '-')}</dd>
    </dl>
    <div class="confirm-note">Alat akan dihapus dari daftar inventaris aktif dan QR Code-nya tidak lagi dapat dibuka. Alat yang masih dipinjam tidak dapat dihapus.</div>
    <div class="modal-actions">
      <button type="button" class="btn btn-secondary" id="btnDeleteCancel">Batal</button>
      <button type="button" class="btn btn-danger btn-danger-solid" id="btnDeleteConfirm">Ya, Hapus</button>
    </div>`);

  document.getElementById('btnDeleteCancel').addEventListener('click', closeModal);
  const confirmBtn = document.getElementById('btnDeleteConfirm');
  confirmBtn.addEventListener('click', () => executeDeleteAsset(assetId, confirmBtn));
}

async function executeDeleteAsset(assetId, btn) {
  const a = STATE.data.assets.find(x => x.asset_id === assetId);
  if (!a) { closeModal(); return showToast('Alat tidak ditemukan atau sudah dihapus.', 'warning'); }
  const label = `${a.nama_alat} (${a.nomor_inventaris})`;
  const cancelBtn = document.getElementById('btnDeleteCancel');
  if (cancelBtn) cancelBtn.disabled = true;
  setLoading(btn, true, 'Menghapus...');
  try {
    const res = await apiCall('deleteAsset', { asset_id: assetId });
    if (!res.success) {
      if (res.must_change_password) return;
      if (String(res.message).includes('Sesi')) { handleLogout(); return; }
      showToast(res.message || `Gagal menghapus alat ${label}.`, 'error', 6000);
      return;
    }
    removeAssetFromState_(assetId);
    closeModal();
    showToast(res.message || `Alat ${label} berhasil dihapus.`, 'success');
  } catch (err) {
    showToast(`Tidak dapat terhubung ke server. Alat ${label} belum dihapus.`, 'error', 6000);
  } finally {
    setLoading(btn, false);
    if (cancelBtn) cancelBtn.disabled = false;
  }
}

function removeAssetFromState_(assetId) {
  STATE.data.assets = STATE.data.assets.filter(x => x.asset_id !== assetId);
  STATE.selectedAssets.delete(assetId);

  const qrSel = document.getElementById('qrAssetSelect');
  if (qrSel) {
    const wasSelected = qrSel.value === assetId;
    Array.from(qrSel.options).forEach(o => { if (o.value === assetId) o.remove(); });
    if (wasSelected) { qrSel.value = ''; generateSelectedAssetQR(); }
  }

  const selectedLoc = document.querySelector('.loc-card.selected');
  const selectedLocId = selectedLoc ? selectedLoc.dataset.loc : '';

  renderDashboard();
  renderAssetsTable();
  renderLocationsView();
  if (selectedLocId && STATE.data.locations.some(l => l.location_id === selectedLocId)) selectLocationCard(selectedLocId);
  renderLocationsAdminTable();
}

function changeAssetPage(delta) {
  STATE.assetPage += delta;
  renderAssetsTable();
}

const LEGACY_BUILDING_RE = /Gedung\s+Bedah\s+Sentral(?:\s+Lantai\s*2)?/gi;

function stripLegacyBuilding_(text) {
  return String(text === undefined || text === null ? '' : text)
    .replace(LEGACY_BUILDING_RE, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;\-]+|[\s,;\-]+$/g, '');
}

function locationSubtitle_(l) {
  const key = ['keterangan', 'deskripsi'].find(k => l && l[k]);
  return key ? stripLegacyBuilding_(l[key]) : '';
}

function renderLocationsView() {
  const grid = document.getElementById('locationsCardsGrid');
  grid.innerHTML = STATE.data.locations.map(l => {
    const count = STATE.data.assets.filter(a => a.location_id === l.location_id).length;
    return `
      <div class="loc-card" data-loc="${esc(l.location_id)}" onclick="selectLocationCard('${esc(l.location_id)}')">
        <strong>${esc(l.nama_lokasi)}</strong>
        <div style="font-size:22px; font-weight:800; color:var(--navy); margin:6px 0;">${count} Unit</div>
        ${locationSubtitle_(l) ? `<small class="text-muted">${esc(locationSubtitle_(l))}</small>` : ''}
      </div>
    `;
  }).join('');

  if (STATE.data.locations.length) {
    selectLocationCard(STATE.data.locations[0].location_id);
  }
}

function selectLocationCard(locId) {
  document.getElementById('selectedLocationTitle').textContent = `Daftar Inventaris di ${getLocationName(locId)}`;
  document.querySelectorAll('.loc-card').forEach(el => el.classList.toggle('selected', el.dataset.loc === locId));
  const items = STATE.data.assets.filter(a => a.location_id === locId);
  document.querySelector('#locationAssetsTable tbody').innerHTML = items.length
    ? items.map(a => `<tr><td>${esc(a.nomor_inventaris)}</td><td>${esc(a.nama_alat)}</td><td>${esc(a.merek)} ${esc(a.tipe_model)}</td><td>${esc(a.kondisi)}</td><td>${esc(a.status_operasional)}${repairBadgesHtml_(a)}</td></tr>`).join('')
    : '<tr><td colspan="5">Belum ada inventaris terdaftar di ruangan ini.</td></tr>';
}

function renderCalibrationTable() {
  document.querySelector('#calibrationTable tbody').innerHTML = STATE.data.calibrations.map(c => {
    const cls = c.status_kalibrasi === 'Terlambat' ? 'badge-danger' : (c.status_kalibrasi === 'Valid' ? 'badge-success' : 'badge-warn');
    return `<tr>
      <td>${esc(c.calibration_id)}</td>
      <td>${esc(getAssetName(c.asset_id))}</td>
      <td>${esc(c.tanggal_kalibrasi)}</td>
      <td>${esc(c.tanggal_berikutnya)}</td>
      <td>${esc(c.nomor_sertifikat)}</td>
      <td>${esc(c.penyedia_kalibrasi)}</td>
      <td><span class="badge ${cls}">${esc(c.status_kalibrasi)}</span></td>
    </tr>`;
  }).join('');
}

function renderMaintenanceTable() {
  document.querySelector('#maintenanceTable tbody').innerHTML = STATE.data.maintenances.map(m => `
    <tr>
      <td>${esc(m.maintenance_id)}</td>
      <td>${esc(getAssetName(m.asset_id))}</td>
      <td>${esc(m.jenis_maintenance)}</td>
      <td>${esc(m.tanggal_laporan)}</td>
      <td>${esc(m.deskripsi_kerusakan)}</td>
      <td>${esc(m.tindakan_perbaikan || '-')}</td>
      <td><span class="badge ${m.status_perbaikan === 'Selesai diperbaiki' ? 'badge-success' : 'badge-warn'}">${esc(m.status_perbaikan)}</span>${
        m.status_perbaikan === 'Selesai diperbaiki' ? '' : (isTungguRespon_(m.tunggu_respon) ? ` <span class="badge badge-warn">${esc(TUNGGU_RESPON_LABEL)}</span>` : '')
      }${String(m.teknisi_manual || '').trim() ? `<br><small>Teknisi: ${esc(m.teknisi_manual)}</small>` : ''}</td>
    </tr>
  `).join('');
}

function renderTransfersTable() {
  document.querySelector('#transfersTable tbody').innerHTML = STATE.data.transfers.map(t => `
    <tr>
      <td>${esc(t.transfer_id)}</td>
      <td>${esc(getAssetName(t.asset_id))}</td>
      <td>${esc(getLocationName(t.lokasi_asal_id))}</td>
      <td>${esc(getLocationName(t.lokasi_tujuan_id))}</td>
      <td>${esc(t.tanggal_mutasi)}</td>
      <td>${esc(t.kondisi_sebelum)} → ${esc(t.kondisi_sesudah)}</td>
      <td>${esc(t.catatan || '-')}</td>
    </tr>
  `).join('');
}

function renderLoansTable() {
  document.querySelector('#loansTable tbody').innerHTML = STATE.data.loans.map(l => `
    <tr>
      <td>${esc(l.loan_id)}</td>
      <td>${esc(getAssetName(l.asset_id))}</td>
      <td>${esc(l.nama_peminjam)} (${esc(l.unit_peminjam || '-')})</td>
      <td>${esc(getLocationName(l.lokasi_tujuan_id))}</td>
      <td>${esc(l.tanggal_pinjam)}</td>
      <td>${esc(l.rencana_kembali || '-')}</td>
      <td><span class="badge ${l.status_peminjaman === 'Dikembalikan' ? 'badge-success' : 'badge-warn'}">${esc(l.status_peminjaman)}</span></td>
      <td>${l.status_peminjaman === 'Dipinjam' && can('returnLoan') ? `<button type="button" class="btn btn-primary btn-sm" data-loan-return="${esc(l.loan_id)}">Kembalikan</button>` : '-'}</td>
    </tr>
  `).join('');
}

function renderUsageTable() {
  document.querySelector('#usageTable tbody').innerHTML = STATE.data.usage_logs.map(u => `
    <tr>
      <td>${esc(u.tanggal)} (${esc(u.waktu_mulai)}-${esc(u.waktu_selesai)})</td>
      <td>${esc(getAssetName(u.asset_id))}</td>
      <td>${esc(getLocationName(u.location_id))}</td>
      <td>${esc(u.keperluan)}</td>
      <td>${esc(u.kondisi_sesudah)}</td>
      <td>${esc(u.catatan || '-')}</td>
    </tr>
  `).join('');
}

function safeReqNum_(val, fallback = 0) {
  if (val === undefined || val === null || val === '') return fallback;
  const s = String(val).trim();
  if (!s || s.startsWith('#')) return fallback;
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

function renderRequirementsTable() {
  const canDelReq = can('saveRequirement') || isAdmin();
  document.querySelector('#requirementsTable tbody').innerHTML = STATE.data.requirements.length
    ? STATE.data.requirements.map(r => {
      const keb = safeReqNum_(r.jumlah_kebutuhan, 0);
      const fisik = safeReqNum_(r.jumlah_fisik, 0);
      const layak = safeReqNum_(r.jumlah_layak_tersedia, 0);
      const kurang = Math.max(0, safeReqNum_(r.jumlah_kekurangan, keb - layak));
      const locked = keb === 0 || String(r.status_approval || '').trim().toLowerCase() === 'disetujui';
      const reqId = r.requirement_id || r.id || '';

      return `
        <tr>
          <td>${esc(getLocationName(r.location_id))}</td>
          <td><strong>${esc(r.nama_jenis_alat)}</strong></td>
          <td>${esc(keb)}</td>
          <td>${esc(fisik)}</td>
          <td>${esc(layak)}</td>
          <td><span class="badge ${kurang > 0 ? 'badge-danger' : 'badge-success'}">${esc(kurang)}</span></td>
          <td>${esc(r.prioritas)}</td>
          <td>${esc(r.status_approval)}${locked ? ' <span class="badge badge-info">Terkunci</span>' : ''}</td>
          <td>${canDelReq && reqId && !locked ? `<button type="button" class="btn btn-danger btn-sm" data-req-delete="${esc(reqId)}">Hapus</button>` : '-'}</td>
        </tr>
      `;
    }).join('')
    : '<tr><td colspan="9" class="empty-row">Belum ada data standar kebutuhan.</td></tr>';
}

async function confirmDeleteRequirement(reqId) {
  if (!reqId) return;
  if (!confirm('Hapus standar kebutuhan alat ini?')) return;
  try {
    const res = await apiCall('deleteRequirement', { data: { requirement_id: reqId } });
    notify(res);
    if (res.success) loadAllData();
  } catch (err) {
    showToast('Tidak dapat terhubung ke server.', 'error');
  }
}

// ==========================================
// QR CODE GENERATOR, SCANNER & PUBLIC VIEW
// ==========================================

function generateSelectedAssetQR() {
  const assetId = document.getElementById('qrAssetSelect').value;
  const box = document.getElementById('qrPreviewBox');
  const asset = assetId ? STATE.data.assets.find(a => a.asset_id === assetId) : null;
  if (!asset) {
    box.innerHTML = '<p class="text-muted qr-preview-empty">Pilih alat untuk menampilkan label QR.</p>';
    return;
  }
  if (typeof QRCode === 'undefined') { showToast('Library QR Code belum termuat. Periksa koneksi internet.', 'error'); return; }
  box.innerHTML = buildLabelCard(asset, makeQrDataUrl(buildAssetScanUrl(asset)));
}

function startQrScanner() {
  document.getElementById('btnStartScan').classList.add('hidden');
  document.getElementById('btnStopScan').classList.remove('hidden');

  if (typeof Html5Qrcode === 'undefined') {
    showToast('Library pemindai QR belum termuat. Periksa koneksi internet.', 'error');
    stopQrScanner();
    return;
  }
  STATE.qrScanner = new Html5Qrcode('qrReader');
  STATE.qrScanner.start(
    { facingMode: 'environment' },
    { fps: 10, qrbox: 220 },
    decodedText => {
      stopQrScanner();
      handleScannedText(decodedText);
    }
  ).catch(err => { showToast('Kamera tidak dapat diakses: ' + err, 'error', 6000); stopQrScanner(); });
}

function stopQrScanner() {
  if (STATE.qrScanner) {
    STATE.qrScanner.stop().catch(() => {});
  }
  document.getElementById('btnStartScan').classList.remove('hidden');
  document.getElementById('btnStopScan').classList.add('hidden');
}

// ==========================================
// LAPOR ALAT CEPAT: SCAN QR -> FORM LAPORAN (atau isi manual)
// ==========================================

let quickScanner = null;

function stopQuickScanner() {
  const sc = quickScanner;
  quickScanner = null;
  if (!sc) return Promise.resolve();
  return sc.stop().catch(() => {}).then(() => { try { sc.clear(); } catch (_) { /* abaikan */ } });
}

function openQuickReport() {
  if (!can('createMaintenance')) return showToast('Anda tidak memiliki hak akses untuk tindakan ini.', 'error');
  const options = STATE.data.assets.map(a => `<option value="${esc(a.nomor_inventaris + ' — ' + a.nama_alat)}"></option>`).join('');
  openModal('Lapor Alat — Scan QR', `
    <div id="quickScanBox">
      <p class="text-muted">Arahkan kamera ke QR Code pada alat. Setelah terbaca, form laporan terbuka otomatis.</p>
      <div id="quickScanReader" style="width:100%;max-width:400px;margin:0 auto;"></div>
      <div id="quickScanMsg" class="text-muted" style="margin:8px 0;min-height:20px;" role="status"></div>
      <hr>
      <div class="form-group">
        <label>QR tidak terbaca? Isi manual</label>
        <input type="text" id="quickManualInput" list="quickManualList" autocomplete="off" placeholder="Ketik No. Inventaris / nama alat / kode aset" />
        <datalist id="quickManualList">${options}</datalist>
      </div>
      <button type="button" class="btn btn-primary btn-block" id="btnQuickManual">Lanjut Isi Laporan</button>
    </div>`);

  const msg = text => { const el = document.getElementById('quickScanMsg'); if (el) el.textContent = text || ''; };

  const goReport = assetId => {
    stopQuickScanner().then(() => openMaintenanceModal(assetId));
  };

  const findManual = raw => {
    const q = String(raw || '').trim().toLowerCase();
    if (!q) return { error: 'Ketik atau pilih alat terlebih dahulu.' };
    const assets = STATE.data.assets;
    const exact = assets.filter(a => `${a.nomor_inventaris} — ${a.nama_alat}`.toLowerCase() === q ||
      String(a.asset_id).toLowerCase() === q || String(a.nomor_inventaris).toLowerCase() === q);
    if (exact.length === 1) return { id: exact[0].asset_id };
    const part = assets.filter(a => `${a.nomor_inventaris} ${a.nama_alat} ${a.asset_id} ${a.nomor_seri || ''}`.toLowerCase().includes(q));
    if (part.length === 1) return { id: part[0].asset_id };
    if (!part.length) return { error: 'Alat tidak ditemukan. Periksa penulisan atau pilih dari daftar.' };
    return { error: `Ada ${part.length} alat yang cocok. Pilih salah satu dari daftar yang muncul.` };
  };
  const submitManual = () => {
    const r = findManual(document.getElementById('quickManualInput').value);
    if (r.error) { msg(r.error); return; }
    goReport(r.id);
  };
  document.getElementById('btnQuickManual').addEventListener('click', submitManual);
  document.getElementById('quickManualInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); submitManual(); }
  });

  if (typeof Html5Qrcode === 'undefined') { msg('Pemindai QR belum termuat. Gunakan isi manual di bawah.'); return; }
  let handled = false;
  quickScanner = new Html5Qrcode('quickScanReader');
  quickScanner.start(
    { facingMode: 'environment' },
    { fps: 10, qrbox: 220 },
    decodedText => {
      if (handled) return;
      const id = parseAssetIdFromScan(decodedText);
      if (!id) { msg('QR Code ini bukan label alat AAMS. Coba arahkan ke label yang benar.'); return; }
      if (!STATE.data.assets.some(a => a.asset_id === id)) { msg(`Alat ${id} tidak ditemukan atau sudah dinonaktifkan.`); return; }
      handled = true;
      goReport(id);
    }
  ).catch(err => {
    quickScanner = null;
    msg('Kamera tidak dapat diakses (' + (err && err.message ? err.message : err) + '). Izinkan akses kamera atau gunakan isi manual di bawah.');
  });
}

// ==========================================
// LABEL QR: KARTU, PILIH ALAT, PRATINJAU & CETAK A4
// ==========================================

const LABELS_PER_PAGE = 10;
const LABEL_WARN_COUNT = 50;
let labelRenderToken = 0;

function buildAssetScanUrl(asset) {
  const tokenPart = asset.public_token ? `&t=${encodeURIComponent(asset.public_token)}` : '';
  return `${window.location.origin}${window.location.pathname}?qr=${encodeURIComponent(asset.asset_id)}${tokenPart}`;
}

function makeQrDataUrl(text, size = 512) {
  const tmp = document.createElement('div');
  tmp.style.cssText = 'position:fixed;left:-9999px;top:0;';
  document.body.appendChild(tmp);
  try {
    new QRCode(tmp, { text, width: size, height: size, correctLevel: QRCode.CorrectLevel.M });
    const canvas = tmp.querySelector('canvas');
    return canvas ? canvas.toDataURL('image/png') : '';
  } catch (_) {
    return '';
  } finally {
    tmp.remove();
  }
}

function buildLabelCard(asset, qrSrc) {
  const code = String(asset.asset_id || '');
  const name = asset.nama_alat || '-';
  const qr = qrSrc
    ? `<img src="${qrSrc}" alt="QR Code ${esc(code)}" />`
    : '<span class="lbl-qr-fail">QR gagal dibuat</span>';
  return `
    <article class="lbl-card">
      <header class="lbl-head">
        <img class="lbl-logo" src="logo-icon.png?v=3" alt="" onerror="this.style.display='none'" />
        <span>INSTALASI ANESTESI — RSUA</span>
      </header>
      <div class="lbl-body">
        <div class="lbl-qr">${qr}</div>
        <div class="lbl-info">
          <div class="lbl-code${code.length > 12 ? ' lbl-code-sm' : ''}">${esc(code)}</div>
          <div class="lbl-name" title="${esc(name)}">${esc(name)}</div>
          <div class="lbl-meta">
            <div>SN: ${esc(asset.nomor_seri || '-')}</div>
            <div>Lokasi: ${esc(getLocationName(asset.location_id) || '-')}</div>
          </div>
        </div>
      </div>
    </article>`;
}

function getSelectedAssets() {
  return STATE.data.assets.filter(a => STATE.selectedAssets.has(a.asset_id));
}

function describeAssetFilterScope() {
  const val = id => document.getElementById(id).value;
  const parts = [];
  if (val('assetFilterLocation')) parts.push(`lokasi ${getLocationName(val('assetFilterLocation'))}`);
  if (val('assetFilterCategory')) parts.push(`kategori ${getCategoryName(val('assetFilterCategory'))}`);
  if (val('assetFilterCondition')) parts.push(`kondisi ${val('assetFilterCondition')}`);
  if (val('assetSearch').trim()) parts.push(`pencarian "${val('assetSearch').trim()}"`);
  return parts.length ? parts.join(', ') : 'semua alat';
}

function updateAssetSelectionUi() {
  const el = id => document.getElementById(id);
  if (!el('assetSelCount')) return;
  const sel = STATE.selectedAssets;
  const selCount = getSelectedAssets().length;
  const total = STATE.assetFilteredIds.length;
  const allSelected = total > 0 && STATE.assetFilteredIds.every(id => sel.has(id));

  el('assetSelCount').textContent = `${selCount} alat dipilih`;
  el('assetSelScope').textContent = `Pilih Semua dan Cetak Semua mengikuti filter aktif: ${total} alat (${describeAssetFilterScope()}).`;
  el('btnPrintSelected').textContent = `Cetak Terpilih (${selCount})`;
  el('btnPrintSelected').disabled = selCount === 0;
  el('btnClearAssetSel').disabled = selCount === 0;
  el('btnSelectAllAssets').disabled = total === 0 || allSelected;
  el('btnPrintAll').disabled = total === 0;

  const pageIds = STATE.assetPageIds;
  const pageSel = pageIds.filter(id => sel.has(id)).length;
  const pageCb = el('assetSelectPage');
  pageCb.disabled = pageIds.length === 0;
  pageCb.checked = pageIds.length > 0 && pageSel === pageIds.length;
  pageCb.indeterminate = pageSel > 0 && pageSel < pageIds.length;
}

function bindAssetPrintEvents() {
  const $ = id => document.getElementById(id);

  $('btnPrintQr').addEventListener('click', printQrLabel);

  document.querySelector('#assetsTable tbody').addEventListener('change', e => {
    const cb = e.target.closest ? e.target.closest('.asset-select') : null;
    if (!cb) return;
    if (cb.checked) STATE.selectedAssets.add(cb.dataset.id); else STATE.selectedAssets.delete(cb.dataset.id);
    const tr = cb.closest('tr');
    if (tr) tr.classList.toggle('row-selected', cb.checked);
    updateAssetSelectionUi();
  });
  $('assetSelectPage').addEventListener('change', e => {
    STATE.assetPageIds.forEach(id => { if (e.target.checked) STATE.selectedAssets.add(id); else STATE.selectedAssets.delete(id); });
    renderAssetsTable();
  });
  $('btnSelectAllAssets').addEventListener('click', () => {
    STATE.assetFilteredIds.forEach(id => STATE.selectedAssets.add(id));
    renderAssetsTable();
  });
  $('btnClearAssetSel').addEventListener('click', () => {
    STATE.selectedAssets.clear();
    renderAssetsTable();
  });
  $('btnPrintSelected').addEventListener('click', () => {
    const list = getSelectedAssets();
    if (!list.length) { showToast('Belum ada alat yang dipilih.', 'warning'); return; }
    openLabelPreview(list, 'alat terpilih');
  });
  $('btnPrintAll').addEventListener('click', () => {
    openLabelPreview(getFilteredAssets(), describeAssetFilterScope());
  });
}

function ensureLabelOverlay() {
  let root = document.getElementById('labelPrintRoot');
  if (root) return root;
  root = document.createElement('div');
  root.id = 'labelPrintRoot';
  root.className = 'lbl-overlay hidden';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Pratinjau cetak label QR');
  root.innerHTML = `
    <div class="lbl-toolbar">
      <div class="lbl-toolbar-info">
        <strong>Pratinjau Label QR</strong>
        <span id="lblSummary"></span>
      </div>
      <div class="action-group">
        <button type="button" class="btn btn-primary" id="lblBtnPrint" disabled>Cetak / Simpan PDF</button>
        <button type="button" class="btn btn-secondary" id="lblBtnClose">Tutup</button>
      </div>
    </div>
    <div class="lbl-notes" id="lblNotes"></div>
    <div class="lbl-stage" id="lblStage"></div>`;
  document.body.appendChild(root);
  root.querySelector('#lblBtnClose').addEventListener('click', closeLabelPreview);
  root.querySelector('#lblBtnPrint').addEventListener('click', printLabelSheets);
  return root;
}

function isLabelPreviewOpen() {
  const root = document.getElementById('labelPrintRoot');
  return !!root && !root.classList.contains('hidden');
}

function closeLabelPreview() {
  labelRenderToken++;
  const root = document.getElementById('labelPrintRoot');
  if (root) root.classList.add('hidden');
  const stage = document.getElementById('lblStage');
  if (stage) stage.innerHTML = '';
  document.body.classList.remove('lbl-open', 'print-labels');
  const pageStyle = document.getElementById('qrPrintPageSize');
  if (pageStyle) pageStyle.remove();
}

async function openLabelPreview(assets, scopeText) {
  if (!assets || !assets.length) { showToast('Tidak ada alat untuk dicetak.', 'warning'); return; }
  if (typeof QRCode === 'undefined') { showToast('Library QR Code belum termuat. Periksa koneksi internet.', 'error'); return; }

  const root = ensureLabelOverlay();
  const token = ++labelRenderToken;
  const total = assets.length;
  const pages = Math.ceil(total / LABELS_PER_PAGE);
  const printBtn = document.getElementById('lblBtnPrint');
  const stage = document.getElementById('lblStage');

  printBtn.disabled = true;
  document.getElementById('lblSummary').textContent =
    `${total} label, ${pages} halaman A4${scopeText ? ' (' + scopeText + ')' : ''}`;
  const notes = [];
  if (total >= LABEL_WARN_COUNT) {
    notes.push(`<div class="lbl-note lbl-note-warn">Jumlah label cukup banyak: ${total} label (${pages} halaman). Pembuatan pratinjau dan proses cetak bisa memakan waktu. Pertimbangkan mencetak per lokasi.</div>`);
  }
  notes.push('<div class="lbl-note">Di dialog cetak, pilih kertas A4, skala 100%, dan matikan opsi "Header dan footer" agar URL serta tanggal tidak ikut tercetak.</div>');
  document.getElementById('lblNotes').innerHTML = notes.join('');
  stage.innerHTML = `<div class="lbl-progress" id="lblProgress">Menyiapkan label 0 / ${total}...</div>`;
  root.classList.remove('hidden');
  document.body.classList.add('lbl-open');

  const cards = [];
  for (let i = 0; i < total; i++) {
    cards.push(buildLabelCard(assets[i], makeQrDataUrl(buildAssetScanUrl(assets[i]))));
    if ((i + 1) % 6 === 0 && i + 1 < total) {
      const prog = document.getElementById('lblProgress');
      if (prog) prog.textContent = `Menyiapkan label ${i + 1} / ${total}...`;
      await new Promise(r => setTimeout(r, 0));
      if (token !== labelRenderToken) return;
    }
  }
  if (token !== labelRenderToken) return;

  const sheets = [];
  for (let p = 0; p < pages; p++) {
    const chunk = cards.slice(p * LABELS_PER_PAGE, (p + 1) * LABELS_PER_PAGE).join('');
    sheets.push(`
      <div class="lbl-page">
        <div class="lbl-pageno">Halaman ${p + 1} dari ${pages}</div>
        <section class="lbl-sheet" aria-label="Halaman ${p + 1} dari ${pages}"><div class="lbl-grid">${chunk}</div></section>
      </div>`);
  }
  stage.innerHTML = sheets.join('');
  stage.scrollTop = 0;
  printBtn.disabled = false;
  printBtn.focus();
}

function printLabelSheets() {
  let pageStyle = document.getElementById('qrPrintPageSize');
  if (!pageStyle) {
    pageStyle = document.createElement('style');
    pageStyle.id = 'qrPrintPageSize';
    document.head.appendChild(pageStyle);
  }
  pageStyle.textContent = '@page { size: A4 portrait; margin: 10mm; }';
  document.body.classList.add('print-labels');
  window.print();
}

function printQrLabel() {
  const assetId = document.getElementById('qrAssetSelect').value;
  const asset = assetId ? STATE.data.assets.find(a => a.asset_id === assetId) : null;
  if (!asset) {
    showToast('Pilih alat terlebih dahulu.', 'warning');
    return;
  }
  openLabelPreview([asset], asset.asset_id);
}

function parseAssetIdFromScan(text) {
  let assetId = '';
  try {
    const u = new URL(text);
    if (u.origin === location.origin && u.searchParams.get('qr')) assetId = u.searchParams.get('qr');
  } catch (_) { /* bukan URL */ }
  if (!assetId && String(text).startsWith('AAMS|')) assetId = String(text).slice(5).trim();
  return assetId;
}

function handleScannedText(text) {
  const assetId = parseAssetIdFromScan(text);
  if (!assetId) {
    showToast('QR Code tidak dikenali oleh sistem AAMS.', 'warning');
    return;
  }
  if (STATE.data.assets.some(a => a.asset_id === assetId)) {
    openAssetDetailModal(assetId);
  } else {
    showToast(`Alat ${assetId} tidak ditemukan atau sudah dinonaktifkan.`, 'warning');
  }
}

// ==========================================
// KARTU RINGKAS PUBLIK + LOGIN CEPAT + RETURN-TO
// ==========================================

const RETURN_TO_KEY = 'aams_return_to';
const RETURN_TO_TTL_MS = 10 * 60 * 1000;
const QR_ACTIONS = { cek: 'Cek Kondisi', lapor: 'Lapor Kendala & Mutasi' };
const ASSET_ID_RE = /^[A-Za-z0-9_-]{1,50}$/;
const BULAN_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

let publicQrCtx = null;
let quickLoginBound = false;

function isValidReturnTo_(rt) {
  return Boolean(rt) && typeof rt === 'object' &&
    typeof rt.asset_id === 'string' && ASSET_ID_RE.test(rt.asset_id) &&
    typeof rt.action === 'string' && Object.prototype.hasOwnProperty.call(QR_ACTIONS, rt.action);
}

function saveReturnTo_(assetId, action) {
  const rt = { asset_id: assetId, action: action, ts: Date.now() };
  if (!isValidReturnTo_(rt)) return false;
  try { sessionStorage.setItem(RETURN_TO_KEY, JSON.stringify(rt)); } catch (_) { /* abaikan */ }
  return true;
}

function readReturnTo_() {
  try {
    const rt = JSON.parse(sessionStorage.getItem(RETURN_TO_KEY) || 'null');
    if (!isValidReturnTo_(rt) || !(Date.now() - Number(rt.ts) < RETURN_TO_TTL_MS)) {
      clearReturnTo_();
      return null;
    }
    return rt;
  } catch (_) {
    return null;
  }
}

function clearReturnTo_() {
  try { sessionStorage.removeItem(RETURN_TO_KEY); } catch (_) { /* abaikan */ }
}

function fmtDateId_(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return '';
  return `${Number(m[3])} ${BULAN_ID[Number(m[2]) - 1]} ${m[1]}`;
}

function fmtStampId_(stamp) {
  const m = String(stamp || '').match(/^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?/);
  if (!m) return '';
  const d = fmtDateId_(m[1]);
  return d ? d + (m[2] ? ', ' + m[2] + ' WIB' : '') : '';
}

function daysUntilIso_(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / 86400000);
}

function calibrationCellHtml_(iso, status) {
  const label = fmtDateId_(iso);
  const st = String(status || '').trim();
  if (!label) {
    if (!st) return '-<small>Belum ada data kalibrasi</small>';
    return `<span class="badge ${st === 'Valid' ? 'badge-success' : (st === 'Terlambat' ? 'badge-danger' : 'badge-warn')}">${esc(st)}</span>`;
  }
  const days = daysUntilIso_(iso);
  const until = `<small>Berlaku sampai ${esc(label)}</small>`;
  if (days === null) return esc(label);
  if (days < 0) return `<span class="badge badge-danger">Terlambat ${Math.abs(days)} hari</span>${until}`;
  if (days === 0) return `<span class="badge badge-warn">Jatuh tempo hari ini</span>${until}`;
  if (days <= 30) return `<span class="badge badge-warn">${days} hari lagi</span>${until}`;
  return `<span class="badge badge-success">Valid</span>${until}`;
}

function pqRow_(label, valueHtml, extraCls) {
  return `<div class="pq-row${extraCls ? ' ' + extraCls : ''}"><span class="pq-label">${esc(label)}</span><span class="pq-value">${valueHtml}</span></div>`;
}

function conditionBadgeHtml_(kondisi) {
  const k = String(kondisi || '').trim();
  if (!k) return '-';
  const cls = k === 'Baik' ? 'badge-success' : (k === 'Rusak Ringan' ? 'badge-warn' : 'badge-danger');
  return `<span class="badge ${cls}">${esc(k)}</span>`;
}

function lastCheckCellHtml_(a) {
  const label = fmtStampId_(a.terakhir_dicek);
  if (!label) return '-<small>Belum ada catatan pengecekan</small>';
  return esc(label) + (a.terakhir_dicek_sumber === 'aktivitas' ? '<small>Dari aktivitas terakhir yang tercatat</small>' : '');
}

function hasSession_() {
  return Boolean(STATE.token && STATE.user);
}

function updatePublicSessionLine_() {
  const el = document.getElementById('pqSession');
  if (!el) return;
  if (hasSession_()) {
    el.innerHTML = `Masuk sebagai <strong>${esc(STATE.user.nama_lengkap || STATE.user.username || '-')}</strong> · <button type="button" class="pq-link" id="pqOpenApp">Buka aplikasi</button> · <button type="button" class="pq-link" id="pqLogout">Keluar</button>`;
    document.getElementById('pqOpenApp').addEventListener('click', () => enterAppFromPublic_(''));
    document.getElementById('pqLogout').addEventListener('click', () => {
      clearReturnTo_();
      handleLogout();
    });
  } else {
    el.innerHTML = `Halaman ini terbuka untuk umum, tanpa login. Petugas: <button type="button" class="pq-link" id="pqStaffLogin">Masuk ke aplikasi</button>`;
    document.getElementById('pqStaffLogin').addEventListener('click', () => openQuickLogin_('', 'Masuk sebagai petugas untuk membuka aplikasi AAMS.'));
  }
}

async function renderPublicQrPage(cleanId, publicToken) {
  const screen = document.getElementById('publicQrScreen');
  const box = document.getElementById('publicQrContent');
  document.getElementById('loginScreen').classList.add('hidden');
  screen.classList.remove('hidden');
  bindQuickLogin_();

  const logo = `<img src="logo-rsua.png?v=3" alt="UNAIR Rumah Sakit" class="public-qr-logo" width="137" height="48" onerror="this.style.display='none'" />`;
  const idStr = String(cleanId || '').trim();
  box.innerHTML = `${logo}<p>Memuat identitas alat medis (${esc(idStr)})...</p>`;

  if (!ASSET_ID_RE.test(idStr)) {
    box.innerHTML = `${logo}<h3>Data Tidak Ditemukan</h3><p>Kode QR "${esc(idStr)}" tidak valid.</p>`;
    return;
  }

  try {
    const res = await apiCall('getPublicAssetByQR', { asset_id: idStr, public_token: publicToken || '' });
    if (!res || !res.success || !res.asset) {
      box.innerHTML = `
        ${logo}
        <h3>Data Tidak Ditemukan</h3>
        <p>${esc((res && res.message) || `Aset dengan kode "${idStr}" tidak ditemukan.`)}</p>
        <div class="pq-actions"><button type="button" class="pq-btn pq-btn-secondary" id="pqRetry">Coba Lagi</button></div>
      `;
      document.getElementById('pqRetry').addEventListener('click', () => renderPublicQrPage(idStr, publicToken));
      return;
    }

    const a = res.asset;
    const resolvedId = String(a.asset_id || idStr).trim();
    if (!ASSET_ID_RE.test(resolvedId)) {
      box.innerHTML = `${logo}<h3>Data Tidak Ditemukan</h3><p>Format kode aset tidak valid.</p>`;
      return;
    }
    publicQrCtx = {
      assetId: resolvedId,
      token: publicToken || '',
      asset: a,
      locations: Array.isArray(res.locations) ? res.locations : []
    };

    box.innerHTML = `
      ${logo}
      <div class="brand-badge">AAMS RSUA • INSTALASI ANESTESI</div>
      <h2 class="pq-name">${esc(a.nama_alat || '-')}</h2>
      <div class="pq-list">
        ${pqRow_('Kode Aset', `<span class="pq-mono">${esc(resolvedId)}</span>`)}
        ${pqRow_('Serial Number', pqVal_(a.nomor_seri, 'Belum diisi'))}
        ${pqRow_('Lokasi Saat Ini', pqVal_(stripLegacyBuilding_(a.lokasi), 'Belum diisi'))}
      </div>
      <div class="pq-actions">
        <button type="button" class="pq-btn pq-btn-primary" data-qr-action="cek" aria-pressed="false">${esc(QR_ACTIONS.cek)}</button>
        <button type="button" class="pq-btn pq-btn-warn" data-qr-action="lapor" aria-pressed="false">${esc(QR_ACTIONS.lapor)}</button>
      </div>
      <div id="pqPanel" class="pq-panel hidden" aria-live="polite"></div>
      <p class="pq-session" id="pqSession"></p>
    `;
    box.querySelectorAll('[data-qr-action]').forEach(btn => {
      btn.addEventListener('click', () => handlePublicAction_(btn.getAttribute('data-qr-action')));
    });
    updatePublicSessionLine_();
  } catch (err) {
    box.innerHTML = `
      ${logo}
      <h3>Gagal Memuat</h3>
      <p>Tidak dapat terhubung ke server (${esc(err && err.message ? err.message : 'koneksi gagal')}). Periksa koneksi internet Anda.</p>
      <div class="pq-actions"><button type="button" class="pq-btn pq-btn-secondary" id="pqRetry">Coba Lagi</button></div>
    `;
    document.getElementById('pqRetry').addEventListener('click', () => renderPublicQrPage(idStr, publicToken));
  }
}

const PQ_PELAPOR_KEY = 'aams_pelapor';
const PQ_MANUAL_LOC = '__manual__';
let pqSending = false;

function pqEmpty_(text) { return `<span class="pq-empty">${esc(text || 'Belum diisi')}</span>`; }

function pqVal_(v, emptyText) {
  const t = String(v === undefined || v === null ? '' : v).trim();
  return t ? esc(t) : pqEmpty_(emptyText);
}

function pqReadiness_(a) {
  const k = String(a.kondisi || '').trim();
  const s = String(a.status_operasional || '').trim();
  if (!k && !s) return { label: 'Belum ada data kondisi', cls: 'badge-warn', hint: '' };
  if (/^rusak/i.test(k)) return { label: 'Rusak — jangan dipakai', cls: 'badge-danger', hint: s ? 'Status: ' + s : '' };
  if (/perbaikan/i.test(s)) return { label: 'Dalam perbaikan — belum siap pakai', cls: 'badge-danger', hint: k ? 'Kondisi: ' + k : '' };
  if (/dipinjam/i.test(s)) return { label: 'Sedang dipinjam', cls: 'badge-warn', hint: k ? 'Kondisi: ' + k : '' };
  if (k === 'Baik' && (!s || /tersedia/i.test(s))) return { label: 'Baik / Siap Pakai', cls: 'badge-success', hint: s ? 'Status: ' + s : '' };
  return { label: [k, s].filter(Boolean).join(' · '), cls: 'badge-warn', hint: '' };
}

function pqSection_(title, rowsHtml) {
  return `<h4 class="pq-sec">${esc(title)}</h4><div class="pq-list">${rowsHtml}</div>`;
}

function handlePublicAction_(action) {
  if (!publicQrCtx || !Object.prototype.hasOwnProperty.call(QR_ACTIONS, action)) return;
  if (pqSending) return;
  document.querySelectorAll('#publicQrContent [data-qr-action]').forEach(b => {
    b.setAttribute('aria-pressed', b.getAttribute('data-qr-action') === action ? 'true' : 'false');
  });
  if (action === 'cek') pqRenderCek_();
  else pqRenderLaporMenu_();
}

function pqShowPanel_(html) {
  const panel = document.getElementById('pqPanel');
  if (!panel) return null;
  panel.innerHTML = html;
  panel.classList.remove('hidden');
  try { panel.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) { /* abaikan */ }
  return panel;
}

function pqRenderCek_() {
  const a = publicQrCtx.asset;
  const ready = pqReadiness_(a);
  const lastCal = fmtDateId_(a.tanggal_kalibrasi_terakhir);
  const catatan = stripLegacyBuilding_(a.catatan);
  const history = Array.isArray(a.riwayat) ? a.riwayat : [];

  const historyHtml = history.length
    ? `<ul class="pq-history">${history.map(h => `
        <li><span class="pq-h-date">${esc(fmtStampId_(h.tanggal) || '-')}</span>
            <span class="pq-h-text"><strong>${esc(h.jenis || '')}</strong>${h.ringkas ? ' — ' + esc(h.ringkas) : ''}</span></li>`).join('')}</ul>`
    : pqEmpty_('Belum ada riwayat tercatat.');

  pqShowPanel_(`
    <div class="pq-ready ${esc(ready.cls)}">
      <span class="pq-ready-label">Kelayakan Pakai</span>
      <strong>${esc(ready.label)}</strong>
      ${ready.hint ? `<small>${esc(ready.hint)}</small>` : ''}
    </div>
    ${pqSection_('Identitas Unit', [
      pqRow_('Kode Aset', `<span class="pq-mono">${esc(publicQrCtx.assetId)}</span>${a.nomor_inventaris ? `<small>No. Inventaris: ${esc(a.nomor_inventaris)}</small>` : ''}`),
      pqRow_('Nama Alat', pqVal_(a.nama_alat)),
      pqRow_('Nomor Seri (SN)', pqVal_(a.nomor_seri)),
      pqRow_('Lokasi Aktif', pqVal_(stripLegacyBuilding_(a.lokasi))),
      pqRow_('Kategori', pqVal_(a.kategori))
    ].join(''))}
    ${pqSection_('Kondisi', [
      pqRow_('Kondisi', a.kondisi ? conditionBadgeHtml_(a.kondisi) : pqEmpty_()),
      pqRow_('Status Operasional', pqVal_(a.status_operasional))
    ].join(''))}
    ${pqSection_('Pemeliharaan & Kalibrasi', [
      pqRow_('Kalibrasi Terakhir', lastCal ? esc(lastCal) : pqEmpty_('Belum ada data kalibrasi')),
      pqRow_('Jadwal Berikutnya', calibrationCellHtml_(a.tanggal_kalibrasi_berikutnya, a.status_kalibrasi)),
      pqRow_('Pengecekan Terakhir', lastCheckCellHtml_(a))
    ].join(''))}
    <h4 class="pq-sec">Catatan &amp; Riwayat Singkat</h4>
    <div class="pq-notes">
      ${catatan ? `<p class="pq-note-text">${esc(catatan)}</p>` : `<p class="pq-note-text">${pqEmpty_('Tidak ada catatan tambahan.')}</p>`}
      ${historyHtml}
    </div>
  `);
}

function pqRenderLaporMenu_() {
  const panel = pqShowPanel_(`
    <p class="pq-panel-title">Pilih jenis laporan</p>
    <div class="pq-choice-grid">
      <button type="button" class="pq-choice pq-choice-danger" data-pq-choice="rusak"><strong>Rusak</strong><small>Laporkan kerusakan alat ini</small></button>
      <button type="button" class="pq-choice pq-choice-info" data-pq-choice="pindah"><strong>Pindah Lokasi</strong><small>Catat alat dipindah ke lokasi lain</small></button>
    </div>
  `);
  panel.querySelector('[data-pq-choice="rusak"]').addEventListener('click', pqRenderRusakForm_);
  panel.querySelector('[data-pq-choice="pindah"]').addEventListener('click', pqRenderPindahForm_);
}

function pqRememberedName_() {
  try { return localStorage.getItem(PQ_PELAPOR_KEY) || ''; } catch (_) { return ''; }
}

function pqStatus_(box, type, text) {
  if (!box) return;
  if (!type) { box.className = 'pq-status hidden'; box.textContent = ''; return; }
  box.className = 'pq-status pq-status-' + type;
  box.setAttribute('role', type === 'error' ? 'alert' : 'status');
  box.innerHTML = (type === 'loading' ? '<span class="spinner"></span> ' : '') + esc(text);
}

const PQ_PELAPOR_FIELD = () => `
  <div class="form-group"><label for="pqPelapor">Nama Pelapor *</label>
    <input type="text" id="pqPelapor" name="pelapor" maxlength="100" required autocomplete="name" value="${esc(pqRememberedName_())}" placeholder="Nama Anda" /></div>`;

function pqRenderRusakForm_() {
  const panel = pqShowPanel_(`
    <form id="pqFormRusak" class="pq-form" autocomplete="off">
      <p class="pq-panel-title">Laporan: Rusak</p>
      ${PQ_PELAPOR_FIELD()}
      <div class="form-group"><label for="pqCatatan">Detail Kerusakan *</label>
        <textarea id="pqCatatan" name="catatan" maxlength="500" rows="4" required placeholder="Contoh: layar mati, alarm terus berbunyi, baterai tidak mengisi"></textarea></div>
      <div id="pqMediaSlot"></div>
      <div class="pq-status hidden"></div>
      <div class="pq-form-actions">
        <button type="submit" class="pq-btn pq-btn-danger">Kirim Laporan Rusak</button>
        <button type="button" class="pq-btn pq-btn-secondary" id="pqBack">Kembali</button>
      </div>
    </form>
  `);
  const form = panel.querySelector('#pqFormRusak');
  panel.querySelector('#pqBack').addEventListener('click', () => { if (!pqSending) pqRenderLaporMenu_(); });
  const mediaCtl = window.AAMSMedia ? AAMSMedia.mount(panel.querySelector('#pqMediaSlot')) : null;
  pqBindSubmit_(form, mediaCtl, fd => ({ aksi: 'Rusak', pelapor: fd.pelapor, catatan: fd.catatan }));
}

function pqRenderPindahForm_() {
  const a = publicQrCtx.asset;
  const asal = stripLegacyBuilding_(a.lokasi) || '-';
  const choices = publicQrCtx.locations
    .filter(l => String(l.location_id) !== String(a.lokasi_id))
    .map(l => ({ v: l.location_id, l: stripLegacyBuilding_(l.nama_lokasi) }));
  const options = optionsHtml(choices, '', '-- Pilih lokasi tujuan --') +
    `<option value="${PQ_MANUAL_LOC}">Lokasi lain (ketik manual)</option>`;

  const panel = pqShowPanel_(`
    <form id="pqFormPindah" class="pq-form" autocomplete="off">
      <p class="pq-panel-title">Laporan: Pindah Lokasi</p>
      <div class="form-group"><label>Lokasi Asal</label><div class="pq-readonly">${esc(asal)}</div></div>
      <div class="form-group"><label for="pqTujuan">Lokasi Tujuan Baru *</label>
        <select id="pqTujuan" name="lokasi_tujuan_id" required>${options}</select></div>
      <div class="form-group hidden" id="pqManualWrap"><label for="pqManual">Nama Lokasi Baru *</label>
        <input type="text" id="pqManual" name="lokasi_manual" maxlength="100" placeholder="Ketik nama lokasi" />
        <small class="text-muted">Lokasi yang belum terdaftar tidak langsung mengubah data alat; permintaan akan diverifikasi admin.</small></div>
      ${PQ_PELAPOR_FIELD()}
      <div class="form-group"><label for="pqCatatan">Catatan Mutasi (opsional)</label>
        <textarea id="pqCatatan" name="catatan" maxlength="500" rows="3" placeholder="Contoh: dipinjam untuk operasi cito"></textarea></div>
      <div class="pq-status hidden"></div>
      <div class="pq-form-actions">
        <button type="submit" class="pq-btn pq-btn-primary">Kirim Perpindahan</button>
        <button type="button" class="pq-btn pq-btn-secondary" id="pqBack">Kembali</button>
      </div>
    </form>
  `);
  const form = panel.querySelector('#pqFormPindah');
  panel.querySelector('#pqBack').addEventListener('click', () => { if (!pqSending) pqRenderLaporMenu_(); });
  const sel = panel.querySelector('#pqTujuan');
  const manualWrap = panel.querySelector('#pqManualWrap');
  const manualInp = panel.querySelector('#pqManual');
  sel.addEventListener('change', () => {
    const isManual = sel.value === PQ_MANUAL_LOC;
    manualWrap.classList.toggle('hidden', !isManual);
    manualInp.required = isManual;
    if (isManual) manualInp.focus();
  });
  pqBindSubmit_(form, null, fd => {
    const isManual = fd.lokasi_tujuan_id === PQ_MANUAL_LOC;
    if (isManual && !fd.lokasi_manual) return 'Nama lokasi baru wajib diisi.';
    return {
      aksi: 'Pindah Lokasi',
      pelapor: fd.pelapor,
      catatan: fd.catatan,
      lokasi_tujuan_id: isManual ? '' : fd.lokasi_tujuan_id,
      lokasi_manual: isManual ? fd.lokasi_manual : ''
    };
  });
}

function pqBindSubmit_(form, mediaCtl, build) {
  const statusBox = form.querySelector('.pq-status');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (pqSending) { releaseBusyButtons(); return; }
    const fd = Object.fromEntries(new FormData(form).entries());
    Object.keys(fd).forEach(k => { if (typeof fd[k] === 'string') fd[k] = fd[k].trim(); });

    const built = build(fd);
    if (typeof built === 'string') {
      pqStatus_(statusBox, 'error', built);
      releaseBusyButtons();
      return;
    }
    const data = built;
    pqSending = true;
    pqStatus_(statusBox, 'loading', 'Mengirim laporan, mohon tunggu...');
    try {
      if (mediaCtl) {
        if (mediaCtl.isBusy()) {
          pqStatus_(statusBox, 'error', 'Foto/video masih diproses atau dikompres. Tunggu hingga selesai lalu kirim lagi.');
          return;
        }
        const media = await mediaCtl.getPayload();
        if (media) data.media = media;
      }
      const res = await apiCall('publicReport', {
        asset_id: publicQrCtx.assetId,
        public_token: publicQrCtx.token,
        data: data
      });
      if (!res || !res.success) {
        pqStatus_(statusBox, 'error', (res && res.message) || 'Laporan gagal dikirim. Silakan coba lagi.');
        return;
      }
      try { localStorage.setItem(PQ_PELAPOR_KEY, data.pelapor); } catch (_) { /* abaikan */ }
      pqRenderDone_(res);
    } catch (err) {
      pqStatus_(statusBox, 'error', 'Tidak dapat terhubung ke server. Laporan BELUM terkirim. Periksa koneksi internet lalu tekan kirim lagi.');
    } finally {
      pqSending = false;
      releaseBusyButtons();
    }
  });
}

function pqRenderDone_(res) {
  const mediaBad = res.mediaStatus && ['rejected', 'drive_failed'].includes(res.mediaStatus);
  const panel = pqShowPanel_(`
    <div class="pq-done">
      <div class="pq-done-icon" aria-hidden="true">✓</div>
      <h3>Laporan Terkirim</h3>
      <p>${esc(res.message || 'Laporan berhasil dicatat.')}</p>
      <p class="pq-ref">${res.referensi ? 'No. referensi: <strong>' + esc(res.referensi) + '</strong>' : ''}${res.waktu ? '<br>' + esc(fmtStampId_(res.waktu)) : ''}</p>
      ${mediaBad ? '<div class="pq-status pq-status-warn">Laporan tersimpan, tetapi lampiran foto/video tidak dapat diproses.</div>' : ''}
      <button type="button" class="pq-btn pq-btn-primary" id="pqDoneBtn">Selesai</button>
    </div>
  `);
  panel.querySelector('#pqDoneBtn').addEventListener('click', () => renderPublicQrPage(publicQrCtx.assetId, publicQrCtx.token));
}

async function enterAppFromPublic_(prefetchedPassword) {
  ensureEventsBound_();
  document.getElementById('publicQrScreen').classList.add('hidden');
  closeQuickLogin_(false);
  showAppShell();
  if (STATE.mustChangePassword) {
    openChangePasswordModal(true, prefetchedPassword || '');
    showToast('Anda wajib mengganti password terlebih dahulu.', 'warning', 5000);
    return;
  }
  const ok = await loadAllData();
  if (ok) resumeReturnTo_();
}

function resumeReturnTo_() {
  const rt = readReturnTo_();
  if (!rt) return;
  if (new URLSearchParams(window.location.search).get('qr') !== rt.asset_id) return;
  clearReturnTo_();
  if (!STATE.data.assets.some(a => a.asset_id === rt.asset_id)) {
    showToast(`Alat ${rt.asset_id} tidak ditemukan atau sudah dinonaktifkan.`, 'warning');
    return;
  }
  openQuickAction_(rt.asset_id, rt.action);
}

function openQuickAction_(assetId, action) {
  openQuickActionForm_(assetId, action);
}

// ==========================================
// FORM AKSI CEPAT
// ==========================================

const QUICK_PRESETS_UI = [
  { key: 'baik',               label: 'Kondisi Baik / Siap Pakai', group: 'cek',    cls: 'qa-btn-good' },
  { key: 'baterai_lemah',      label: 'Baterai Lemah',             group: 'lapor',  cls: 'qa-btn-warn' },
  { key: 'kebocoran_sirkuit',  label: 'Kebocoran Sirkuit',         group: 'lapor',  cls: 'qa-btn-warn' },
  { key: 'perlu_kalibrasi',    label: 'Perlu Kalibrasi',           group: 'lapor',  cls: 'qa-btn-warn' },
  { key: 'pindah_lokasi',      label: 'Pindah Lokasi',             group: 'mutasi', cls: 'qa-btn-info' }
];

function openQuickActionForm_(assetId, hintAction) {
  const asset = STATE.data.assets.find(a => a.asset_id === assetId);
  if (!asset) return showToast(`Alat ${assetId} tidak ditemukan atau sudah dinonaktifkan.`, 'warning');

  const wanted = hintAction === 'cek' ? ['cek'] : hintAction === 'lapor' ? ['lapor', 'mutasi'] : ['cek', 'lapor', 'mutasi'];
  const presets = QUICK_PRESETS_UI.filter(p => wanted.includes(p.group) && can(p.group === 'mutasi' ? 'createTransfer' : 'createMaintenance'));
  if (!presets.length) return showToast('Anda tidak memiliki hak akses untuk tindakan ini.', 'error');

  const body = `
    <p class="text-muted" style="margin-bottom:12px;">${esc(asset.nomor_inventaris)} — <strong>${esc(asset.nama_alat)}</strong></p>
    <input type="hidden" name="asset_id" value="${esc(assetId)}" />
    <input type="hidden" name="preset" id="qaPreset" required />
    <div class="qa-preset-grid">
      ${presets.map(p => `<button type="button" class="qa-preset-btn ${esc(p.cls)}" data-preset="${esc(p.key)}">${esc(p.label)}</button>`).join('')}
    </div>
    <div id="qaLocWrap" class="hidden">${selectField('Lokasi Baru', 'lokasi_tujuan_id', optionsHtml(locationChoices(), '', '-- Pilih Lokasi --'))}</div>
    <div id="qaMediaWrap" class="hidden"><div id="qaMediaSlot"></div></div>
    ${repairFieldsHtml_('qaRepairWrap', null, false)}
    ${textareaField('Catatan Tambahan (opsional)', 'catatan')}
  `;
  openModal('Aksi Cepat', formShell('formQuick', body, 'Simpan'));

  const form = document.getElementById('formQuick');
  const submitBtn = form.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  let mediaCtl = null;

  form.querySelectorAll('.qa-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      form.querySelectorAll('.qa-preset-btn').forEach(b => b.classList.remove('qa-preset-active'));
      btn.classList.add('qa-preset-active');
      const key = btn.getAttribute('data-preset');
      document.getElementById('qaPreset').value = key;
      submitBtn.disabled = false;

      const preset = presets.find(p => p.key === key);
      const isMutasi = preset.group === 'mutasi';
      const isLapor = preset.group === 'lapor';
      document.getElementById('qaLocWrap').classList.toggle('hidden', !isMutasi);
      form.elements.lokasi_tujuan_id.required = isMutasi;
      document.getElementById('qaMediaWrap').classList.toggle('hidden', !isLapor);
      toggleRepairBlock_('qaRepairWrap', isLapor);
      if (isLapor && !mediaCtl && window.AAMSMedia) mediaCtl = AAMSMedia.mount(document.getElementById('qaMediaSlot'));
    });
  });

  bindForm('formQuick', 'quickAction', async fd => {
    if (!fd.preset) return null;
    const qaPreset = presets.find(p => p.key === fd.preset);
    if (qaPreset && qaPreset.group === 'lapor') applyRepairFields_(fd, true);
    else { delete fd.tunggu_respon; delete fd.teknisi_manual; }
    if (fd.preset !== 'pindah_lokasi') delete fd.lokasi_tujuan_id;
    if (mediaCtl) {
      if (mediaCtl.isBusy()) {
        const box = document.querySelector('#formQuick .form-error');
        box.textContent = 'Media masih diproses/dikompres. Tunggu hingga selesai.';
        box.classList.remove('hidden');
        return null;
      }
      const media = await mediaCtl.getPayload();
      if (media) fd.media = media;
    }
    return { data: fd };
  });
}

function bindQuickLogin_() {
  if (quickLoginBound) return;
  quickLoginBound = true;
  document.getElementById('quickLoginForm').addEventListener('submit', handleQuickLogin_);
  document.getElementById('btnQuickLoginCancel').addEventListener('click', () => closeQuickLogin_(true));
  document.getElementById('quickLoginModal').addEventListener('click', e => {
    if (e.target.id === 'quickLoginModal') closeQuickLogin_(true);
  });
}

function openQuickLogin_(action, note) {
  bindQuickLogin_();
  const label = QR_ACTIONS[action] || '';
  document.getElementById('qlContext').textContent = note ||
    (label ? `Anda memilih "${label}". Masuk dulu, lalu form langsung terbuka untuk alat ini.` : 'Masuk untuk melanjutkan.');
  document.getElementById('qlError').classList.add('hidden');
  document.getElementById('quickLoginModal').classList.remove('hidden');
  setTimeout(() => { const u = document.getElementById('qlUsername'); if (u) u.focus(); }, 60);
}

function closeQuickLogin_(cancelled) {
  const modal = document.getElementById('quickLoginModal');
  if (modal) modal.classList.add('hidden');
  const pw = document.getElementById('qlPassword');
  if (pw) pw.value = '';
  if (cancelled) clearReturnTo_();
}

async function handleQuickLogin_(e) {
  e.preventDefault();
  const username = document.getElementById('qlUsername').value.trim();
  const password = document.getElementById('qlPassword').value;
  const errBox = document.getElementById('qlError');
  errBox.classList.add('hidden');
  try {
    const res = await apiCall('login', { username, password });
    if (!res.success) {
      errBox.textContent = res.message || 'Login gagal.';
      errBox.classList.remove('hidden');
      return;
    }
    storeSession_(res);
    await enterAppFromPublic_(password);
  } catch (err) {
    errBox.textContent = 'Tidak dapat terhubung ke server. Periksa koneksi internet Anda.';
    errBox.classList.remove('hidden');
  }
}

// ==========================================
// HELPER UMUM: ESCAPE, TANGGAL, IZIN
// ==========================================

function escapeHtml(v) {
  return String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}
const esc = escapeHtml;

const KONDISI_LIST = ['Baik', 'Rusak Ringan', 'Rusak Berat'];

const TUNGGU_RESPON_LABEL = 'Tunggu Respon';

function isPerbaikanStatus_(s) { return /dalam\s+perbaikan/i.test(String(s || '')); }
function isTungguRespon_(v) { return /^(ya|true|1|on)$/i.test(String(v === undefined || v === null ? '' : v).trim()); }

function repairFieldsHtml_(wrapId, vals, show) {
  const v = vals || {};
  return `<div id="${wrapId}" class="repair-block${show ? '' : ' hidden'}">
    <label class="chk-row"><input type="checkbox" name="tunggu_respon" value="Ya"${isTungguRespon_(v.tunggu_respon) ? ' checked' : ''} />
      <span><strong>${esc(TUNGGU_RESPON_LABEL)}</strong><small>Perbaikan menunggu respon (teknisi/vendor/unit terkait).</small></span></label>
    <div class="form-group"><label>Teknisi</label>
      <input type="text" name="teknisi_manual" maxlength="100" value="${esc(v.teknisi_manual || '')}" placeholder="Ketik nama teknisi (boleh dikosongkan)" />
    </div>
  </div>`;
}

function toggleRepairBlock_(wrapId, on) {
  const el = document.getElementById(wrapId);
  if (el) el.classList.toggle('hidden', !on);
}

function applyRepairFields_(fd, active) {
  fd.tunggu_respon = active && isTungguRespon_(fd.tunggu_respon) ? 'Ya' : '';
  fd.teknisi_manual = active ? String(fd.teknisi_manual || '').trim() : '';
  return fd;
}

function repairBadgesHtml_(a) {
  if (!a || !isPerbaikanStatus_(a.status_operasional)) return '';
  const tunggu = isTungguRespon_(a.tunggu_respon) ? ` <span class="badge badge-warn">${esc(TUNGGU_RESPON_LABEL)}</span>` : '';
  const tek = String(a.teknisi_manual || '').trim();
  return tunggu + (tek ? `<br><small>Teknisi: ${esc(tek)}</small>` : '');
}

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addMonthsIso(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1 + n, d);
  if (dt.getDate() !== d) dt.setDate(0);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function latestByAsset(list, dateKey) {
  const out = {};
  list.forEach(x => {
    const cur = out[x.asset_id];
    if (!cur || String(x[dateKey] || '') >= String(cur[dateKey] || '')) out[x.asset_id] = x;
  });
  return out;
}

const ACTION_PERMS = {
  createAsset: ['can_create_asset', 'can_create'],
  updateAsset: ['can_edit'],
  deactivateAsset: ['can_delete'],
  deleteAsset: ['can_delete'],
  createTransfer: ['can_transfer', 'can_create'],
  createLoan: ['can_loan', 'can_create'],
  returnLoan: ['can_loan', 'can_edit'],
  createMaintenance: ['can_maintenance', 'can_create'],
  createCalibration: ['can_calibrate', 'can_create'],
  createUsageLog: ['can_create'],
  saveRequirement: ['can_manage_requirements', 'can_create'],
  createLocationQuick: ['can_create_asset', 'can_create']
};

function isTrue(v) {
  return v === true || String(v).trim().toUpperCase() === 'TRUE';
}

function can(action) {
  const role = (STATE.user && STATE.user.role) || {};
  const key = (ACTION_PERMS[action] || []).find(k => role[k] !== undefined);
  return Boolean(key) && isTrue(role[key]);
}

function isAdmin() {
  const role = (STATE.user && STATE.user.role) || {};
  if (role.can_manage_users !== undefined) return isTrue(role.can_manage_users);
  return String(role.role_id) === 'ROL-01';
}

function applyPermissions() {
  const map = {
    btnOpenAddAsset: 'createAsset', btnOpenAddCal: 'createCalibration', btnOpenAddMnt: 'createMaintenance', btnQuickReport: 'createMaintenance',
    btnOpenAddTrf: 'createTransfer', btnOpenAddLoan: 'createLoan', btnOpenAddUsage: 'createUsageLog',
    btnOpenAddReq: 'saveRequirement'
  };
  Object.keys(map).forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', !can(map[id]));
  });
  const addUser = document.getElementById('btnOpenAddUser');
  if (addUser) addUser.classList.toggle('hidden', !isAdmin());
}

// ==========================================
// MODAL & FORM HELPER
// ==========================================

function openModal(title, html) {
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = html;
  document.getElementById('appModal').classList.remove('hidden');
}

function closeModal() {
  if (forcePasswordModalOpen) return;
  stopQuickScanner();
  document.getElementById('appModal').classList.add('hidden');
  document.querySelector('#appModal .modal-dialog').classList.remove('modal-wide');
  document.getElementById('modalBody').innerHTML = '';
  releaseBusyButtons();
}

function optionsHtml(items, selected, blankLabel) {
  const blank = blankLabel === undefined ? '' : `<option value="">${esc(blankLabel)}</option>`;
  return blank + items.map(o => `<option value="${esc(o.v)}"${String(o.v) === String(selected) ? ' selected' : ''}>${esc(o.l)}</option>`).join('');
}

function field(label, name, opts = {}) {
  const { type = 'text', value = '', required = false, attrs = '', hint = '' } = opts;
  return `<div class="form-group"><label>${esc(label)}${required ? ' *' : ''}</label>` +
    `<input type="${type}" name="${name}" value="${esc(value)}" ${required ? 'required' : ''} ${attrs} />` +
    `${hint ? `<small class="text-muted">${esc(hint)}</small>` : ''}</div>`;
}

function selectField(label, name, optionsMarkup, required = false) {
  return `<div class="form-group"><label>${esc(label)}${required ? ' *' : ''}</label>` +
    `<select name="${name}" ${required ? 'required' : ''}>${optionsMarkup}</select></div>`;
}

function textareaField(label, name, value = '', required = false) {
  return `<div class="form-group"><label>${esc(label)}${required ? ' *' : ''}</label>` +
    `<textarea name="${name}" ${required ? 'required' : ''}>${esc(value)}</textarea></div>`;
}

function formShell(id, body, submitLabel) {
  return `<form id="${id}" autocomplete="off">${body}
    <div class="alert-error form-error hidden"></div>
    <button type="submit" class="btn btn-primary btn-block">${esc(submitLabel || 'Simpan')}</button></form>`;
}

function bindForm(formId, action, build) {
  const form = document.getElementById(formId);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const errBox = form.querySelector('.form-error');
    errBox.classList.add('hidden');
    const fd = Object.fromEntries(new FormData(form).entries());
    Object.keys(fd).forEach(k => { if (typeof fd[k] === 'string') fd[k] = fd[k].trim(); });
    const showErr = msg => { errBox.textContent = msg; errBox.classList.remove('hidden'); releaseBusyButtons(); };
    try {
      const payload = build ? await build(fd) : { data: fd };
      if (payload === null) { releaseBusyButtons(); return; }
      const res = await apiCall(action, payload);
      if (!res.success) {
        if (res.must_change_password) return;
        if (String(res.message).includes('Sesi')) { handleLogout(); return; }
        return showErr(res.message || 'Gagal menyimpan data.');
      }
      notify(res);
      closeModal();
      loadAllData();
    } catch (err) {
      showErr('Tidak dapat terhubung ke server.');
    }
  });
  return form;
}

function assetChoices(filterFn) {
  return STATE.data.assets.filter(filterFn || (() => true)).map(a => ({ v: a.asset_id, l: `${a.nomor_inventaris} — ${a.nama_alat}` }));
}
const locationChoices = () => STATE.data.locations.map(l => ({ v: l.location_id, l: l.nama_lokasi }));
const userChoices = () => STATE.data.users.map(u => ({ v: u.user_id, l: `${u.nama_lengkap}${u.unit_tugas ? ' (' + u.unit_tugas + ')' : ''}` }));

// ==========================================
// FORM: ASET
// ==========================================

// Nilai khusus pada dropdown Lokasi (form alat) untuk memilih "tambah lokasi baru".
const NEW_LOCATION_VALUE = '__new_location__';

function locationOptionsWithNew_(selected) {
  const extra = can('createLocationQuick') ? `<option value="${NEW_LOCATION_VALUE}">+ Tambah lokasi baru...</option>` : '';
  return optionsHtml(locationChoices(), selected, '-- Pilih --') + extra;
}

function openAssetFormModal(assetId) {
  const a = assetId ? STATE.data.assets.find(x => x.asset_id === assetId) : null;
  if (assetId && !a) return showToast('Alat tidak ditemukan.', 'error');
  if (!can(a ? 'updateAsset' : 'createAsset')) return showToast('Anda tidak memiliki hak akses untuk tindakan ini.', 'error');
  const v = k => (a && a[k] !== undefined && a[k] !== null ? a[k] : '');

  const statusOpts = ['Tersedia', 'Dalam Perbaikan'];
  if (a && !statusOpts.includes(a.status_operasional)) statusOpts.unshift(a.status_operasional);
  const statusLocked = a && ['Dipinjam', 'Digunakan'].includes(a.status_operasional);

  const body = `
    <div class="form-row">
      ${field('No. Inventaris', 'nomor_inventaris', { value: v('nomor_inventaris'), required: true })}
      ${field('Nama Alat', 'nama_alat', { value: v('nama_alat'), required: true })}
    </div>
    <div class="form-row">
      ${selectField('Kategori', 'category_id', optionsHtml(STATE.data.categories.map(c => ({ v: c.category_id, l: c.nama_kategori })), v('category_id'), '-- Pilih --'), true)}
      ${selectField('Lokasi', 'location_id', locationOptionsWithNew_(v('location_id')), true)}
    </div>
    <div id="assetNewLocWrap" class="hidden">
      ${field('Nama Lokasi Baru', 'lokasi_baru', { attrs: 'maxlength="100"', hint: 'Lokasi baru akan ditambahkan ke daftar lokasi, lalu dipakai untuk alat ini.' })}
    </div>
    <div class="form-row">
      ${field('Merek', 'merek', { value: v('merek') })}
      ${field('Tipe / Model', 'tipe_model', { value: v('tipe_model') })}
    </div>
    <div class="form-row">
      ${field('Nomor Seri', 'nomor_seri', { value: v('nomor_seri') })}
      ${field('Vendor', 'vendor', { value: v('vendor') })}
    </div>
    ${textareaField('Spesifikasi', 'spesifikasi', v('spesifikasi'))}
    <div class="form-row">
      ${field('Tahun Pengadaan', 'tahun_pengadaan', { type: 'number', value: v('tahun_pengadaan') ? Math.round(Number(v('tahun_pengadaan'))) : '', attrs: 'min="1900" max="2100"' })}
      ${field('Tanggal Pengadaan', 'tanggal_pengadaan', { type: 'date', value: v('tanggal_pengadaan') })}
    </div>
    <div class="form-row">
      ${selectField('Kondisi', 'kondisi', optionsHtml(KONDISI_LIST.map(k => ({ v: k, l: k })), v('kondisi') || 'Baik'))}
      ${selectField('Status Operasional', 'status_operasional', optionsHtml(statusOpts.map(k => ({ v: k, l: k })), v('status_operasional') || 'Tersedia'))}
    </div>
    ${repairFieldsHtml_('assetRepairWrap', a, !statusLocked && isPerbaikanStatus_(v('status_operasional')))}
    ${selectField('Kewajiban Kalibrasi', 'status_kewajiban_kalibrasi', optionsHtml(['Wajib', 'Tidak Wajib', 'Belum Ditetapkan'].map(k => ({ v: k, l: k })), v('status_kewajiban_kalibrasi') || 'Wajib'))}
    ${textareaField('Keterangan', 'keterangan', v('keterangan'))}
  `;
  openModal(a ? `Edit Alat — ${a.asset_id}` : 'Tambah Alat Baru', formShell('formAsset', body, a ? 'Simpan Perubahan' : 'Simpan Alat'));
  const form = document.getElementById('formAsset');
  if (statusLocked) {
    form.elements.status_operasional.disabled = true;
  }
  form.elements.status_operasional.addEventListener('change', e => {
    toggleRepairBlock_('assetRepairWrap', isPerbaikanStatus_(e.target.value));
  });

  const locSel = form.elements.location_id;
  const newLocWrap = document.getElementById('assetNewLocWrap');
  locSel.addEventListener('change', () => {
    const isNew = locSel.value === NEW_LOCATION_VALUE;
    newLocWrap.classList.toggle('hidden', !isNew);
    if (isNew) form.elements.lokasi_baru.focus();
  });

  bindForm('formAsset', a ? 'updateAsset' : 'createAsset', async fd => {
    const errBox = form.querySelector('.form-error');
    const stop = msg => { errBox.textContent = msg; errBox.classList.remove('hidden'); return null; };

    if (fd.location_id === NEW_LOCATION_VALUE) {
      if (!can('createLocationQuick')) return stop('Anda tidak memiliki hak akses untuk menambah lokasi baru.');
      const nama = String(fd.lokasi_baru || '').trim();
      if (!nama) return stop('Nama lokasi baru wajib diisi.');

      // Nama sudah ada -> pakai lokasi yang ada, jangan buat duplikat.
      let locId;
      const existing = STATE.data.locations.find(l => String(l.nama_lokasi || '').trim().toLowerCase() === nama.toLowerCase());
      if (existing) {
        locId = existing.location_id;
      } else {
        const res = await apiCall('createLocationQuick', { data: { nama_lokasi: nama } });
        if (!res.success) {
          if (res.must_change_password) return null;
          if (String(res.message).includes('Sesi')) { handleLogout(); return null; }
          return stop(res.message || 'Gagal menambah lokasi.');
        }
        locId = res.location_id;
        STATE.data.locations.push({ location_id: locId, nama_lokasi: nama });
        // apiCall melepas tombol simpan; kunci lagi sampai alat selesai disimpan.
        const btn = form.querySelector('button[type="submit"]');
        setLoading(btn, true, 'Menyimpan...');
        busyButtons.add(btn);
      }
      // Dropdown ikut diperbarui, supaya bila simpan alat gagal lalu dicoba lagi, lokasi tidak dibuat dua kali.
      locSel.innerHTML = locationOptionsWithNew_(locId);
      locSel.value = locId;
      form.elements.lokasi_baru.value = '';
      newLocWrap.classList.add('hidden');
      fd.location_id = locId;
    }
    delete fd.lokasi_baru;

    if (a) {
      fd.asset_id = a.asset_id;
      if (statusLocked) delete fd.status_operasional;
    }
    if (statusLocked) { delete fd.tunggu_respon; delete fd.teknisi_manual; }
    else applyRepairFields_(fd, isPerbaikanStatus_(fd.status_operasional));
    return { data: fd };
  });
}

function openAssetDetailModal(assetId) {
  const a = STATE.data.assets.find(x => x.asset_id === assetId);
  if (!a) return showToast('Alat tidak ditemukan atau sudah dinonaktifkan.', 'warning');
  const cal = latestByAsset(STATE.data.calibrations.filter(c => c.asset_id === assetId), 'tanggal_kalibrasi')[assetId];
  const mnt = latestByAsset(STATE.data.maintenances.filter(m => m.asset_id === assetId), 'tanggal_laporan')[assetId];
  const rows = [
    ['ID Alat', a.asset_id], ['No. Inventaris', a.nomor_inventaris], ['Nama Alat', a.nama_alat],
    ['Kategori', getCategoryName(a.category_id)], ['Merek / Tipe', `${a.merek || ''} ${a.tipe_model || ''}`.trim() || '-'],
    ['Nomor Seri', a.nomor_seri || '-'], ['Lokasi', getLocationName(a.location_id)],
    ['Kondisi', a.kondisi], ['Status', a.status_operasional],
    ...(isPerbaikanStatus_(a.status_operasional) ? [
      ['Tunggu Respon', isTungguRespon_(a.tunggu_respon) ? 'Ya — menunggu respon' : 'Tidak'],
      ['Teknisi', String(a.teknisi_manual || '').trim() || '-']
    ] : []),
    ['Kewajiban Kalibrasi', a.status_kewajiban_kalibrasi || '-'],
    ['Vendor', a.vendor || '-'], ['Tahun Pengadaan', a.tahun_pengadaan ? Math.round(Number(a.tahun_pengadaan)) : '-'],
    ['Spesifikasi', a.spesifikasi || '-'],
    ['Kalibrasi Terakhir', cal ? `${cal.tanggal_kalibrasi} → berikutnya ${cal.tanggal_berikutnya} (${cal.status_kalibrasi})` : '-'],
    ['Maintenance Terakhir', mnt ? `${mnt.jenis_maintenance}, ${mnt.tanggal_laporan} (${mnt.status_perbaikan})` : '-'],
    ['Keterangan', a.keterangan || '-']
  ];
  openModal(`Detail Alat — ${a.asset_id}`, `
    <dl class="detail-grid">${rows.map(([k, val]) => `<dt>${esc(k)}</dt><dd>${esc(val)}</dd>`).join('')}</dl>
    <div class="modal-actions">
      ${can('updateAsset') ? '<button type="button" class="btn btn-primary btn-sm" id="btnDetailEdit">Edit</button>' : ''}
      ${can('deactivateAsset') ? '<button type="button" class="btn btn-danger btn-sm" id="btnDetailDeactivate">Nonaktifkan</button>' : ''}
    </div>`);
  const edit = document.getElementById('btnDetailEdit');
  if (edit) edit.addEventListener('click', () => openAssetFormModal(assetId));
  const off = document.getElementById('btnDetailDeactivate');
  if (off) off.addEventListener('click', async () => {
    if (!confirm(`Nonaktifkan alat "${a.nama_alat}"? Alat tidak akan tampil lagi di daftar aktif.`)) return;
    try {
      const res = await apiCall('deactivateAsset', { asset_id: assetId });
      notify(res);
      if (res.success) { closeModal(); loadAllData(); }
    } catch (err) {
      showToast('Tidak dapat terhubung ke server.', 'error');
    }
  });
}

// ==========================================
// FORM: KALIBRASI, MAINTENANCE, MUTASI, PEMINJAMAN, PENGGUNAAN, KEBUTUHAN
// ==========================================

function openCalibrationModal() {
  if (!can('createCalibration')) return showToast('Anda tidak memiliki hak akses untuk tindakan ini.', 'error');
  const body = `
    ${selectField('Alat', 'asset_id', optionsHtml(assetChoices(), '', '-- Pilih Alat --'), true)}
    <div class="form-row">
      ${field('Tanggal Kalibrasi', 'tanggal_kalibrasi', { type: 'date', value: todayIso(), required: true })}
      ${field('Berlaku Sampai', 'tanggal_berikutnya', { type: 'date', required: true, hint: 'Terisi otomatis dari interval kategori alat.' })}
    </div>
    <div class="form-row">
      ${field('No. Sertifikat', 'nomor_sertifikat')}
      ${field('Penyedia Kalibrasi', 'penyedia_kalibrasi')}
    </div>
    ${selectField('Hasil Kalibrasi', 'hasil_kalibrasi', optionsHtml(['Laik Pakai', 'Laik Pakai Bersyarat', 'Tidak Laik Pakai'].map(k => ({ v: k, l: k })), 'Laik Pakai'))}
    ${field('URL Sertifikat', 'sertifikat_url', { type: 'url' })}
    ${textareaField('Catatan', 'catatan')}
  `;
  openModal('Input Kalibrasi', formShell('formCal', body));
  const form = bindForm('formCal', 'createCalibration');
  const autoNext = () => {
    const tgl = form.elements.tanggal_kalibrasi.value;
    const asset = STATE.data.assets.find(a => a.asset_id === form.elements.asset_id.value);
    if (!tgl || !asset || form.elements.tanggal_berikutnya.dataset.manual) return;
    const cat = STATE.data.categories.find(c => c.category_id === asset.category_id);
    const interval = Number(cat && cat.interval_kalibrasi_bulan) || 12;
    form.elements.tanggal_berikutnya.value = addMonthsIso(tgl, interval);
  };
  form.elements.asset_id.addEventListener('change', autoNext);
  form.elements.tanggal_kalibrasi.addEventListener('change', autoNext);
  form.elements.tanggal_berikutnya.addEventListener('input', e => { e.target.dataset.manual = '1'; });
}

function openMaintenanceModal(presetAssetId) {
  if (!can('createMaintenance')) return showToast('Anda tidak memiliki hak akses untuk tindakan ini.', 'error');
  const presetId = typeof presetAssetId === 'string' ? presetAssetId : '';
  const body = `
    ${selectField('Alat', 'asset_id', optionsHtml(assetChoices(), presetId, '-- Pilih Alat --'), true)}
    <div class="form-row">
      ${selectField('Jenis', 'jenis_maintenance', optionsHtml(['Corrective', 'Preventive'].map(k => ({ v: k, l: k })), 'Corrective'))}
      ${selectField('Status Perbaikan', 'status_perbaikan', optionsHtml(['Dalam perbaikan', 'Selesai diperbaiki'].map(k => ({ v: k, l: k })), 'Dalam perbaikan'))}
    </div>
    <div class="form-row">
      ${field('Tanggal Laporan', 'tanggal_laporan', { type: 'date', value: todayIso() })}
      ${field('Jadwal PM', 'jadwal_pm', { type: 'date' })}
    </div>
    ${textareaField('Deskripsi Kerusakan / Pekerjaan', 'deskripsi_kerusakan')}
    ${selectField('Teknisi', 'teknisi_id', optionsHtml(userChoices(), '', '-- Belum ditentukan --'))}
    ${repairFieldsHtml_('mntRepairWrap', null, true)}
    ${textareaField('Tindakan Perbaikan', 'tindakan_perbaikan')}
    ${field('Tanggal Selesai', 'tanggal_selesai', { type: 'date' })}
    <div class="form-row">
      ${selectField('Shift', 'shift', optionsHtml(['Pagi', 'Siang', 'Malam'].map(k => ({ v: k, l: k })), '', '-- Tidak diisi --'))}
      ${selectField('Status Kesiapan (WhatsApp)', 'status_kesiapan', optionsHtml(['SIAP PAKAI', 'PERLU PERHATIAN', 'STOP PAKAI'].map(k => ({ v: k, l: k })), '', 'Otomatis dari kondisi alat'))}
    </div>
    <div id="mntMediaSlot"></div>
    ${field('URL Dokumentasi', 'dokumentasi_url', { type: 'url', hint: 'Opsional. Diabaikan bila foto/video diunggah di atas.' })}
  `;
  openModal('Laporan / Jadwal Maintenance', formShell('formMnt', body));
  const mediaCtl = window.AAMSMedia ? AAMSMedia.mount(document.getElementById('mntMediaSlot')) : null;
  const mntForm = document.getElementById('formMnt');
  mntForm.elements.status_perbaikan.addEventListener('change', e => {
    toggleRepairBlock_('mntRepairWrap', isPerbaikanStatus_(e.target.value));
  });
  bindForm('formMnt', 'createMaintenance', async fd => {
    applyRepairFields_(fd, isPerbaikanStatus_(fd.status_perbaikan));
    if (mediaCtl) {
      if (mediaCtl.isBusy()) {
        const box = document.querySelector('#formMnt .form-error');
        box.textContent = 'Media masih diproses/dikompres. Tunggu hingga selesai.';
        box.classList.remove('hidden');
        return null;
      }
      const media = await mediaCtl.getPayload();
      if (media) fd.media = media;
    }
    if (!fd.status_kesiapan) delete fd.status_kesiapan;
    return { data: fd };
  });
}

function openTransferModal() {
  if (!can('createTransfer')) return showToast('Anda tidak memiliki hak akses untuk tindakan ini.', 'error');
  const body = `
    ${selectField('Alat', 'asset_id', optionsHtml(assetChoices(), '', '-- Pilih Alat --'), true)}
    <div class="form-group"><small class="text-muted" id="trfFrom">Lokasi asal: -</small></div>
    ${selectField('Lokasi Tujuan', 'lokasi_tujuan_id', optionsHtml(locationChoices(), '', '-- Pilih Lokasi --'), true)}
    <div class="form-row">
      ${field('Tanggal Mutasi', 'tanggal_mutasi', { type: 'date', value: todayIso() })}
      ${selectField('Petugas Penerima', 'petugas_terima_id', optionsHtml(userChoices(), '', '-- Pilih Petugas --'))}
    </div>
    ${selectField('Kondisi Setelah Mutasi', 'kondisi_sesudah', optionsHtml([{ v: '', l: 'Sama dengan kondisi saat ini' }].concat(KONDISI_LIST.map(k => ({ v: k, l: k }))), ''))}
    ${textareaField('Catatan', 'catatan')}
  `;
  openModal('Catat Mutasi Alat', formShell('formTrf', body));
  const form = bindForm('formTrf', 'createTransfer', fd => {
    if (!fd.kondisi_sesudah) delete fd.kondisi_sesudah;
    return { data: fd };
  });
  form.elements.asset_id.addEventListener('change', e => {
    const a = STATE.data.assets.find(x => x.asset_id === e.target.value);
    document.getElementById('trfFrom').textContent = 'Lokasi asal: ' + (a ? getLocationName(a.location_id) : '-');
  });
}

function openLoanModal() {
  if (!can('createLoan')) return showToast('Anda tidak memiliki hak akses untuk tindakan ini.', 'error');
  const body = `
    ${selectField('Alat', 'asset_id', optionsHtml(assetChoices(a => !['Dipinjam', 'Dalam Perbaikan'].includes(a.status_operasional)), '', '-- Pilih Alat --'), true)}
    <div class="form-row">
      ${field('Nama Peminjam', 'nama_peminjam', { required: true })}
      ${field('Unit Peminjam', 'unit_peminjam')}
    </div>
    ${selectField('Lokasi Tujuan', 'lokasi_tujuan_id', optionsHtml(locationChoices(), '', '-- Opsional --'))}
    <div class="form-row">
      ${field('Tanggal Pinjam', 'tanggal_pinjam', { type: 'date', value: todayIso() })}
      ${field('Rencana Kembali', 'rencana_kembali', { type: 'date' })}
    </div>
  `;
  openModal('Peminjaman Alat Baru', formShell('formLoan', body));
  bindForm('formLoan', 'createLoan');
}

function processReturnLoan(loanId) {
  if (!can('returnLoan')) return showToast('Anda tidak memiliki hak akses untuk tindakan ini.', 'error');
  const loan = STATE.data.loans.find(l => l.loan_id === loanId);
  if (!loan) return showToast('Data peminjaman tidak ditemukan.', 'error');
  const body = `
    <p class="text-muted" style="margin-bottom:12px;">${esc(getAssetName(loan.asset_id))} — dipinjam oleh ${esc(loan.nama_peminjam)}</p>
    <div class="form-row">
      ${field('Tanggal Kembali', 'tanggal_kembali_aktual', { type: 'date', value: todayIso() })}
      ${selectField('Kondisi Saat Kembali', 'kondisi_kembali', optionsHtml(KONDISI_LIST.map(k => ({ v: k, l: k })), 'Baik'))}
    </div>
  `;
  openModal('Pengembalian Alat', formShell('formReturn', body, 'Proses Pengembalian'));
  bindForm('formReturn', 'returnLoan', fd => ({ data: Object.assign({ loan_id: loanId }, fd) }));
}

function openUsageModal() {
  if (!can('createUsageLog')) return showToast('Anda tidak memiliki hak akses untuk tindakan ini.', 'error');
  const body = `
    ${selectField('Alat', 'asset_id', optionsHtml(assetChoices(), '', '-- Pilih Alat --'), true)}
    ${selectField('Lokasi', 'location_id', optionsHtml(locationChoices(), '', '-- Pilih Lokasi --'), true)}
    <div class="form-row">
      ${field('Tanggal', 'tanggal', { type: 'date', value: todayIso() })}
      <div class="form-row" style="gap:8px;">
        ${field('Mulai', 'waktu_mulai', { type: 'time' })}
        ${field('Selesai', 'waktu_selesai', { type: 'time' })}
      </div>
    </div>
    ${field('Keperluan / Tindakan', 'keperluan')}
    <div class="form-row">
      ${selectField('Kondisi Sebelum', 'kondisi_sebelum', optionsHtml(KONDISI_LIST.map(k => ({ v: k, l: k })), 'Baik'))}
      ${selectField('Kondisi Sesudah', 'kondisi_sesudah', optionsHtml(KONDISI_LIST.map(k => ({ v: k, l: k })), 'Baik'))}
    </div>
    ${textareaField('Catatan', 'catatan')}
  `;
  openModal('Catat Penggunaan Alat', formShell('formUsage', body));
  const form = bindForm('formUsage', 'createUsageLog');
  form.elements.asset_id.addEventListener('change', e => {
    const a = STATE.data.assets.find(x => x.asset_id === e.target.value);
    if (a && !form.elements.location_id.value) form.elements.location_id.value = a.location_id;
  });
}

function openRequirementModal() {
  if (!can('saveRequirement')) return showToast('Anda tidak memiliki hak akses untuk tindakan ini.', 'error');
  const body = `
    <div class="form-row">
      ${selectField('Lokasi', 'location_id', optionsHtml(locationChoices(), '', '-- Pilih Lokasi --'), true)}
      ${selectField('Kategori', 'category_id', optionsHtml(STATE.data.categories.map(c => ({ v: c.category_id, l: c.nama_kategori })), '', '-- Pilih Kategori --'), true)}
    </div>
    ${field('Nama Jenis Alat', 'nama_jenis_alat', { required: true })}
    <div class="form-row">
      ${field('Jumlah Kebutuhan', 'jumlah_kebutuhan', { type: 'number', value: 0, attrs: 'min="0" step="1"', required: true })}
      ${field('Usulan Pengadaan', 'usulan_pengadaan', { type: 'number', value: 0, attrs: 'min="0" step="1"' })}
    </div>
    ${selectField('Prioritas', 'prioritas', optionsHtml(['Tinggi', 'Sedang', 'Rendah'].map(k => ({ v: k, l: k })), 'Sedang'))}
    ${textareaField('Alasan Kebutuhan', 'alasan_kebutuhan')}
  `;
  openModal('Tetapkan Standar Kebutuhan', formShell('formReq', body));
  bindForm('formReq', 'saveRequirement', fd => {
    const keb = Number(fd.jumlah_kebutuhan);
    const usulan = Number(fd.usulan_pengadaan || 0);
    if (!Number.isFinite(keb) || keb < 0 || !Number.isInteger(keb)) {
      const box = document.querySelector('#formReq .form-error');
      box.textContent = 'Jumlah kebutuhan harus berupa bilangan bulat 0 atau lebih.';
      box.classList.remove('hidden');
      return null;
    }
    const existing = STATE.data.requirements.find(r =>
      String(r.location_id) === String(fd.location_id) &&
      String(r.nama_jenis_alat || '').trim().toLowerCase() === String(fd.nama_jenis_alat || '').trim().toLowerCase()
    );
    if (existing && (safeReqNum_(existing.jumlah_kebutuhan, 0) === 0 || String(existing.status_approval || '').trim().toLowerCase() === 'disetujui')) {
      const box = document.querySelector('#formReq .form-error');
      box.textContent = 'Standar kebutuhan ini sudah dikunci (kebutuhan 0 atau sudah disetujui) dan tidak dapat diubah.';
      box.classList.remove('hidden');
      return null;
    }
    fd.jumlah_kebutuhan = keb;
    fd.usulan_pengadaan = Number.isFinite(usulan) && usulan >= 0 ? Math.trunc(usulan) : 0;
    return { data: fd };
  });
}

// ==========================================
// MANAJEMEN USER (ADMIN)
// ==========================================

function roleName(roleId) {
  const r = (STATE.data.roles || []).find(x => x.role_id === roleId);
  return r ? r.nama_role : roleId;
}

function renderUsersTable() {
  const tbody = document.querySelector('#usersTable tbody');
  if (!tbody) return;
  if (!isAdmin()) { tbody.innerHTML = ''; return; }
  const q = (document.getElementById('userSearch').value || '').toLowerCase();
  const rows = STATE.data.users.filter(u => !q || `${u.nama_lengkap} ${u.username}`.toLowerCase().includes(q));
  tbody.innerHTML = rows.length ? rows.map(u => {
    const active = String(u.status_aktif).trim().toLowerCase() === 'aktif';
    const isSelf = STATE.user && u.user_id === STATE.user.user_id;
    return `<tr>
      <td><strong>${esc(u.nama_lengkap)}</strong><br><small class="text-muted">${esc(u.user_id)}</small></td>
      <td>${esc(u.username)}</td>
      <td>${esc(roleName(u.role_id))}</td>
      <td>${esc(u.unit_tugas || '-')}</td>
      <td><span class="badge ${active ? 'badge-success' : 'badge-danger'}">${esc(u.status_aktif || '-')}</span></td>
      <td>
        <button type="button" class="btn btn-secondary btn-sm" data-user-act="reset" data-id="${esc(u.user_id)}">Reset Password</button>
        ${isSelf ? '' : `<button type="button" class="btn ${active ? 'btn-danger' : 'btn-primary'} btn-sm" data-user-act="toggle" data-id="${esc(u.user_id)}" data-activate="${active ? '0' : '1'}">${active ? 'Nonaktifkan' : 'Aktifkan'}</button>`}
        ${isSelf ? '' : `<button type="button" class="btn btn-danger btn-sm" data-user-act="remove" data-id="${esc(u.user_id)}">Hapus</button>`}
      </td>
    </tr>`;
  }).join('') : '<tr><td colspan="6" class="empty-row">Tidak ada user yang cocok.</td></tr>';
}

function validatePasswordClient(pw) {
  if (pw.length < 8 || pw.length > 128 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    return 'Password minimal 8 karakter dan mengandung huruf serta angka.';
  }
  return '';
}

function openUserModal() {
  if (!isAdmin()) return showToast('Hanya administrator yang dapat mengelola user.', 'error');
  const roles = (STATE.data.roles || []).map(r => ({ v: r.role_id, l: r.nama_role }));
  const body = `
    <div class="form-row">
      ${field('Username', 'username', { required: true, attrs: 'pattern="[a-z0-9._-]{4,30}" minlength="4" maxlength="30" autocapitalize="none"', hint: '4-30 karakter: huruf kecil, angka, titik, _ atau -' })}
      ${field('Nama Lengkap', 'nama_lengkap', { required: true })}
    </div>
    <div class="form-row">
      ${field('NIP', 'nip', { attrs: 'maxlength="30"' })}
      ${selectField('Unit Tugas', 'unit_tugas', optionsHtml(unitTugasChoices(), '', '-- Pilih Unit --'))}
    </div>
    ${selectField('Role', 'role_id', optionsHtml(roles, '', '-- Pilih Role --'), true)}
    ${field('Password Awal', 'password', { type: 'password', required: true, attrs: 'minlength="8" autocomplete="new-password"', hint: 'Minimal 8 karakter, kombinasi huruf dan angka. User wajib menggantinya saat login pertama.' })}
  `;
  openModal('Tambah User Baru', formShell('formUser', body, 'Simpan User'));
  bindForm('formUser', 'createUser', fd => {
    const err = validatePasswordClient(fd.password);
    if (err) {
      const box = document.querySelector('#formUser .form-error');
      box.textContent = err;
      box.classList.remove('hidden');
      return null;
    }
    fd.username = fd.username.toLowerCase();
    return { data: fd };
  });
}

function openResetPasswordModal(userId) {
  const u = STATE.data.users.find(x => x.user_id === userId);
  if (!u) return;
  const body = `
    <p class="text-muted" style="margin-bottom:12px;">Reset password untuk <strong>${esc(u.nama_lengkap)}</strong> (${esc(u.username)}). User wajib menggantinya saat login berikutnya.</p>
    ${field('Password Baru', 'new_password', { type: 'password', required: true, attrs: 'minlength="8" autocomplete="new-password"' })}
    ${field('Konfirmasi Password', 'confirm_password', { type: 'password', required: true, attrs: 'minlength="8" autocomplete="new-password"' })}
  `;
  openModal('Reset Password', formShell('formResetPw', body, 'Reset Password'));
  bindForm('formResetPw', 'resetPassword', fd => {
    const box = document.querySelector('#formResetPw .form-error');
    const err = validatePasswordClient(fd.new_password) || (fd.new_password !== fd.confirm_password ? 'Konfirmasi password tidak sama.' : '');
    if (err) { box.textContent = err; box.classList.remove('hidden'); return null; }
    return { data: { user_id: userId, new_password: fd.new_password } };
  });
}

function unitTugasChoices() {
  const names = ['Instalasi Anestesi']
    .concat(STATE.data.locations.map(l => l.nama_lokasi))
    .concat(STATE.data.users.map(u => u.unit_tugas))
    .map(x => String(x || '').trim())
    .filter(Boolean);
  const seen = {};
  return names.filter(n => { const k = n.toLowerCase(); if (seen[k]) return false; seen[k] = true; return true; })
    .sort((x, y) => x.localeCompare(y, 'id'))
    .map(n => ({ v: n, l: n }));
}

// ==========================================
// MANAJEMEN LOKASI (ADMIN)
// ==========================================

function locationDescKey() {
  const first = STATE.data.locations[0];
  if (!first) return null;
  return ['keterangan', 'deskripsi'].find(k => k in first) || null;
}

function renderLocationsAdminTable() {
  const tbody = document.querySelector('#locAdminTable tbody');
  if (!tbody) return;
  if (!isAdmin()) { tbody.innerHTML = ''; return; }
  const q = (document.getElementById('locAdminSearch').value || '').toLowerCase();
  const descKey = locationDescKey();
  const rows = STATE.data.locations.filter(l => !q || String(l.nama_lokasi).toLowerCase().includes(q));
  tbody.innerHTML = rows.length ? rows.map(l => {
    const count = STATE.data.assets.filter(a => a.location_id === l.location_id).length;
    return `<tr>
      <td><strong>${esc(l.nama_lokasi)}</strong>${descKey && stripLegacyBuilding_(l[descKey]) ? `<br><small class="text-muted">${esc(stripLegacyBuilding_(l[descKey]))}</small>` : ''}</td>
      <td>${esc(l.location_id)}</td>
      <td>${count}</td>
      <td>
        <button type="button" class="btn btn-secondary btn-sm" data-loc-act="edit" data-id="${esc(l.location_id)}">Ubah</button>
        <button type="button" class="btn btn-danger btn-sm" data-loc-act="remove" data-id="${esc(l.location_id)}">Hapus</button>
      </td>
    </tr>`;
  }).join('') : '<tr><td colspan="4" class="empty-row">Tidak ada lokasi yang cocok.</td></tr>';
}

function openLocationModal(locationId) {
  if (!isAdmin()) return showToast('Hanya administrator yang dapat mengelola lokasi.', 'error');
  const loc = locationId ? STATE.data.locations.find(l => l.location_id === locationId) : null;
  if (locationId && !loc) return;
  const descKey = locationDescKey();
  const body = `
    ${field('Nama Lokasi', 'nama_lokasi', { required: true, value: loc ? loc.nama_lokasi : '', attrs: 'maxlength="100"' })}
    ${descKey ? field('Keterangan', 'keterangan', { value: loc ? stripLegacyBuilding_(loc[descKey]) : '', attrs: 'maxlength="300"' }) : ''}
  `;
  openModal(loc ? 'Ubah Lokasi' : 'Tambah Lokasi', formShell('formLoc', body, loc ? 'Simpan Perubahan' : 'Simpan Lokasi'));
  bindForm('formLoc', loc ? 'updateLocation' : 'createLocation', fd => {
    if (loc) fd.location_id = loc.location_id;
    return { data: fd };
  });
}

async function removeLocation(locationId) {
  if (!isAdmin()) return showToast('Hanya administrator yang dapat mengelola lokasi.', 'error');
  const l = STATE.data.locations.find(x => x.location_id === locationId);
  if (!l) return;
  if (!confirm(`Hapus lokasi "${l.nama_lokasi}"?\n\nLokasi yang masih dipakai alat, mutasi, peminjaman, penggunaan, atau standar kebutuhan tidak dapat dihapus.`)) return;
  try {
    const res = await apiCall('deleteLocation', { data: { location_id: locationId } });
    notify(res);
    if (res.success) loadAllData();
  } catch (err) {
    showToast('Tidak dapat terhubung ke server.', 'error');
  }
}

async function removeUserAccount(userId) {
  if (!isAdmin()) return showToast('Hanya administrator yang dapat menghapus akun.', 'error');
  const u = STATE.data.users.find(x => x.user_id === userId);
  if (!u) return;
  const typed = prompt(
    `HAPUS PERMANEN akun ${u.nama_lengkap} (${u.username})?\n\n` +
    `Tindakan ini tidak dapat dibatalkan. Bila hanya ingin menutup akses, gunakan tombol "Nonaktifkan".\n\n` +
    `Ketik username "${u.username}" untuk mengonfirmasi:`
  );
  if (typed === null) return;
  if (String(typed).trim().toLowerCase() !== String(u.username).trim().toLowerCase()) {
    return showToast('Username konfirmasi tidak sesuai. Akun tidak dihapus.', 'warning');
  }
  try {
    const res = await apiCall('removeUser', { data: { user_id: userId, confirm_username: String(typed).trim() } });
    notify(res);
    if (res.success) loadAllData();
  } catch (err) {
    showToast('Tidak dapat terhubung ke server.', 'error');
  }
}

async function toggleUserStatus(userId, activate) {
  const u = STATE.data.users.find(x => x.user_id === userId);
  if (!u) return;
  const verb = activate ? 'mengaktifkan kembali' : 'menonaktifkan';
  if (!confirm(`Yakin ingin ${verb} akun ${u.nama_lengkap}?`)) return;
  try {
    const res = await apiCall(activate ? 'reactivateUser' : 'deleteUser', { data: { user_id: userId } });
    notify(res);
    if (res.success) loadAllData();
  } catch (err) {
    showToast('Tidak dapat terhubung ke server.', 'error');
  }
}

// ==========================================
// EXPORT LAPORAN (Excel / PDF)
// ==========================================

const EXPORT_MAP = { ASSETS: 'assets', CALIBRATION: 'calibrations', MAINTENANCE: 'maintenances', REQUIREMENTS: 'requirements' };
const EXPORT_HIDDEN_COLS = ['public_token', 'harga_pengadaan', 'biaya_perbaikan'];

function stripHiddenExportCols_(table) {
  const keep = [];
  table.headers.forEach((h, i) => { if (EXPORT_HIDDEN_COLS.indexOf(String(h).trim()) === -1) keep.push(i); });
  if (keep.length === table.headers.length) return table;
  return Object.assign({}, table, {
    headers: keep.map(i => table.headers[i]),
    rows: table.rows.map(r => keep.map(i => r[i]))
  });
}

async function fetchExportTable(sheetName) {
  try {
    const res = await apiCall('getExportData', { data: { sheet: sheetName } });
    if (res && res.success && res.data && res.data.headers.length) return stripHiddenExportCols_(res.data);
  } catch (err) { /* fallback */ }
  const objs = STATE.data[EXPORT_MAP[sheetName]] || [];
  if (!objs.length) return null;
  const headers = Object.keys(objs[0]).filter(h => EXPORT_HIDDEN_COLS.indexOf(h) === -1);
  return { sheet: sheetName, headers, rows: objs.map(o => headers.map(h => (o[h] === undefined || o[h] === null) ? '' : o[h])) };
}

const EXPORT_DATE_HEADER = /^(tanggal_|tgl_|jadwal_)|_at$|^last_login$/i;

function excelDateSerial(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(String(str).trim());
  if (!m) return null;
  const days = (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000;
  const hasTime = m[4] !== undefined;
  const frac = hasTime ? (+m[4] * 3600 + +m[5] * 60 + (+m[6] || 0)) / 86400 : 0;
  return { serial: days + frac, fmt: hasTime ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd' };
}

function buildExportSheet(table) {
  const { headers, rows } = table;
  const ws = {};
  const widths = headers.map(h => String(h).length);

  headers.forEach((h, c) => { ws[XLSX.utils.encode_cell({ r: 0, c })] = { t: 's', v: String(h) }; });

  rows.forEach((row, r) => {
    headers.forEach((h, c) => {
      let v = row[c];
      if (v === undefined || v === null || v === '') return;
      const ref = XLSX.utils.encode_cell({ r: r + 1, c });
      let len;
      if (typeof v === 'number') {
        ws[ref] = { t: 'n', v };
        len = String(v).length;
      } else if (typeof v === 'boolean') {
        ws[ref] = { t: 'b', v };
        len = 5;
      } else {
        v = String(v);
        const d = EXPORT_DATE_HEADER.test(h) ? excelDateSerial(v) : null;
        if (d) { ws[ref] = { t: 'n', v: d.serial, z: d.fmt }; len = d.fmt.length; }
        else { ws[ref] = { t: 's', v }; len = Math.min(v.length, 60); }
      }
      if (len > widths[c]) widths[c] = len;
    });
  });

  ws['!ref'] = XLSX.utils.encode_range({ r: 0, c: 0 }, { r: rows.length, c: Math.max(headers.length - 1, 0) });
  ws['!cols'] = widths.map(w => ({ wch: Math.min(Math.max(w + 2, 8), 50) }));
  ws['!autofilter'] = { ref: ws['!ref'] };
  return ws;
}

let EXPORT_PREVIEW = null;
const EXPORT_PREVIEW_ROWS = 100;

async function exportSheetReport(sheetName, fmt, filename) {
  showToast('Menyiapkan pratinjau...', 'warning', 1500);
  const table = await fetchExportTable(sheetName);
  if (!table || !table.rows.length) return showToast('Tidak ada data untuk diekspor. Muat ulang data terlebih dahulu.', 'warning');
  EXPORT_PREVIEW = { table, sheetName, filename };
  openExportPreview(fmt);
}

function openExportPreview(fmt) {
  const { table, filename } = EXPORT_PREVIEW;
  const shown = table.rows.slice(0, EXPORT_PREVIEW_ROWS);
  const note = table.rows.length > shown.length
    ? ` Pratinjau menampilkan ${shown.length} baris pertama; file hasil export memuat seluruh ${table.rows.length} baris.`
    : '';
  const body = `
    <p class="text-muted" style="margin-bottom:10px;">
      <strong>${esc(table.sheet || EXPORT_PREVIEW.sheetName)}</strong> • ${table.rows.length} baris • ${table.headers.length} kolom.${esc(note)}
    </p>
    <div class="export-preview-scroll">
      <table class="data-table export-preview-table">
        <thead><tr>${table.headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>${shown.map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>
    <div class="modal-actions">
      <button type="button" class="btn ${fmt === 'pdf' ? 'btn-secondary' : 'btn-primary'}" onclick="downloadExportExcel()">Unduh Excel (.xlsx)</button>
      <button type="button" class="btn ${fmt === 'pdf' ? 'btn-primary' : 'btn-secondary'}" onclick="printExportPdf()">Cetak / Simpan PDF</button>
      <button type="button" class="btn btn-secondary" onclick="closeModal()">Tutup</button>
    </div>`;
  openModal('Pratinjau: ' + filename.replace(/_/g, ' '), body);
  document.querySelector('#appModal .modal-dialog').classList.add('modal-wide');
}

function downloadExportExcel() {
  if (!EXPORT_PREVIEW) return;
  if (typeof XLSX === 'undefined') return showToast('Library Excel belum termuat. Periksa koneksi internet.', 'error');
  const { table, sheetName, filename } = EXPORT_PREVIEW;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, buildExportSheet(table), (table.sheet || sheetName).slice(0, 31));
  XLSX.writeFile(wb, `${filename}_${todayIso()}.xlsx`);
  showToast('File Excel diunduh.', 'success', 2500);
}

function printExportPdf() {
  if (!EXPORT_PREVIEW) return;
  const { table, filename } = EXPORT_PREVIEW;
  const w = window.open('', '_blank');
  if (!w) return showToast('Pop-up diblokir browser. Izinkan pop-up untuk mengekspor PDF.', 'warning');
  w.document.write(`<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8"><title>${esc(filename)}</title>
    <style>body{font-family:Segoe UI,Arial,sans-serif;font-size:10px;margin:16px}h2{color:#0B3C6B;margin:0 0 4px}p{margin:0 0 12px;color:#555}
    table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:4px 6px;text-align:left;vertical-align:top}th{background:#E6F1FB}
    thead{display:table-header-group}tr{page-break-inside:avoid}
    @page{size:A4 landscape;margin:10mm}</style></head><body>
    <h2>${esc(filename.replace(/_/g, ' '))}</h2><p>AAMS RSUA — Instalasi Anestesi • Dicetak ${esc(todayIso())}</p>
    <table><thead><tr>${table.headers.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${table.rows.map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 400);
}

// ==========================================
// LIHAT PASSWORD (tombol mata di setiap kolom password)
// ==========================================
// Default tersembunyi. Klik ikon mata untuk menampilkan, klik lagi untuk menyembunyikan.
// Berlaku otomatis untuk SEMUA input password, termasuk modal yang dibuat belakangan
// (ganti password, tambah user, reset password, login cepat). Tidak mengubah nama/ID input.
(function () {
  'use strict';

  var ICON_SHOW = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  var ICON_HIDE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a19.8 19.8 0 0 1 5.06-5.94M9.9 4.24A10.9 10.9 0 0 1 12 4c7 0 11 7 11 7a19.9 19.9 0 0 1-3.17 4.19M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

  function injectStyle() {
    if (document.getElementById('pwToggleStyle')) return;
    var st = document.createElement('style');
    st.id = 'pwToggleStyle';
    st.textContent =
      '.pw-wrap{position:relative;display:block;width:100%}' +
      '.pw-wrap>input{padding-right:44px}' +
      '.pw-toggle{position:absolute;top:50%;right:4px;transform:translateY(-50%);width:36px;height:36px;display:flex;align-items:center;justify-content:center;' +
        'background:none;border:0;border-radius:8px;color:#64748B;cursor:pointer;padding:0}' +
      '.pw-toggle:hover{color:#0B3C6B;background:rgba(11,60,107,.08)}' +
      '.pw-toggle:focus-visible{outline:2px solid #0D9488;outline-offset:1px}' +
      '.pw-toggle[aria-pressed="true"]{color:#0D9488}';
    document.head.appendChild(st);
  }

  function setVisible(input, btn, visible) {
    var start = input.selectionStart, end = input.selectionEnd;
    input.type = visible ? 'text' : 'password';
    btn.setAttribute('aria-pressed', visible ? 'true' : 'false');
    btn.setAttribute('aria-label', visible ? 'Sembunyikan password' : 'Tampilkan password');
    btn.title = visible ? 'Sembunyikan password' : 'Tampilkan password';
    btn.innerHTML = visible ? ICON_HIDE : ICON_SHOW;
    try { if (start !== null) input.setSelectionRange(start, end); } catch (_) { /* abaikan */ }
  }

  function enhance(input) {
    if (!input || input.nodeName !== 'INPUT' || input.type !== 'password' || input.dataset.pwToggle === '1' || !input.parentNode) return;
    input.dataset.pwToggle = '1';
    // Cegah koreksi otomatis / huruf kapital otomatis HP mengubah apa yang diketik saat password terlihat.
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('spellcheck', 'false');

    var wrap = document.createElement('div');
    wrap.className = 'pw-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pw-toggle';
    wrap.appendChild(btn);
    setVisible(input, btn, false);

    // Jangan mencuri fokus dari kolom password saat tombol ditekan.
    btn.addEventListener('mousedown', function (e) { e.preventDefault(); });
    btn.addEventListener('click', function () { setVisible(input, btn, input.type === 'password'); input.focus(); });

    // Setelah form dikirim, sembunyikan lagi supaya password tidak tertinggal terlihat di layar.
    var form = input.form;
    if (form && form.dataset.pwHideBound !== '1') {
      form.dataset.pwHideBound = '1';
      form.addEventListener('submit', function () {
        form.querySelectorAll('.pw-wrap').forEach(function (w) {
          var i = w.querySelector('input'), b = w.querySelector('.pw-toggle');
          if (i && b && i.type === 'text') setVisible(i, b, false);
        });
      });
    }
  }

  function scan(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.matches && root.matches('input[type="password"]')) enhance(root);
    root.querySelectorAll('input[type="password"]').forEach(enhance);
  }

  function init() {
    injectStyle();
    scan(document.body);
    new MutationObserver(function (muts) {
      muts.forEach(function (m) { m.addedNodes.forEach(scan); });
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
