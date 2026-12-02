/**
 * ANESTHESIA ASSET MANAGEMENT SYSTEM (AAMS) - RSUA
 * Frontend Controller
 */

const GAS_WEBAPP_URL = 'https://script.google.com/macros/s/AKfycbxJQtN9hzNcwlOncMatMuVlidJylZC1RIv2-JjhB94JkSGxM7tf_cjje5K9y0-Zc3Yw4g/exec';

let STATE = {
  token: localStorage.getItem('aams_token') || '',
  user: JSON.parse(localStorage.getItem('aams_user') || 'null'),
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
  qrScanner: null
};

// ==========================================
// INITIALIZATION & ROUTING
// ==========================================

document.addEventListener('DOMContentLoaded', () => {
  const urlParams = new URLSearchParams(window.location.search);
  const qrAssetId = urlParams.get('qr');

  // Jika diakses melalui scan QR Code pada label alat
  if (qrAssetId) {
    renderPublicQrPage(qrAssetId);
    return;
  }

  bindEvents();

  if (STATE.token && STATE.user) {
    showAppShell();
    loadAllData();
  } else {
    document.getElementById('loginScreen').classList.remove('hidden');
  }
});

function bindEvents() {
  document.getElementById('loginForm').addEventListener('submit', handleLogin);
  document.getElementById('btnLogout').addEventListener('click', handleLogout);
  document.getElementById('btnRefreshData').addEventListener('click', loadAllData);
  document.getElementById('toggleSidebar').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });

  // Navigasi Tab
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
      btn.classList.add('active');
      const tabId = btn.getAttribute('data-tab');
      document.getElementById('tab-' + tabId).classList.remove('hidden');
      document.getElementById('pageTitle').textContent = btn.textContent;
      document.getElementById('sidebar').classList.remove('open');
    });
  });

  // Filter Dashboard & Master Aset
  ['dashFilterLocation', 'dashFilterCategory', 'dashFilterCondition'].forEach(id => {
    document.getElementById(id).addEventListener('change', renderDashboard);
  });
  ['assetSearch', 'assetFilterCategory', 'assetFilterLocation', 'assetFilterCondition'].forEach(id => {
    document.getElementById(id).addEventListener('input', () => {
      STATE.assetPage = 1;
      renderAssetsTable();
    });
  });

  // Modal Triggers
  document.getElementById('btnCloseModal').addEventListener('click', closeModal);
  document.getElementById('btnOpenAddAsset').addEventListener('click', () => openAssetFormModal());
  document.getElementById('btnOpenAddCal').addEventListener('click', openCalibrationModal);
  document.getElementById('btnOpenAddMnt').addEventListener('click', openMaintenanceModal);
  document.getElementById('btnOpenAddTrf').addEventListener('click', openTransferModal);
  document.getElementById('btnOpenAddLoan').addEventListener('click', openLoanModal);
  document.getElementById('btnOpenAddUsage').addEventListener('click', openUsageModal);
  document.getElementById('btnOpenAddReq').addEventListener('click', openRequirementModal);

  // QR Tools
  document.getElementById('qrAssetSelect').addEventListener('change', generateSelectedAssetQR);
  document.getElementById('btnPrintQr').addEventListener('click', () => window.print());
  document.getElementById('btnStartScan').addEventListener('click', startQrScanner);
  document.getElementById('btnStopScan').addEventListener('click', stopQrScanner);
}

// ==========================================
// API CLIENT
// ==========================================

async function apiCall(action, payload = {}) {
  const indicator = document.getElementById('syncIndicator');
  if (indicator) {
    indicator.textContent = 'Memproses...';
    indicator.className = 'badge badge-warn';
  }

  try {
    const res = await fetch(GAS_WEBAPP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, token: STATE.token, ...payload })
    });
    const json = await res.json();
    if (indicator) {
      indicator.textContent = 'Tersinkronisasi';
      indicator.className = 'badge badge-success';
    }
    return json;
  } catch (err) {
    if (indicator) {
      indicator.textContent = 'Gagal Koneksi';
      indicator.className = 'badge badge-danger';
    }
    throw err;
  }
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
    STATE.token = res.token;
    STATE.user = res.user;
    localStorage.setItem('aams_token', res.token);
    localStorage.setItem('aams_user', JSON.stringify(res.user));
    showAppShell();
    loadAllData();
  } catch (err) {
    errBox.textContent = 'Tidak dapat terhubung ke server Apps Script. Periksa URL Web App.';
    errBox.classList.remove('hidden');
  }
}

