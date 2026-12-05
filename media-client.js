/**
 * AAMS RSUA - Modul input media bukti laporan (foto/video) di sisi klien.
 * Muat SEBELUM app.js:  <script src="media-client.js?v=1"></script>
 *
 * Pemakaian di app.js (form Maintenance/Laporan Alat):
 *   1) Siapkan wadah di HTML form:   <div id="maintMediaSlot"></div>
 *   2) Setelah modal dirender:       const mediaCtl = AAMSMedia.mount(document.getElementById('maintMediaSlot'));
 *   3) Saat submit (fungsi async):   if (mediaCtl.isBusy()) { alert('Tunggu kompres selesai.'); return; }
 *                                    data.media = await mediaCtl.getPayload();   // null bila tidak ada media
 *
 * Aturan: video maks 10 detik (ditolak + peringatan bila lebih), foto target <= ~3,6 MB,
 * video target <= ~3,6 MB (keduanya disamakan karena gateway WA — Fonnte — membatasi SEMUA
 * jenis lampiran langsung maksimal 4 MB, bukan hanya foto atau hanya video).
 * Hasil dikirim sebagai { name, mime, size, duration_sec, base64 }.
 * Catatan: kompres video dilakukan real-time (selama durasi video) dan tanpa suara.
 */
(function () {
  'use strict';

  var CFG = {
    MAX_VIDEO_SECONDS: 10,
    DURATION_TOLERANCE: 0.3,                 // toleransi pembulatan metadata
    IMAGE_TARGET_BYTES: 3.6 * 1024 * 1024,   // batas aman kirim langsung (gateway Fonnte: maks 4 MB semua jenis file)
    VIDEO_TARGET_BYTES: 3.6 * 1024 * 1024,   // batas aman kirim langsung (gateway Fonnte: maks 4 MB semua jenis file)
    HARD_MAX_BYTES: 14 * 1024 * 1024,        // di atas ini ditolak (server menolak > 15 MB)
    IMAGE_MAX_EDGE: 1600,
    VIDEO_MAX_EDGE: 854,
    VIDEO_FPS: 24
  };

  function fmtMB(b) { return (b / 1048576).toFixed(2) + ' MB'; }

  function injectStyle() {
    if (document.getElementById('aamsMediaStyle')) return;
    var st = document.createElement('style');
    st.id = 'aamsMediaStyle';
    st.textContent =
      '.aams-media{border:1px dashed #9db2c8;border-radius:10px;padding:12px;margin:10px 0;background:#f7fafd}' +
      '.aams-media label{font-weight:600;display:block;margin-bottom:4px}' +
      '.aams-media .am-hint{font-size:12.5px;color:#4a5b6c;margin:0 0 8px;line-height:1.45}' +
      '.aams-media .am-status{font-size:13px;margin-top:8px;min-height:18px}' +
      '.aams-media .am-status.err{color:#b42318;font-weight:600}' +
      '.aams-media .am-status.ok{color:#146c43}' +
      '.aams-media .am-status.busy{color:#8a5a00}' +
      '.aams-media .am-preview{margin-top:8px}' +
      '.aams-media .am-preview img,.aams-media .am-preview video{max-width:100%;max-height:180px;border-radius:8px}' +
      '.aams-media .am-clear{margin-top:6px;font-size:12.5px;background:none;border:0;color:#0b57a4;cursor:pointer;padding:0;text-decoration:underline}';
    document.head.appendChild(st);
  }

  function readAsBase64(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result).split(',')[1] || ''); };
      fr.onerror = function () { reject(new Error('Gagal membaca file.')); };
      fr.readAsDataURL(blob);
    });
  }

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Foto tidak dapat dibaca. Gunakan JPG atau PNG.')); };
      img.src = url;
    });
  }

  function loadVideoMeta(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var v = document.createElement('video');
      v.preload = 'metadata';
      v.muted = true;
      v.playsInline = true;
      v.onloadedmetadata = function () {
        resolve({ video: v, url: url, duration: v.duration, width: v.videoWidth, height: v.videoHeight });
      };
      v.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('Video tidak dapat dibaca browser. Gunakan MP4 (H.264) atau rekam ulang.'));
      };
      v.src = url;
    });
  }

  function canvasToBlob(canvas, type, q) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, type, q); });
  }

  // ---- Foto: perkecil resolusi, lalu turunkan kualitas bertahap sampai <= target ----
  async function compressImage(file) {
    var img = await loadImage(file);
    var scale = Math.min(1, CFG.IMAGE_MAX_EDGE / Math.max(img.width, img.height));
    var w = Math.max(1, Math.round(img.width * scale));
    var h = Math.max(1, Math.round(img.height * scale));
    var best = null;
    for (var round = 0; round < 5; round++) {
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      var q = 0.85;
      while (q >= 0.45) {
        var b = await canvasToBlob(c, 'image/jpeg', q);
        if (b && (!best || b.size < best.size)) best = b;
        if (b && b.size <= CFG.IMAGE_TARGET_BYTES) return { blob: b, compressed: true };
        q -= 0.1;
      }
      w = Math.round(w * 0.8); h = Math.round(h * 0.8);
    }
    return { blob: best, compressed: true };
  }

  function pickVideoMime() {
    var list = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    if (!window.MediaRecorder) return '';
    for (var i = 0; i < list.length; i++) {
      if (MediaRecorder.isTypeSupported(list[i])) return list[i];
    }
    return '';
  }

  // ---- Video: putar ke canvas lalu rekam ulang dengan bitrate sesuai target ukuran ----
  function recompressVideo(meta, onProgress) {
    return new Promise(function (resolve, reject) {
      var mime = pickVideoMime();
      if (!mime || !HTMLCanvasElement.prototype.captureStream) {
        reject(new Error('Browser ini tidak mendukung kompres video. Gunakan video MP4 berukuran lebih kecil.'));
        return;
      }
      var v = meta.video;
      var dur = Math.min(meta.duration, CFG.MAX_VIDEO_SECONDS);
      var scale = Math.min(1, CFG.VIDEO_MAX_EDGE / Math.max(meta.width, meta.height));
      var w = Math.max(2, Math.round(meta.width * scale / 2) * 2);
      var h = Math.max(2, Math.round(meta.height * scale / 2) * 2);
      var canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      var ctx = canvas.getContext('2d');

      var bps = Math.floor((CFG.VIDEO_TARGET_BYTES * 8 / Math.max(dur, 1)) * 0.85);
      bps = Math.max(300000, Math.min(bps, 2500000));

      var stream = canvas.captureStream(CFG.VIDEO_FPS);
      var rec;
      try { rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bps }); }
      catch (e) { reject(new Error('Kompres video gagal dimulai.')); return; }

      var chunks = [];
      var raf = 0;
      var stopped = false;
      rec.ondataavailable = function (ev) { if (ev.data && ev.data.size) chunks.push(ev.data); };
      rec.onstop = function () {
        cancelAnimationFrame(raf);
        var type = mime.split(';')[0];
        resolve({ blob: new Blob(chunks, { type: type }), duration: dur });
      };

      function draw() {
        ctx.drawImage(v, 0, 0, w, h);
        if (onProgress) onProgress(Math.min(100, Math.round((v.currentTime / dur) * 100)));
        if (!stopped && (v.ended || v.currentTime >= dur)) { stopped = true; try { rec.stop(); } catch (e) {} v.pause(); return; }
        raf = requestAnimationFrame(draw);
      }

      v.currentTime = 0;
      v.onerror = function () { reject(new Error('Video gagal diputar saat kompres.')); };
      v.play().then(function () { rec.start(250); draw(); }).catch(function () {
        reject(new Error('Browser menolak memutar video untuk kompres. Coba lagi atau gunakan video lebih kecil.'));
      });
    });
  }

  function mount(container) {
    if (!container) throw new Error('AAMSMedia.mount: wadah tidak ditemukan.');
    injectStyle();
    container.innerHTML =
      '<div class="aams-media">' +
        '<label>Bukti Foto / Video (opsional)</label>' +
        '<p class="am-hint">Durasi video <strong>maksimal 10 detik</strong>. ' +
        'Foto/video yang terlalu besar akan <strong>dikompres otomatis</strong> (video dikompres tanpa suara). ' +
        'Target kirim langsung: foto dan video sama-sama ~3–4 MB; bila lebih besar, bukti dikirim sebagai tautan Google Drive.</p>' +
        '<input type="file" class="am-input" accept="image/*,video/*" />' +
        '<div class="am-status" role="status" aria-live="polite"></div>' +
        '<div class="am-preview"></div>' +
        '<button type="button" class="am-clear" hidden>Hapus media</button>' +
      '</div>';

    var input = container.querySelector('.am-input');
    var statusEl = container.querySelector('.am-status');
    var previewEl = container.querySelector('.am-preview');
    var clearBtn = container.querySelector('.am-clear');

    var state = { payload: null, busy: false, token: 0, previewUrl: '' };

    function setStatus(text, cls) { statusEl.textContent = text || ''; statusEl.className = 'am-status' + (cls ? ' ' + cls : ''); }

    function reset(keepStatus) {
      state.payload = null;
      state.token++;
      input.value = '';
      clearBtn.hidden = true;
      if (state.previewUrl) { URL.revokeObjectURL(state.previewUrl); state.previewUrl = ''; }
      previewEl.innerHTML = '';
      if (!keepStatus) setStatus('');
    }

    function showPreview(blob, isVideo) {
      if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
      state.previewUrl = URL.createObjectURL(blob);
      previewEl.innerHTML = '';
      var el = document.createElement(isVideo ? 'video' : 'img');
      el.src = state.previewUrl;
      if (isVideo) { el.controls = true; el.muted = true; el.playsInline = true; }
      previewEl.appendChild(el);
      clearBtn.hidden = false;
    }

    async function handle(file) {
      var my = ++state.token;
      state.payload = null;
      state.busy = true;
      var isVideo = file.type.indexOf('video/') === 0;
      var isImage = file.type.indexOf('image/') === 0;
      try {
        if (!isVideo && !isImage) throw new Error('Pilih file foto atau video.');

        if (isImage) {
          setStatus('Memeriksa dan mengompres foto…', 'busy');
          var r = await compressImage(file);
          if (my !== state.token) return;
          if (!r.blob) throw new Error('Foto gagal diproses.');
          if (r.blob.size > CFG.HARD_MAX_BYTES) throw new Error('Foto terlalu besar meski sudah dikompres (' + fmtMB(r.blob.size) + ').');
          state.payload = { name: 'foto.jpg', mime: 'image/jpeg', size: r.blob.size, duration_sec: 0, base64: await readAsBase64(r.blob) };
          showPreview(r.blob, false);
          var note = r.blob.size > CFG.IMAGE_TARGET_BYTES ? ' Ukuran di atas ~4 MB: akan dikirim sebagai tautan Drive.' : '';
          setStatus('Foto siap (' + fmtMB(r.blob.size) + ', dari ' + fmtMB(file.size) + ').' + note, 'ok');
          return;
        }

        setStatus('Memeriksa durasi video…', 'busy');
        var meta = await loadVideoMeta(file);
        if (my !== state.token) { URL.revokeObjectURL(meta.url); return; }
        if (!isFinite(meta.duration) || meta.duration <= 0) {
          URL.revokeObjectURL(meta.url);
          throw new Error('Durasi video tidak terbaca. Rekam ulang atau gunakan format MP4.');
        }
        if (meta.duration > CFG.MAX_VIDEO_SECONDS + CFG.DURATION_TOLERANCE) {
          URL.revokeObjectURL(meta.url);
          throw new Error('Video berdurasi ' + meta.duration.toFixed(1) + ' detik. Maksimal ' + CFG.MAX_VIDEO_SECONDS + ' detik — potong atau rekam ulang.');
        }

        var outBlob = file;
        var outDur = meta.duration;
        var isMp4 = file.type === 'video/mp4';
        if (!(isMp4 && file.size <= CFG.VIDEO_TARGET_BYTES)) {
          setStatus('Mengompres video… 0% (jangan tutup halaman)', 'busy');
          try {
            var rv = await recompressVideo(meta, function (p) { if (my === state.token) setStatus('Mengompres video… ' + p + '% (jangan tutup halaman)', 'busy'); });
            outBlob = rv.blob; outDur = rv.duration;
          } finally {
            URL.revokeObjectURL(meta.url);
          }
          if (my !== state.token) return;
        } else {
          URL.revokeObjectURL(meta.url);
        }
        if (outBlob.size > CFG.HARD_MAX_BYTES) throw new Error('Video masih terlalu besar setelah kompres (' + fmtMB(outBlob.size) + '). Gunakan video lebih pendek/lebih kecil.');

        state.payload = { name: 'video', mime: outBlob.type || 'video/mp4', size: outBlob.size, duration_sec: Math.round(outDur * 10) / 10, base64: await readAsBase64(outBlob) };
        showPreview(outBlob, true);
        var vnote = '';
        if (outBlob.size > CFG.VIDEO_TARGET_BYTES) vnote = ' Ukuran di atas ~4 MB: akan dikirim sebagai tautan Drive.';
        else if ((outBlob.type || '').indexOf('mp4') === -1) vnote = ' Format ' + (outBlob.type || 'WebM') + ': WhatsApp biasanya tidak menerima, bukti dikirim sebagai tautan Drive.';
        setStatus('Video siap (' + outDur.toFixed(1) + ' dtk, ' + fmtMB(outBlob.size) + ').' + vnote, 'ok');
      } catch (err) {
        if (my !== state.token) return;
        reset(true);
        setStatus(err && err.message ? err.message : 'Media tidak dapat diproses.', 'err');
      } finally {
        if (my === state.token) state.busy = false;
      }
    }

    input.addEventListener('change', function () {
      var f = input.files && input.files[0];
      if (!f) { reset(); state.busy = false; return; }
      handle(f);
    });
    clearBtn.addEventListener('click', function () { reset(); state.busy = false; });

    return {
      isBusy: function () { return state.busy; },
      getPayload: async function () { return state.payload; },
      clear: function () { reset(); state.busy = false; }
    };
  }

  window.AAMSMedia = { mount: mount, config: CFG };
})();
