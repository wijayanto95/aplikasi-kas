# Panduan pemasangan KasMuda di Vercel

## Status dan batas verifikasi

Implementasi Vercel sudah tersedia; belum terhubung ke akun Google, Redis, atau Vercel milik pengguna. Pengujian lokal menggunakan snapshot dan layanan tiruan, bukan spreadsheet produksi. Uji integrasi, konkurensi lintas fungsi, timeout nyata, dan pemeriksaan tampilan pada salinan data wajib dilakukan sebelum produksi. Jangan menganggap hasil tes lokal sebagai bukti sistem sudah siap menerima uang produksi.

## 1. Siapkan salinan data

1. Cadangkan spreadsheet dan buat salinan khusus pengujian.
2. Salinan harus memiliki lima tab beserta header: Pengaturan, DataAnggota, TransaksiKas, CatatanIuran, Kategori. Urutan kolom tetap seperti aplikasi lama; jangan memindahkan kolom.
3. Jangan menjalankan setup yang menambahkan sampel ke spreadsheet produksi. Aplikasi Vercel tidak membuat tab maupun data contoh secara otomatis.
4. Nominal harus disimpan sebagai angka Rupiah bulat, bukan teks mata uang atau formula. Adaptor membaca nilai angka mentah sehingga format tampilan seperti Rp20.000 tidak mengubah nominal. Tanggal transaksi wajib berupa teks YYYY-MM-DD, periode iuran teks YYYY-MM, dan waktu input teks YYYY-MM-DD HH:mm:ss (Asia/Jakarta). Sel bertipe tanggal asli Sheets menyimpan angka serial dan belum didukung adaptor ini; pada salinan uji, ubah menjadi teks yang benar sebelum dipakai. ID dan nomor WhatsApp harus berupa teks agar nol awal tidak hilang. Jangan mengubah tipe data produksi tanpa cadangan dan pemeriksaan hasil.

## 2. Siapkan akses Google

1. Di Google Cloud, aktifkan Google Sheets API dan buat service account khusus aplikasi.
2. Buat kunci service account dan simpan secara aman. Jangan masukkan berkas kunci ke repositori atau chat.
3. Bagikan hanya spreadsheet yang diperlukan ke email service account dengan peran Editor. Jangan gunakan Publish to web.
4. Ambil ID spreadsheet dari alamatnya. Salin email dan private key service account ke secrets Vercel.

## 3. Siapkan penyimpanan operasional

Buat Redis terkelola yang mendukung Upstash REST API. Redis dipakai untuk PIN yang di-hash, sesi, rate limit, gate penulisan, dan jurnal permintaan; data bisnis tetap di Sheets. Gunakan penyimpanan tanpa eviction untuk key permanen, pantau kapasitas, dan jangan memakai Redis sementara yang rutin dikosongkan. Hilangnya key PIN/gate/jurnal memerlukan pemeriksaan operator sebelum penulisan dibuka kembali. Preview dan produksi wajib menggunakan spreadsheet serta Redis terpisah.

## 4. Impor ke Vercel

1. Unggah proyek ini ke repositori Git privat, tanpa secrets.
2. Import repositori ke Vercel, pilih framework Other, Node.js 24.x. Konfigurasi build dan output sudah disediakan di [vercel.json](vercel.json).
3. Isi semua variabel yang tercantum di [.env.example](.env.example) melalui Project Settings > Environment Variables. Alamat aplikasi harus berupa origin HTTPS persis, tanpa garis miring akhir. Jangan gunakan awalan publik untuk secrets.
4. Biarkan penulisan nonaktif saat pemasangan pertama. Jika domain awal belum diketahui, lakukan deployment baca-saja, tentukan alamat tetap, lalu atur origin dan redeploy.
5. Kode pemasangan awal harus acak dan panjang, minimal 32 karakter. Kode ini diperlukan saat membuat PIN pertama, sehingga pengunjung umum tidak dapat mengambil alih akun yang belum diinisialisasi.
6. Login Bendahara memakai PIN baru; hash Script Properties GAS lama tidak diimpor. Gunakan PIN 8 digit yang tidak mudah ditebak. Sesi berlaku empat jam; perubahan PIN menonaktifkan sesi lama. Cookie hanya bekerja melalui HTTPS.
7. Setelah pengujian pada salinan, hentikan Web App GAS, trigger, bot, dan semua penulis lain. Larang edit manual selama operasi. Baru aktifkan penulisan pada deployment yang sudah ditetapkan.

Frontend, fungsi API, dan sumber domain sama-sama di Vercel. [code.gs](code.gs) tetap tidak diubah dan dibundel sebagai sumber aturan bisnis yang dijalankan pada snapshot per permintaan melalui adaptor Node; tidak ada panggilan runtime ke Apps Script. [setup.gs](setup.gs) hanya arsip. Jangan menghapus atau mengubah sumber domain tanpa menjalankan regresi.