function handleLogout() {
  localStorage.removeItem('aams_token');
  localStorage.removeItem('aams_user');
  location.reload();
}

function showAppShell() {
  document.getElementById('loginScreen').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  document.getElementById('currentUserName').textContent = STATE.user.nama_lengkap;
  document.getElementById('currentUserRole').textContent = STATE.user.role?.nama_role || '';
}

async function loadAllData() {
  const res = await apiCall('getInitialData');
  if (!res.success) {
    alert(res.message);
    if (res.message.includes('Sesi')) handleLogout();
    return;
  }
  STATE.data = res.data;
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
    STATE.data.locations.map(l => `<option value="${l.location_id}">${l.nama_lokasi}</option>`).join('');
  const catOptions = '<option value="">Semua Kategori</option>' +
    STATE.data.categories.map(c => `<option value="${c.category_id}">${c.nama_kategori}</option>`).join('');

  document.getElementById('dashFilterLocation').innerHTML = locOptions;
  document.getElementById('assetFilterLocation').innerHTML = locOptions;
  document.getElementById('dashFilterCategory').innerHTML = catOptions;
  document.getElementById('assetFilterCategory').innerHTML = catOptions;

  document.getElementById('qrAssetSelect').innerHTML = '<option value="">-- Pilih Alat --</option>' +
    STATE.data.assets.map(a => `<option value="${a.asset_id}">${a.nomor_inventaris} - ${a.nama_alat}</option>`).join('');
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
  const calDue = STATE.data.calibrations.filter(c => ['Terlambat', 'H-7', 'H-14', 'H-30'].includes(c.status_kalibrasi)).length;
  const totalShortage = STATE.data.requirements.reduce((sum, r) => sum + (Number(r.jumlah_kekurangan) || 0), 0);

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

  // Tabel lokasi
  const locRows = STATE.data.locations.map(l => {
    const inLoc = STATE.data.assets.filter(a => a.location_id === l.location_id);
    const av = inLoc.filter(a => a.status_operasional === 'Tersedia').length;
    const use = inLoc.filter(a => a.status_operasional === 'Digunakan').length;
    const bad = inLoc.filter(a => String(a.kondisi).startsWith('Rusak') || a.status_operasional === 'Dalam Perbaikan').length;
    return `<tr><td><strong>${l.nama_lokasi}</strong></td><td>${inLoc.length}</td><td>${av}</td><td>${use}</td><td>${bad}</td></tr>`;
  }).join('');
  document.querySelector('#dashLocationTable tbody').innerHTML = locRows;

  // Alert panel
  const alerts = [];
  STATE.data.calibrations.forEach(c => {
    if (['Terlambat', 'H-7', 'H-14', 'H-30'].includes(c.status_kalibrasi)) {
      alerts.push(`<div class="alert-item ${c.status_kalibrasi === 'Terlambat' ? 'danger' : ''}">
        <strong>[Kalibrasi ${c.status_kalibrasi}]</strong> ${getAssetName(c.asset_id)} — Jatuh tempo: ${c.tanggal_berikutnya}
      </div>`);
    }
  });
  STATE.data.requirements.forEach(r => {
    if (Number(r.jumlah_kekurangan) > 0) {
      alerts.push(`<div class="alert-item">
        <strong>[Kekurangan ${r.jumlah_kekurangan} Unit]</strong> ${r.nama_jenis_alat} di ${getLocationName(r.location_id)}
      </div>`);
    }
  });
  document.getElementById('dashAlertsList').innerHTML = alerts.length ? alerts.join('') : '<p class="text-muted">Tidak ada peringatan kritis saat ini.</p>';
}

