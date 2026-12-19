# Blueprint Produk & Master Context: KasMuda (Aplikasi Pencatatan Kas & Iuran Organisasi Muda-Mudi)

---
## ZONA ATAS: SPESIFIKASI KEBUTUHAN PRODUK (BLUEPRINT AWAL)

### 1. Nama Projek & Problem Statement
- **Nama Projek:** **KasMuda** *(nama organisasi dapat diubah langsung melalui menu Pengaturan di dalam aplikasi)*
- **Masalah yang Diselesaikan:**
  Organisasi muda-mudi (seperti Karang Taruna atau komunitas pemuda) sering mengalami kesulitan saat mencatat iuran bulanan anggota dan arus kas kegiatan secara manual di buku tulis atau chat grup. Akibatnya:
  1. Anggota tidak tahu apakah iurannya sudah tercatat atau masih menunggak.
  2. Bendahara kesulitan merekap total saldo kas terkini, pemasukan non-iuran (donasi/usaha dana), dan pengeluaran kegiatan.
  3. Pembuatan laporan kas bulanan untuk rapat atau ditempel di papan informasi memakan waktu lama.
- **Solusi:** Aplikasi web berbasis **Google Apps Script + Google Sheets** yang dapat diakses anggota secara transparan lewat HP/PC, dikelola aman oleh Bendahara menggunakan PIN, dan dilengkapi fitur cetak/export laporan bulanan siap PDF.

---

### 2. Peran Pengguna & Hak Akses
1. **Anggota (Mode Transparansi — Tanpa Login Rumit):**
   - Dapat langsung membuka link aplikasi dari HP atau PC untuk melihat saldo kas terkini.
   - Dapat melihat riwayat mutasi kas masuk/keluar (pencarian & filter).
   - Dapat mengecek status iuran bulanan dirinya maupun seluruh anggota (Lunas / Belum Lunas) per tahun.
   - Dapat melihat dan mencetak/menyimpan laporan kas bulanan.
   - *Tidak dapat* menambah, mengubah, atau menghapus data anggota, iuran, maupun transaksi kas.
2. **Bendahara (Mode Pengelola — Akses via PIN Bendahara):**
   - Memiliki seluruh akses Anggota, ditambah:
   - Mengelola daftar anggota (tambah, ubah data, aktif/nonaktifkan anggota).
   - Mencatat pembayaran iuran anggota (bisa bayar 1 bulan atau beberapa bulan sekaligus).
   - Mencatat transaksi kas masuk lainnya (donasi, sponsorship, usaha dana) dan kas keluar (konsumsi rapat, perlengkapan, santunan, acara).
   - Menghapus transaksi kas secara sinkron (jika transaksi iuran dibatalkan, status iuran bulannya ikut kembali belum lunas).
   - Mengatur nama organisasi, nominal iuran wajib bulanan default, dan mengganti PIN Bendahara.

---

### 3. Arsitektur & Lingkungan Kerja
- **Platform:** Google Apps Script (Web App) + Google Sheets (Database).
- **Saran Arsitektur (Monolith vs Modular):**
  Direkomendasikan menggunakan arsitektur **Monolith (3 berkas pondasi)** agar sangat mudah dipasang (cukup copy-paste ke editor Google Apps Script tanpa perlu banyak file terpisah):
  1. `code.gs` — Backend controller (`doGet`), API manajemen anggota, transaksi kas, iuran, laporan, dan autentikasi PIN via `PropertiesService`.
  2. `setup.gs` — Script inisialisasi Google Sheets otomatis (*Safe Migration*: idempoten, non-destruktif, tidak pernah menimpa data asli, dan mengisi data contoh hanya jika sheet baru dibuat kosong).
  3. `index.html` — Antarmuka responsif HP & PC (HTML + CSS + JS dalam satu berkas), desain Clean & Modern (Anti-AI), ikon SVG minimalis, cache memori klien + Optimistic UI.
- **Keamanan Kredensial:**
  - Tidak ada password/PIN atau secret yang ditulis langsung di kode sumber.
  - PIN Bendahara di-hash menggunakan `SHA-256` di server dan disimpan di `PropertiesService.getScriptProperties()`. Saat aplikasi pertama kali dibuka, Bendahara diminta membuat PIN awal langsung melalui antarmuka.

