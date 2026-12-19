/**
 * code.gs — Backend Controller & API Google Apps Script (KasMuda)
 *
 * Standar Rekayasa:
 * - Index-Based Column Mapping (COL_*): tidak bergantung pada teks header.
 * - getDisplayValues() untuk seluruh pembacaan sheet (anti-distorsi timezone).
 * - SpreadsheetApp.flush() setelah setiap operasi penulisan data.
 * - LockService.getScriptLock() pada mutasi & generator ID sekuensial (MAX + 1).
 * - Search, Filter & Pagination dieksekusi murni di backend.
 * - PIN Bendahara di-hash SHA-256 dan disimpan di Script Properties.
 */

var DB_TABS = {
  PENGATURAN: 'Pengaturan',
  ANGGOTA: 'DataAnggota',
  KAS: 'TransaksiKas',
  IURAN: 'CatatanIuran',
  KATEGORI: 'Kategori'
};

var COL_PENGATURAN = {
  KUNCI: 0,
  NILAI: 1,
  KETERANGAN: 2
};

var COL_ANGGOTA = {
  ID: 0,
  NAMA: 1,
  NO_WA: 2,
  JABATAN: 3,
  STATUS: 4,
  TANGGAL_GABUNG: 5
};

var COL_KAS = {
  ID: 0,
  TANGGAL: 1,
  JENIS: 2,
  KATEGORI: 3,
  NOMINAL: 4,
  KETERANGAN: 5,
  REF_IURAN: 6,
  WAKTU_INPUT: 7
};

var COL_IURAN = {
  ID: 0,
  ID_ANGGOTA: 1,
  NAMA_ANGGOTA: 2,
  PERIODE_BULAN: 3,
  NOMINAL: 4,
  TANGGAL_BAYAR: 5,
  ID_TRANSAKSI_KAS: 6,
  WAKTU_INPUT: 7
};

var COL_KATEGORI = {
  ID: 0,
  NAMA: 1,
  TIPE: 2,
  KETERANGAN: 3
};

var PROP_PIN_HASH = 'BENDAHARA_PIN_HASH';
var VALID_JENIS_KAS = ['Masuk', 'Keluar'];
var VALID_TIPE_KATEGORI = ['Pemasukan', 'Pengeluaran'];
var VALID_STATUS_ANGGOTA = ['Aktif', 'Nonaktif'];

/**
 * Entry point Web App Google Apps Script.
 */
