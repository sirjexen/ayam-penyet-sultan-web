// ============================================================================
// Ayam Penyet Cabe Ijo Sultan — Kasir Web (pendamping APK Android)
// Firebase JS SDK v10.12.2 via CDN (modular). Data sama persis dengan APK:
//   products: { name, sellingPrice, isActive }
//   sales:    { dateTime (epoch ms), total, notes, paymentMethod: "Cash"|"QRIS" }
//   sales/{saleId}/items: { saleId, productId, productName, quantity, price, subtotal }
//   expenses: { dateTime (epoch ms), category, amount, description }
// ============================================================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  writeBatch,
  getDocs
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ---------- Konfigurasi (dari firebase-config.js / window.FIREBASE_CONFIG) ----------
const cfg = window.FIREBASE_CONFIG || null;
const CONFIG_OK = !!(
  cfg &&
  cfg.apiKey &&
  !/MASUKKAN|GANTI|CONTOH|PLACEHOLDER|YOUR_/i.test(String(cfg.apiKey))
);
let auth = null;
let db = null;
if (CONFIG_OK) {
  const app = initializeApp(cfg);
  auth = getAuth(app);
  db = getFirestore(app);
}

const EXPENSE_CATEGORIES = ["Bahan Baku", "Operasional", "Transportasi", "Kemasan", "Lainnya"];
const PAYMENT_METHODS = ["Cash", "QRIS"];
// Field tampilan Firestore (sama seperti APK v1.6): tanggal/waktu Asia/Jakarta.
function displayFields(epochMs) {
  const d = new Date(epochMs);
  const tanggal = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const waktu = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  return { tanggal, waktu };
}

const BATCH_LIMIT = 450;

// ---------- State global ----------
const state = { products: [], sales: [], expenses: [] };
let unsubscribers = [];
let currentUser = null;
let activeSection = "beranda";
const itemCache = new Map(); // saleId -> array items (diambil saat dibutuhkan)
let expandedSaleId = null;
const cart = new Map(); // productId -> { product, qty }
let editingProductId = null;
let editingExpenseId = null;
let lastReport = null;

// ---------- Generator ID 16 digit (Date.now()*1000 + acak 0-999, selalu naik & unik per sesi) ----------
let idCounter = 0;
function genId() {
  const candidate = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  idCounter = candidate > idCounter ? candidate : idCounter + 1;
  return String(idCounter);
}

// ---------- Utilitas ----------
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
const fmtRp = (n) => "Rp " + (Number(n) || 0).toLocaleString("id-ID");
const fmtNum = (n) => (Number(n) || 0).toLocaleString("id-ID");
const fmtDateTime = (ts) =>
  new Date(ts).toLocaleString("id-ID", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const fmtDate = (ts) =>
  new Date(ts).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
const fmtTime = (ts) =>
  new Date(ts).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
const fmtDayDate = (ts) =>
  new Date(ts).toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
function toLocalInputValue(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const startOfDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const endOfDay = (t) => { const d = new Date(t); d.setHours(23, 59, 59, 999); return d.getTime(); };

let toastTimer = null;
function toast(msg, type = "ok") {
  const t = $("toast");
  t.textContent = msg;
  t.className = "toast show " + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3500);
}

function stampName() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// AUTENTIKASI — satu-satunya gerbang: onAuthStateChanged.
// Hanya ada form MASUK (signInWithEmailAndPassword). Tidak ada pendaftaran.
// ============================================================================
function authErrorMessage(err) {
  switch (err && err.code) {
    case "auth/invalid-email": return "Format email tidak valid.";
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential": return "Email atau kata sandi salah.";
    case "auth/too-many-requests": return "Terlalu banyak percobaan. Coba lagi beberapa saat.";
    case "auth/network-request-failed": return "Tidak ada koneksi internet.";
    default: return "Gagal masuk: " + ((err && err.message) || "terjadi kesalahan");
  }
}
function showLogin() {
  $("appScreen").classList.add("hidden");
  $("loginScreen").classList.remove("hidden");
}
function showApp() {
  $("loginScreen").classList.add("hidden");
  $("appScreen").classList.remove("hidden");
  $("userEmail").textContent = currentUser && currentUser.email ? currentUser.email : "";
  showSection("beranda");
}

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!CONFIG_OK) {
    $("loginError").textContent =
      "firebase-config.js belum diisi nilai asli. Ganti nilai penanda (MASUKKAN_...) dengan konfigurasi Web app dari Firebase Console project ayam-penyet-sultan-3083a, lalu muat ulang halaman.";
    return;
  }
  const email = $("loginEmail").value.trim();
  const password = $("loginPassword").value;
  $("loginError").textContent = "";
  $("btnLogin").disabled = true;
  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    $("loginError").textContent = authErrorMessage(err);
  } finally {
    $("btnLogin").disabled = false;
  }
});

