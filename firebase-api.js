/**
 * firebase-api.js
 * Mengendalikan sambungan ke Firebase (Auth & Firestore)
 * Pastikan anda menggantikan nilai firebaseConfig dengan projek Firebase anda sendiri.
 */

import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {/**
 * =========================================================================
 * ADAPTER FIREBASE REALTIME DATABASE (REST API) UNTUK GITHUB PAGES
 * Menggantikan Firestore & `google.script.run` secara automatik.
 * =========================================================================
 */

// TUKAR URL INI kepada URL Firebase Realtime Database anda!
// Pastikan berakhir dengan '/' (contoh: https://projek-anda-default-rtdb.asia-southeast1.firebasedatabase.app/)
const RTDB_CONFIG = {
  baseUrl: 'https://koku-pro-bb179-default-rtdb.asia-southeast1.firebasedatabase.app/'
};

function generateUuid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

// Helper: Tukar objek RTDB ({ id1: {...}, id2: {...} }) kepada Array ([{ firebase_id: id1, ... }])
function rtdbObjToArray(obj) {
  if (!obj || typeof obj !== 'object') return [];
  return Object.keys(obj).map(key => ({
    ...obj[key],
    firebase_id: key
  }));
}

// ==================== PENGURUS CACHE TEMPATAN (MEMORI + LOCALSTORAGE) ====================
const CACHE_PREFIX = 'koku_rtdb_cache_';
const CacheManager = {
  memory: {},
  get(key) {
    if (this.memory[key] !== undefined) return this.memory[key];
    try {
      const raw = localStorage.getItem(CACHE_PREFIX + key);
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        this.memory[key] = parsed;
        return parsed;
      }
    } catch (e) {
      console.warn('Cache read error:', e);
    }
    return null;
  },
  set(key, data) {
    this.memory[key] = data;
    try {
      localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(data));
    } catch (e) {
      console.warn('Cache write error:', e);
    }
  },
  upsert(key, item, sortFn) {
    const list = this.get(key);
    if (!Array.isArray(list)) return; // Jika cache belum wujud, biar get*List() muat turun penuh nanti
    const idx = list.findIndex(x => x.firebase_id === item.firebase_id);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...item };
    } else {
      list.push(item);
    }
    if (typeof sortFn === 'function') list.sort(sortFn);
    this.set(key, list);
  },
  upsertBulk(key, items, sortFn) {
    if (!Array.isArray(items) || items.length === 0) return;
    const list = this.get(key);
    if (!Array.isArray(list)) return;
    const map = new Map(list.map(x => [x.firebase_id, x]));
    items.forEach(item => {
      if (item && item.firebase_id) {
        const existing = map.get(item.firebase_id) || {};
        map.set(item.firebase_id, { ...existing, ...item });
      }
    });
    const updated = Array.from(map.values());
    if (typeof sortFn === 'function') updated.sort(sortFn);
    this.set(key, updated);
  },
  remove(key, docId) {
    const list = this.get(key);
    if (!Array.isArray(list)) return;
    const filtered = list.filter(x => x.firebase_id !== docId);
    this.set(key, filtered);
  },
  invalidate(key) {
    delete this.memory[key];
    try {
      localStorage.removeItem(CACHE_PREFIX + key);
    } catch (e) {}
  },
  clearAll() {
    this.memory = {};
    try {
      Object.keys(localStorage)
        .filter(k => k.startsWith(CACHE_PREFIX))
        .forEach(k => localStorage.removeItem(k));
    } catch (e) {}
  }
};

// Fungsi susunan konsisten untuk cache
const SORT_MURID = (a, b) => (a.nama || '').localeCompare(b.nama || '');
const SORT_GURU = (a, b) => (a.nama || '').localeCompare(b.nama || '');
const SORT_BY_TARIKH_DESC = (a, b) => (b.tarikh || b.timestamp || '').localeCompare(a.tarikh || a.timestamp || '');
const SORT_CARTA = (a, b) => (a.unit || '').localeCompare(b.unit || '');