function doGet() {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('KasMuda — Kas & Iuran Organisasi Muda-Mudi')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ============================================================================
// BOOTSTRAP, PENGATURAN & AUTENTIKASI PIN BENDAHARA
// ============================================================================

/**
 * Mengambil konfigurasi awal, status PIN Bendahara, dan ringkasan dashboard.
 * Jika database belum pernah di-setup, otomatis menjalankan setupDatabase().
 */
function getAppBootstrap() {
  ensureDatabaseInitialized_();
  var settings = readSettingsMap_();
  var hasPin = hasBendaharaPin_();
  var summary = computeDashboardSummary_(settings);
  var nextIds = {
    anggota: generateNextIdPreview_(DB_TABS.ANGGOTA, COL_ANGGOTA.ID, 'AGT'),
    kas: generateNextIdPreview_(DB_TABS.KAS, COL_KAS.ID, 'KAS'),
    iuran: generateNextIdPreview_(DB_TABS.IURAN, COL_IURAN.ID, 'IUR'),
    kategori: generateNextIdPreview_(DB_TABS.KATEGORI, COL_KATEGORI.ID, 'KAT')
  };

  return {
    settings: settings,
    hasPin: hasPin,
    summary: summary,
    nextIds: nextIds,
    kategoriOptions: readKategoriOptionsMap_(),
    serverMonth: Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM'),
    serverDate: Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd')
  };
}

/**
 * Menetapkan PIN Bendahara pertama kali (hanya bisa jika PIN belum pernah dibuat).
 */
function setupInitialPin(rawPin) {
  var pin = normalizePin_(rawPin);
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    if (hasBendaharaPin_()) {
      throw new Error('PIN Bendahara sudah pernah dibuat. Silakan login dengan PIN yang ada.');
    }
    var hash = hashPin_(pin);
    PropertiesService.getScriptProperties().setProperty(PROP_PIN_HASH, hash);
    return { ok: true, message: 'PIN Bendahara berhasil dibuat. Mode Bendahara aktif.' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Memverifikasi PIN Bendahara untuk membuka mode pengelola.
 */
function verifyBendaharaPin(rawPin) {
  if (!hasBendaharaPin_()) {
    throw new Error('PIN Bendahara belum dibuat. Silakan buat PIN terlebih dahulu.');
  }
  assertValidPin_(rawPin);
  return { ok: true, message: 'Mode Bendahara aktif.' };
}

/**
 * Mengubah PIN Bendahara (wajib verifikasi PIN lama).
 */
function changeBendaharaPin(payload) {
  if (!payload) {
    throw new Error('Data permintaan tidak valid.');
  }
  assertValidPin_(payload.oldPin);
  var newPin = normalizePin_(payload.newPin);

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    PropertiesService.getScriptProperties().setProperty(PROP_PIN_HASH, hashPin_(newPin));
    return { ok: true, message: 'PIN Bendahara berhasil diperbarui.' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Menyimpan perubahan pengaturan organisasi (khusus Bendahara).
 */
function savePengaturan(payload) {
  if (!payload) {
    throw new Error('Data pengaturan tidak valid.');
  }
  assertValidPin_(payload.pin);

  var namaOrg = sanitizeText_(payload.namaOrganisasi, 80);
  if (!namaOrg) {
    throw new Error('Nama organisasi wajib diisi.');
  }
  var nominalDefault = parseNominal_(payload.nominalIuranDefault);
  if (nominalDefault <= 0) {
    throw new Error('Nominal iuran default harus lebih dari Rp 0.');
  }
  var tahunAktif = sanitizeText_(payload.tahunAktif, 4);
  if (!/^\d{4}$/.test(tahunAktif)) {
    throw new Error('Tahun aktif harus berupa 4 digit angka (contoh: 2026).');
  }
  var namaKetua = sanitizeText_(payload.namaKetua, 60) || '-';
  var namaBendahara = sanitizeText_(payload.namaBendahara, 60) || '-';

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheet = getSheetOrThrow_(DB_TABS.PENGATURAN);
    var updates = {
      NAMA_ORGANISASI: namaOrg,
      NOMINAL_IURAN_DEFAULT: nominalDefault,
      TAHUN_AKTIF: tahunAktif,
      NAMA_KETUA: namaKetua,
      NAMA_BENDAHARA: namaBendahara
    };
    upsertSettingsRows_(sheet, updates);
    SpreadsheetApp.flush();

    return {
      ok: true,
      settings: readSettingsMap_(),
      message: 'Pengaturan organisasi berhasil disimpan.'
    };
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// DASHBOARD RINGKASAN
// ============================================================================

function getDashboardSummary() {
  ensureDatabaseInitialized_();
  var settings = readSettingsMap_();
  return {
    settings: settings,
    summary: computeDashboardSummary_(settings),
    nextIds: {
      anggota: generateNextIdPreview_(DB_TABS.ANGGOTA, COL_ANGGOTA.ID, 'AGT'),
      kas: generateNextIdPreview_(DB_TABS.KAS, COL_KAS.ID, 'KAS'),
      iuran: generateNextIdPreview_(DB_TABS.IURAN, COL_IURAN.ID, 'IUR')
    }
  };
}

function computeDashboardSummary_(settings) {
  var currentYm = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM');
  var kasRows = readAllDataRows_(DB_TABS.KAS);
  var anggotaRows = readAllDataRows_(DB_TABS.ANGGOTA);
  var iuranRows = readAllDataRows_(DB_TABS.IURAN);

  var totalMasukAll = 0;
  var totalKeluarAll = 0;
  var masukBulanIni = 0;
  var keluarBulanIni = 0;
  var listKas = [];

  for (var i = 0; i < kasRows.length; i++) {
    var r = kasRows[i];
    var id = String(r[COL_KAS.ID] || '').trim();
    if (!id) continue;

    var tgl = String(r[COL_KAS.TANGGAL] || '').trim();
    var jenis = String(r[COL_KAS.JENIS] || '').trim();
    var kategori = String(r[COL_KAS.KATEGORI] || '').trim();
    var nominal = parseNominal_(r[COL_KAS.NOMINAL]);
    var ket = String(r[COL_KAS.KETERANGAN] || '').trim();
    var refIuran = String(r[COL_KAS.REF_IURAN] || '-').trim();
    var waktuInput = String(r[COL_KAS.WAKTU_INPUT] || '').trim();

    if (jenis === 'Masuk') {
      totalMasukAll += nominal;
      if (tgl.indexOf(currentYm) === 0) {
        masukBulanIni += nominal;
      }
    } else if (jenis === 'Keluar') {
      totalKeluarAll += nominal;
      if (tgl.indexOf(currentYm) === 0) {
        keluarBulanIni += nominal;
      }
    }

    listKas.push({
      id: id,
      tanggal: tgl,
      jenis: jenis,
      kategori: kategori,
      nominal: nominal,
      keterangan: ket,
      refIuran: refIuran,
      waktuInput: waktuInput
    });
  }

  // Urutkan transaksi terbaru di atas
  listKas.sort(function (a, b) {
    if (a.tanggal !== b.tanggal) {
      return a.tanggal < b.tanggal ? 1 : -1;
    }
    return a.id < b.id ? 1 : -1;
  });

  // Hitung anggota aktif & kelunasan bulan berjalan
  var activeMembers = {};
  var activeCount = 0;
  for (var a = 0; a < anggotaRows.length; a++) {
    var ar = anggotaRows[a];
    var idAgt = String(ar[COL_ANGGOTA.ID] || '').trim();
    var statusAgt = String(ar[COL_ANGGOTA.STATUS] || '').trim();
    if (idAgt && statusAgt === 'Aktif') {
      activeMembers[idAgt] = true;
      activeCount++;
    }
  }

  var paidThisMonthMap = {};
  var paidThisMonthCount = 0;
  for (var u = 0; u < iuranRows.length; u++) {
    var ir = iuranRows[u];
    var idAnggotaIuran = String(ir[COL_IURAN.ID_ANGGOTA] || '').trim();
    var periode = String(ir[COL_IURAN.PERIODE_BULAN] || '').trim();
    if (periode === currentYm && activeMembers[idAnggotaIuran] && !paidThisMonthMap[idAnggotaIuran]) {
      paidThisMonthMap[idAnggotaIuran] = true;
      paidThisMonthCount++;
    }
  }

  var kelunasanPersen = activeCount > 0 ? Math.round((paidThisMonthCount / activeCount) * 100) : 0;

  return {
    currentYm: currentYm,
    saldoSaatIni: totalMasukAll - totalKeluarAll,
    totalMasukAll: totalMasukAll,
    totalKeluarAll: totalKeluarAll,
    masukBulanIni: masukBulanIni,
    keluarBulanIni: keluarBulanIni,
    anggotaAktifCount: activeCount,
    iuranLunasBulanIni: paidThisMonthCount,
    kelunasanPersen: kelunasanPersen,
    recentTransaksi: listKas.slice(0, 6),
    tahunAktif: settings.TAHUN_AKTIF
  };
}

// ============================================================================
// MANAJEMEN ANGGOTA (BACKEND SEARCH, FILTER, PAGINATION & MUTASI)
// ============================================================================

function getAnggotaList(params) {
  ensureDatabaseInitialized_();
  params = params || {};
  var search = String(params.search || '').trim().toLowerCase();
  var statusFilter = String(params.status || 'Semua').trim();
  var sortBy = String(params.sortBy || 'nama');
  var sortDir = String(params.sortDir || 'asc') === 'desc' ? -1 : 1;
  var limit = clampInt_(params.limit, 1, 100, 10);
  var offset = clampInt_(params.offset, 0, 100000, 0);

  var rows = readAllDataRows_(DB_TABS.ANGGOTA);
  var filtered = [];
  var totalAktif = 0;

  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var id = String(r[COL_ANGGOTA.ID] || '').trim();
    if (!id) continue;

    var nama = String(r[COL_ANGGOTA.NAMA] || '').trim();
    var noWa = String(r[COL_ANGGOTA.NO_WA] || '').trim();
    var jabatan = String(r[COL_ANGGOTA.JABATAN] || '').trim();
    var status = String(r[COL_ANGGOTA.STATUS] || 'Aktif').trim();
    var tanggalGabung = String(r[COL_ANGGOTA.TANGGAL_GABUNG] || '').trim();

    if (status === 'Aktif') {
      totalAktif++;
    }

    if (statusFilter !== 'Semua' && status !== statusFilter) {
      continue;
    }

    if (search) {
      var hay = (id + ' ' + nama + ' ' + noWa + ' ' + jabatan).toLowerCase();
      if (hay.indexOf(search) === -1) {
        continue;
      }
    }

    filtered.push({
      id: id,
      nama: nama,
      noWa: noWa,
      jabatan: jabatan,
      status: status,
      tanggalGabung: tanggalGabung
    });
  }

  filtered.sort(function (a, b) {
    var sa = String(a[sortBy] || '').toLowerCase();
    var sb = String(b[sortBy] || '').toLowerCase();
    if (sa !== sb) return sa < sb ? -sortDir : sortDir;
    return a.nama.localeCompare(b.nama);
  });

  var total = filtered.length;
  var items = filtered.slice(offset, offset + limit);

  return {
    items: items,
    total: total,
    totalAktif: totalAktif,
    limit: limit,
    offset: offset,
    sortBy: sortBy,
    sortDir: sortDir === 1 ? 'asc' : 'desc',
    nextId: generateNextIdPreview_(DB_TABS.ANGGOTA, COL_ANGGOTA.ID, 'AGT')
  };
}

/**
 * Mengambil seluruh anggota aktif untuk dropdown modal input iuran.
 */
function getActiveAnggotaOptions() {
  ensureDatabaseInitialized_();
  var rows = readAllDataRows_(DB_TABS.ANGGOTA);
  var list = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var id = String(r[COL_ANGGOTA.ID] || '').trim();
    var status = String(r[COL_ANGGOTA.STATUS] || '').trim();
    if (id && status === 'Aktif') {
      list.push({
        id: id,
        nama: String(r[COL_ANGGOTA.NAMA] || '').trim(),
        jabatan: String(r[COL_ANGGOTA.JABATAN] || '').trim()
      });
    }
  }
  list.sort(function (a, b) {
    return a.nama.localeCompare(b.nama);
  });
  return list;
}

/**
 * Menambah atau mengedit data anggota (khusus Bendahara).
 */
function saveAnggota(payload) {
  if (!payload) {
    throw new Error('Data anggota tidak valid.');
  }
  assertValidPin_(payload.pin);

  var nama = sanitizeText_(payload.nama, 80);
  if (!nama) {
    throw new Error('Nama lengkap anggota wajib diisi.');
  }
  var noWa = sanitizePhone_(payload.noWa);
  var jabatan = sanitizeText_(payload.jabatan, 40) || 'Anggota';
  var status = VALID_STATUS_ANGGOTA.indexOf(payload.status) !== -1 ? payload.status : 'Aktif';
  var tanggalGabung = sanitizeDate_(payload.tanggalGabung) || Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
  var editId = String(payload.id || '').trim();

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheet = getSheetOrThrow_(DB_TABS.ANGGOTA);
    var isEdit = Boolean(payload.isEdit && editId);

    if (isEdit) {
      var rowNum = findRowByColumnValue_(sheet, COL_ANGGOTA.ID, editId);
      if (rowNum === -1) {
        throw new Error('Data anggota dengan ID ' + editId + ' tidak ditemukan.');
      }
      sheet.getRange(rowNum, COL_ANGGOTA.NAMA + 1).setValue(nama);
      sheet.getRange(rowNum, COL_ANGGOTA.NO_WA + 1).setNumberFormat('@').setValue(noWa);
      sheet.getRange(rowNum, COL_ANGGOTA.JABATAN + 1).setValue(jabatan);
      sheet.getRange(rowNum, COL_ANGGOTA.STATUS + 1).setValue(status);
      sheet.getRange(rowNum, COL_ANGGOTA.TANGGAL_GABUNG + 1).setNumberFormat('@').setValue(tanggalGabung);
      SpreadsheetApp.flush();

      return {
        ok: true,
        mode: 'edit',
        item: {
          id: editId,
          nama: nama,
          noWa: noWa,
          jabatan: jabatan,
          status: status,
          tanggalGabung: tanggalGabung
        },
        message: 'Data anggota ' + nama + ' berhasil diperbarui.'
      };
    }

    var newId = generateSequentialId_(sheet, COL_ANGGOTA.ID, 'AGT');
    var nextRow = sheet.getLastRow() + 1;
    sheet.getRange(nextRow, COL_ANGGOTA.NO_WA + 1).setNumberFormat('@');
    sheet.getRange(nextRow, COL_ANGGOTA.TANGGAL_GABUNG + 1).setNumberFormat('@');
    sheet.getRange(nextRow, 1, 1, 6).setValues([[newId, nama, noWa, jabatan, status, tanggalGabung]]);
    SpreadsheetApp.flush();

    return {
      ok: true,
      mode: 'create',
      item: {
        id: newId,
        nama: nama,
        noWa: noWa,
        jabatan: jabatan,
        status: status,
        tanggalGabung: tanggalGabung
      },
      message: 'Anggota baru ' + nama + ' (' + newId + ') berhasil ditambahkan.'
    };
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// BUKU KAS (BACKEND SEARCH, FILTER, PAGINATION & MUTASI)
// ============================================================================

function getKasList(params) {
  ensureDatabaseInitialized_();
  params = params || {};
  var search = String(params.search || '').trim().toLowerCase();
  var jenisFilter = String(params.jenis || 'Semua').trim();
  var kategoriFilter = String(params.kategori || 'Semua').trim();
  var bulanFilter = String(params.bulan || '').trim(); // Format YYYY-MM atau kosong
  var limit = clampInt_(params.limit, 1, 100, 12);
  var offset = clampInt_(params.offset, 0, 100000, 0);

  var rows = readAllDataRows_(DB_TABS.KAS);
  var chronologicalAll = [];
  var totalMasukAll = 0;
  var totalKeluarAll = 0;

  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var id = String(r[COL_KAS.ID] || '').trim();
    if (!id) continue;

    var tanggal = String(r[COL_KAS.TANGGAL] || '').trim();
    var jenis = String(r[COL_KAS.JENIS] || '').trim();
    var kategori = String(r[COL_KAS.KATEGORI] || '').trim();
    var nominal = parseNominal_(r[COL_KAS.NOMINAL]);
    var keterangan = String(r[COL_KAS.KETERANGAN] || '').trim();
    var refIuran = String(r[COL_KAS.REF_IURAN] || '-').trim();
    var waktuInput = String(r[COL_KAS.WAKTU_INPUT] || '').trim();

    if (jenis === 'Masuk') totalMasukAll += nominal;
    if (jenis === 'Keluar') totalKeluarAll += nominal;

    chronologicalAll.push({
      id: id,
      tanggal: tanggal,
      jenis: jenis,
      kategori: kategori,
      nominal: nominal,
      keterangan: keterangan,
      refIuran: refIuran,
      waktuInput: waktuInput,
      saldoSetelah: 0
    });
  }

  // Hitung saldo berjalan (akumulasi) secara kronologis dari transaksi terlama ke terbaru
  chronologicalAll.sort(function (a, b) {
    if (a.tanggal !== b.tanggal) {
      return a.tanggal < b.tanggal ? -1 : 1;
    }
    return a.id < b.id ? -1 : 1;
  });

  var runningBalance = 0;
  for (var c = 0; c < chronologicalAll.length; c++) {
    var txItem = chronologicalAll[c];
    if (txItem.jenis === 'Masuk') {
      runningBalance += txItem.nominal;
    } else if (txItem.jenis === 'Keluar') {
      runningBalance -= txItem.nominal;
    }
    txItem.saldoSetelah = runningBalance;
  }

  var allItems = [];
  var totalMasukFiltered = 0;
  var totalKeluarFiltered = 0;

  for (var f = 0; f < chronologicalAll.length; f++) {
    var item = chronologicalAll[f];
    if (jenisFilter !== 'Semua' && item.jenis !== jenisFilter) continue;
    if (kategoriFilter !== 'Semua' && item.kategori !== kategoriFilter) continue;
    if (bulanFilter && item.tanggal.indexOf(bulanFilter) !== 0) continue;

    if (search) {
      var hay = (item.id + ' ' + item.tanggal + ' ' + item.jenis + ' ' + item.kategori + ' ' + item.keterangan).toLowerCase();
      if (hay.indexOf(search) === -1) continue;
    }

    if (item.jenis === 'Masuk') totalMasukFiltered += item.nominal;
    if (item.jenis === 'Keluar') totalKeluarFiltered += item.nominal;
    allItems.push(item);
  }

  allItems.sort(function (a, b) {
    var sortBy = String(params.sortBy || 'tanggal');
    var sortDir = String(params.sortDir || 'desc') === 'asc' ? 1 : -1;
    var va = a[sortBy];
    var vb = b[sortBy];

    if (typeof va === 'number' && typeof vb === 'number') {
      if (va !== vb) return va < vb ? -sortDir : sortDir;
    } else {
      var sa = String(va || '').toLowerCase();
      var sb = String(vb || '').toLowerCase();
      if (sa !== sb) return sa < sb ? -sortDir : sortDir;
    }
    return a.id < b.id ? -sortDir : sortDir;
  });

  var total = allItems.length;
  var items = allItems.slice(offset, offset + limit);

  return {
    items: items,
    total: total,
    limit: limit,
    offset: offset,
    sortBy: String(params.sortBy || 'tanggal'),
    sortDir: String(params.sortDir || 'desc'),
    totalMasukFiltered: totalMasukFiltered,
    totalKeluarFiltered: totalKeluarFiltered,
    saldoFilteredNet: totalMasukFiltered - totalKeluarFiltered,
    totalMasukAll: totalMasukAll,
    totalKeluarAll: totalKeluarAll,
    saldoAll: totalMasukAll - totalKeluarAll,
    kategoriOptions: readKategoriOptionsMap_(),
    nextId: generateNextIdPreview_(DB_TABS.KAS, COL_KAS.ID, 'KAS')
  };
}

/**
 * Mencatat atau mengedit transaksi kas masuk/keluar (khusus Bendahara).
 * Proteksi integritas: transaksi bertaut iuran (RefIuran === 'IUR') tidak dapat
 * diubah nominal/jenis/kategorinya di form kas biasa agar CatatanIuran tetap sinkron.
 */
function saveTransaksiKas(payload) {
  if (!payload) {
    throw new Error('Data transaksi tidak valid.');
  }
  assertValidPin_(payload.pin);

  var isEdit = Boolean(payload.isEdit && payload.id);
  var editId = String(payload.id || '').trim();
  var jenis = String(payload.jenis || '').trim();
  if (VALID_JENIS_KAS.indexOf(jenis) === -1) {
    throw new Error('Jenis transaksi harus Masuk atau Keluar.');
  }
  var kategori = sanitizeText_(payload.kategori, 40);
  if (!kategori) {
    throw new Error('Kategori transaksi wajib dipilih.');
  }
  var nominal = parseNominal_(payload.nominal);
  if (nominal <= 0) {
    throw new Error('Nominal transaksi harus lebih dari Rp 0.');
  }
  var keterangan = sanitizeText_(payload.keterangan, 200);
  if (!keterangan) {
    throw new Error('Keterangan transaksi wajib diisi.');
  }
  var tanggal = sanitizeDate_(payload.tanggal) || Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
  var nowWib = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss');

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheetKas = getSheetOrThrow_(DB_TABS.KAS);

    if (isEdit) {
      var rowNum = findRowByColumnValue_(sheetKas, COL_KAS.ID, editId);
      if (rowNum === -1) {
        throw new Error('Transaksi ' + editId + ' tidak ditemukan.');
      }

      var existingRow = sheetKas.getRange(rowNum, 1, 1, 8).getDisplayValues()[0];
      var refIuran = String(existingRow[COL_KAS.REF_IURAN] || '-').trim();
      var oldJenis = String(existingRow[COL_KAS.JENIS] || '').trim();
      var oldKategori = String(existingRow[COL_KAS.KATEGORI] || '').trim();
      var oldNominal = parseNominal_(existingRow[COL_KAS.NOMINAL]);

      if (refIuran === 'IUR') {
        if (jenis !== oldJenis || kategori !== oldKategori || nominal !== oldNominal) {
          throw new Error('Transaksi iuran tidak boleh diubah jenis, kategori, atau nominalnya langsung. Hapus transaksi ini lalu catat ulang melalui menu Iuran Anggota agar status bulan tetap sinkron.');
        }
      } else if (kategori === 'Iuran Anggota') {
        throw new Error('Untuk pembayaran iuran anggota, gunakan menu Iuran Anggota agar status bulan tercatat.');
      }

      sheetKas.getRange(rowNum, COL_KAS.TANGGAL + 1).setNumberFormat('@').setValue(tanggal);
      sheetKas.getRange(rowNum, COL_KAS.JENIS + 1).setValue(jenis);
      sheetKas.getRange(rowNum, COL_KAS.KATEGORI + 1).setValue(kategori);
      sheetKas.getRange(rowNum, COL_KAS.NOMINAL + 1).setValue(nominal);
      sheetKas.getRange(rowNum, COL_KAS.KETERANGAN + 1).setValue(keterangan);
      SpreadsheetApp.flush();

      return {
        ok: true,
        mode: 'edit',
        item: {
          id: editId,
          tanggal: tanggal,
          jenis: jenis,
          kategori: kategori,
          nominal: nominal,
          keterangan: keterangan,
          refIuran: refIuran,
          waktuInput: String(existingRow[COL_KAS.WAKTU_INPUT] || '')
        },
        message: 'Transaksi ' + editId + ' berhasil diperbarui.'
      };
    }

    if (kategori === 'Iuran Anggota') {
      throw new Error('Untuk pembayaran iuran anggota, gunakan menu Iuran Anggota agar status bulan anggota ikut tercatat.');
    }

    var newId = generateSequentialId_(sheetKas, COL_KAS.ID, 'KAS');
    var nextRow = sheetKas.getLastRow() + 1;

    sheetKas.getRange(nextRow, COL_KAS.TANGGAL + 1).setNumberFormat('@');
    sheetKas.getRange(nextRow, COL_KAS.WAKTU_INPUT + 1).setNumberFormat('@');
    sheetKas.getRange(nextRow, 1, 1, 8).setValues([[
      newId,
      tanggal,
      jenis,
      kategori,
      nominal,
      keterangan,
      '-',
      nowWib
    ]]);
    SpreadsheetApp.flush();

    return {
      ok: true,
      mode: 'create',
      item: {
        id: newId,
        tanggal: tanggal,
        jenis: jenis,
        kategori: kategori,
        nominal: nominal,
        keterangan: keterangan,
        refIuran: '-',
        waktuInput: nowWib
      },
      message: 'Transaksi ' + newId + ' berhasil disimpan.'
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Menghapus transaksi kas secara sinkron.
 * Jika transaksi bertaut ke CatatanIuran (RefIuran === 'IUR'), seluruh baris iuran terkait ikut dihapus.
 */
function deleteTransaksiKas(payload) {
  if (!payload) {
    throw new Error('Permintaan hapus tidak valid.');
  }
  assertValidPin_(payload.pin);

  var idTransaksi = String(payload.idTransaksi || '').trim();
  if (!idTransaksi) {
    throw new Error('ID Transaksi wajib disertakan.');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheetKas = getSheetOrThrow_(DB_TABS.KAS);
    var rowKas = findRowByColumnValue_(sheetKas, COL_KAS.ID, idTransaksi);
    if (rowKas === -1) {
      throw new Error('Transaksi ' + idTransaksi + ' tidak ditemukan.');
    }

    var refIuran = String(sheetKas.getRange(rowKas, COL_KAS.REF_IURAN + 1).getDisplayValue() || '').trim();
    var removedIuranCount = 0;

    if (refIuran === 'IUR') {
      var sheetIuran = getSheetOrThrow_(DB_TABS.IURAN);
      var lastRowIuran = sheetIuran.getLastRow();
      if (lastRowIuran > 1) {
        var iuranValues = sheetIuran.getRange(2, 1, lastRowIuran - 1, 8).getDisplayValues();
        // Hapus dari bawah ke atas agar indeks baris tidak bergeser
        for (var i = iuranValues.length - 1; i >= 0; i--) {
          if (String(iuranValues[i][COL_IURAN.ID_TRANSAKSI_KAS] || '').trim() === idTransaksi) {
            sheetIuran.deleteRow(i + 2);
            removedIuranCount++;
          }
        }
      }
    }

    sheetKas.deleteRow(rowKas);
    SpreadsheetApp.flush();

    var msg = 'Transaksi ' + idTransaksi + ' berhasil dihapus.';
    if (removedIuranCount > 0) {
      msg += ' Status ' + removedIuranCount + ' bulan iuran terkait otomatis dikembalikan menjadi belum bayar.';
    }

    return {
      ok: true,
      idTransaksi: idTransaksi,
      removedIuranCount: removedIuranCount,
      message: msg
    };
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// IURAN ANGGOTA (MATRIKS JAN–DES & PEMBAYARAN MULTI-BULAN)
// ============================================================================

function getIuranMatrix(params) {
  ensureDatabaseInitialized_();
  params = params || {};
  var settings = readSettingsMap_();
  var tahun = sanitizeText_(params.tahun, 4);
  if (!/^\d{4}$/.test(tahun)) {
    tahun = settings.TAHUN_AKTIF || Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy');
  }
  var search = String(params.search || '').trim().toLowerCase();
  var statusFilter = String(params.status || 'Aktif').trim();

  var anggotaRows = readAllDataRows_(DB_TABS.ANGGOTA);
  var iuranRows = readAllDataRows_(DB_TABS.IURAN);

  // Petakan iuran pada tahun terpilih: map[idAnggota][mm] = { idIuran, nominal, tanggalBayar, idTransaksiKas }
  var paidMap = {};
  var totalTerkumpulTahun = 0;
  var totalIuranAllTime = 0;

  for (var i = 0; i < iuranRows.length; i++) {
    var ir = iuranRows[i];
    var idAgt = String(ir[COL_IURAN.ID_ANGGOTA] || '').trim();
    var periode = String(ir[COL_IURAN.PERIODE_BULAN] || '').trim();
    var nomAll = parseNominal_(ir[COL_IURAN.NOMINAL]);
    if (idAgt && periode) {
      totalIuranAllTime += nomAll;
    }
    if (!idAgt || periode.indexOf(tahun + '-') !== 0) continue;

    var mm = periode.substring(5, 7);
    totalTerkumpulTahun += nomAll;

    if (!paidMap[idAgt]) {
      paidMap[idAgt] = {};
    }
    paidMap[idAgt][mm] = {
      idIuran: String(ir[COL_IURAN.ID] || '').trim(),
      nominal: nomAll,
      tanggalBayar: String(ir[COL_IURAN.TANGGAL_BAYAR] || '').trim(),
      idTransaksiKas: String(ir[COL_IURAN.ID_TRANSAKSI_KAS] || '').trim()
    };
  }

  var monthlyTotals = {};
  for (var mt = 1; mt <= 12; mt++) {
    var mmInit = mt < 10 ? '0' + mt : String(mt);
    monthlyTotals[mmInit] = { totalNominal: 0, lunasCount: 0 };
  }
  var totalTerkumpulFiltered = 0;

  var members = [];
  for (var a = 0; a < anggotaRows.length; a++) {
    var ar = anggotaRows[a];
    var id = String(ar[COL_ANGGOTA.ID] || '').trim();
    if (!id) continue;
    var nama = String(ar[COL_ANGGOTA.NAMA] || '').trim();
    var jabatan = String(ar[COL_ANGGOTA.JABATAN] || '').trim();
    var status = String(ar[COL_ANGGOTA.STATUS] || 'Aktif').trim();

    if (statusFilter !== 'Semua' && status !== statusFilter) continue;
    if (search && (id + ' ' + nama + ' ' + jabatan).toLowerCase().indexOf(search) === -1) continue;

    var months = {};
    var lunasCount = 0;
    var totalBayarAnggota = 0;
    var memberPaid = paidMap[id] || {};

    for (var m = 1; m <= 12; m++) {
      var mmKey = m < 10 ? '0' + m : String(m);
      if (memberPaid[mmKey]) {
        months[mmKey] = memberPaid[mmKey];
        lunasCount++;
        totalBayarAnggota += memberPaid[mmKey].nominal;
        monthlyTotals[mmKey].totalNominal += memberPaid[mmKey].nominal;
        monthlyTotals[mmKey].lunasCount++;
        totalTerkumpulFiltered += memberPaid[mmKey].nominal;
      }
    }

    members.push({
      id: id,
      nama: nama,
      jabatan: jabatan,
      status: status,
      months: months,
      lunasCount: lunasCount,
      totalBayar: totalBayarAnggota
    });
  }

  members.sort(function (x, y) {
    return x.nama.localeCompare(y.nama);
  });

  return {
    tahun: tahun,
    nominalDefault: settings.NOMINAL_IURAN_DEFAULT,
    totalTerkumpulTahun: totalTerkumpulTahun,
    totalTerkumpulFiltered: totalTerkumpulFiltered,
    totalIuranAllTime: totalIuranAllTime,
    monthlyTotals: monthlyTotals,
    members: members,
    nextKasId: generateNextIdPreview_(DB_TABS.KAS, COL_KAS.ID, 'KAS'),
    nextIuranId: generateNextIdPreview_(DB_TABS.IURAN, COL_IURAN.ID, 'IUR')
  };
}

/**
 * Mencatat pembayaran iuran anggota (bisa 1 bulan atau beberapa bulan sekaligus).
 * Membuat 1 transaksi kas masuk + baris CatatanIuran per bulan secara atomik.
 */
function savePembayaranIuran(payload) {
  if (!payload) {
    throw new Error('Data pembayaran iuran tidak valid.');
  }
  assertValidPin_(payload.pin);

  var idAnggota = String(payload.idAnggota || '').trim();
  if (!idAnggota) {
    throw new Error('Anggota wajib dipilih.');
  }

  var rawBulanList = Array.isArray(payload.bulanList) ? payload.bulanList : [];
  var bulanSet = {};
  var bulanList = [];
  for (var b = 0; b < rawBulanList.length; b++) {
    var ym = String(rawBulanList[b] || '').trim();
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(ym) && !bulanSet[ym]) {
      bulanSet[ym] = true;
      bulanList.push(ym);
    }
  }
  bulanList.sort();

  if (bulanList.length === 0) {
    throw new Error('Pilih minimal 1 bulan iuran yang akan dibayar.');
  }

  var nominalPerBulan = parseNominal_(payload.nominalPerBulan);
  if (nominalPerBulan <= 0) {
    throw new Error('Nominal per bulan harus lebih dari Rp 0.');
  }

  var tanggalBayar = sanitizeDate_(payload.tanggalBayar) || Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
  var catatanTambahan = sanitizeText_(payload.keterangan, 120);
  var nowWib = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss');

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheetAnggota = getSheetOrThrow_(DB_TABS.ANGGOTA);
    var rowAnggota = findRowByColumnValue_(sheetAnggota, COL_ANGGOTA.ID, idAnggota);
    if (rowAnggota === -1) {
      throw new Error('Anggota tidak ditemukan di database.');
    }
    var namaAnggota = String(sheetAnggota.getRange(rowAnggota, COL_ANGGOTA.NAMA + 1).getDisplayValue() || '').trim();

    // Validasi anti-bayar ganda pada periode bulan yang sama
    var existingIuran = readAllDataRows_(DB_TABS.IURAN);
    for (var i = 0; i < existingIuran.length; i++) {
      var r = existingIuran[i];
      if (String(r[COL_IURAN.ID_ANGGOTA] || '').trim() === idAnggota) {
        var periodeSudahAda = String(r[COL_IURAN.PERIODE_BULAN] || '').trim();
        if (bulanSet[periodeSudahAda]) {
          throw new Error('Bulan ' + formatMonthLabelId_(periodeSudahAda) + ' sudah tercatat lunas untuk ' + namaAnggota + '.');
        }
      }
    }

    var sheetKas = getSheetOrThrow_(DB_TABS.KAS);
    var sheetIuran = getSheetOrThrow_(DB_TABS.IURAN);

    var idKas = generateSequentialId_(sheetKas, COL_KAS.ID, 'KAS');
    var totalNominal = nominalPerBulan * bulanList.length;

    var labelBulanArr = [];
    for (var k = 0; k < bulanList.length; k++) {
      labelBulanArr.push(formatMonthLabelId_(bulanList[k]));
    }
    var ketKas = 'Iuran ' + namaAnggota + ' (' + labelBulanArr.join(', ') + ')';
    if (catatanTambahan) {
      ketKas += ' - ' + catatanTambahan;
    }

    var nextKasRow = sheetKas.getLastRow() + 1;
    sheetKas.getRange(nextKasRow, COL_KAS.TANGGAL + 1).setNumberFormat('@');
    sheetKas.getRange(nextKasRow, COL_KAS.WAKTU_INPUT + 1).setNumberFormat('@');
    sheetKas.getRange(nextKasRow, 1, 1, 8).setValues([[
      idKas,
      tanggalBayar,
      'Masuk',
      'Iuran Anggota',
      totalNominal,
      ketKas,
      'IUR',
      nowWib
    ]]);

    // Buat baris CatatanIuran sekuensial untuk setiap bulan yang dibayar
    var firstIuranId = generateSequentialId_(sheetIuran, COL_IURAN.ID, 'IUR');
    var prefixIur = firstIuranId.substring(0, firstIuranId.lastIndexOf('-') + 1);
    var seqStart = parseInt(firstIuranId.substring(firstIuranId.lastIndexOf('-') + 1), 10) || 1;

    var startIuranRow = sheetIuran.getLastRow() + 1;
    var iuranBatch = [];
    for (var idx = 0; idx < bulanList.length; idx++) {
      var idIur = prefixIur + padZero_(seqStart + idx, 3);
      iuranBatch.push([
        idIur,
        idAnggota,
        namaAnggota,
        bulanList[idx],
        nominalPerBulan,
        tanggalBayar,
        idKas,
        nowWib
      ]);
    }

    sheetIuran.getRange(startIuranRow, COL_IURAN.PERIODE_BULAN + 1, iuranBatch.length, 1).setNumberFormat('@');
    sheetIuran.getRange(startIuranRow, COL_IURAN.TANGGAL_BAYAR + 1, iuranBatch.length, 1).setNumberFormat('@');
    sheetIuran.getRange(startIuranRow, COL_IURAN.WAKTU_INPUT + 1, iuranBatch.length, 1).setNumberFormat('@');
    sheetIuran.getRange(startIuranRow, 1, iuranBatch.length, 8).setValues(iuranBatch);

    SpreadsheetApp.flush();

    return {
      ok: true,
      idKas: idKas,
      totalNominal: totalNominal,
      bulanList: bulanList,
      namaAnggota: namaAnggota,
      message: 'Iuran ' + namaAnggota + ' (' + labelBulanArr.join(', ') + ') sebesar Rp ' + totalNominal + ' berhasil dicatat.'
    };
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// REFERENSI KATEGORI (BACKEND SEARCH, FILTER, SORT, PAGINATION & CRUD)
// ============================================================================

function getKategoriList(params) {
  ensureDatabaseInitialized_();
  params = params || {};
  var search = String(params.search || '').trim().toLowerCase();
  var tipeFilter = String(params.tipe || 'Semua').trim();
  var sortBy = String(params.sortBy || 'tipe');
  var sortDir = String(params.sortDir || 'asc') === 'desc' ? -1 : 1;
  var limit = clampInt_(params.limit, 1, 100, 10);
  var offset = clampInt_(params.offset, 0, 100000, 0);

  var rows = readAllDataRows_(DB_TABS.KATEGORI);
  var filtered = [];

  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var id = String(r[COL_KATEGORI.ID] || '').trim();
    if (!id) continue;

    var nama = String(r[COL_KATEGORI.NAMA] || '').trim();
    var tipe = String(r[COL_KATEGORI.TIPE] || '').trim();
    var keterangan = String(r[COL_KATEGORI.KETERANGAN] || '').trim();

    if (tipeFilter !== 'Semua' && tipe !== tipeFilter) continue;
    if (search && (id + ' ' + nama + ' ' + tipe + ' ' + keterangan).toLowerCase().indexOf(search) === -1) continue;

    filtered.push({
      id: id,
      nama: nama,
      tipe: tipe,
      keterangan: keterangan,
      isSystem: nama === 'Iuran Anggota'
    });
  }

  filtered.sort(function (a, b) {
    var sa = String(a[sortBy] || '').toLowerCase();
    var sb = String(b[sortBy] || '').toLowerCase();
    if (sa !== sb) return sa < sb ? -sortDir : sortDir;
    return a.nama.localeCompare(b.nama);
  });

  var total = filtered.length;
  var items = filtered.slice(offset, offset + limit);

  return {
    items: items,
    total: total,
    limit: limit,
    offset: offset,
    sortBy: sortBy,
    sortDir: sortDir === 1 ? 'asc' : 'desc',
    nextId: generateNextIdPreview_(DB_TABS.KATEGORI, COL_KATEGORI.ID, 'KAT'),
    kategoriOptions: readKategoriOptionsMap_()
  };
}

function saveKategori(payload) {
  if (!payload) {
    throw new Error('Data kategori tidak valid.');
  }
  assertValidPin_(payload.pin);

  var isEdit = Boolean(payload.isEdit && payload.id);
  var editId = String(payload.id || '').trim();
  var nama = sanitizeText_(payload.nama, 40);
  if (!nama) {
    throw new Error('Nama kategori wajib diisi.');
  }
  var tipe = String(payload.tipe || '').trim();
  if (VALID_TIPE_KATEGORI.indexOf(tipe) === -1) {
    throw new Error('Tipe kategori harus Pemasukan atau Pengeluaran.');
  }
  var keterangan = sanitizeText_(payload.keterangan, 120) || '-';

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheetKat = getSheetOrThrow_(DB_TABS.KATEGORI);
    var rows = readAllDataRows_(DB_TABS.KATEGORI);

    for (var i = 0; i < rows.length; i++) {
      var rowId = String(rows[i][COL_KATEGORI.ID] || '').trim();
      var rowNama = String(rows[i][COL_KATEGORI.NAMA] || '').trim();
      var rowTipe = String(rows[i][COL_KATEGORI.TIPE] || '').trim();
      if (rowId && rowId !== editId && rowNama.toLowerCase() === nama.toLowerCase() && rowTipe === tipe) {
        throw new Error('Kategori "' + nama + '" untuk ' + tipe + ' sudah ada.');
      }
    }

    if (isEdit) {
      var rowNum = findRowByColumnValue_(sheetKat, COL_KATEGORI.ID, editId);
      if (rowNum === -1) {
        throw new Error('Kategori ' + editId + ' tidak ditemukan.');
      }
      var oldNama = String(sheetKat.getRange(rowNum, COL_KATEGORI.NAMA + 1).getDisplayValue() || '').trim();
      var oldTipe = String(sheetKat.getRange(rowNum, COL_KATEGORI.TIPE + 1).getDisplayValue() || '').trim();

      if (oldNama === 'Iuran Anggota' && (nama !== oldNama || tipe !== oldTipe)) {
        throw new Error('Kategori sistem "Iuran Anggota" tidak boleh diubah nama atau tipenya.');
      }

      sheetKat.getRange(rowNum, COL_KATEGORI.NAMA + 1).setValue(nama);
      sheetKat.getRange(rowNum, COL_KATEGORI.TIPE + 1).setValue(tipe);
      sheetKat.getRange(rowNum, COL_KATEGORI.KETERANGAN + 1).setValue(keterangan);

      // Sinkronkan nama kategori di TransaksiKas agar riwayat laporan tetap konsisten
      if (oldNama && oldNama !== nama) {
        var sheetKas = getSheetOrThrow_(DB_TABS.KAS);
        var lastRowKas = sheetKas.getLastRow();
        if (lastRowKas > 1) {
          var expectedJenis = oldTipe === 'Pemasukan' ? 'Masuk' : 'Keluar';
          var kasVals = sheetKas.getRange(2, 1, lastRowKas - 1, 8).getDisplayValues();
          for (var k = 0; k < kasVals.length; k++) {
            if (String(kasVals[k][COL_KAS.JENIS] || '').trim() === expectedJenis &&
                String(kasVals[k][COL_KAS.KATEGORI] || '').trim() === oldNama) {
              sheetKas.getRange(k + 2, COL_KAS.KATEGORI + 1).setValue(nama);
            }
          }
        }
      }

      SpreadsheetApp.flush();
      return {
        ok: true,
        mode: 'edit',
        message: 'Kategori "' + nama + '" berhasil diperbarui.'
      };
    }

    var newId = generateSequentialId_(sheetKat, COL_KATEGORI.ID, 'KAT');
    sheetKat.appendRow([newId, nama, tipe, keterangan]);
    SpreadsheetApp.flush();

    return {
      ok: true,
      mode: 'create',
      message: 'Kategori "' + nama + '" (' + newId + ') berhasil ditambahkan.'
    };
  } finally {
    lock.releaseLock();
  }
}

function deleteKategori(payload) {
  if (!payload) {
    throw new Error('Permintaan hapus kategori tidak valid.');
  }
  assertValidPin_(payload.pin);

  var idKategori = String(payload.idKategori || '').trim();
  if (!idKategori) {
    throw new Error('ID Kategori wajib disertakan.');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheetKat = getSheetOrThrow_(DB_TABS.KATEGORI);
    var rowNum = findRowByColumnValue_(sheetKat, COL_KATEGORI.ID, idKategori);
    if (rowNum === -1) {
      throw new Error('Kategori ' + idKategori + ' tidak ditemukan.');
    }

    var namaKat = String(sheetKat.getRange(rowNum, COL_KATEGORI.NAMA + 1).getDisplayValue() || '').trim();
    var tipeKat = String(sheetKat.getRange(rowNum, COL_KATEGORI.TIPE + 1).getDisplayValue() || '').trim();
    if (namaKat === 'Iuran Anggota') {
      throw new Error('Kategori sistem "Iuran Anggota" tidak boleh dihapus.');
    }

    var expectedJenis = tipeKat === 'Pemasukan' ? 'Masuk' : 'Keluar';
    var kasRows = readAllDataRows_(DB_TABS.KAS);
    for (var i = 0; i < kasRows.length; i++) {
      if (String(kasRows[i][COL_KAS.JENIS] || '').trim() === expectedJenis &&
          String(kasRows[i][COL_KAS.KATEGORI] || '').trim() === namaKat) {
        throw new Error('Kategori "' + namaKat + '" sedang dipakai pada riwayat transaksi kas sehingga tidak dapat dihapus.');
      }
    }

    sheetKat.deleteRow(rowNum);
    SpreadsheetApp.flush();
    return {
      ok: true,
      message: 'Kategori "' + namaKat + '" berhasil dihapus.'
    };
  } finally {
    lock.releaseLock();
  }
}

function readKategoriOptionsMap_() {
  var rows = readAllDataRows_(DB_TABS.KATEGORI);
  var masuk = [];
  var keluar = [];
  for (var i = 0; i < rows.length; i++) {
    var nama = String(rows[i][COL_KATEGORI.NAMA] || '').trim();
    var tipe = String(rows[i][COL_KATEGORI.TIPE] || '').trim();
    if (!nama) continue;
    if (tipe === 'Pemasukan' && masuk.indexOf(nama) === -1) {
      masuk.push(nama);
    } else if (tipe === 'Pengeluaran' && keluar.indexOf(nama) === -1) {
      keluar.push(nama);
    }
  }
  if (masuk.length === 0) masuk = ['Iuran Anggota', 'Donasi', 'Usaha Dana', 'Saldo Awal', 'Lainnya'];
  if (keluar.length === 0) keluar = ['Kegiatan', 'Operasional', 'Konsumsi Rapat', 'Perlengkapan', 'Santunan', 'Lainnya'];
  return {
    Masuk: masuk,
    Keluar: keluar
  };
}

// ============================================================================
// LAPORAN RENTANG TANGGAL (PEMASUKAN, PENGELUARAN & REKAPITULASI PDF)
// ============================================================================

function getLaporanRentang(params) {
  ensureDatabaseInitialized_();
  params = params || {};
  var jenis = String(params.jenis || 'Masuk').trim();
  if (VALID_JENIS_KAS.indexOf(jenis) === -1) jenis = 'Masuk';

  var today = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
  var defaultStart = today.substring(0, 7) + '-01';
  var tglAwal = sanitizeDate_(params.tanggalAwal) || defaultStart;
  var tglAkhir = sanitizeDate_(params.tanggalAkhir) || today;
  if (tglAwal > tglAkhir) {
    var tmp = tglAwal;
    tglAwal = tglAkhir;
    tglAkhir = tmp;
  }
  var kategoriFilter = String(params.kategori || 'Semua').trim();

  var settings = readSettingsMap_();
  var kasRows = readAllDataRows_(DB_TABS.KAS);
  var items = [];
  var totalNominal = 0;
  var perKategori = {};

  for (var i = 0; i < kasRows.length; i++) {
    var r = kasRows[i];
    var id = String(r[COL_KAS.ID] || '').trim();
    if (!id) continue;

    var tgl = String(r[COL_KAS.TANGGAL] || '').trim();
    var rowJenis = String(r[COL_KAS.JENIS] || '').trim();
    var kat = String(r[COL_KAS.KATEGORI] || 'Lainnya').trim();
    var nominal = parseNominal_(r[COL_KAS.NOMINAL]);
    var ket = String(r[COL_KAS.KETERANGAN] || '').trim();

    if (rowJenis !== jenis) continue;
    if (tgl < tglAwal || tgl > tglAkhir) continue;
    if (kategoriFilter !== 'Semua' && kat !== kategoriFilter) continue;

    totalNominal += nominal;
    perKategori[kat] = (perKategori[kat] || 0) + nominal;
    items.push({
      id: id,
      tanggal: tgl,
      jenis: rowJenis,
      kategori: kat,
      nominal: nominal,
      keterangan: ket
    });
  }

  items.sort(function (a, b) {
    if (a.tanggal !== b.tanggal) return a.tanggal < b.tanggal ? -1 : 1;
    return a.id < b.id ? -1 : 1;
  });

  return {
    jenis: jenis,
    tanggalAwal: tglAwal,
    tanggalAkhir: tglAkhir,
    kategori: kategoriFilter,
    kategoriOptions: readKategoriOptionsMap_(),
    tanggalCetak: Utilities.formatDate(new Date(), 'Asia/Jakarta', 'dd/MM/yyyy HH:mm') + ' WIB',
    settings: settings,
    totalNominal: totalNominal,
    perKategori: mapToSortedArray_(perKategori),
    items: items
  };
}

function getLaporanRekapitulasi(params) {
  ensureDatabaseInitialized_();
  params = params || {};
  var today = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
  var defaultStart = today.substring(0, 7) + '-01';
  var tglAwal = sanitizeDate_(params.tanggalAwal) || defaultStart;
  var tglAkhir = sanitizeDate_(params.tanggalAkhir) || today;
  if (tglAwal > tglAkhir) {
    var tmp = tglAwal;
    tglAwal = tglAkhir;
    tglAkhir = tmp;
  }

  var settings = readSettingsMap_();
  var kasRows = readAllDataRows_(DB_TABS.KAS);
  var anggotaRows = readAllDataRows_(DB_TABS.ANGGOTA);
  var iuranRows = readAllDataRows_(DB_TABS.IURAN);

  var tahunLaporan = tglAkhir.substring(0, 4);
  var awalTahun = tahunLaporan + '-01-01';
  var saldoAwal = 0;
  var totalMasuk = 0;
  var totalKeluar = 0;
  var ytdMasuk = 0;
  var ytdKeluar = 0;
  var masukPerKategori = {};
  var keluarPerKategori = {};
  var transaksiPeriode = [];

  for (var i = 0; i < kasRows.length; i++) {
    var r = kasRows[i];
    var id = String(r[COL_KAS.ID] || '').trim();
    if (!id) continue;

    var tgl = String(r[COL_KAS.TANGGAL] || '').trim();
    var jenis = String(r[COL_KAS.JENIS] || '').trim();
    var kategori = String(r[COL_KAS.KATEGORI] || 'Lainnya').trim();
    var nominal = parseNominal_(r[COL_KAS.NOMINAL]);
    var ket = String(r[COL_KAS.KETERANGAN] || '').trim();

    if (tgl >= awalTahun && tgl <= tglAkhir) {
      if (jenis === 'Masuk') ytdMasuk += nominal;
      else if (jenis === 'Keluar') ytdKeluar += nominal;
    }

    if (tgl < tglAwal) {
      if (jenis === 'Masuk') saldoAwal += nominal;
      else if (jenis === 'Keluar') saldoAwal -= nominal;
    } else if (tgl >= tglAwal && tgl <= tglAkhir) {
      if (jenis === 'Masuk') {
        totalMasuk += nominal;
        masukPerKategori[kategori] = (masukPerKategori[kategori] || 0) + nominal;
      } else if (jenis === 'Keluar') {
        totalKeluar += nominal;
        keluarPerKategori[kategori] = (keluarPerKategori[kategori] || 0) + nominal;
      }
      transaksiPeriode.push({
        id: id,
        tanggal: tgl,
        jenis: jenis,
        kategori: kategori,
        nominal: nominal,
        keterangan: ket
      });
    }
  }

  transaksiPeriode.sort(function (a, b) {
    if (a.tanggal !== b.tanggal) return a.tanggal < b.tanggal ? -1 : 1;
    return a.id < b.id ? -1 : 1;
  });

  var bulanRef = tglAkhir.substring(0, 7);
  var paidMemberMap = {};
  for (var u = 0; u < iuranRows.length; u++) {
    var ir = iuranRows[u];
    if (String(ir[COL_IURAN.PERIODE_BULAN] || '').trim() === bulanRef) {
      var idA = String(ir[COL_IURAN.ID_ANGGOTA] || '').trim();
      paidMemberMap[idA] = {
        nominal: parseNominal_(ir[COL_IURAN.NOMINAL]),
        tanggalBayar: String(ir[COL_IURAN.TANGGAL_BAYAR] || '').trim()
      };
    }
  }

  var anggotaLunas = [];
  var anggotaBelum = [];
  for (var a = 0; a < anggotaRows.length; a++) {
    var ar = anggotaRows[a];
    var idAgt = String(ar[COL_ANGGOTA.ID] || '').trim();
    var statusAgt = String(ar[COL_ANGGOTA.STATUS] || '').trim();
    if (!idAgt || statusAgt !== 'Aktif') continue;

    var namaAgt = String(ar[COL_ANGGOTA.NAMA] || '').trim();
    var jabatanAgt = String(ar[COL_ANGGOTA.JABATAN] || '').trim();
    if (paidMemberMap[idAgt]) {
      anggotaLunas.push({
        id: idAgt,
        nama: namaAgt,
        jabatan: jabatanAgt,
        nominal: paidMemberMap[idAgt].nominal,
        tanggalBayar: paidMemberMap[idAgt].tanggalBayar
      });
    } else {
      anggotaBelum.push({
        id: idAgt,
        nama: namaAgt,
        jabatan: jabatanAgt
      });
    }
  }

  anggotaLunas.sort(function (x, y) { return x.nama.localeCompare(y.nama); });
  anggotaBelum.sort(function (x, y) { return x.nama.localeCompare(y.nama); });

  return {
    tanggalAwal: tglAwal,
    tanggalAkhir: tglAkhir,
    bulanRef: bulanRef,
    bulanRefLabel: formatMonthLabelFullId_(bulanRef),
    tanggalCetak: Utilities.formatDate(new Date(), 'Asia/Jakarta', 'dd/MM/yyyy HH:mm') + ' WIB',
    settings: settings,
    saldoAwal: saldoAwal,
    totalMasuk: totalMasuk,
    totalKeluar: totalKeluar,
    saldoAkhir: saldoAwal + totalMasuk - totalKeluar,
    tahunLaporan: tahunLaporan,
    ytdMasuk: ytdMasuk,
    ytdKeluar: ytdKeluar,
    ytdNet: ytdMasuk - ytdKeluar,
    masukPerKategori: mapToSortedArray_(masukPerKategori),
    keluarPerKategori: mapToSortedArray_(keluarPerKategori),
    transaksiPeriode: transaksiPeriode,
    anggotaLunas: anggotaLunas,
    anggotaBelum: anggotaBelum
  };
}

// ============================================================================
// LAPORAN BULANAN & DATA CETAK PDF (KOMPATIBILITAS)
// ============================================================================

function getLaporanBulanan(bulanYm) {
  ensureDatabaseInitialized_();
  var ym = String(bulanYm || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) {
    ym = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM');
  }

  var settings = readSettingsMap_();
  var kasRows = readAllDataRows_(DB_TABS.KAS);
  var anggotaRows = readAllDataRows_(DB_TABS.ANGGOTA);
  var iuranRows = readAllDataRows_(DB_TABS.IURAN);

  var tahunLaporan = ym.substring(0, 4);
  var awalTahun = tahunLaporan + '-01-01';
  var akhirBulan = ym + '-31';
  var batasAwal = ym + '-01';
  var saldoAwal = 0;
  var totalMasuk = 0;
  var totalKeluar = 0;
  var ytdMasuk = 0;
  var ytdKeluar = 0;
  var masukPerKategori = {};
  var keluarPerKategori = {};
  var transaksiBulan = [];

  for (var i = 0; i < kasRows.length; i++) {
    var r = kasRows[i];
    var id = String(r[COL_KAS.ID] || '').trim();
    if (!id) continue;

    var tgl = String(r[COL_KAS.TANGGAL] || '').trim();
    var jenis = String(r[COL_KAS.JENIS] || '').trim();
    var kategori = String(r[COL_KAS.KATEGORI] || 'Lainnya').trim();
    var nominal = parseNominal_(r[COL_KAS.NOMINAL]);
    var ket = String(r[COL_KAS.KETERANGAN] || '').trim();

    if (tgl >= awalTahun && tgl <= akhirBulan) {
      if (jenis === 'Masuk') ytdMasuk += nominal;
      else if (jenis === 'Keluar') ytdKeluar += nominal;
    }

    if (tgl < batasAwal) {
      if (jenis === 'Masuk') saldoAwal += nominal;
      else if (jenis === 'Keluar') saldoAwal -= nominal;
    } else if (tgl.indexOf(ym) === 0) {
      if (jenis === 'Masuk') {
        totalMasuk += nominal;
        masukPerKategori[kategori] = (masukPerKategori[kategori] || 0) + nominal;
      } else if (jenis === 'Keluar') {
        totalKeluar += nominal;
        keluarPerKategori[kategori] = (keluarPerKategori[kategori] || 0) + nominal;
      }
      transaksiBulan.push({
        id: id,
        tanggal: tgl,
        jenis: jenis,
        kategori: kategori,
        nominal: nominal,
        keterangan: ket
      });
    }
  }

  transaksiBulan.sort(function (a, b) {
    if (a.tanggal !== b.tanggal) return a.tanggal < b.tanggal ? -1 : 1;
    return a.id < b.id ? -1 : 1;
  });

  // Status iuran anggota aktif untuk bulan laporan
  var paidMemberMap = {};
  for (var u = 0; u < iuranRows.length; u++) {
    var ir = iuranRows[u];
    if (String(ir[COL_IURAN.PERIODE_BULAN] || '').trim() === ym) {
      var idA = String(ir[COL_IURAN.ID_ANGGOTA] || '').trim();
      paidMemberMap[idA] = {
        nominal: parseNominal_(ir[COL_IURAN.NOMINAL]),
        tanggalBayar: String(ir[COL_IURAN.TANGGAL_BAYAR] || '').trim()
      };
    }
  }

  var anggotaLunas = [];
  var anggotaBelum = [];
  for (var a = 0; a < anggotaRows.length; a++) {
    var ar = anggotaRows[a];
    var idAgt = String(ar[COL_ANGGOTA.ID] || '').trim();
    var statusAgt = String(ar[COL_ANGGOTA.STATUS] || '').trim();
    if (!idAgt || statusAgt !== 'Aktif') continue;

    var namaAgt = String(ar[COL_ANGGOTA.NAMA] || '').trim();
    var jabatanAgt = String(ar[COL_ANGGOTA.JABATAN] || '').trim();
    if (paidMemberMap[idAgt]) {
      anggotaLunas.push({
        id: idAgt,
        nama: namaAgt,
        jabatan: jabatanAgt,
        nominal: paidMemberMap[idAgt].nominal,
        tanggalBayar: paidMemberMap[idAgt].tanggalBayar
      });
    } else {
      anggotaBelum.push({
        id: idAgt,
        nama: namaAgt,
        jabatan: jabatanAgt
      });
    }
  }

  anggotaLunas.sort(function (x, y) { return x.nama.localeCompare(y.nama); });
  anggotaBelum.sort(function (x, y) { return x.nama.localeCompare(y.nama); });

  return {
    bulan: ym,
    bulanLabel: formatMonthLabelFullId_(ym),
    tanggalCetak: Utilities.formatDate(new Date(), 'Asia/Jakarta', 'dd/MM/yyyy HH:mm') + ' WIB',
    settings: settings,
    saldoAwal: saldoAwal,
    totalMasuk: totalMasuk,
    totalKeluar: totalKeluar,
    saldoAkhir: saldoAwal + totalMasuk - totalKeluar,
    tahunLaporan: tahunLaporan,
    ytdMasuk: ytdMasuk,
    ytdKeluar: ytdKeluar,
    ytdNet: ytdMasuk - ytdKeluar,
    masukPerKategori: mapToSortedArray_(masukPerKategori),
    keluarPerKategori: mapToSortedArray_(keluarPerKategori),
    transaksiBulan: transaksiBulan,
    anggotaLunas: anggotaLunas,
    anggotaBelum: anggotaBelum
  };
}

// ============================================================================
// FUNGSI UTILITAS & HELPER INTERNAL
// ============================================================================

function ensureDatabaseInitialized_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Spreadsheet aktif tidak ditemukan.');
  }
  var allExist = true;
  var keys = [DB_TABS.PENGATURAN, DB_TABS.ANGGOTA, DB_TABS.KAS, DB_TABS.IURAN, DB_TABS.KATEGORI];
  for (var i = 0; i < keys.length; i++) {
    if (!ss.getSheetByName(keys[i])) {
      allExist = false;
      break;
    }
  }
  if (!allExist) {
    var lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      setupDatabase();
    } finally {
      lock.releaseLock();
    }
  }
}

function getSheetOrThrow_(tabName) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(tabName);
  if (!sheet) {
    throw new Error('Sheet "' + tabName + '" tidak ditemukan. Jalankan setupDatabase() terlebih dahulu.');
  }
  return sheet;
}

function readAllDataRows_(tabName) {
  var sheet = getSheetOrThrow_(tabName);
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow <= 1 || lastCol === 0) {
    return [];
  }
  return sheet.getRange(2, 1, lastRow - 1, lastCol).getDisplayValues();
}

function readSettingsMap_() {
  var rows = readAllDataRows_(DB_TABS.PENGATURAN);
  var map = {
    NAMA_ORGANISASI: 'Organisasi Muda-Mudi',
    NOMINAL_IURAN_DEFAULT: 20000,
    TAHUN_AKTIF: Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy'),
    NAMA_KETUA: '-',
    NAMA_BENDAHARA: '-'
  };

  for (var i = 0; i < rows.length; i++) {
    var key = String(rows[i][COL_PENGATURAN.KUNCI] || '').trim();
    var val = String(rows[i][COL_PENGATURAN.NILAI] || '').trim();
    if (!key) continue;

    if (key === 'NOMINAL_IURAN_DEFAULT') {
      var parsed = parseNominal_(val);
      if (parsed > 0) map[key] = parsed;
    } else if (val) {
      map[key] = val;
    }
  }
  return map;
}

function upsertSettingsRows_(sheet, updatesObj) {
  var lastRow = sheet.getLastRow();
  var existingMap = {};
  if (lastRow > 1) {
    var vals = sheet.getRange(2, 1, lastRow - 1, 3).getDisplayValues();
    for (var i = 0; i < vals.length; i++) {
      var k = String(vals[i][COL_PENGATURAN.KUNCI] || '').trim();
      if (k) existingMap[k] = i + 2;
    }
  }

  var keys = Object.keys(updatesObj);
  for (var j = 0; j < keys.length; j++) {
    var key = keys[j];
    var val = updatesObj[key];
    if (existingMap[key]) {
      sheet.getRange(existingMap[key], COL_PENGATURAN.NILAI + 1).setValue(val);
    } else {
      sheet.appendRow([key, val, 'Pengaturan ' + key]);
    }
  }
}

function findRowByColumnValue_(sheet, colIndex, targetValue) {
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return -1;
  var colValues = sheet.getRange(2, colIndex + 1, lastRow - 1, 1).getDisplayValues();
  for (var i = 0; i < colValues.length; i++) {
    if (String(colValues[i][0] || '').trim() === targetValue) {
      return i + 2;
    }
  }
  return -1;
}

/**
 * Menghasilkan ID berurutan dengan memindai angka urut tertinggi (MAX + 1)
 * pada periode YYYYMM berjalan. Anti-tabrakan jika ada baris dihapus.
 */
function generateSequentialId_(sheet, idColIndex, prefix) {
  var ymCompact = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyyMM');
  var fullPrefix = prefix + '-' + ymCompact + '-';
  var lastRow = sheet.getLastRow();
  var maxSeq = 0;

  if (lastRow > 1) {
    var ids = sheet.getRange(2, idColIndex + 1, lastRow - 1, 1).getDisplayValues();
    for (var i = 0; i < ids.length; i++) {
      var idStr = String(ids[i][0] || '').trim();
      if (idStr.indexOf(fullPrefix) === 0) {
        var seqPart = idStr.substring(fullPrefix.length);
        var seqNum = parseInt(seqPart, 10);
        if (!isNaN(seqNum) && seqNum > maxSeq) {
          maxSeq = seqNum;
        }
      }
    }
  }

  return fullPrefix + padZero_(maxSeq + 1, 3);
}

function generateNextIdPreview_(tabName, idColIndex, prefix) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(tabName);
  if (!sheet) {
    var ymCompact = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyyMM');
    return prefix + '-' + ymCompact + '-001';
  }
  return generateSequentialId_(sheet, idColIndex, prefix);
}