$("btnLogout").addEventListener("click", async () => {
  try {
    await signOut(auth);
  } catch (err) {
    toast("Gagal keluar: " + err.message, "error");
  }
});

// ---------- Listener real-time; dilepas semua saat logout ----------
function startListeners() {
  stopListeners();
  unsubscribers.push(
    onSnapshot(collection(db, "products"), (snap) => {
      state.products = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      onDataChanged();
    })
  );
  unsubscribers.push(
    onSnapshot(query(collection(db, "sales"), orderBy("dateTime", "desc")), (snap) => {
      state.sales = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      onDataChanged();
    })
  );
  unsubscribers.push(
    onSnapshot(query(collection(db, "expenses"), orderBy("dateTime", "desc")), (snap) => {
      state.expenses = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      onDataChanged();
    })
  );
}
function stopListeners() {
  unsubscribers.forEach((u) => u());
  unsubscribers = [];
  state.products = [];
  state.sales = [];
  state.expenses = [];
  itemCache.clear();
  cart.clear();
  expandedSaleId = null;
}
function onDataChanged() {
  renderActive();
}

if (CONFIG_OK) {
  onAuthStateChanged(auth, (user) => {
    currentUser = user;
    if (user) {
      showApp();
      startListeners();
    } else {
      stopListeners();
      showLogin();
    }
  });
} else {
  showLogin();
  $("loginError").textContent =
    "firebase-config.js belum diisi nilai asli (masih berisi penanda MASUKKAN_...). Isi dengan konfigurasi Web app dari Firebase Console project ayam-penyet-sultan-3083a, lalu muat ulang halaman.";
}

// ============================================================================
// NAVIGASI
// ============================================================================
document.querySelectorAll("[data-nav]").forEach((btn) =>
  btn.addEventListener("click", () => showSection(btn.dataset.nav))
);
function showSection(name) {
  activeSection = name;
  document.querySelectorAll(".page").forEach((p) => p.classList.toggle("active", p.dataset.section === name));
  document.querySelectorAll("[data-nav]").forEach((b) => b.classList.toggle("active", b.dataset.nav === name));
  renderActive();
}
function renderActive() {
  if (!db) return;
  switch (activeSection) {
    case "beranda": renderHome(); break;
    case "jual": renderKasir(); break;
    case "riwayat": renderRiwayat(); break;
    case "laporan": renderLaporan(); break;
    case "katalog": renderKatalog(); break;
    case "biaya": renderBiaya(); break;
  }
}

// ============================================================================
// 1. BERANDA — ringkasan hari ini + transaksi terakhir
// ============================================================================
function renderHome() {
  const now = Date.now();
  $("homeDate").textContent = fmtDayDate(now);
  const s0 = startOfDay(now);
  const s1 = endOfDay(now);
  const salesToday = state.sales.filter((s) => s.dateTime >= s0 && s.dateTime <= s1);
  const expToday = state.expenses.filter((e) => e.dateTime >= s0 && e.dateTime <= s1);
  const totalSales = salesToday.reduce((a, s) => a + (Number(s.total) || 0), 0);
  const totalExp = expToday.reduce((a, e) => a + (Number(e.amount) || 0), 0);
  $("homeSales").textContent = fmtRp(totalSales);
  $("homeTrx").textContent = fmtNum(salesToday.length);
  $("homeExp").textContent = fmtRp(totalExp);
  $("homeProfit").textContent = fmtRp(totalSales - totalExp); // laba kotor = penjualan - pengeluaran

  const recent = state.sales.slice(0, 10);
  $("homeRecent").innerHTML = recent.length === 0
    ? '<p class="empty">Belum ada transaksi.</p>'
    : recent.map((s) => `
      <div class="row">
        <div class="row-main">
          <span class="row-title">${esc(fmtTime(s.dateTime))}</span>
          <span class="badge ${s.paymentMethod === "QRIS" ? "badge-qris" : "badge-cash"}">${esc(s.paymentMethod)}</span>
          ${s.notes ? `<span class="muted small">${esc(s.notes)}</span>` : ""}
        </div>
        <span class="row-amount">${fmtRp(s.total)}</span>
      </div>`).join("");
}