---

### 4. Alur Kerja Aplikasi (User Flow)
1. **Persiapan Awal (Sekali Saja oleh Pembuat):**
   - Buka Google Sheets baru, masuk ke *Extensions -> Apps Script*, tempel `code.gs`, `setup.gs`, dan `index.html`.
   - Jalankan fungsi `setupDatabase()` di `setup.gs` untuk membuat tab sheet beserta kolom baku secara otomatis.
   - Deploy sebagai *Web App*, lalu bagikan link-nya ke grup muda-mudi.
2. **Alur Anggota (Cek Transparansi):**
   - Buka link aplikasi -> langsung masuk ke halaman **Ringkasan** (melihat 4 kartu metrik utama: Saldo Kas, Pemasukan Bulan Ini, Pengeluaran Bulan Ini, dan Persentase Iuran Lunas).
   - Pindah ke menu **Iuran Anggota** untuk cek status lunas Jan–Des, atau menu **Buku Kas** untuk cek riwayat uang masuk/keluar, atau menu **Laporan** untuk cetak/simpan PDF.
3. **Alur Bendahara (Catat & Kelola):**
   - Klik tombol **Masuk Bendahara** di navbar -> masukkan PIN (jika baru pertama kali pakai, buat PIN Bendahara baru).
   - Tombol aksi pengelola aktif: **+ Catat Iuran**, **+ Kas Masuk/Keluar**, **+ Tambah Anggota**, dan **Pengaturan**.
   - Saat mencatat iuran anggota, Bendahara memilih nama anggota dan mencentang bulan yang dibayar -> sistem otomatis menghitung total nominal, membuat ID unik `KAS-...` dan `IUR-...`, menyimpan ke Google Sheets secara atomik (`LockService`), dan memperbarui tampilan seketika.

---

### 5. Desain Basis Data (Google Sheets)
> **Aturan Penamaan:** Seluruh nama tab sheet menggunakan *PascalCase* tanpa karakter garis bawah (`_`). Pembacaan kolom di backend menggunakan indeks array (`COL`) agar kebal terhadap perubahan teks header manual.

#### A. Sheet `Pengaturan`
Menyimpan konfigurasi umum aplikasi dalam format pasangan Kunci–Nilai.

| Indeks | Kolom | Tipe Data | Contoh Isi |
| :--- | :--- | :--- | :--- |
| 0 (A) | Kunci | Text | `NAMA_ORGANISASI` |
| 1 (B) | Nilai | Text / Number | `Karang Taruna Tunas Muda` |
| 2 (C) | Keterangan | Text | `Nama organisasi yang tampil di header & laporan` |

*Kunci baku yang dibuat saat setup:* `NAMA_ORGANISASI`, `NOMINAL_IURAN_DEFAULT` (misal `20000`), `TAHUN_AKTIF` (misal `2026`), `NAMA_KETUA`, `NAMA_BENDAHARA`.

#### B. Sheet `DataAnggota`
Menyimpan daftar anggota organisasi muda-mudi.

| Indeks | Kolom | Tipe Data | Contoh Isi |
| :--- | :--- | :--- | :--- |
| 0 (A) | IdAnggota | Text (Unik) | `AGT-202612-001` |
| 1 (B) | NamaLengkap | Text | `Budi Santoso` |
| 2 (C) | NoWa | Text | `081234567890` |
| 3 (D) | Jabatan | Text | `Anggota` / `Ketua` / `Sekretaris` |
| 4 (E) | Status | Text | `Aktif` / `Nonaktif` |
| 5 (F) | TanggalGabung | Text (YYYY-MM-DD) | `2026-01-10` |

#### C. Sheet `TransaksiKas`
Menyimpan seluruh arus kas masuk dan kas keluar (Sumber Kebenaran Tunggal Saldo Kas).