## 5. Checklist sebelum menerima pencatatan produksi

- Cocokkan saldo, anggota, kategori, dan iuran terhadap aplikasi lama.
- Buka Dashboard, Pemasukan, Pengeluaran, Iuran, Kategori, Data Anggota, Pengaturan, dan ketiga laporan; periksa cetak PDF dan layar HP.
- Uji login salah, logout, refresh halaman, sesi berakhir, ganti PIN, dan penolakan mutasi tanpa sesi.
- Uji tambah/edit/hapus kas, iuran beberapa bulan, penolakan bayar ganda, dan hapus kas iuran yang mengembalikan status bulan.
- Kirim dua pembayaran bersamaan untuk anggota/bulan sama dari dua sesi. Hanya satu boleh sukses; yang lain dapat menerima status terkunci dan harus memuat ulang data.
- Simulasikan koneksi terputus saat commit. Pastikan gate tetap tertutup dan tidak ada pengulangan otomatis batch.
- Periksa ID MAX+1 setelah ada baris dihapus, tanggal WIB, kategori sistem, filter, sort, pagination, cache dan tombol refresh. Nomor mengikuti nilai terbesar yang masih ada, bukan counter historis permanen: menghapus nomor tertinggi dapat membuatnya dipakai ulang. Jangan mengandalkan ID ini sebagai nomor audit yang tidak pernah berulang; kebutuhan tersebut memerlukan pengembangan counter persisten sebelum produksi.
- Matriks iuran dan laporan cetak masih mengambil seluruh hasil terfilter seperti versi lama; daftar anggota/kas/kategori memakai pagination backend. Google Sheets dibaca sebagai snapshot baris penuh dan logika domain lama berjalan di atas snapshot server-side; ini menjaga kompatibilitas namun bukan pagination basis data. Sheets tidak cocok untuk volume sangat besar; ukur kuota dan latensi pada volume nyata.

## 6. Pemulihan timeout dan gate terkunci

Gate penulisan bersifat permanen, sengaja tanpa masa kedaluwarsa. Lease berjangka saja tidak dapat mencegah permintaan Sheets yang terlambat menulis setelah lock habis. Satu kegagalan ambigu akan menghentikan seluruh mutasi sampai diperiksa, bukan merisikokan duplikasi. Redis tidak membuat Sheets menjadi database transaksional.

1. Nonaktifkan penulisan dan hentikan semua deployment/penulis. Tunggu seluruh fungsi dan permintaan tertunda benar-benar berhenti. Jangan langsung menghapus gate.
2. Catat ID permintaan dari pesan kesalahan. Di konsol Redis, key diberi namespace kasmuda, ID spreadsheet, lalu operation dan ID permintaan. Jurnal pending menyimpan batch persis serta pratinjau hasil; jangan membocorkannya karena dapat berisi data anggota.
3. Bandingkan seluruh sel/baris yang disentuh terhadap cadangan dan Sheets. Satu spreadsheets.batchUpdate memuat semua perubahan terkait dalam satu permintaan; ini tidak membuat rangkaian baca-validasi-tulis menjadi transaksi database.
4. Jika terbukti committed, simpan jurnal completed dengan fingerprint yang sama dan hasil dari resultPreview sebagai result. Jika terbukti tidak committed, arsipkan bukti lalu hapus jurnal pending. Jangan kirim ulang batch secara buta, khususnya batch hapus baris.
5. Jika belum dapat dibuktikan, biarkan aplikasi baca-saja. Pulihkan dari cadangan hanya setelah rekonsiliasi semua operasi terkait.
6. Setelah pasti tidak ada proses lama, lepaskan key writegate secara manual dan buka penulisan. ID permintaan completed disimpan permanen untuk mencegah replay; jangan menghapusnya tanpa kebijakan arsip yang aman.

Identitas retry formulir dipertahankan di memori tab selama tab terbuka. Setelah reload/perangkat berganti, jangan membuat pencatatan pengganti sebelum melihat hasil pada Sheets/jurnal. Gate pending tetap menjadi pengaman global untuk hasil ambigu di sisi server.

## 7. Pemeriksaan tanpa server lokal

Skrip check memvalidasi sintaks; skrip test menjalankan regresi tanpa akun produksi; skrip build menyalin hanya HTML ke output publik. Jalankan melalui npm sesuai [package.json](package.json). Runtime lokal yang tersedia saat implementasi adalah Node 26; target Vercel Node 24 perlu diverifikasi pada deployment uji. Tidak ada deployment atau browser yang dijalankan otomatis.

Untuk rollback, tutup penulisan Vercel, tunggu proses selesai, rekonsiliasi dan cadangkan data terbaru, baru hidupkan kembali satu penulis GAS. HTML root telah memakai API Vercel; gunakan versi HTML GAS dari cadangan/Git sebelum migrasi jika kembali ke GAS. Jangan mengaktifkan kedua backend sebagai penulis bersamaan.