// ============================================================================
// 2. JUAL (KASIR) — produk aktif + keranjang + simpan satu batch (sales + items)
// ============================================================================
function renderKasir() {
  renderProductGrid();
  renderCart();
}
function renderProductGrid() {
  const active = state.products
    .filter((p) => p.isActive)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), "id"));
  const grid = $("productGrid");
  grid.innerHTML = active.length === 0
    ? '<p class="empty">Belum ada produk aktif. Tambahkan di menu Katalog.</p>'
    : active.map((p) => `
      <button type="button" class="product-card" data-add="${esc(p.id)}">
        <span class="product-name">${esc(p.name)}</span>
        <span class="product-price">${fmtRp(p.sellingPrice)}</span>
      </button>`).join("");
  grid.querySelectorAll("[data-add]").forEach((b) =>
    b.addEventListener("click", () => {
      const p = state.products.find((x) => x.id === b.dataset.add);
      if (!p) return;
      const c = cart.get(p.id);
      if (c) c.qty += 1;
      else cart.set(p.id, { product: p, qty: 1 });
      renderCart();
    })
  );
}
function cartTotal() {
  let t = 0;
  cart.forEach((c) => { t += c.qty * (Number(c.product.sellingPrice) || 0); });
  return t;
}
function changeQty(id, delta) {
  const c = cart.get(id);
  if (!c) return;
  c.qty += delta;
  if (c.qty <= 0) cart.delete(id);
  renderCart();
}
function renderCart() {
  const box = $("cartItems");
  if (cart.size === 0) {
    box.innerHTML = '<p class="empty">Keranjang kosong. Ketuk produk untuk menambah.</p>';
  } else {
    box.innerHTML = [...cart.values()].map(({ product, qty }) => `
      <div class="cart-row">
        <div class="cart-info">
          <span class="row-title">${esc(product.name)}</span>
          <span class="muted small">${fmtRp(product.sellingPrice)} / item</span>
        </div>
        <div class="qty-ctrl">
          <button type="button" class="qty-btn" data-dec="${esc(product.id)}" aria-label="Kurangi">−</button>
          <span class="qty">${fmtNum(qty)}</span>
          <button type="button" class="qty-btn" data-inc="${esc(product.id)}" aria-label="Tambah">+</button>
        </div>
        <span class="row-amount">${fmtRp(qty * product.sellingPrice)}</span>
      </div>`).join("");
    box.querySelectorAll("[data-inc]").forEach((b) => b.addEventListener("click", () => changeQty(b.dataset.inc, 1)));
    box.querySelectorAll("[data-dec]").forEach((b) => b.addEventListener("click", () => changeQty(b.dataset.dec, -1)));
  }
  $("cartTotal").textContent = fmtRp(cartTotal());
  $("btnSaveSale").disabled = cart.size === 0;
}

$("btnSaveSale").addEventListener("click", async () => {
  if (cart.size === 0 || !db) return;
  const paymentMethod = document.querySelector('input[name="pay"]:checked').value;
  if (!PAYMENT_METHODS.includes(paymentMethod)) {
    toast("Pilih metode pembayaran (Cash atau QRIS).", "error");
    return;
  }
  const notes = $("saleNotes").value.trim();
  const saleId = genId();
  const items = [];
  cart.forEach(({ product, qty }) => {
    items.push({
      saleId,
      productId: product.id,
      productName: product.name,          // snapshot nama saat transaksi
      quantity: qty,
      price: product.sellingPrice,        // snapshot harga saat transaksi
      subtotal: qty * product.sellingPrice
    });
  });
  const total = items.reduce((a, it) => a + it.subtotal, 0);
  const btn = $("btnSaveSale");
  btn.disabled = true;
  try {
    const batch = writeBatch(db);
    const now = Date.now();
    batch.set(doc(db, "sales", saleId), {
      dateTime: now,                      // epoch milidetik
      total,
      notes,
      paymentMethod,
      ...displayFields(now),
      jumlahItem: items.reduce((a, it) => a + it.quantity, 0),
      ringkasan: items.map((it) => `${it.productName} x${it.quantity}`).join(", ")
    });
    items.forEach((it) => {
      batch.set(doc(db, "sales", saleId, "items", genId()), it);
    });
    await batch.commit();                 // sales + semua items dalam SATU batch
    cart.clear();
    $("saleNotes").value = "";
    renderCart();
    toast(`Transaksi tersimpan — ${fmtRp(total)} (${paymentMethod}).`);
  } catch (err) {
    toast("Gagal menyimpan transaksi: " + err.message, "error");
    btn.disabled = false;
  }
});