| Indeks | Kolom | Tipe Data | Contoh Isi |
| :--- | :--- | :--- | :--- |
| 0 (A) | IdTransaksi | Text (Unik) | `KAS-202612-001` |
| 1 (B) | TanggalTransaksi | Text (YYYY-MM-DD) | `2026-12-15` |
| 2 (C) | Jenis | Text | `Masuk` / `Keluar` |
| 3 (D) | Kategori | Text | `Iuran Anggota` / `Donasi` / `Usaha Dana` / `Kegiatan` / `Operasional` / `Lainnya` |
| 4 (E) | Nominal | Number | `40000` |
| 5 (F) | Keterangan | Text | `Iuran Budi Santoso (Nov, Des 2026)` |
| 6 (G) | RefIuran | Text | `IUR` atau `-` |
| 7 (H) | WaktuInput | Text (WIB) | `2026-12-15 19:20:00` |

#### D. Sheet `CatatanIuran`
Menyimpan status pelunasan iuran per anggota per bulan agar rekap Jan–Des akurat dan bebas bayar ganda.

| Indeks | Kolom | Tipe Data | Contoh Isi |
| :--- | :--- | :--- | :--- |
| 0 (A) | IdIuran | Text (Unik) | `IUR-202612-001` |
| 1 (B) | IdAnggota | Text | `AGT-202612-001` |
| 2 (C) | NamaAnggota | Text | `Budi Santoso` |
| 3 (D) | PeriodeBulan | Text (YYYY-MM) | `2026-12` |
| 4 (E) | Nominal | Number | `20000` |
| 5 (F) | TanggalBayar | Text (YYYY-MM-DD) | `2026-12-15` |
| 6 (G) | IdTransaksiKas | Text | `KAS-202612-001` |
| 7 (H) | WaktuInput | Text (WIB) | `2026-12-15 19:20:00` |

---

### 6. Aturan Validasi & Logika Khusus
1. **Penomoran Kode Unik Otomatis Sekuensial (`MAX + 1` + `LockService`):**
   - Format: `AGT-YYYYMM-XXX`, `KAS-YYYYMM-XXX`, `IUR-YYYYMM-XXX`.
   - Dihitung di backend dengan memindai nomor urut tertinggi pada periode berjalan (bukan `rowCount + 1`), dilindungi `LockService.getScriptLock()` agar aman jika ada input bersamaan.
2. **Konsistensi Akuntansi Kas & Iuran (Anti-Inkonsistensi):**
   - Setiap pembayaran iuran anggota otomatis membuat entri di `CatatanIuran` **dan** 1 entri `Masuk` di `TransaksiKas` yang saling tertaut lewat `IdTransaksiKas`.
   - Validasi Anti-Bayar Ganda: Sistem menolak jika anggota yang sama sudah tercatat lunas pada `PeriodeBulan` (`YYYY-MM`) yang dipilih.
   - Jika Bendahara menghapus transaksi iuran di `TransaksiKas`, backend otomatis menghapus baris terkait di `CatatanIuran` secara bersamaan agar saldo kas dan status lunas anggota tetap 100% sinkron.
3. **Search, Filter & Pagination Murni di Backend:**
   - Pencarian teks, filter jenis/kategori/bulan, dan pemotongan halaman (`limit` & `offset`) dieksekusi di `code.gs`.
4. **Standar GAS & Anti-Distorsi:**
   - Semua pembacaan sheet memakai `getDisplayValues()`; semua penulisan diakhiri `SpreadsheetApp.flush()`; zona waktu `Asia/Jakarta`.
   - Frontend mengecek `typeof google !== 'undefined' && google.script && google.script.run` (Safe Preview Mode).
   - Tanpa nested template literals di scriptlet HTML; setiap tombol aksi memakai `data-id` dan failure handler (anti-tombol macet); notifikasi memakai modal & toast kustom (tanpa `alert()`/`confirm()`).
5. **Caching & Optimistic UI:**
   - Perpindahan antar tab menu membaca cache memori di browser agar instan (0 detik), dengan invalidasi otomatis saat ada penambahan/perubahan/hapus data serta tombol **Refresh Data**.

---