function renderAssetsTable() {
  const q = document.getElementById('assetSearch').value.toLowerCase();
  const catF = document.getElementById('assetFilterCategory').value;
  const locF = document.getElementById('assetFilterLocation').value;
  const condF = document.getElementById('assetFilterCondition').value;

  const filtered = STATE.data.assets.filter(a => {
    if (catF && a.category_id !== catF) return false;
    if (locF && a.location_id !== locF) return false;
    if (condF && a.kondisi !== condF) return false;
    if (q) {
      const hay = `${a.asset_id} ${a.nomor_inventaris} ${a.nama_alat} ${a.merek} ${a.tipe_model} ${a.nomor_seri}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / STATE.assetPageSize));
  if (STATE.assetPage > totalPages) STATE.assetPage = totalPages;
  const start = (STATE.assetPage - 1) * STATE.assetPageSize;
  const paged = filtered.slice(start, start + STATE.assetPageSize);

  document.querySelector('#assetsTable tbody').innerHTML = paged.map(a => `
    <tr>
      <td><strong>${a.nomor_inventaris}</strong><br><small>${a.asset_id}</small></td>
      <td>${a.nama_alat}</td>
      <td>${getCategoryName(a.category_id)}</td>
      <td>${a.merek} ${a.tipe_model}<br><small>SN: ${a.nomor_seri || '-'}</small></td>
      <td>${getLocationName(a.location_id)}</td>
      <td><span class="badge ${a.kondisi === 'Baik' ? 'badge-success' : 'badge-danger'}">${a.kondisi}</span></td>
      <td><span class="badge badge-info">${a.status_operasional}</span></td>
      <td>
        <button class="btn btn-secondary btn-sm" onclick='openAssetDetailModal("${a.asset_id}")'>Detail</button>
        <button class="btn btn-primary btn-sm" onclick='openAssetFormModal("${a.asset_id}")'>Edit</button>
      </td>
    </tr>
  `).join('');

  document.getElementById('assetsPagination').innerHTML = `
    <span>Menampilkan ${paged.length} dari ${filtered.length} alat</span>
    <div>
      <button class="btn btn-secondary btn-sm" ${STATE.assetPage <= 1 ? 'disabled' : ''} onclick="changeAssetPage(-1)">Sebelumnya</button>
      <span style="margin: 0 8px;">Hal ${STATE.assetPage} / ${totalPages}</span>
      <button class="btn btn-secondary btn-sm" ${STATE.assetPage >= totalPages ? 'disabled' : ''} onclick="changeAssetPage(1)">Berikutnya</button>
    </div>
  `;
}

function changeAssetPage(delta) {
  STATE.assetPage += delta;
  renderAssetsTable();
}

function renderLocationsView() {
  const grid = document.getElementById('locationsCardsGrid');
  grid.innerHTML = STATE.data.locations.map(l => {
    const count = STATE.data.assets.filter(a => a.location_id === l.location_id).length;
    return `
      <div class="loc-card" onclick="selectLocationCard('${l.location_id}', '${l.nama_lokasi}')">
        <strong>${l.nama_lokasi}</strong>
        <div style="font-size:22px; font-weight:800; color:var(--navy); margin:6px 0;">${count} Unit</div>
        <small class="text-muted">${l.gedung_lantai || ''}</small>
      </div>
    `;
  }).join('');

  if (STATE.data.locations.length) {
    selectLocationCard(STATE.data.locations[0].location_id, STATE.data.locations[0].nama_lokasi);
  }
}

function selectLocationCard(locId, locName) {
  document.getElementById('selectedLocationTitle').textContent = `Daftar Inventaris di ${locName}`;
  const items = STATE.data.assets.filter(a => a.location_id === locId);
  document.querySelector('#locationAssetsTable tbody').innerHTML = items.length
    ? items.map(a => `<tr><td>${a.nomor_inventaris}</td><td>${a.nama_alat}</td><td>${a.merek} ${a.tipe_model}</td><td>${a.kondisi}</td><td>${a.status_operasional}</td></tr>`).join('')
    : '<tr><td colspan="5">Belum ada inventaris terdaftar di ruangan ini.</td></tr>';
}

function renderCalibrationTable() {
  document.querySelector('#calibrationTable tbody').innerHTML = STATE.data.calibrations.map(c => {
    const cls = c.status_kalibrasi === 'Terlambat' ? 'badge-danger' : (c.status_kalibrasi === 'Valid' ? 'badge-success' : 'badge-warn');
    return `<tr>
      <td>${c.calibration_id}</td>
      <td>${getAssetName(c.asset_id)}</td>
      <td>${c.tanggal_kalibrasi}</td>
      <td>${c.tanggal_berikutnya}</td>
      <td>${c.nomor_sertifikat}</td>
      <td>${c.penyedia_kalibrasi}</td>
      <td><span class="badge ${cls}">${c.status_kalibrasi}</span></td>
    </tr>`;
  }).join('');
}

function renderMaintenanceTable() {
  document.querySelector('#maintenanceTable tbody').innerHTML = STATE.data.maintenances.map(m => `
    <tr>
      <td>${m.maintenance_id}</td>
      <td>${getAssetName(m.asset_id)}</td>
      <td>${m.jenis_maintenance}</td>
      <td>${m.tanggal_laporan}</td>
      <td>${m.deskripsi_kerusakan}</td>
      <td>${m.tindakan_perbaikan || '-'}</td>
      <td><span class="badge ${m.status_perbaikan === 'Selesai diperbaiki' ? 'badge-success' : 'badge-warn'}">${m.status_perbaikan}</span></td>
    </tr>
  `).join('');
}

function renderTransfersTable() {
  document.querySelector('#transfersTable tbody').innerHTML = STATE.data.transfers.map(t => `
    <tr>
      <td>${t.transfer_id}</td>
      <td>${getAssetName(t.asset_id)}</td>
      <td>${getLocationName(t.lokasi_asal_id)}</td>
      <td>${getLocationName(t.lokasi_tujuan_id)}</td>
      <td>${t.tanggal_mutasi}</td>
      <td>${t.kondisi_sebelum} → ${t.kondisi_sesudah}</td>
      <td>${t.catatan || '-'}</td>
    </tr>
  `).join('');
}

function renderLoansTable() {
  document.querySelector('#loansTable tbody').innerHTML = STATE.data.loans.map(l => `
    <tr>
      <td>${l.loan_id}</td>
      <td>${getAssetName(l.asset_id)}</td>
      <td>${l.nama_peminjam} (${l.unit_peminjam})</td>
      <td>${getLocationName(l.lokasi_tujuan_id)}</td>
      <td>${l.tanggal_pinjam}</td>
      <td>${l.rencana_kembali}</td>
      <td><span class="badge ${l.status_peminjaman === 'Dikembalikan' ? 'badge-success' : 'badge-warn'}">${l.status_peminjaman}</span></td>
      <td>${l.status_peminjaman === 'Dipinjam' ? `<button class="btn btn-primary btn-sm" onclick="processReturnLoan('${l.loan_id}')">Kembalikan</button>` : '-'}</td>
    </tr>
  `).join('');
}

function renderUsageTable() {
  document.querySelector('#usageTable tbody').innerHTML = STATE.data.usage_logs.map(u => `
    <tr>
      <td>${u.tanggal} (${u.waktu_mulai}-${u.waktu_selesai})</td>
      <td>${getAssetName(u.asset_id)}</td>
      <td>${getLocationName(u.location_id)}</td>
      <td>${u.keperluan}</td>
      <td>${u.kondisi_sesudah}</td>
      <td>${u.catatan || '-'}</td>
    </tr>
  `).join('');
}

function renderRequirementsTable() {
  document.querySelector('#requirementsTable tbody').innerHTML = STATE.data.requirements.map(r => `
    <tr>
      <td>${getLocationName(r.location_id)}</td>
      <td><strong>${r.nama_jenis_alat}</strong></td>
      <td>${r.jumlah_kebutuhan}</td>
      <td>${r.jumlah_fisik}</td>
      <td>${r.jumlah_layak_tersedia}</td>
      <td><span class="badge ${Number(r.jumlah_kekurangan) > 0 ? 'badge-danger' : 'badge-success'}">${r.jumlah_kekurangan}</span></td>
      <td>${r.prioritas}</td>
      <td>${r.status_approval}</td>
    </tr>
  `).join('');
}

// ==========================================
// QR CODE GENERATOR, SCANNER & PUBLIC VIEW
// ==========================================

function generateSelectedAssetQR() {
  const assetId = document.getElementById('qrAssetSelect').value;
  const container = document.getElementById('qrCanvas');
  container.innerHTML = '';
  if (!assetId) return;

  const asset = STATE.data.assets.find(a => a.asset_id === assetId);
  const scanUrl = `${window.location.origin}${window.location.pathname}?qr=${asset.asset_id}`;

  new QRCode(container, { text: scanUrl, width: 120, height: 120 });
  document.getElementById('qrLabelName').textContent = asset.nama_alat;
  document.getElementById('qrLabelNumber').textContent = asset.nomor_inventaris;
  document.getElementById('qrLabelLoc').textContent = `Lokasi: ${getLocationName(asset.location_id)} | SN: ${asset.nomor_seri || '-'}`;
}

function startQrScanner() {
  document.getElementById('btnStartScan').classList.add('hidden');
  document.getElementById('btnStopScan').classList.remove('hidden');

  STATE.qrScanner = new Html5Qrcode('qrReader');
  STATE.qrScanner.start(
    { facingMode: 'environment' },
    { fps: 10, qrbox: 220 },
    decodedText => {
      stopQrScanner();
      if (decodedText.includes('?qr=')) {
        window.location.href = decodedText;
      } else {
        const assetId = decodedText.replace('AAMS|', '').trim();
        openAssetDetailModal(assetId);
      }
    }
  ).catch(err => alert('Kamera tidak dapat diakses: ' + err));
}

function stopQrScanner() {
  if (STATE.qrScanner) {
    STATE.qrScanner.stop().catch(() => {});
  }
  document.getElementById('btnStartScan').classList.remove('hidden');
  document.getElementById('btnStopScan').classList.add('hidden');
}

async function renderPublicQrPage(assetId) {
  const screen = document.getElementById('publicQrScreen');
  const box = document.getElementById('publicQrContent');
  screen.classList.remove('hidden');
  box.innerHTML = '<p>Memuat identitas alat medis...</p>';

  try {
    const res = await apiCall('getPublicAssetByQR', { asset_id: assetId });
    if (!res.success) {
      box.innerHTML = `<h3>Data Tidak Ditemukan</h3><p>${res.message}</p>`;
      return;
    }
    const a = res.asset;
    box.innerHTML = `
      <div class="brand-badge">AAMS RSUA • IDENTITAS ALAT MEDIS</div>
      <h2 style="color:var(--navy); margin-bottom:4px;">${a.nama_alat}</h2>
      <p style="font-family:monospace; color:var(--text-muted); margin-bottom:16px;">${a.nomor_inventaris} (${a.asset_id})</p>
      <table class="data-table">
        <tr><th>Kategori</th><td>${a.kategori}</td></tr>
        <tr><th>Merek / Tipe</th><td>${a.merek} ${a.tipe_model}</td></tr>
        <tr><th>Nomor Seri</th><td>${a.nomor_seri || '-'}</td></tr>
        <tr><th>Lokasi Terdaftar</th><td><strong>${a.lokasi}</strong></td></tr>
        <tr><th>Kondisi</th><td>${a.kondisi}</td></tr>
        <tr><th>Status Operasional</th><td>${a.status_operasional}</td></tr>
        <tr><th>Kalibrasi</th><td>${a.latest_calibration ? `${a.latest_calibration.status_kalibrasi} (s.d. ${a.latest_calibration.tanggal_berikutnya})` : a.status_kewajiban_kalibrasi}</td></tr>
        <tr><th>Total Mutasi</th><td>${a.transfer_count} kali perpindahan</td></tr>
      </table>
      <div class="mt-16">
        <a href="${window.location.pathname}" class="btn btn-primary btn-block" style="text-align:center; display:block; text-decoration:none;">Masuk ke Aplikasi Penuh</a>
      </div>
    `;
  } catch (err) {
    box.innerHTML = '<p>Gagal memuat detail alat.</p>';
  }
}

// ==========================================
// MODALS & FORM SUBMISSIONS
// ==========================================

function openModal(title, htmlContent) {
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = htmlContent;
  document.getElementById('appModal').classList.remove('hidden');
}

function closeModal() {
  document.getElementById('appModal').classList.add('hidden');
}

function openAssetDetailModal(assetId) {
  const a = STATE.data.assets.find(x => x.asset_id === assetId);
  if (!a) return alert('Alat tidak ditemukan.');
  openModal(`Detail Inventaris: ${a.nama_alat}`, `
    <table class="data-table">
      <tr><th>ID Sistem</th><td>${a.asset_id}</td></tr>
      <tr><th>Nomor Inventaris</th><td>${a.nomor_inventaris}</td></tr>
      <tr><th>Kategori</th><td>${getCategoryName(a.category_id)}</td></tr>
      <tr><th>Merek / Tipe</th><td>${a.merek} / ${a.tipe_model}</td></tr>
      <tr><th>Nomor Seri</th><td>${a.nomor_seri}</td></tr>
      <tr><th>Spesifikasi</th><td>${a.spesifikasi}</td></tr>
      <tr><th>Tahun / Vendor</th><td>${a.tahun_pengadaan} — ${a.vendor}</td></tr>
      <tr><th>Lokasi</th><td>${getLocationName(a.location_id)}</td></tr>
      <tr><th>Kondisi / Status</th><td>${a.kondisi} / ${a.status_operasional}</td></tr>
      <tr><th>Keterangan</th><td>${a.keterangan || '-'}</td></tr>
    </table>
  `);
}

function openAssetFormModal(editAssetId = null) {
  const existing = editAssetId ? STATE.data.assets.find(a => a.asset_id === editAssetId) : {};
  const catOpts = STATE.data.categories.map(c => `<option value="${c.category_id}" ${existing.category_id === c.category_id ? 'selected' : ''}>${c.nama_kategori}</option>`).join('');
  const locOpts = STATE.data.locations.map(l => `<option value="${l.location_id}" ${existing.location_id === l.location_id ? 'selected' : ''}>${l.nama_lokasi}</option>`).join('');

  openModal(editAssetId ? 'Edit Inventaris Alat' : 'Tambah Inventaris Baru', `
    <form id="formAsset">
      <div class="form-group"><label>Nomor Inventaris *</label><input name="nomor_inventaris" value="${existing.nomor_inventaris || ''}" required /></div>
      <div class="form-group"><label>Nama Alat *</label><input name="nama_alat" value="${existing.nama_alat || ''}" required /></div>
      <div class="form-group"><label>Kategori *</label><select name="category_id">${catOpts}</select></div>
      <div class="form-group"><label>Merek</label><input name="merek" value="${existing.merek || ''}" /></div>
      <div class="form-group"><label>Tipe / Model</label><input name="tipe_model" value="${existing.tipe_model || ''}" /></div>
      <div class="form-group"><label>Nomor Seri</label><input name="nomor_seri" value="${existing.nomor_seri || ''}" /></div>
      <div class="form-group"><label>Spesifikasi</label><textarea name="spesifikasi">${existing.spesifikasi || ''}</textarea></div>
      <div class="form-group"><label>Tahun Pengadaan</label><input type="number" name="tahun_pengadaan" value="${existing.tahun_pengadaan || 2026}" /></div>
      <div class="form-group"><label>Vendor</label><input name="vendor" value="${existing.vendor || ''}" /></div>
      <div class="form-group"><label>Lokasi Penempatan *</label><select name="location_id">${locOpts}</select></div>
      <div class="form-group"><label>Kondisi</label>
        <select name="kondisi">
          <option ${existing.kondisi === 'Baik' ? 'selected' : ''}>Baik</option>
          <option ${existing.kondisi === 'Rusak Ringan' ? 'selected' : ''}>Rusak Ringan</option>
          <option ${existing.kondisi === 'Rusak Berat' ? 'selected' : ''}>Rusak Berat</option>
        </select>
      </div>
      <div class="form-group"><label>Kewajiban Kalibrasi</label>
        <select name="status_kewajiban_kalibrasi">
          <option ${existing.status_kewajiban_kalibrasi === 'Wajib' ? 'selected' : ''}>Wajib</option>
          <option ${existing.status_kewajiban_kalibrasi === 'Tidak Wajib' ? 'selected' : ''}>Tidak Wajib</option>
          <option ${existing.status_kewajiban_kalibrasi === 'Belum Ditetapkan' ? 'selected' : ''}>Belum Ditetapkan</option>
        </select>
      </div>
      <div class="form-group"><label>Keterangan</label><input name="keterangan" value="${existing.keterangan || ''}" /></div>
      <button type="submit" class="btn btn-primary btn-block">Simpan Data Alat</button>
    </form>
  `);

  document.getElementById('formAsset').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target).entries());
    if (editAssetId) fd.asset_id = editAssetId;
    const res = await apiCall(editAssetId ? 'updateAsset' : 'createAsset', { data: fd });
    alert(res.message);
    if (res.success) { closeModal(); loadAllData(); }
  });
}

function assetSelectHtml() {
  return STATE.data.assets.map(a => `<option value="${a.asset_id}">${a.nomor_inventaris} - ${a.nama_alat}</option>`).join('');
}
function locationSelectHtml() {
  return STATE.data.locations.map(l => `<option value="${l.location_id}">${l.nama_lokasi}</option>`).join('');
}

function openCalibrationModal() {
  openModal('Input Sertifikat Kalibrasi', `
    <form id="formCal">
      <div class="form-group"><label>Pilih Alat</label><select name="asset_id">${assetSelectHtml()}</select></div>
      <div class="form-group"><label>Tanggal Kalibrasi</label><input type="date" name="tanggal_kalibrasi" required /></div>
      <div class="form-group"><label>Tanggal Kalibrasi Berikutnya</label><input type="date" name="tanggal_berikutnya" required /></div>
      <div class="form-group"><label>Nomor Sertifikat</label><input name="nomor_sertifikat" required /></div>
      <div class="form-group"><label>Penyedia Kalibrasi</label><input name="penyedia_kalibrasi" value="BPFK Surabaya" required /></div>
      <div class="form-group"><label>Hasil Kalibrasi</label><select name="hasil_kalibrasi"><option>Laik Pakai</option><option>Tidak Laik Pakai</option></select></div>
      <div class="form-group"><label>Catatan</label><input name="catatan" /></div>
      <button type="submit" class="btn btn-primary btn-block">Simpan Kalibrasi</button>
    </form>
  `);
  document.getElementById('formCal').addEventListener('submit', async e => {
    e.preventDefault();
    const res = await apiCall('createCalibration', { data: Object.fromEntries(new FormData(e.target).entries()) });
    alert(res.message);
    if (res.success) { closeModal(); loadAllData(); }
  });
}

function openMaintenanceModal() {
  openModal('Catat Preventive / Corrective Maintenance', `
    <form id="formMnt">
      <div class="form-group"><label>Pilih Alat</label><select name="asset_id">${assetSelectHtml()}</select></div>
      <div class="form-group"><label>Jenis Pemeliharaan</label><select name="jenis_maintenance"><option>Corrective</option><option>Preventive</option></select></div>
      <div class="form-group"><label>Deskripsi Kerusakan / Kegiatan</label><textarea name="deskripsi_kerusakan" required></textarea></div>
      <div class="form-group"><label>Tindakan Perbaikan</label><textarea name="tindakan_perbaikan"></textarea></div>
      <div class="form-group"><label>Status Perbaikan</label>
        <select name="status_perbaikan">
          <option>Menunggu perbaikan</option>
          <option>Dalam perbaikan</option>
          <option>Selesai diperbaiki</option>
        </select>
      </div>
      <button type="submit" class="btn btn-primary btn-block">Simpan Maintenance</button>
    </form>
  `);
  document.getElementById('formMnt').addEventListener('submit', async e => {
    e.preventDefault();
    const res = await apiCall('createMaintenance', { data: Object.fromEntries(new FormData(e.target).entries()) });
    alert(res.message);
    if (res.success) { closeModal(); loadAllData(); }
  });
}

function openTransferModal() {
  openModal('Catat Mutasi Perpindahan Alat', `
    <form id="formTrf">
      <div class="form-group"><label>Pilih Alat</label><select name="asset_id">${assetSelectHtml()}</select></div>
      <div class="form-group"><label>Lokasi Asal</label><select name="lokasi_asal_id">${locationSelectHtml()}</select></div>
      <div class="form-group"><label>Lokasi Tujuan</label><select name="lokasi_tujuan_id">${locationSelectHtml()}</select></div>
      <div class="form-group"><label>Kondisi Setelah Mutasi</label><select name="kondisi_sesudah"><option>Baik</option><option>Rusak Ringan</option></select></div>
      <div class="form-group"><label>Catatan Mutasi</label><input name="catatan" /></div>
      <button type="submit" class="btn btn-primary btn-block">Proses Mutasi</button>
    </form>
  `);
  document.getElementById('formTrf').addEventListener('submit', async e => {
    e.preventDefault();
    const res = await apiCall('createTransfer', { data: Object.fromEntries(new FormData(e.target).entries()) });
    alert(res.message);
    if (res.success) { closeModal(); loadAllData(); }
  });
}

function openLoanModal() {
  openModal('Catat Peminjaman Alat', `
    <form id="formLoan">
      <div class="form-group"><label>Pilih Alat</label><select name="asset_id">${assetSelectHtml()}</select></div>
      <div class="form-group"><label>Nama Peminjam</label><input name="nama_peminjam" required /></div>
      <div class="form-group"><label>Unit Peminjam</label><input name="unit_peminjam" required /></div>
      <div class="form-group"><label>Lokasi Tujuan</label><select name="lokasi_tujuan_id">${locationSelectHtml()}</select></div>
      <div class="form-group"><label>Rencana Tanggal Kembali</label><input type="date" name="rencana_kembali" required /></div>
      <button type="submit" class="btn btn-primary btn-block">Simpan Peminjaman</button>
    </form>
  `);
  document.getElementById('formLoan').addEventListener('submit', async e => {
    e.preventDefault();
    const res = await apiCall('createLoan', { data: Object.fromEntries(new FormData(e.target).entries()) });
    alert(res.message);
    if (res.success) { closeModal(); loadAllData(); }
  });
}

async function processReturnLoan(loanId) {
  if (!confirm('Konfirmasi pengembalian alat dalam kondisi baik?')) return;
  const res = await apiCall('returnLoan', { data: { loan_id: loanId, kondisi_kembali: 'Baik' } });
  alert(res.message);
  if (res.success) loadAllData();
}

function openUsageModal() {
  openModal('Catat Riwayat Penggunaan Alat', `
    <form id="formUsage">
      <div class="form-group"><label>Pilih Alat</label><select name="asset_id">${assetSelectHtml()}</select></div>
      <div class="form-group"><label>Lokasi Penggunaan</label><select name="location_id">${locationSelectHtml()}</select></div>
      <div class="form-group"><label>Waktu Mulai</label><input type="time" name="waktu_mulai" required /></div>
      <div class="form-group"><label>Waktu Selesai</label><input type="time" name="waktu_selesai" required /></div>
      <div class="form-group"><label>Keperluan / Tindakan Anestesi</label><input name="keperluan" required /></div>
      <div class="form-group"><label>Kondisi Setelah Digunakan</label><select name="kondisi_sesudah"><option>Baik</option><option>Rusak Ringan</option></select></div>
      <div class="form-group"><label>Catatan</label><input name="catatan" /></div>
      <button type="submit" class="btn btn-primary btn-block">Simpan Riwayat Penggunaan</button>
    </form>
  `);
  document.getElementById('formUsage').addEventListener('submit', async e => {
    e.preventDefault();
    const res = await apiCall('createUsageLog', { data: Object.fromEntries(new FormData(e.target).entries()) });
    alert(res.message);
    if (res.success) { closeModal(); loadAllData(); }
  });
}

function openRequirementModal() {
  const catOpts = STATE.data.categories.map(c => `<option value="${c.category_id}">${c.nama_kategori}</option>`).join('');
  openModal('Tetapkan Standar Kebutuhan Alat', `
    <form id="formReq">
      <div class="form-group"><label>Lokasi / Ruangan</label><select name="location_id">${locationSelectHtml()}</select></div>
      <div class="form-group"><label>Kategori</label><select name="category_id">${catOpts}</select></div>
      <div class="form-group"><label>Nama Jenis Alat</label><input name="nama_jenis_alat" required /></div>
      <div class="form-group"><label>Jumlah Kebutuhan Standar</label><input type="number" name="jumlah_kebutuhan" min="1" required /></div>
      <div class="form-group"><label>Prioritas</label><select name="prioritas"><option>Tinggi</option><option>Sedang</option><option>Rendah</option></select></div>
      <div class="form-group"><label>Alasan Kebutuhan</label><textarea name="alasan_kebutuhan"></textarea></div>
      <button type="submit" class="btn btn-primary btn-block">Simpan Standar Kebutuhan</button>
    </form>
  `);
  document.getElementById('formReq').addEventListener('submit', async e => {
    e.preventDefault();
    const res = await apiCall('saveRequirement', { data: Object.fromEntries(new FormData(e.target).entries()) });
    alert(res.message);
    if (res.success) { closeModal(); loadAllData(); }
  });
}

// ==========================================
// EXPORT EXCEL
// ==========================================

function exportToExcel(datasetKey, filename) {
  const mapKey = {
    ASSETS: STATE.data.assets,
    CALIBRATION: STATE.data.calibrations,
    MAINTENANCE: STATE.data.maintenances,
    REQUIREMENTS: STATE.data.requirements
  };
  const rows = mapKey[datasetKey] || [];
  if (!rows.length) return alert('Data kosong untuk diekspor.');

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, datasetKey);
  XLSX.writeFile(wb, `${filename}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}