// ============================================================================
// 3. RIWAYAT — per tanggal, rincian item diambil saat dibutuhkan, hapus = batch
// ============================================================================
async function loadItems(saleId) {
  if (itemCache.has(saleId)) return itemCache.get(saleId);
  const snap = await getDocs(collection(db, "sales", saleId, "items"));
  const items = snap.docs.map((d) => d.data());
  itemCache.set(saleId, items);
  return items;
}
function renderRiwayat() {
  const box = $("riwayatList");
  if (state.sales.length === 0) {
    box.innerHTML = '<div class="card"><p class="empty">Belum ada penjualan.</p></div>';
    return;
  }
  const groups = new Map();
  state.sales.forEach((s) => {
    const key = fmtDayDate(s.dateTime);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  });
  let html = "";
  groups.forEach((list, key) => {
    html += `<div class="group"><h3 class="group-title">${esc(key)}</h3><div class="card list">`;
    list.forEach((s) => {
      const open = expandedSaleId === s.id;
      html += `
        <div class="sale">
          <div class="row">
            <div class="row-main">
              <span class="row-title">${esc(fmtTime(s.dateTime))}</span>
              <span class="badge ${s.paymentMethod === "QRIS" ? "badge-qris" : "badge-cash"}">${esc(s.paymentMethod)}</span>
              ${s.notes ? `<span class="muted small">${esc(s.notes)}</span>` : ""}
            </div>
            <span class="row-amount">${fmtRp(s.total)}</span>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-small btn-ghost" data-detail="${esc(s.id)}">${open ? "Sembunyikan Rincian" : "Rincian"}</button>
            <button type="button" class="btn btn-small btn-danger" data-del="${esc(s.id)}" data-total="${Number(s.total) || 0}">Hapus</button>
          </div>
          ${open ? `<div class="sale-items" data-items="${esc(s.id)}"><p class="muted small">Memuat rincian…</p></div>` : ""}
        </div>`;
    });
    html += `</div></div>`;
  });
  box.innerHTML = html;

  box.querySelectorAll("[data-detail]").forEach((b) =>
    b.addEventListener("click", async () => {
      const id = b.dataset.detail;
      const expanding = expandedSaleId !== id;
      expandedSaleId = expanding ? id : null;
      renderRiwayat();
      if (expanding) {
        const items = await loadItems(id);
        const holder = box.querySelector(`[data-items="${CSS.escape(id)}"]`);
        if (holder) {
          holder.innerHTML = items.length === 0
            ? '<p class="muted small">Tidak ada item pada transaksi ini.</p>'
            : '<ul class="item-list">' +
              items.map((it) =>
                `<li><span>${esc(it.productName)} × ${fmtNum(it.quantity)} @ ${fmtRp(it.price)}</span><span>${fmtRp(it.subtotal)}</span></li>`
              ).join("") +
              "</ul>";
        }
      }
    })
  );
  box.querySelectorAll("[data-del]").forEach((b) =>
    b.addEventListener("click", () => deleteSale(b.dataset.del, Number(b.dataset.total)))
  );
}
async function deleteSale(id, total) {
  if (!confirm(`Hapus transaksi ${fmtRp(total)} beserta semua itemnya? Tindakan ini tidak bisa dibatalkan.`)) return;
  try {
    const snap = await getDocs(collection(db, "sales", id, "items"));
    const batch = writeBatch(db);
    snap.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, "sales", id));
    await batch.commit(); // sales + seluruh items dalam satu batch
    itemCache.delete(id);
    if (expandedSaleId === id) expandedSaleId = null;
    toast("Transaksi dihapus.");
  } catch (err) {
    toast("Gagal menghapus: " + err.message, "error");
  }
}