### 7. Rencana Antarmuka (UI/UX Clean & Modern — Anti-AI)
- **Gaya Visual:** Palet Slate/Zinc & Deep Navy profesional dengan aksen Emerald lembut untuk kas masuk/lunas dan Rose lembut untuk kas keluar/belum bayar. Ikon 100% SVG garis minimalis seragam, tanpa emoji berlebihan, tanpa gradasi neon.
- **Identitas Pembuat (Footer):** Menampilkan keterangan rapi *"Aplikasi dibuat by Wisnu"* pada bagian footer antarmuka aplikasi serta di catatan kaki lembar cetak/PDF laporan bulanan.
- **Navigasi Responsif (Mobile-Friendly First):**
  - Bilah navigasi atas menampilkan menu esensial (**Ringkasan**, **Buku Kas**, **Iuran**) plus tombol **"Lainnya"** di sebelah kanan (membuka drawer/dropdown rapi berisi **Data Anggota**, **Laporan PDF**, **Pengaturan**, dan tombol **Mode Bendahara**).
- **Komponen Halaman:**
  1. **Ringkasan:** Grid 2–3 kolom (4 kartu metrik: Saldo Kas Saat Ini, Pemasukan Bulan Ini, Pengeluaran Bulan Ini, Status Iuran Bulan Ini) + daftar 5 mutasi terakhir.
  2. **Buku Kas:** Kolom cari, filter Jenis (Semua/Masuk/Keluar) & Bulan, tabel responsif fluid typography dengan baris gendut rapi (nominal & tanggal tidak terpotong `...`), pagination Sebelumnya/Berikutnya, tombol **+ Catat Transaksi** (Bendahara).
  3. **Iuran Anggota:** Filter Tahun (misal 2026), cari nama anggota, tabel status 12 bulan (Jan–Des) dengan badge ringkas `Lunas` / `-`, tombol **+ Catat Iuran** (Bendahara) dengan modal checklist multi-bulan.
  4. **Data Anggota:** Cari nama/jabatan, filter status Aktif/Nonaktif, pagination, tombol **+ Tambah Anggota**, edit & ubah status (Bendahara).
  5. **Laporan Bulanan & Cetak PDF:** Pemilih Bulan & Tahun, tampilan lembar laporan formal (Kop Nama Organisasi, Saldo Awal Bulan, Rincian Pemasukan per Kategori, Rincian Pengeluaran per Kategori, Saldo Akhir Bulan, Daftar Anggota Lunas & Belum Bayar di bulan tersebut), serta tombol **Cetak / Simpan PDF** (`window.print()` dengan CSS `@media print` khusus yang rapi).
  6. **Pengaturan (Bendahara):** Form ubah Nama Organisasi, Nominal Iuran Default, Tahun Aktif, Nama Ketua & Bendahara, serta Ubah PIN Bendahara.

---

### 8. Kriteria Pengujian
- [ ] `setupDatabase()` berhasil membuat 4 sheet (`Pengaturan`, `DataAnggota`, `TransaksiKas`, `CatatanIuran`) tanpa garis bawah (`_`) dan mengisi data awal jika masih kosong.
- [ ] Menjalankan `setupDatabase()` ulang saat data riil sudah ada tidak menghapus atau menimpa data pengguna.
- [ ] Aplikasi dapat dibuka sebagai Anggota tanpa login dan menampilkan saldo serta status iuran secara akurat.
- [ ] Pembuatan PIN Bendahara pertama kali dan login PIN bekerja, serta PIN tersimpan aman di `PropertiesService`.
- [ ] Input pembayaran iuran 2 bulan sekaligus otomatis menambah saldo kas dan menandai kedua bulan lunas; mencoba bayar bulan yang sama lagi ditolak sistem.
- [ ] Menghapus transaksi iuran dari Buku Kas otomatis mengembalikan status bulan terkait menjadi belum bayar.
- [ ] Pencarian, filter, dan pagination Buku Kas & Data Anggota berjalan lancar tanpa memotong teks penting.
- [ ] Halaman Laporan Bulanan dapat dicetak / disimpan ke PDF dengan tata letak bersih tanpa tombol navigasi ikut tercetak.

---
## ZONA BAWAH: MASTER CONTEXT & LOGIKA SISTEM TERKINI (LIVING CONTEXT)