function padZero_(num, width) {
  var str = String(num);
  while (str.length < width) {
    str = '0' + str;
  }
  return str;
}

function hasBendaharaPin_() {
  var savedHash = PropertiesService.getScriptProperties().getProperty(PROP_PIN_HASH);
  return Boolean(savedHash && savedHash.length > 0);
}

function normalizePin_(rawPin) {
  var pin = String(rawPin || '').trim();
  if (!/^\d{4,8}$/.test(pin)) {
    throw new Error('PIN harus berupa 4 hingga 8 digit angka.');
  }
  return pin;
}

function hashPin_(pin) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'KASMUDA_SALT:' + pin, Utilities.Charset.UTF_8);
  var hex = [];
  for (var i = 0; i < digest.length; i++) {
    var b = (digest[i] + 256) % 256;
    var s = b.toString(16);
    hex.push(s.length === 1 ? '0' + s : s);
  }
  return hex.join('');
}

function assertValidPin_(rawPin) {
  var savedHash = PropertiesService.getScriptProperties().getProperty(PROP_PIN_HASH);
  if (!savedHash) {
    throw new Error('PIN Bendahara belum diatur. Silakan buat PIN terlebih dahulu.');
  }
  var pin = String(rawPin || '').trim();
  if (!pin || hashPin_(pin) !== savedHash) {
    throw new Error('PIN Bendahara salah. Akses ditolak.');
  }
}