// ============================================================================
// 4. LAPORAN — periode, total, per metode, Selisih Kas, CSV, cadangan JSON
// ============================================================================
function getReportRange() {
  const period = $("reportPeriod").value;
  const now = new Date();
  let start, end, label;
  if (period === "today") {
    start = startOfDay(now);
    end = endOfDay(now);
    label = "Hari ini, " + fmtDayDate(now.getTime());
  } else if (period === "week") {
    const d = new Date(now);
    const diff = (d.getDay() + 6) % 7; // minggu dimulai Senin
    const monday = new Date(d);
    monday.setDate(d.getDate() - diff);
    start = startOfDay(monday);
    end = start + 7 * 86400000 - 1;
    label = "Minggu ini (" + fmtDate(start) + " s/d " + fmtDate(end) + ")";
  } else if (period === "month") {
    start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999).getTime();
    label = "Bulan " + now.toLocaleDateString("id-ID", { month: "long", year: "numeric" });
  } else {
    const from = $("rangeFrom").value;
    const to = $("rangeTo").value;
    if (!from || !to) return null;
    start = new Date(from + "T00:00:00").getTime();
    end = new Date(to + "T23:59:59.999").getTime();
    if (start > end) { const tmp = start; start = end; end = tmp; }
    label = fmtDate(start) + " s/d " + fmtDate(end);
  }
  return { start, end, label };
}
function computeReport(start, end) {
  const sales = state.sales.filter((s) => s.dateTime >= start && s.dateTime <= end);
  const expenses = state.expenses.filter((e) => e.dateTime >= start && e.dateTime <= end);
  const totalSales = sales.reduce((a, s) => a + (Number(s.total) || 0), 0);
  const totalExp = expenses.reduce((a, e) => a + (Number(e.amount) || 0), 0);
  const cash = sales.filter((s) => s.paymentMethod === "Cash");
  const qris = sales.filter((s) => s.paymentMethod === "QRIS");
  return {
    sales,
    expenses,
    totalSales,
    totalExp,
    trxCount: sales.length,
    laba: totalSales - totalExp,
    // Definisi sama dengan APK (MainViewModel.kt):
    // Selisih Kas = total penjualan periode (Cash + QRIS digabung) - total pengeluaran periode.
    // Tidak ada input modal awal / uang fisik / pemisahan Cash saja.
    selisihKas: totalSales - totalExp,
    cashTotal: cash.reduce((a, s) => a + (Number(s.total) || 0), 0),
    cashCount: cash.length,
    qrisTotal: qris.reduce((a, s) => a + (Number(s.total) || 0), 0),
    qrisCount: qris.length
  };
}
function renderLaporan() {
  const range = getReportRange();
  const box = $("reportResults");
  if (!range) {
    box.innerHTML = '<div class="card"><p class="empty">Pilih tanggal “Dari” dan “Sampai” untuk rentang khusus.</p></div>';
    lastReport = null;
    return;
  }
  const r = computeReport(range.start, range.end);
  lastReport = { ...range, ...r };
  box.innerHTML = `
    <p class="muted report-period">Periode: <strong>${esc(range.label)}</strong></p>
    <div class="stat-grid">
      <div class="card stat"><span class="stat-label">Total Penjualan</span><span class="stat-value">${fmtRp(r.totalSales)}</span></div>
      <div class="card stat"><span class="stat-label">Jumlah Transaksi</span><span class="stat-value">${fmtNum(r.trxCount)}</span></div>
      <div class="card stat"><span class="stat-label">Total Pengeluaran</span><span class="stat-value">${fmtRp(r.totalExp)}</span></div>
      <div class="card stat stat-profit"><span class="stat-label">Laba</span><span class="stat-value">${fmtRp(r.laba)}</span></div>
      <div class="card stat stat-cash"><span class="stat-label">Selisih Kas</span><span class="stat-value">${fmtRp(r.selisihKas)}</span></div>
    </div>
    <p class="muted small">Selisih Kas = total penjualan − total pengeluaran pada periode ini.</p>
    <div class="card">
      <h2 class="section-sub">Rincian per Metode Pembayaran</h2>
      <div class="row">
        <div class="row-main"><span class="badge badge-cash">Cash</span><span class="muted small">${fmtNum(r.cashCount)} transaksi</span></div>
        <span class="row-amount">${fmtRp(r.cashTotal)}</span>
      </div>
      <div class="row">
        <div class="row-main"><span class="badge badge-qris">QRIS</span><span class="muted small">${fmtNum(r.qrisCount)} transaksi</span></div>
        <span class="row-amount">${fmtRp(r.qrisTotal)}</span>
      </div>
    </div>`;
}
$("reportPeriod").addEventListener("change", () => {
  $("rangeInputs").hidden = $("reportPeriod").value !== "custom";
  renderLaporan();
});
$("btnShowReport").addEventListener("click", renderLaporan);
$("rangeFrom").addEventListener("change", renderLaporan);
$("rangeTo").addEventListener("change", renderLaporan);

// ---------- Ekspor CSV (BOM UTF-8 + anti formula injection) ----------
function csvCell(v) {
  let s = String(v ?? "");
  if (/^[=+\-@]/.test(s)) s = "'" + s; // cegah formula injection di spreadsheet
  s = s.replace(/"/g, '""').replace(/[\r\n]+/g, " ");
  return '"' + s + '"';
}
async function exportCSV() {
  if (!lastReport) renderLaporan();
  if (!lastReport) {
    toast("Pilih periode yang valid lebih dulu.", "error");
    return;
  }
  const { start, end, label, sales, expenses, totalSales, totalExp, laba } = lastReport;
  const lines = [];
  lines.push([csvCell("Laporan Ayam Penyet Cabe Ijo Sultan")].join(","));
  lines.push([csvCell("Periode"), csvCell(label), csvCell(fmtDateTime(start) + " s/d " + fmtDateTime(end))].join(","));
  lines.push("");
  lines.push("PENJUALAN");
  lines.push(["Tanggal", "ID Penjualan", "Metode", "Catatan", "Rincian Item", "Total"].map(csvCell).join(","));
  for (const s of sales) {
    const items = await loadItems(s.id);
    const rincian = items.map((it) => `${it.productName} x${it.quantity}`).join("; ");
    lines.push([fmtDateTime(s.dateTime), s.id, s.paymentMethod, s.notes || "", rincian, s.total].map(csvCell).join(","));
  }
  lines.push(["Total Penjualan", "", "", "", "", totalSales].map(csvCell).join(","));
  lines.push("");
  lines.push("PENGELUARAN");
  lines.push(["Tanggal", "Kategori", "Deskripsi", "Jumlah"].map(csvCell).join(","));
  for (const e of expenses) {
    lines.push([fmtDateTime(e.dateTime), e.category, e.description || "", e.amount].map(csvCell).join(","));
  }
  lines.push(["Total Pengeluaran", "", "", totalExp].map(csvCell).join(","));
  lines.push("");
  lines.push(["Laba (Penjualan - Pengeluaran)", "", "", laba].map(csvCell).join(","));
  const csv = "\uFEFF" + lines.join("\r\n"); // BOM UTF-8
  downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), `laporan-cabe-ijo-${stampName()}.csv`);
  toast("CSV berhasil diunduh.");
}
$("btnExportCsv").addEventListener("click", () => {
  exportCSV().catch((err) => toast("Gagal ekspor CSV: " + err.message, "error"));
});