// ==================== API FIREBASE REALTIME DATABASE (DENGAN CACHE TEMPATAN) ====================
const FirestoreAPI = {
  clearCache() {
    CacheManager.clearAll();
    return { status: 'success', message: 'Cache tempatan berjaya dikosongkan.' };
  },

  /**
   * Ambil satu dokumen sahaja dari cache tempatan terlebih dahulu.
   * Jika tiada dalam cache, baru muat turun dokumen tersebut sahaja dari server.
   */
  async getDoc(collectionName, docId, forceServer = false) {
    if (!docId) return null;
    if (!forceServer) {
      const list = CacheManager.get(collectionName);
      if (Array.isArray(list)) {
        const found = list.find(item => item.firebase_id === docId);
        if (found) return found;
      }
    }
    const res = await fetch(`${RTDB_CONFIG.baseUrl}${collectionName}/${encodeURIComponent(docId)}.json`);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data) {
      CacheManager.remove(collectionName, docId);
      return null;
    }
    const item = { ...data, firebase_id: docId };
    CacheManager.upsert(collectionName, item);
    return item;
  },

  /**
   * Segerakkan (muat turun) SATU dokumen sahaja yang berubah (add/update/delete)
   * ke dalam cache tempatan tanpa memuat turun semula seluruh koleksi.
   */
  async syncDoc(collectionName, docId, sortFn) {
    if (!docId) return { status: 'error', message: 'ID dokumen tidak sah.' };
    const res = await fetch(`${RTDB_CONFIG.baseUrl}${collectionName}/${encodeURIComponent(docId)}.json`);
    if (!res.ok) return { status: 'error', message: 'Gagal menyegerakkan dokumen.' };
    const data = await res.json();
    if (!data) {
      // Dokumen telah dipadam di server -> buang dari cache sahaja
      CacheManager.remove(collectionName, docId);
      return { status: 'success', action: 'deleted', id: docId };
    }
    const item = { ...data, firebase_id: docId };
    CacheManager.upsert(collectionName, item, sortFn);
    return { status: 'success', action: 'upserted', data: item };
  },

  async deleteAllInCollection(collectionName) {
    const res = await fetch(`${RTDB_CONFIG.baseUrl}${collectionName}.json`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Gagal memadam dokumen pukal.');
    CacheManager.invalidate(collectionName);
    return 'Semua';
  },

  async deleteDoc(collectionName, docId) {
    if (!docId) return { status: 'error', message: 'ID dokumen tidak sah.' };
    const res = await fetch(`${RTDB_CONFIG.baseUrl}${collectionName}/${encodeURIComponent(docId)}.json`, {
      method: 'DELETE'
    });
    if (res.ok) {
      CacheManager.remove(collectionName, docId);
      return { status: 'success', message: 'Rekod berjaya dipadam!' };
    }
    return { status: 'error', message: 'Gagal memadam rekod.' };
  },

  // --- UNIT KOKURIKULUM ---
  async addUnitKoku(data) {
    data.timestamp = new Date().toISOString();
    const res = await fetch(`${RTDB_CONFIG.baseUrl}unit_koku.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    const json = await res.json();
    if (res.ok && json.name) {
      CacheManager.upsert('unit_koku', { ...data, firebase_id: json.name });
      return { status: 'success', message: 'Unit Kokurikulum berjaya didaftarkan!' };
    }
    return { status: 'error', message: 'Ralat menyimpan unit.' };
  },

  async getUnitKokuList() {
    const cached = CacheManager.get('unit_koku');
    if (cached) return { status: 'success', data: cached };

    const res = await fetch(`${RTDB_CONFIG.baseUrl}unit_koku.json`);
    if (!res.ok) return { status: 'error', message: 'Gagal memuat turun data unit.' };
    const json = await res.json();
    const list = rtdbObjToArray(json);
    CacheManager.set('unit_koku', list);
    return { status: 'success', data: list };
  },

  deleteUnitKoku(id) { return this.deleteDoc('unit_koku', id); },
  async deleteAllUnitKoku() {
    await this.deleteAllInCollection('unit_koku');
    return { status: 'success', message: 'Semua rekod unit kokurikulum berjaya dipadam sepenuhnya.' };
  },

  // --- MURID ---
  async addMurid(data) {
    data.timestamp = new Date().toISOString();
    const res = await fetch(`${RTDB_CONFIG.baseUrl}murid.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    const json = await res.json();
    if (res.ok && json.name) {
      CacheManager.upsert('murid', { ...data, firebase_id: json.name }, SORT_MURID);
      return { status: 'success', message: 'Rekod murid berjaya didaftarkan!' };
    }
    return { status: 'error', message: 'Ralat menyimpan murid.' };
  },

  async updateMurid(docId, data) {
    data.updated_at = new Date().toISOString();
    const res = await fetch(`${RTDB_CONFIG.baseUrl}murid/${encodeURIComponent(docId)}.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    if (res.ok) {
      const cached = CacheManager.get('murid') || [];
      const existing = cached.find(m => m.firebase_id === docId) || {};
      CacheManager.upsert('murid', { ...existing, ...data, firebase_id: docId }, SORT_MURID);
      return { status: 'success', message: 'Rekod murid berjaya dikemaskini!' };
    }
    return { status: 'error', message: 'Ralat kemaskini murid.' };
  },

  async addMuridBulk(dataArray) {
    const timestamp = new Date().toISOString();
    const patchObj = {};
    const items = dataArray.slice(0, 2000).map(item => {
      const id = generateUuid();
      const record = { ...item, timestamp };
      patchObj[id] = record;
      return { ...record, firebase_id: id };
    });

    const res = await fetch(`${RTDB_CONFIG.baseUrl}murid.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patchObj)
    });
    if (!res.ok) return { status: 'error', message: 'Ralat muat naik pukal murid.' };
    CacheManager.upsertBulk('murid', items, SORT_MURID);
    return { status: 'success', message: `${items.length} rekod berjaya dimuat naik!` };
  },

  async getMuridList() {
    const cached = CacheManager.get('murid');
    if (cached) return { status: 'success', data: cached };

    const res = await fetch(`${RTDB_CONFIG.baseUrl}murid.json`);
    if (!res.ok) return { status: 'error', message: 'Gagal memuat turun data murid.' };
    const json = await res.json();
    const list = rtdbObjToArray(json).sort(SORT_MURID);
    CacheManager.set('murid', list);
    return { status: 'success', data: list };
  },

  deleteMurid(id) { return this.deleteDoc('murid', id); },
  async deleteAllMurid() {
    await this.deleteAllInCollection('murid');
    return { status: 'success', message: 'Semua rekod murid berjaya dipadam sepenuhnya.' };
  },

  // --- GURU ---
  async addGuru(data) {
    data.timestamp = new Date().toISOString();
    const res = await fetch(`${RTDB_CONFIG.baseUrl}guru.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    const json = await res.json();
    if (res.ok && json.name) {
      CacheManager.upsert('guru', { ...data, firebase_id: json.name }, SORT_GURU);
      return { status: 'success', message: 'Rekod guru berjaya didaftarkan!' };
    }
    return { status: 'error', message: 'Ralat menyimpan guru.' };
  },

  async addGuruBulk(dataArray) {
    const timestamp = new Date().toISOString();
    const patchObj = {};
    const items = dataArray.map(item => {
      const id = generateUuid();
      const record = { ...item, timestamp };
      patchObj[id] = record;
      return { ...record, firebase_id: id };
    });
    const res = await fetch(`${RTDB_CONFIG.baseUrl}guru.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patchObj)
    });
    if (res.ok) {
      CacheManager.upsertBulk('guru', items, SORT_GURU);
      return { status: 'success', message: `${items.length} rekod guru dimuat naik!` };
    }
    return { status: 'error', message: 'Ralat muat naik pukal guru.' };
  },

  async getGuruList() {
    const cached = CacheManager.get('guru');
    if (cached) return { status: 'success', data: cached };

    const res = await fetch(`${RTDB_CONFIG.baseUrl}guru.json`);
    if (!res.ok) return { status: 'error', message: 'Gagal memuat turun data guru.' };
    const json = await res.json();
    const list = rtdbObjToArray(json).sort(SORT_GURU);
    CacheManager.set('guru', list);
    return { status: 'success', data: list };
  },

  deleteGuru(id) { return this.deleteDoc('guru', id); },
  async deleteAllGuru() {
    await this.deleteAllInCollection('guru');
    return { status: 'success', message: 'Semua rekod guru berjaya dipadam sepenuhnya.' };
  },

  async deleteAllMuridAndGuru() {
    await this.deleteAllInCollection('murid');
    await this.deleteAllInCollection('guru');
    return { status: 'success', message: 'Berjaya mengosongkan data tahun baharu: Semua murid & guru telah dipadam.' };
  },

  // --- KEHADIRAN ---
  async saveKehadiran(data) {
    const safeUnitId = String(data.unit || '').replace(/[^a-zA-Z0-9]/g, '_');
    const safePerjId = String(data.perjumpaan || '').trim().replace(/[^a-zA-Z0-9]/g, '_');
    const safeTahunId = String(data.tahun || '').trim().replace(/[^a-zA-Z0-9]/g, '_');
    const docId = safePerjId ? `P${safePerjId}_${safeUnitId}${safeTahunId ? '_' + safeTahunId : ''}` : `${data.tarikh}_${safeUnitId}`;

    let currentRekod = {};
    const cachedList = CacheManager.get('kehadiran');
    const existingCached = Array.isArray(cachedList) ? cachedList.find(item => item.firebase_id === docId) : null;
    if (existingCached && existingCached.rekod) {
      currentRekod = { ...existingCached.rekod };
    } else {
      const getRes = await fetch(`${RTDB_CONFIG.baseUrl}kehadiran/${encodeURIComponent(docId)}.json`);
      if (getRes.ok) {
        const existingJson = await getRes.json();
        currentRekod = (existingJson && existingJson.rekod) || {};
      }
    }
    for (const k in data.rekod) currentRekod[k] = data.rekod[k];

    const payloadObj = {
      tarikh: data.tarikh,
      unit: data.unit,
      perjumpaan: String(data.perjumpaan || ''),
      tahun: String(data.tahun || ''),
      rekod: currentRekod,
      timestamp: new Date().toISOString()
    };

    const patchRes = await fetch(`${RTDB_CONFIG.baseUrl}kehadiran/${encodeURIComponent(docId)}.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadObj)
    });
    if (patchRes.ok) {
      CacheManager.upsert('kehadiran', { ...payloadObj, firebase_id: docId }, SORT_BY_TARIKH_DESC);
      return { status: 'success', message: 'Rekod kehadiran berjaya disimpan!' };
    }
    return { status: 'error', message: 'Ralat menyimpan kehadiran.' };
  },

  async getKehadiranList() {
    const cached = CacheManager.get('kehadiran');
    if (cached) return { status: 'success', data: cached };

    const res = await fetch(`${RTDB_CONFIG.baseUrl}kehadiran.json`);
    if (!res.ok) return { status: 'error', message: 'Gagal memuat turun senarai kehadiran.' };
    const json = await res.json();
    const list = rtdbObjToArray(json).sort(SORT_BY_TARIKH_DESC);
    CacheManager.set('kehadiran', list);
    return { status: 'success', data: list };
  },

  deleteKehadiran(id) { return this.deleteDoc('kehadiran', id); },
  async deleteAllKehadiran() {
    await this.deleteAllInCollection('kehadiran');
    return { status: 'success', message: 'Semua rekod kehadiran berjaya dipadam sepenuhnya.' };
  },

  async findKehadiranForUnitPerjumpaan(unit, perjumpaan, tarikh) {
    // Guna cache getKehadiranList() supaya tidak perlu read server berulang kali
    const listRes = await this.getKehadiranList();
    if (listRes.status !== 'success') throw new Error('Gagal menyemak rekod kehadiran.');
    const items = listRes.data || [];
    const targetP = String(perjumpaan || '').trim();
    const mergedRekod = {};
    let latestTarikh = '';
    let foundAny = false;
    let fallbackMatch = null;
    const filledYears = [];

    for (const item of items) {
      const rekod = item.rekod || {};
      const keys = Object.keys(rekod);
      if (keys.length === 0) continue;

      if (item.unit === unit && String(item.perjumpaan || '').trim() === targetP) {
        foundAny = true;
        if (item.tahun && !filledYears.includes(item.tahun)) filledYears.push(item.tahun);
        for (const k of keys) mergedRekod[k] = rekod[k];
        if ((item.tarikh || '') > latestTarikh) latestTarikh = item.tarikh || '';
      }
      if (!foundAny && tarikh && item.unit === unit && item.tarikh === tarikh && !item.perjumpaan) {
        fallbackMatch = { exists: true, data: rekod, tarikh: item.tarikh || '', filledYears: item.tahun ? [item.tahun] : [] };
      }
    }
    if (foundAny) return { exists: true, data: mergedRekod, tarikh: latestTarikh, filledYears };
    if (fallbackMatch) return fallbackMatch;
    return { exists: false, data: {}, tarikh: '', filledYears: [] };
  },

  async hasExistingLaporan(unit, perjumpaan) {
    // Guna cache getLaporanList() supaya tidak perlu read server berulang kali
    const listRes = await this.getLaporanList();
    if (listRes.status !== 'success') throw new Error('Gagal menyemak rekod laporan.');
    const items = listRes.data || [];
    const targetP = String(perjumpaan || '').trim();
    return items.some(item => item.unit === unit && String(item.perjumpaan || '').trim() === targetP);
  },

  async checkLaporanEligibility(unit, perjumpaan, tarikh) {
    if (!unit || !perjumpaan) return { status: 'error', message: 'Sila pilih Unit dan Perjumpaan Ke- terlebih dahulu.' };
    const reportExists = await this.hasExistingLaporan(unit, perjumpaan);
    const attCheck = await this.findKehadiranForUnitPerjumpaan(unit, perjumpaan, tarikh);
    return {
      status: 'success',
      reportExists,
      attendanceExists: attCheck.exists,
      attendanceData: attCheck.data || {},
      attendanceTarikh: attCheck.tarikh || '',
      filledYears: attCheck.filledYears || []
    };
  },

  // --- LAPORAN ---
  async addLaporan(data) {
    if (!data.unit || !data.perjumpaan) return { status: 'error', message: 'Sila lengkapkan Unit Kokurikulum dan Perjumpaan Ke-.' };
    if (await this.hasExistingLaporan(data.unit, data.perjumpaan)) {
      return { status: 'error', message: `Laporan bagi ${data.unit} (Perjumpaan Ke-${data.perjumpaan}) telah pun dibuat.` };
    }
    const attCheck = await this.findKehadiranForUnitPerjumpaan(data.unit, data.perjumpaan, data.tarikh);
    if (!attCheck.exists) {
      return { status: 'error', message: `Kehadiran bagi ${data.unit} (Perjumpaan Ke-${data.perjumpaan}) belum diisi.` };
    }
    data.timestamp = new Date().toISOString();
    const res = await fetch(`${RTDB_CONFIG.baseUrl}laporan.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    const json = await res.json();
    if (res.ok && json.name) {
      CacheManager.upsert('laporan', { ...data, firebase_id: json.name }, SORT_BY_TARIKH_DESC);
      return { status: 'success', message: 'Laporan perjumpaan berjaya disimpan!' };
    }
    return { status: 'error', message: 'Ralat menyimpan laporan.' };
  },

  async getLaporanList() {
    const cached = CacheManager.get('laporan');
    if (cached) return { status: 'success', data: cached };

    const res = await fetch(`${RTDB_CONFIG.baseUrl}laporan.json`);
    if (!res.ok) return { status: 'error', message: 'Gagal memuat turun senarai laporan.' };
    const json = await res.json();
    const list = rtdbObjToArray(json).sort(SORT_BY_TARIKH_DESC);
    CacheManager.set('laporan', list);
    return { status: 'success', data: list };
  },

  async updateLaporan(docId, data) {
    data.updated_at = new Date().toISOString();
    const res = await fetch(`${RTDB_CONFIG.baseUrl}laporan/${encodeURIComponent(docId)}.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    if (res.ok) {
      const cached = CacheManager.get('laporan') || [];
      const existing = cached.find(l => l.firebase_id === docId) || {};
      CacheManager.upsert('laporan', { ...existing, ...data, firebase_id: docId }, SORT_BY_TARIKH_DESC);
      return { status: 'success', message: 'Laporan perjumpaan berjaya dikemaskini!' };
    }
    return { status: 'error', message: 'Ralat kemaskini laporan.' };
  },

  deleteLaporan(id) { return this.deleteDoc('laporan', id); },
  async deleteAllLaporan() {
    await this.deleteAllInCollection('laporan');
    return { status: 'success', message: 'Semua rekod laporan perjumpaan berjaya dipadam sepenuhnya.' };
  },

  // --- PAJSK ---
  async addPenglibatanPencapaianBulk(dataArray) {
    if (!Array.isArray(dataArray) || dataArray.length === 0) {
      return { status: 'error', message: 'Tiada rekod murid untuk disimpan.' };
    }
    const timestamp = new Date().toISOString();
    const patchObj = {};
    const items = dataArray.map(item => {
      const id = generateUuid();
      const record = { ...item, timestamp };
      patchObj[id] = record;
      return { ...record, firebase_id: id };
    });
    const res = await fetch(`${RTDB_CONFIG.baseUrl}penglibatan_pencapaian.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patchObj)
    });
    if (res.ok) {
      CacheManager.upsertBulk('penglibatan_pencapaian', items, SORT_BY_TARIKH_DESC);
      return { status: 'success', message: `${items.length} rekod pelibatan & pencapaian berjaya disimpan!` };
    }
    return { status: 'error', message: 'Ralat Pukal Realtime Database.' };
  },

  async getPenglibatanPencapaianList() {
    const cached = CacheManager.get('penglibatan_pencapaian');
    if (cached) return { status: 'success', data: cached };

    const res = await fetch(`${RTDB_CONFIG.baseUrl}penglibatan_pencapaian.json`);
    if (!res.ok) return { status: 'error', message: 'Gagal memuat turun rekod pelibatan & pencapaian.' };
    const json = await res.json();
    const list = rtdbObjToArray(json).sort(SORT_BY_TARIKH_DESC);
    CacheManager.set('penglibatan_pencapaian', list);
    return { status: 'success', data: list };
  },

  deletePenglibatanPencapaian(id) { return this.deleteDoc('penglibatan_pencapaian', id); },
  async deleteAllPenglibatanPencapaian() {
    await this.deleteAllInCollection('penglibatan_pencapaian');
    return { status: 'success', message: 'Semua rekod pelibatan & pencapaian berjaya dipadam sepenuhnya.' };
  },

  // Alias bagi panggilan frontend yang menggunakan ejaan "Pelibatan"
  addPelibatanPencapaianBulk(dataArray) { return this.addPenglibatanPencapaianBulk(dataArray); },
  getPelibatanPencapaianList() { return this.getPenglibatanPencapaianList(); },
  deletePelibatanPencapaian(id) { return this.deletePenglibatanPencapaian(id); },
  deleteAllPelibatanPencapaian() { return this.deleteAllPenglibatanPencapaian(); },

  // --- TETAPAN ---
  async getAppSettings() {
    const cached = CacheManager.get('tetapan');
    if (cached) return { status: 'success', data: cached };

    const defaultSettings = {
      nama_sekolah: 'Sistem Kokurikulum Sekolah',
      masa_perjumpaan: '2:00 - 4:00 Petang',
      logo_base64: '',
      bg_base64: '',
      admin_id: 'admin',
      admin_pass: 'admin123'
    };
    const res = await fetch(`${RTDB_CONFIG.baseUrl}tetapan/app_config.json`);
    if (res.ok) {
      const json = await res.json();
      const merged = { ...defaultSettings, ...(json || {}) };
      CacheManager.set('tetapan', merged);
      return { status: 'success', data: merged };
    }
    return { status: 'success', data: defaultSettings };
  },

  async saveAppSettings(data) {
    const payloadObj = { ...data, timestamp: new Date().toISOString() };
    const res = await fetch(`${RTDB_CONFIG.baseUrl}tetapan/app_config.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadObj)
    });
    if (res.ok) {
      const current = CacheManager.get('tetapan') || {};
      CacheManager.set('tetapan', { ...current, ...payloadObj });
      return { status: 'success', message: 'Tetapan aplikasi berjaya disimpan!' };
    }
    return { status: 'error', message: 'Ralat Realtime Database.' };
  },

  // --- CARTA ORGANISASI ---
  async saveCartaOrganisasi(data) {
    if (!data || !data.kategori || !data.unit) return { status: 'error', message: 'Sila pilih Kategori dan Unit.' };
    const safeUnitId = String(data.unit).replace(/[^a-zA-Z0-9]/g, '_');
    const safeKatId = String(data.kategori).replace(/[^a-zA-Z0-9]/g, '_');
    const docId = `${safeKatId}_${safeUnitId}`;
    data.timestamp = new Date().toISOString();
    const res = await fetch(`${RTDB_CONFIG.baseUrl}carta_organisasi/${encodeURIComponent(docId)}.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    if (res.ok) {
      CacheManager.upsert('carta_organisasi', { ...data, firebase_id: docId }, SORT_CARTA);
      return { status: 'success', message: `Carta Organisasi bagi ${data.unit} berjaya disimpan!` };
    }
    return { status: 'error', message: 'Ralat Realtime Database.' };
  },

  async getCartaOrganisasiList() {
    const cached = CacheManager.get('carta_organisasi');
    if (cached) return { status: 'success', data: cached };

    const res = await fetch(`${RTDB_CONFIG.baseUrl}carta_organisasi.json`);
    if (!res.ok) return { status: 'error', message: 'Gagal memuat turun senarai carta organisasi.' };
    const json = await res.json();
    const list = rtdbObjToArray(json).sort(SORT_CARTA);
    CacheManager.set('carta_organisasi', list);
    return { status: 'success', data: list };
  },

  deleteCartaOrganisasi(id) { return this.deleteDoc('carta_organisasi', id); }
};