### 1. Status Arsitektur & Lingkungan Aktif
- **Status Saat Ini:** Lapisan runtime Vercel telah dibuat; belum dikonfigurasi atau dideploy ke akun pengguna dan belum disambungkan ke spreadsheet produksi.
- **Arsitektur Target:** UI statis disajikan dari `public/index.html`; API Node.js Vercel menjalankan aturan bisnis lama dari `code.gs` pada snapshot request melalui adaptor dan Google Sheets API. `code.gs` dan `setup.gs` dipertahankan sebagai sumber domain/arsip; runtime GAS bukan backend Vercel.
- **Database bisnis:** Google Sheets (`Pengaturan`, `DataAnggota`, `TransaksiKas`, `CatatanIuran`, `Kategori`). Redis digunakan hanya untuk PIN hash scrypt, sesi, rate limiting, gate tulis, dan jurnal idempotensi.
- **Penulisan:** Nonaktif secara default (`ENABLE_WRITES=false`). Operasi yang diaktifkan memakai gate Redis global tanpa TTL dan `batchUpdate` Sheets. Hasil timeout/ambigu membuat gate tetap tertutup sampai rekonsiliasi operator; Sheets bukan database transaksional.
- **Antarmuka:** Sidebar Minimalis Modern; semua menu lama terhubung ke `/api/rpc`; sesi cookie HttpOnly/Secure, tanpa PIN disimpan di browser.
- **Keamanan PIN:** Hash scrypt ber-salt unik disimpan di Redis; hash PIN lama Script Properties tidak diimpor. Perubahan PIN membatalkan sesi lama.
- **Verifikasi lokal:** `npm run check`, `npm test` (10 tes snapshot/mock), `npm run build` lulus pada Node 26.13.1 lokal. Termasuk regresi endpoint `spreadsheets.get` dan lima parameter rentang terpisah. Target Vercel Node 24, integrasi nyata, browser, konkurensi runtime, dan deployment belum diverifikasi.
- **Kontrak sel Sheets:** Nominal berupa angka Rupiah bulat; adaptor membaca angka mentah dan teks terformat lainnya. Tanggal/periode/waktu harus berupa teks baku, bukan sel tanggal serial Sheets. ID/nomor WhatsApp berupa teks. Periksa dan sesuaikan salinan uji sesuai [panduan pemasangan](DEPLOY.md:7) sebelum produksi.
- **Batas implementasi terhadap rencana:** Gate memakai kunci persisten tanpa TTL (bukan lease yang diperpanjang), untuk menghentikan penulisan setelah hasil ambigu. ID tetap MAX+1 dari baris yang masih ada, belum memakai counter historis permanen; penghapusan nomor tertinggi bisa menyebabkan pemakaian ulang. Pagination berjalan di server atas snapshot penuh, bukan kueri terbatas di Sheets. Counter anti-pemakaian-ulang dan optimasi pembacaan belum diterapkan; jangan menganggap seluruh kriteria penerimaan produksi telah terpenuhi.

### 2. Skema Kolom Database Terkini (`COL` Index Mapping)
- **`Pengaturan`:** `0: Kunci`, `1: Nilai`, `2: Keterangan`
- **`DataAnggota`:** `0: IdAnggota`, `1: NamaLengkap`, `2: NoWa`, `3: Jabatan`, `4: Status`, `5: TanggalGabung`
- **`TransaksiKas`:** `0: IdTransaksi`, `1: TanggalTransaksi`, `2: Jenis`, `3: Kategori`, `4: Nominal`, `5: Keterangan`, `6: RefIuran`, `7: WaktuInput`
- **`CatatanIuran`:** `0: IdIuran`, `1: IdAnggota`, `2: NamaAnggota`, `3: PeriodeBulan`, `4: Nominal`, `5: TanggalBayar`, `6: IdTransaksiKas`, `7: WaktuInput`
- **`Kategori`:** `0: IdKategori`, `1: NamaKategori`, `2: Tipe` (`Pemasukan` / `Pengeluaran`), `3: Keterangan`