// ---------- Cadangan JSON (ekspor semua data) ----------
async function exportBackup() {
  try {
    const products = state.products.map((p) => ({
      id: p.id, name: p.name, sellingPrice: p.sellingPrice, isActive: p.isActive
    }));
    const sales = [];
    for (const s of state.sales) {
      const items = (await loadItems(s.id)).map((it) => ({
        productId: it.productId,
        productName: it.productName,
        quantity: it.quantity,
        price: it.price,
        subtotal: it.subtotal
      }));
      sales.push({ id: s.id, dateTime: s.dateTime, total: s.total, notes: s.notes, paymentMethod: s.paymentMethod, items });
    }
    const expenses = state.expenses.map((e) => ({
      id: e.id, dateTime: e.dateTime, category: e.category, amount: e.amount, description: e.description
    }));
    const backup = {
      app: "ayam-penyet-cabe-ijo-sultan",
      version: 1,
      exportedAt: Date.now(),
      products,
      sales,
      expenses
    };
    downloadBlob(
      new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }),
      `cadangan-cabe-ijo-${stampName()}.json`
    );
    toast("Cadangan JSON berhasil diunduh.");
  } catch (err) {
    toast("Gagal membuat cadangan: " + err.message, "error");
  }
}
$("btnBackup").addEventListener("click", () => { exportBackup(); });

// ---------- Pulihkan JSON (validasi ketat, lewati data rusak, batch ≤ 450, sale+items satu batch) ----------
function validateBackup(data) {
  const out = { products: [], sales: [], expenses: [], skipped: 0 };
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const isStr = (v) => typeof v === "string";
  const idOf = (v) => (isStr(v) && v.length > 0 ? v : genId());

  if (data && Array.isArray(data.products)) {
    for (const p of data.products) {
      if (p && isStr(p.name) && p.name.trim() !== "" && isNum(p.sellingPrice) && p.sellingPrice >= 0 && typeof p.isActive === "boolean") {
        out.products.push({ id: idOf(p.id), data: { name: p.name, sellingPrice: p.sellingPrice, isActive: p.isActive } });
      } else out.skipped++;
    }
  }
  if (data && Array.isArray(data.sales)) {
    for (const s of data.sales) {
      if (s && isNum(s.dateTime) && isNum(s.total) && s.total >= 0 && isStr(s.notes) && PAYMENT_METHODS.includes(s.paymentMethod)) {
        const saleId = idOf(s.id);
        const items = [];
        if (Array.isArray(s.items)) {
          for (const it of s.items) {
            if (it && isStr(it.productId) && isStr(it.productName) && isNum(it.quantity) && it.quantity > 0 && isNum(it.price) && it.price >= 0 && isNum(it.subtotal)) {
              items.push({
                id: idOf(it.id),
                data: {
                  saleId,
                  productId: it.productId,
                  productName: it.productName,
                  quantity: it.quantity,
                  price: it.price,
                  subtotal: it.subtotal
                }
              });
            } else out.skipped++;
          }
        }
        out.sales.push({
          id: saleId,
          data: { dateTime: s.dateTime, total: s.total, notes: s.notes, paymentMethod: s.paymentMethod, ...displayFields(s.dateTime), jumlahItem: items.reduce((a, it) => a + it.data.quantity, 0), ringkasan: items.map((it) => `${it.data.productName} x${it.data.quantity}`).join(', ') },
          items
        });
      } else out.skipped++;
    }
  }
  if (data && Array.isArray(data.expenses)) {
    for (const e of data.expenses) {
      if (e && isNum(e.dateTime) && EXPENSE_CATEGORIES.includes(e.category) && isNum(e.amount) && e.amount > 0 && isStr(e.description)) {
        out.expenses.push({ id: idOf(e.id), data: { dateTime: e.dateTime, category: e.category, amount: e.amount, description: e.description, ...displayFields(e.dateTime) } });
      } else out.skipped++;
    }
  }
  return out;
}
async function importBackup(parsed) {
  // Setiap sale selalu berada dalam satu grup dengan item-itemnya agar tidak pernah terpisah.
  const groups = [];
  for (const p of parsed.products) groups.push([{ ref: doc(db, "products", p.id), data: p.data }]);
  for (const s of parsed.sales) {
    const g = [{ ref: doc(db, "sales", s.id), data: s.data }];
    for (const it of s.items) g.push({ ref: doc(db, "sales", s.id, "items", it.id), data: it.data });
    groups.push(g);
  }
  for (const e of parsed.expenses) groups.push([{ ref: doc(db, "expenses", e.id), data: e.data }]);

  let batch = writeBatch(db);
  let ops = 0;
  for (const g of groups) {
    if (ops + g.length > BATCH_LIMIT) {
      await batch.commit();
      batch = writeBatch(db);
      ops = 0;
    }
    for (const op of g) {
      batch.set(op.ref, op.data); // dokumen dengan ID sama ditimpa; yang lain tidak disentuh
      ops++;
    }
  }
  if (ops > 0) await batch.commit();
}
$("btnImport").addEventListener("click", () => $("importFile").click());
$("importFile").addEventListener("change", async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const parsed = validateBackup(data);
    const n = parsed.products.length + parsed.sales.length + parsed.expenses.length;
    if (n === 0) {
      toast("Tidak ada data valid pada file ini." + (parsed.skipped ? ` ${parsed.skipped} data rusak dilewati.` : ""), "error");
      return;
    }
    const ok = confirm(
      `Pulihkan data dari cadangan?\n\n` +
      `Produk: ${parsed.products.length}\nPenjualan: ${parsed.sales.length}\nPengeluaran: ${parsed.expenses.length}` +
      (parsed.skipped ? `\nData rusak dilewati: ${parsed.skipped}` : "") +
      `\n\nDokumen dengan ID sama akan ditimpa. Data lain TIDAK dihapus.`
    );
    if (!ok) return;
    await importBackup(parsed);
    itemCache.clear();
    toast("Pemulihan data selesai.");
  } catch (err) {
    toast("File cadangan tidak valid: " + err.message, "error");
  }
});