function parseNominal_(val) {
  if (typeof val === 'number') {
    return isFinite(val) ? Math.round(val) : 0;
  }
  var s = String(val || '').trim();
  if (!s) return 0;
  // Hilangkan desimal .00 atau ,00 di akhir jika ada
  s = s.replace(/[.,]00$/, '');
  var cleaned = s.replace(/[^0-9-]/g, '');
  var num = parseInt(cleaned, 10);
  return isNaN(num) ? 0 : num;
}

function sanitizeText_(val, maxLen) {
  var s = String(val || '').replace(/[\r\n\t]+/g, ' ').trim();
  // Cegah formula injection di Google Sheets
  if (/^[=+@]/.test(s)) {
    s = "'" + s;
  }
  if (maxLen && s.length > maxLen) {
    s = s.substring(0, maxLen);
  }
  return s;
}

function sanitizePhone_(val) {
  var s = String(val || '').replace(/[^0-9+]/g, '').trim();
  if (s.length > 18) {
    s = s.substring(0, 18);
  }
  return s || '-';
}

function sanitizeDate_(val) {
  var s = String(val || '').trim();
  return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s) ? s : '';
}

function clampInt_(val, minVal, maxVal, fallback) {
  var n = parseInt(val, 10);
  if (isNaN(n)) return fallback;
  if (n < minVal) return minVal;
  if (n > maxVal) return maxVal;
  return n;
}

function formatMonthLabelId_(ym) {
  var shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  var parts = String(ym || '').split('-');
  if (parts.length !== 2) return ym;
  var mIdx = parseInt(parts[1], 10) - 1;
  if (mIdx < 0 || mIdx > 11) return ym;
  return shortMonths[mIdx] + ' ' + parts[0];
}

function formatMonthLabelFullId_(ym) {
  var fullMonths = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  var parts = String(ym || '').split('-');
  if (parts.length !== 2) return ym;
  var mIdx = parseInt(parts[1], 10) - 1;
  if (mIdx < 0 || mIdx > 11) return ym;
  return fullMonths[mIdx] + ' ' + parts[0];
}

function mapToSortedArray_(obj) {
  var keys = Object.keys(obj);
  var arr = [];
  for (var i = 0; i < keys.length; i++) {
    arr.push({ kategori: keys[i], total: obj[keys[i]] });
  }
  arr.sort(function (a, b) { return b.total - a.total; });
  return arr;
}