### 3. Logika Bisnis & Formula Hitung Terkini
- **Saldo Kas Saat Ini:** `SUM(TransaksiKas[Nominal] where Jenis == 'Masuk') - SUM(TransaksiKas[Nominal] where Jenis == 'Keluar')`.
- **Akumulasi Total Masuk & Keluar:** Total kumulatif seluruh transaksi `Masuk` dan `Keluar` sepanjang waktu (`totalMasukAll`, `totalKeluarAll`).
- **Saldo Berjalan (*Running Balance*) Pemasukan & Pengeluaran:** Dihitung kronologis dari transaksi terlama ke terbaru (`saldoSetelah`) sebelum filter, sorting, dan pagination diterapkan.
- **Master Kategori Dinamis & Proteksi:** Kategori dimuat dinamis dari sheet `Kategori`. Pengubahan nama kategori otomatis menyinkronkan label di `TransaksiKas`; kategori sistem `Iuran Anggota` serta kategori yang sudah dipakai di transaksi dilindungi dari penghapusan.
- **Edit Transaksi Kas Aman:** Transaksi non-iuran dapat diubah penuh (`tanggal`, `kategori`, `nominal`, `keterangan`). Transaksi bertaut iuran (`RefIuran == 'IUR'`) hanya boleh diubah `tanggal` dan `keterangan` agar sinkronisasi `CatatanIuran` tidak selisih.
- **Akumulasi Iuran per Bulan & Sepanjang Masa:** `monthlyTotals['01'..'12']` menjumlahkan nominal dan jumlah lunas per bulan untuk anggota yang tampil di tahun aktif, ditambah `totalIuranAllTime` untuk seluruh tahun.
- **Laporan Rentang Tanggal & Rekapitulasi:**
  - *Laporan Pemasukan / Pengeluaran:* Filter `tanggalAwal` s/d `tanggalAkhir` + `kategori`.
  - *Laporan Rekapitulasi:* Menghitung `saldoAwal` (`tanggal < tanggalAwal`), `totalMasuk`, `totalKeluar`, `saldoAkhir`, Akumulasi Tahun Berjalan (`ytdMasuk`, `ytdKeluar`, `ytdNet`), serta status iuran bulan referensi `tanggalAkhir`.
- **Tingkat Kelunasan Iuran Bulan Berjalan:** `(Jumlah Anggota Aktif yang memiliki CatatanIuran pada YYYY-MM / Total Anggota Aktif) * 100%`.
- **Sinkronisasi Kas & Iuran:** Setiap pembayaran iuran menulis ke `TransaksiKas` dan `CatatanIuran` dengan kunci tautan `IdTransaksiKas`. Penghapusan `TransaksiKas` yang bertaut `RefIuran == 'IUR'` wajib menghapus baris `CatatanIuran` dengan `IdTransaksiKas` yang sama.

### 4. Log Pembaruan Resmi
- `2026-12-15`: Penyusunan draf awal Blueprint Produk (`prd.md`) aplikasi **KasMuda** hasil wawancara ZettBOT.
- `2026-12-15`: Penambahan identitas kredit *"Aplikasi dibuat by Wisnu"* pada footer tampilan aplikasi dan lembar laporan PDF.
- `2026-12-15`: Implementasi penuh 3 berkas Monolith Google Apps Script (`setup.gs`, `code.gs`, `index.html`) sesuai blueprint yang disetujui.
- `2026-12-15`: Penambahan fitur **Akumulasi Lintas-Modul** (kartu Akumulasi Masuk/Keluar, Saldo Berjalan, Total Akumulasi per Bulan & Sepanjang Masa, serta Akumulasi Tahun Berjalan).
- `2026-12-18`: Transformasi antarmuka menjadi **Sidebar Minimalis Modern**, pemisahan menu **Pemasukan & Pengeluaran**, tombol aksi **Detail/Edit/Hapus**, sheet & menu **Kategori** dinamis, kontrol tabel (limit 10/25/50, sort, pagination bernomor), 3 menu laporan berbasis rentang tanggal (**Laporan Pemasukan**, **Laporan Pengeluaran**, **Laporan Rekapitulasi**), serta kolom konfirmasi PIN baru.
- `2026-12-19`: Penambahan runtime Vercel + Google Sheets API, adaptor snapshot untuk domain GAS lama, sesi PIN scrypt/Redis, gate mutasi persisten dan jurnal idempotensi. Belum diuji pada Google Sheets atau akun Vercel pengguna; mutasi tetap nonaktif sampai integrasi dan deploy uji diverifikasi.