// ============================================================================
// 5. KATALOG — tambah/ubah/aktif-nonaktif produk. TIDAK ada hapus produk.
// ============================================================================
function renderKatalog() {
  const list = [...state.products].sort((a, b) => String(a.name).localeCompare(String(b.name), "id"));
  const box = $("productList");
  box.innerHTML = list.length === 0
    ? '<div class="card"><p class="empty">Belum ada produk. Tambahkan lewat formulir di atas.</p></div>'
    : '<div class="card list">' + list.map((p) => `
      <div class="row">
        <div class="row-main">
          <span class="row-title">${esc(p.name)}</span>
          <span class="muted small">${fmtRp(p.sellingPrice)}</span>
          <span class="badge ${p.isActive ? "badge-active" : "badge-off"}">${p.isActive ? "Aktif" : "Nonaktif"}</span>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-small btn-ghost" data-edit="${esc(p.id)}">Ubah</button>
          <button type="button" class="btn btn-small ${p.isActive ? "btn-warn" : "btn-primary"}" data-toggle="${esc(p.id)}">${p.isActive ? "Nonaktifkan" : "Aktifkan"}</button>
        </div>
      </div>`).join("") + "</div>";
  box.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => startEditProduct(b.dataset.edit)));
  box.querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", () => toggleProduct(b.dataset.toggle)));
}
function startEditProduct(id) {
  const p = state.products.find((x) => x.id === id);
  if (!p) return;
  editingProductId = id;
  $("prodName").value = p.name;
  $("prodPrice").value = p.sellingPrice;
  $("productFormTitle").textContent = "Ubah Produk";
  $("prodSubmit").textContent = "Simpan Perubahan";
  $("prodCancel").classList.remove("hidden");
}
function resetProductForm() {
  editingProductId = null;
  $("productForm").reset();
  $("productFormTitle").textContent = "Tambah Produk";
  $("prodSubmit").textContent = "Simpan Produk";
  $("prodCancel").classList.add("hidden");
}
$("prodCancel").addEventListener("click", resetProductForm);
$("productForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("prodName").value.trim();
  const sellingPrice = Number($("prodPrice").value);
  if (!name) { toast("Nama produk tidak boleh kosong.", "error"); return; }
  if (!Number.isFinite(sellingPrice) || sellingPrice < 0) { toast("Harga jual tidak valid.", "error"); return; }
  try {
    if (editingProductId) {
      await updateDoc(doc(db, "products", editingProductId), { name, sellingPrice });
      toast("Produk diperbarui.");
    } else {
      await setDoc(doc(db, "products", genId()), { name, sellingPrice, isActive: true });
      toast("Produk ditambahkan dan aktif.");
    }
    resetProductForm();
  } catch (err) {
    toast("Gagal menyimpan produk: " + err.message, "error");
  }
});
async function toggleProduct(id) {
  const p = state.products.find((x) => x.id === id);
  if (!p) return;
  try {
    await updateDoc(doc(db, "products", id), { isActive: !p.isActive });
  } catch (err) {
    toast("Gagal mengubah status produk: " + err.message, "error");
  }
}

