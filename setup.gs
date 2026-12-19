/**
 * setup.gs — Inisialisasi & Safe Migration Database Google Sheets (KasMuda)
 *
 * Aturan Wajib:
 * - Idempoten & Non-Destruktif: aman dijalankan berulang kali saat ada pembaruan.
 * - Tidak pernah menghapus atau membersihkan sheet yang sudah ada.
 * - Penambahan kolom baru selalu ditempatkan di posisi paling kanan.
 * - Nama tab sheet dilarang menggunakan karakter underscore (_).
 * - Data contoh (dummy) hanya diisi jika sheet benar-benar baru dibuat/kosong.
 */

var SHEET_NAMES = {
  PENGATURAN: 'Pengaturan',
  ANGGOTA: 'DataAnggota',
  KAS: 'TransaksiKas',
  IURAN: 'CatatanIuran',
  KATEGORI: 'Kategori'
};

/**
 * Jalankan fungsi ini satu kali di editor Google Apps Script
 * untuk menyiapkan seluruh tab sheet dan header baku secara otomatis.
 */
function setupDatabase() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Spreadsheet aktif tidak ditemukan. Pastikan script terhubung ke Google Sheets.');
  }

  var nowWib = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss');
  var currentYear = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy');
  var currentYm = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM');
  var currentYmCompact = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyyMM');
  var todayDate = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');

  // 1. Sheet Pengaturan
  var isPengaturanBaru = ensureSheetWithHeaders_(
    ss,
    SHEET_NAMES.PENGATURAN,
    ['Kunci', 'Nilai', 'Keterangan']
  );
  if (isPengaturanBaru) {
    var defaultPengaturan = [
      ['NAMA_ORGANISASI', 'Karang Taruna Muda Mandiri', 'Nama organisasi yang tampil di header aplikasi dan kop laporan'],
      ['NOMINAL_IURAN_DEFAULT', 20000, 'Nominal iuran wajib bulanan per anggota (Rupiah)'],
      ['TAHUN_AKTIF', currentYear, 'Tahun buku utama yang ditampilkan pada matriks iuran'],
      ['NAMA_KETUA', 'Rizky Pratama', 'Nama Ketua organisasi untuk tanda tangan laporan PDF'],
      ['NAMA_BENDAHARA', 'Wisnu Saputra', 'Nama Bendahara untuk tanda tangan laporan PDF']
    ];
    var shPengaturan = ss.getSheetByName(SHEET_NAMES.PENGATURAN);
    shPengaturan.getRange(2, 1, defaultPengaturan.length, 3).setValues(defaultPengaturan);
  }

  // 2. Sheet DataAnggota
  var isAnggotaBaru = ensureSheetWithHeaders_(
    ss,
    SHEET_NAMES.ANGGOTA,
    ['IdAnggota', 'NamaLengkap', 'NoWa', 'Jabatan', 'Status', 'TanggalGabung']
  );
  if (isAnggotaBaru) {
    var sampleAnggota = [
      ['AGT-' + currentYmCompact + '-001', 'Rizky Pratama', '081234567801', 'Ketua', 'Aktif', todayDate],
      ['AGT-' + currentYmCompact + '-002', 'Wisnu Saputra', '081234567802', 'Bendahara', 'Aktif', todayDate],
      ['AGT-' + currentYmCompact + '-003', 'Nadia Putri', '081234567803', 'Sekretaris', 'Aktif', todayDate],
      ['AGT-' + currentYmCompact + '-004', 'Dimas Anggara', '081234567804', 'Anggota', 'Aktif', todayDate],
      ['AGT-' + currentYmCompact + '-005', 'Siti Rahma', '081234567805', 'Anggota', 'Aktif', todayDate]
    ];
    var shAnggota = ss.getSheetByName(SHEET_NAMES.ANGGOTA);
    shAnggota.getRange(2, 1, sampleAnggota.length, 6).setValues(sampleAnggota);
  }

  // 3. Sheet TransaksiKas
  var isKasBaru = ensureSheetWithHeaders_(
    ss,
    SHEET_NAMES.KAS,
    ['IdTransaksi', 'TanggalTransaksi', 'Jenis', 'Kategori', 'Nominal', 'Keterangan', 'RefIuran', 'WaktuInput']
  );

  // 4. Sheet CatatanIuran
  var isIuranBaru = ensureSheetWithHeaders_(
    ss,
    SHEET_NAMES.IURAN,
    ['IdIuran', 'IdAnggota', 'NamaAnggota', 'PeriodeBulan', 'Nominal', 'TanggalBayar', 'IdTransaksiKas', 'WaktuInput']
  );

  // Isi contoh transaksi awal hanya jika kedua sheet transaksi & iuran baru dibuat kosong
  if (isKasBaru && isIuranBaru) {
    var idKas1 = 'KAS-' + currentYmCompact + '-001';
    var idKas2 = 'KAS-' + currentYmCompact + '-002';
    var idKas3 = 'KAS-' + currentYmCompact + '-003';

    var sampleKas = [
      [idKas1, todayDate, 'Masuk', 'Iuran Anggota', 20000, 'Iuran Rizky Pratama (' + currentYm + ')', 'IUR', nowWib],
      [idKas2, todayDate, 'Masuk', 'Donasi', 150000, 'Donasi warga untuk kas kegiatan pemuda', '-', nowWib],
      [idKas3, todayDate, 'Keluar', 'Operasional', 45000, 'Konsumsi rapat koordinasi bulanan', '-', nowWib]
    ];
    var shKas = ss.getSheetByName(SHEET_NAMES.KAS);
    shKas.getRange(2, 1, sampleKas.length, 8).setValues(sampleKas);

    var sampleIuran = [
      ['IUR-' + currentYmCompact + '-001', 'AGT-' + currentYmCompact + '-001', 'Rizky Pratama', currentYm, 20000, todayDate, idKas1, nowWib]
    ];
    var shIuran = ss.getSheetByName(SHEET_NAMES.IURAN);
    shIuran.getRange(2, 1, sampleIuran.length, 8).setValues(sampleIuran);
  }

  // 5. Sheet Kategori (Referensi Kategori Pemasukan & Pengeluaran)
  var isKategoriBaru = ensureSheetWithHeaders_(
    ss,
    SHEET_NAMES.KATEGORI,
    ['IdKategori', 'NamaKategori', 'Tipe', 'Keterangan']
  );
  if (isKategoriBaru) {
    var defaultKategori = [
      ['KAT-' + currentYmCompact + '-001', 'Iuran Anggota', 'Pemasukan', 'Kategori sistem untuk pembayaran iuran bulanan'],
      ['KAT-' + currentYmCompact + '-002', 'Donasi', 'Pemasukan', 'Sumbangan atau donasi warga/sponsor'],
      ['KAT-' + currentYmCompact + '-003', 'Usaha Dana', 'Pemasukan', 'Pemasukan dari bazar, jualan, atau usaha dana'],
      ['KAT-' + currentYmCompact + '-004', 'Saldo Awal', 'Pemasukan', 'Pindahan saldo kas dari periode sebelumnya'],
      ['KAT-' + currentYmCompact + '-005', 'Lainnya', 'Pemasukan', 'Pemasukan lain-lain di luar kategori utama'],
      ['KAT-' + currentYmCompact + '-006', 'Kegiatan', 'Pengeluaran', 'Biaya pelaksanaan acara atau program muda-mudi'],
      ['KAT-' + currentYmCompact + '-007', 'Operasional', 'Pengeluaran', 'Pengeluaran operasional rutin organisasi'],
      ['KAT-' + currentYmCompact + '-008', 'Konsumsi Rapat', 'Pengeluaran', 'Makan dan minum saat rapat atau kerja bakti'],
      ['KAT-' + currentYmCompact + '-009', 'Perlengkapan', 'Pengeluaran', 'Pembelian alat, banner, dan inventaris'],
      ['KAT-' + currentYmCompact + '-010', 'Santunan', 'Pengeluaran', 'Dana sosial atau santunan warga/anggota'],
      ['KAT-' + currentYmCompact + '-011', 'Lainnya', 'Pengeluaran', 'Pengeluaran lain-lain di luar kategori utama']
    ];
    var shKategori = ss.getSheetByName(SHEET_NAMES.KATEGORI);
    shKategori.getRange(2, 1, defaultKategori.length, 4).setValues(defaultKategori);
  }

  SpreadsheetApp.flush();
  return 'Setup database KasMuda berhasil dijalankan secara aman.';
}

