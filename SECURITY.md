# Kebijakan Keamanan (Security Policy) — AAMS RSUA

## Ruang Lingkup Sistem
Repositori ini memuat kode antarmuka (*front-end*) aplikasi **AAMS RSUA (Anesthesia Asset Management System)** untuk mendukung pengelolaan inventaris, pemantauan kalibrasi, pemeliharaan (*maintenance*), mutasi, dan peminjaman alat medis di Instalasi Anestesi Rumah Sakit Universitas Airlangga (RSUA).

## Versi yang Didukung
Pembaruan keamanan dan perbaikan sistem hanya diberikan untuk versi yang berjalan pada cabang (*branch*) utama berikut:

| Cabang / Versi | Status Dukungan |
| :--- | :--- |
| `main` (Produksi / Aktif) | Didukung aktif |
| Cabang pengembangan / arsip lama | Tidak didukung |

## Pelaporan Celah Keamanan (*Vulnerability Reporting*)
Jika Anda menemukan potensi celah keamanan, kesalahan konfigurasi, atau risiko kebocoran data pada aplikasi maupun repositori ini, **mohon untuk tidak mempublikasikannya secara terbuka di tab Issues atau Pull Requests**.

Silakan laporkan temuan melalui jalur resmi berikut:
1. **GitHub Private Vulnerability Reporting** (jika diaktifkan pada tab *Security* repositori ini), atau
2. **Kontak Pengelola / Administrator Sistem AAMS RSUA** secara langsung melalui kanal komunikasi internal Instalasi Anestesi RSUA.

### Informasi yang Perlu Disertakan dalam Laporan
* Deskripsi singkat jenis kerentanan atau masalah keamanan yang ditemukan.
* Alamat halaman (*URL*), menu, atau fitur yang terdampak.
* Langkah-langkah untuk mereproduksi masalah tersebut (*steps to reproduce*).
* Dampak potensial terhadap operasional maupun kerahasiaan data.

## Waktu Respons
* Konfirmasi penerimaan laporan akan diupayakan dalam **1–3 hari kerja**.
* Evaluasi teknis dan langkah mitigasi akan diprioritaskan berdasarkan tingkat risiko terhadap kelancaran operasional pelayanan dan keamanan data.

## Batasan Penggunaan
Aplikasi ini ditujukan untuk kebutuhan internal pengelolaan aset medis Instalasi Anestesi RSUA. Pengujian keamanan agresif (*penetration testing* otomatis atau pemindaian beban berlebih) tanpa izin tertulis dari pengelola sistem dan unit TI terkait tidak diperkenankan.