// ============================================================================
// 6. BIAYA — 5 kategori tetap, tampil per bulan, bisa ubah/hapus
// ============================================================================
function renderBiaya() {
  const box = $("expenseList");
  if (state.expenses.length === 0) {
    box.innerHTML = '<div class="card"><p class="empty">Belum ada pengeluaran.</p></div>';
    return;
  }
  const groups = new Map();
  state.expenses.forEach((e) => {
    const key = new Date(e.dateTime).toLocaleDateString("id-ID", { month: "long", year: "numeric" });
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  });
  let html = "";
  groups.forEach((list, key) => {
    html += `<div class="group"><h3 class="group-title">${esc(key)}</h3><div class="card list">`;
    list.forEach((e) => {
      html += `
        <div class="row">
          <div class="row-main">
            <span class="row-title">${esc(fmtDateTime(e.dateTime))}</span>
            <span class="badge badge-cat">${esc(e.category)}</span>
            ${e.description ? `<span class="muted small">${esc(e.description)}</span>` : ""}
          </div>
          <span class="row-amount neg">${fmtRp(e.amount)}</span>
          <div class="btn-row">
            <button type="button" class="btn btn-small btn-ghost" data-eedit="${esc(e.id)}">Ubah</button>
            <button type="button" class="btn btn-small btn-danger" data-edel="${esc(e.id)}">Hapus</button>
          </div>
        </div>`;
    });
    html += `</div></div>`;
  });
  box.innerHTML = html;
  box.querySelectorAll("[data-eedit]").forEach((b) => b.addEventListener("click", () => startEditExpense(b.dataset.eedit)));
  box.querySelectorAll("[data-edel]").forEach((b) => b.addEventListener("click", () => deleteExpense(b.dataset.edel)));
}
function startEditExpense(id) {
  const e = state.expenses.find((x) => x.id === id);
  if (!e) return;
  editingExpenseId = id;
  $("expDate").value = toLocalInputValue(new Date(e.dateTime));
  $("expCategory").value = e.category;
  $("expAmount").value = e.amount;
  $("expDesc").value = e.description || "";
  $("expenseFormTitle").textContent = "Ubah Pengeluaran";
  $("expSubmit").textContent = "Simpan Perubahan";
  $("expCancel").classList.remove("hidden");
  $("expenseForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
function resetExpenseForm() {
  editingExpenseId = null;
  $("expenseForm").reset();
  $("expDate").value = toLocalInputValue(new Date());
  $("expenseFormTitle").textContent = "Catat Pengeluaran";
  $("expSubmit").textContent = "Simpan";
  $("expCancel").classList.add("hidden");
}
$("expCancel").addEventListener("click", resetExpenseForm);
$("expenseForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const dateTime = new Date($("expDate").value).getTime();
  const category = $("expCategory").value;
  const amount = Number($("expAmount").value);
  const description = $("expDesc").value.trim();
  if (!Number.isFinite(dateTime)) { toast("Tanggal tidak valid.", "error"); return; }
  if (!EXPENSE_CATEGORIES.includes(category)) { toast("Kategori tidak valid.", "error"); return; }
  if (!Number.isFinite(amount) || amount <= 0) { toast("Jumlah harus lebih dari 0.", "error"); return; }
  try {
    if (editingExpenseId) {
      await updateDoc(doc(db, "expenses", editingExpenseId), { dateTime, category, amount, description, ...displayFields(dateTime) });
      toast("Pengeluaran diperbarui.");
    } else {
      await setDoc(doc(db, "expenses", genId()), { dateTime, category, amount, description, ...displayFields(dateTime) });
      toast("Pengeluaran dicatat.");
    }
    resetExpenseForm();
  } catch (err) {
    toast("Gagal menyimpan pengeluaran: " + err.message, "error");
  }
});
async function deleteExpense(id) {
  if (!confirm("Hapus pengeluaran ini?")) return;
  try {
    await deleteDoc(doc(db, "expenses", id));
    toast("Pengeluaran dihapus.");
  } catch (err) {
    toast("Gagal menghapus: " + err.message, "error");
  }
}

// ============================================================================
// INISIALISASI
// ============================================================================
(function init() {
  const todayLocal = toLocalInputValue(new Date()).slice(0, 10);
  $("rangeFrom").value = todayLocal;
  $("rangeTo").value = todayLocal;
  resetProductForm();
  resetExpenseForm();
  showSection("beranda");
  if (!CONFIG_OK) showLogin();
})();