// ==================== POLYFILL: google.script.run ====================
function createScriptRunner() {
  let successHandler = null;
  let failureHandler = null;

  const runner = {
    withSuccessHandler(fn) {
      successHandler = fn;
      return proxy;
    },
    withFailureHandler(fn) {
      failureHandler = fn;
      return proxy;
    }
  };

  const proxy = new Proxy(runner, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof FirestoreAPI[prop] === 'function') {
        return function(...args) {
          Promise.resolve()
            .then(() => FirestoreAPI[prop](...args))
            .then(result => {
              if (typeof successHandler === 'function') successHandler(result);
            })
            .catch(err => {
              console.error(`Ralat panggilan ${String(prop)}:`, err);
              if (typeof failureHandler === 'function') failureHandler(err);
            });
        };
      }
      return undefined;
    }
  });

  return proxy;
}

window.google = window.google || {};
window.google.script = window.google.script || {};
Object.defineProperty(window.google.script, 'run', {
  get() {
    return createScriptRunner();
  }
});

// ==================== REALTIME SYNC (SERVER-SENT EVENTS / SSE) ====================
// Hanya memuat turun rekod yang ditambah/diubah/dipadam sahaja ke dalam cache tempatan
// Koleksi 'laporan' dikeluarkan daripada SSE untuk menjimatkan bandwidth (gambar Base64)
const REALTIME_COLLECTIONS = [
  { name: 'murid', sortFn: SORT_MURID },
  { name: 'guru', sortFn: SORT_GURU },
  { name: 'kehadiran', sortFn: SORT_BY_TARIKH_DESC },
  { name: 'penglibatan_pencapaian', sortFn: SORT_BY_TARIKH_DESC },
  { name: 'carta_organisasi', sortFn: SORT_CARTA }
];

