async function renderPublicQrPage(assetId, publicToken) {
  const screen = document.getElementById('publicQrScreen');
  const box = document.getElementById('publicQrContent');
  document.getElementById('loginScreen').classList.add('hidden');
  screen.classList.remove('hidden');
  bindQuickLogin_();
const GAS_WEBAPP_URL = 'https://script.google.com/macros/s/AKfycbyOtvhJ5gdvCRerp6N0-VpF54LyRhQx3Lw3E7ZIW9Ff3brTdF253iDh9K2Qt947Xl27LA/exec';
```[cite: 1]
  const logo = `<img src="logo-rsua.png?v=3" alt="UNAIR Rumah Sakit" class="public-qr-logo" width="137" height="48" onerror="this.style.display='none'" />`;
  const cleanId = String(assetId || '').trim();
  box.innerHTML = `${logo}<p>Memuat identitas alat medis (${esc(cleanId)})...</p>`;

  if (!ASSET_ID_RE.test(cleanId)) {
    box.innerHTML = `${logo}<h3>Data Tidak Ditemukan</h3><p>Kode QR "${esc(cleanId)}" tidak valid.</p>`;
    return;
  }

  try {
    const res = await apiCall('getPublicAssetByQR', { asset_id: cleanId, public_token: publicToken || '' });
    if (!res || !res.success || !res.asset) {
      box.innerHTML = `
        ${logo}
        <h3>Data Tidak Ditemukan</h3>
        <p>${esc((res && res.message) || `Aset dengan kode "${cleanId}" tidak ditemukan.`)}</p>
        <div class="pq-actions"><button type="button" class="pq-btn pq-btn-secondary" id="pqRetry">Coba Lagi</button></div>
      `;
      document.getElementById('pqRetry').addEventListener('click', () => renderPublicQrPage(cleanId, publicToken));
      return;
    }

    const a = res.asset;
    const resolvedId = String(a.asset_id || cleanId).trim();
    if (!ASSET_ID_RE.test(resolvedId)) {
      box.innerHTML = `${logo}<h3>Data Tidak Ditemukan</h3><p>Format kode aset tidak valid.</p>`;
      return;
    }
    publicQrCtx = { assetId: resolvedId, token: publicToken || '' };

    box.innerHTML = `
      ${logo}
      <div class="brand-badge">AAMS RSUA • KARTU RINGKAS ALAT</div>
      <h2 class="pq-name">${esc(a.nama_alat || '-')}</h2>
      <div class="pq-list">
        <div class="pq-row"><span class="pq-label">Kode Aset</span><span class="pq-value" style="font-family:monospace">${esc(a.nomor_inventaris || '-')}<small>${esc(resolvedId)}</small></span></div>
        <div class="pq-row"><span class="pq-label">Serial Number</span><span class="pq-value">${esc(a.nomor_seri || '-')}</span></div>
        <div class="pq-row"><span class="pq-label">Lokasi Saat Ini</span><span class="pq-value">${esc(a.lokasi || '-')}</span></div>
        <div class="pq-row"><span class="pq-label">Status Kondisi</span><span class="pq-value"><span class="badge ${a.kondisi === 'Baik' ? 'badge-success' : 'badge-danger'}">${esc(a.kondisi || '-')}</span><small>${esc(a.status_operasional || '')}</small></span></div>
        <div class="pq-row"><span class="pq-label">Kalibrasi Berikutnya</span><span class="pq-value">${calibrationCellHtml_(a.tanggal_kalibrasi_berikutnya)}</span></div>
        <div class="pq-row"><span class="pq-label">Pengecekan Terakhir</span><span class="pq-value">${lastCheckCellHtml_(a)}</span></div>
      </div>
      <div class="pq-actions">
        <button type="button" class="pq-btn pq-btn-primary" data-qr-action="cek">${esc(QR_ACTIONS.cek)}</button>
        <button type="button" class="pq-btn pq-btn-warn" data-qr-action="lapor">${esc(QR_ACTIONS.lapor)}</button>
      </div>
      <p class="pq-session" id="pqSession"></p>
    `;
    box.querySelectorAll('[data-qr-action]').forEach(btn => {
      btn.addEventListener('click', () => handlePublicAction_(btn.getAttribute('data-qr-action')));
    });
    updatePublicSessionLine_();

    const rt = readReturnTo_();
    if (rt && rt.asset_id === resolvedId && !hasSession_()) {
      openQuickLogin_(rt.action, 'Sesi Anda sudah berakhir. Silakan masuk kembali untuk melanjutkan.');
    }
  } catch (err) {
    box.innerHTML = `
      ${logo}
      <h3>Gagal Memuat</h3>
      <p>Tidak dapat terhubung ke server (${esc(err && err.message ? err.message : 'koneksi gagal')}). Periksa koneksi internet Anda.</p>
      <div class="pq-actions"><button type="button" class="pq-btn pq-btn-secondary" id="pqRetry">Coba Lagi</button></div>
    `;
    document.getElementById('pqRetry').addEventListener('click', () => renderPublicQrPage(cleanId, publicToken));
  }
}