/**
 * Memastikan tab sheet tersedia dan seluruh header baku terpasang.
 * Jika sheet sudah ada, header yang belum ada ditambahkan di paling kanan
 * tanpa menghapus atau menggeser data yang sudah ada.
 *
 * @param {Spreadsheet} ss
 * @param {string} sheetName
 * @param {string[]} expectedHeaders
 * @return {boolean} true jika sheet baru/kosong dan boleh diisi data contoh awal
 */
function ensureSheetWithHeaders_(ss, sheetName, expectedHeaders) {
  var sheet = ss.getSheetByName(sheetName);
  var isFreshEmpty = false;

  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    isFreshEmpty = true;
  }

  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();

  if (lastRow === 0 || lastCol === 0) {
    sheet.getRange(1, 1, 1, expectedHeaders.length).setValues([expectedHeaders]);
    formatHeaderRow_(sheet, expectedHeaders.length);
    sheet.setFrozenRows(1);
    return true;
  }

  // Sinkronisasi kolom baru di paling kanan tanpa mengubah kolom lama
  var existingHeaders = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  var existingSet = {};
  for (var i = 0; i < existingHeaders.length; i++) {
    var key = String(existingHeaders[i]).trim();
    if (key) {
      existingSet[key.toLowerCase()] = true;
    }
  }

  var missingHeaders = [];
  for (var j = 0; j < expectedHeaders.length; j++) {
    if (!existingSet[expectedHeaders[j].toLowerCase()]) {
      missingHeaders.push(expectedHeaders[j]);
    }
  }

  if (missingHeaders.length > 0) {
    sheet.getRange(1, lastCol + 1, 1, missingHeaders.length).setValues([missingHeaders]);
    formatHeaderRow_(sheet, lastCol + missingHeaders.length);
  }

  if (lastRow <= 1 && isFreshEmpty) {
    return true;
  }
  return lastRow <= 1;
}

/**
 * Merapikan tampilan baris header di Google Sheets.
 *
 * @param {Sheet} sheet
 * @param {number} colCount
 */
function formatHeaderRow_(sheet, colCount) {
  var headerRange = sheet.getRange(1, 1, 1, colCount);
  headerRange.setFontWeight('bold');
  headerRange.setBackground('#0F172A');
  headerRange.setFontColor('#FFFFFF');
}