const realtimeSources = {};

function startRealtimeSync(onDataChanged) {
  if (typeof EventSource === 'undefined') {
    console.warn('Pelayar ini tidak menyokong EventSource untuk Realtime Sync.');
    return;
  }

  REALTIME_COLLECTIONS.forEach(({ name, sortFn }) => {
    if (realtimeSources[name]) return; // Elak sambungan berganda

    const url = `${RTDB_CONFIG.baseUrl}${name}.json`;
    const es = new EventSource(url);
    let isInitialSnapshot = true;

    const handleEvent = (e) => {
      if (!e || !e.data || e.data === 'null') return;
      try {
        const payload = JSON.parse(e.data);
        const path = payload.path || '/';
        const data = payload.data;

        // Abaikan muat turun penuh kali pertama jika cache sudah wujud
        if (isInitialSnapshot && path === '/') {
          isInitialSnapshot = false;
          if (!CacheManager.get(name) && data && typeof data === 'object') {
            const list = rtdbObjToArray(data);
            if (typeof sortFn === 'function') list.sort(sortFn);
            CacheManager.set(name, list);
            if (typeof onDataChanged === 'function') onDataChanged(name);
          }
          return;
        }
        isInitialSnapshot = false;

        // Jika ada perubahan pada SATU rekod sahaja (path seperti '/-Nxyz123')
        const parts = path.split('/').filter(Boolean);
        if (parts.length === 1) {
          const docId = parts[0];
          if (data === null) {
            // Rekod dipadam di peranti lain
            CacheManager.remove(name, docId);
          } else if (typeof data === 'object') {
            // Rekod baharu ditambah atau dikemaskini di peranti lain
            CacheManager.upsert(name, { ...data, firebase_id: docId }, sortFn);
          }
          if (typeof onDataChanged === 'function') onDataChanged(name);
        } else if (parts.length > 1) {
          // Perubahan sebahagian medan dalam satu rekod -> segerakkan 1 rekod itu sahaja
          const docId = parts[0];
          FirestoreAPI.syncDoc(name, docId, sortFn).then(() => {
            if (typeof onDataChanged === 'function') onDataChanged(name);
          });
        }
      } catch (err) {
        console.warn(`Ralat memproses kemaskini realtime (${name}):`, err);
      }
    };

    es.addEventListener('put', handleEvent);
    es.addEventListener('patch', handleEvent);
    es.onerror = () => {
      // EventSource akan cuba menyambung semula secara automatik
    };

    realtimeSources[name] = es;
  });
}

window.startRealtimeSync = startRealtimeSync;
    return onSnapshot(colRef, (snapshot) => {
        const items = [];
        snapshot.forEach((docSnap) => {
            items.push({ id: docSnap.id, ...docSnap.data() });
        });
        callback(items);
    }, (error) => {
        console.error(`Ralat membaca koleksi ${collectionName}:`, error);
    });
}

/**
 * Menambah rekod baharu
 */
export async function addRecord(collectionName, data) {
    if (!db || !currentUser) {
        return { id: 'local_' + Date.now(), ...data };
    }
    const colRef = getPublicCollection(collectionName);
    const docRef = await addDoc(colRef, {
        ...data,
        createdAt: new Date().toISOString()
    });
    return { id: docRef.id, ...data };
}

/**
 * Mengemaskini rekod sedia ada
 */
export async function updateRecord(collectionName, id, data) {
    if (!db || !currentUser || id.startsWith('local_')) return true;
    const docRef = doc(db, 'artifacts', appId, 'public', 'data', collectionName, id);
    await updateDoc(docRef, {
        ...data,
        updatedAt: new Date().toISOString()
    });
    return true;
}

/**
 * Memadam rekod
 */
export async function deleteRecord(collectionName, id) {
    if (!db || !currentUser || id.startsWith('local_')) return true;
    const docRef = doc(db, 'artifacts', appId, 'public', 'data', collectionName, id);
    await deleteDoc(docRef);
    return true;
}

export { currentUser };
