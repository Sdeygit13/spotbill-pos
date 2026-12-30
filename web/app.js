import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, collection, onSnapshot, setDoc, deleteDoc, getDoc, updateDoc,
  query, orderBy, limit, runTransaction
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const DEFAULT_FB_CONFIG = {
  projectId: "YOUR_FIREBASE_PROJECT_ID",
  apiKey: "YOUR_FIREBASE_API_KEY",
  authDomain: "YOUR_FIREBASE_PROJECT_ID.firebaseapp.com",
  appId: "YOUR_FIREBASE_APP_ID"
};

const STORAGE_KEY = "spotbill_web_fb_cfg";
let fbApp = null, auth = null, db = null;
let currentUser = null;
let shopUid = null;
let unsubscribers = [];

let state = {
  settings: {
    shopName: "SpotBill Retail Store", address: "", phone: "", gstin: "",
    footer: "Thank you for shopping with us!", gstEnabled: true, cgstSgstSplit: true,
    roundOff: true, lowStockThreshold: 5
  },
  products: [],
  cart: { items: [], discountType: "FLAT", discountValue: 0, customerName: "", customerPhone: "", lastScannedText: "" },
  bills: [],
  activeCode: ""
};

const $ = (id) => document.getElementById(id);
const fmtInr = (n) => `₹${Number(n || 0).toFixed(2)}`;
const fmtQty = (n) => Number(Number(n || 0).toFixed(2)).toString();
const sanitizeId = (s) => (s || "").trim().replaceAll("/", "_") || `ITEM_${Date.now()}`;

function loadFbConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && saved.projectId && saved.apiKey) return saved;
  } catch (_) {}
  return DEFAULT_FB_CONFIG;
}

function isConfigured(cfg) {
  return cfg.projectId && !cfg.projectId.startsWith("YOUR_") && cfg.apiKey && !cfg.apiKey.startsWith("YOUR_");
}

function initFirebase() {
  const cfg = loadFbConfig();
  if (!isConfigured(cfg)) {
    $("firebaseSetupBox").classList.remove("hidden");
    return false;
  }
  try {
    fbApp = initializeApp(cfg);
    auth = getAuth(fbApp);
    db = getFirestore(fbApp);
    onAuthStateChanged(auth, (user) => {
      currentUser = user;
      if (user) {
        $("loginBox").classList.add("hidden");
        $("pairBox").classList.remove("hidden");
        $("signedInEmailPill").textContent = `Signed in: ${user.email}`;
      } else {
        stopListeners();
        $("appShell").classList.add("hidden");
        $("gateScreen").classList.remove("hidden");
        $("loginBox").classList.remove("hidden");
        $("pairBox").classList.add("hidden");
      }
    });
    return true;
  } catch (e) {
    $("authError").textContent = e.message;
    return false;
  }
}

$("btnToggleFbSetup").onclick = () => $("firebaseSetupBox").classList.toggle("hidden");
$("btnSaveFbWeb").onclick = () => {
  const cfg = {
    projectId: $("fbProjectId").value.trim(),
    apiKey: $("fbApiKey").value.trim(),
    authDomain: $("fbAuthDomain").value.trim() || `${$("fbProjectId").value.trim()}.firebaseapp.com`,
    appId: $("fbAppId").value.trim()
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  location.reload();
};

$("btnWebSignIn").onclick = async () => {
  $("authError").textContent = "";
  if (!auth) { $("firebaseSetupBox").classList.remove("hidden"); return; }
  try {
    await signInWithEmailAndPassword(auth, $("loginEmail").value.trim(), $("loginPassword").value);
  } catch (e) {
    $("authError").textContent = e.message;
  }
};
$("btnWebSignOutFromGate").onclick = () => auth && signOut(auth);

async function fetchPublicIp() {
  try {
    const r = await fetch("https://api.ipify.org?format=json");
    const j = await r.json();
    return j.ip || "";
  } catch (_) { return ""; }
}

$("btnPairNow").onclick = async () => {
  $("pairError").textContent = "";
  const code = $("pairCodeInput").value.trim();
  if (!/^\d{6}$/.test(code)) {
    $("pairError").textContent = "Enter the 6-digit pairing code shown on your phone.";
    return;
  }
  try {
    const codeRef = doc(db, "pairingCodes", code);
    const snap = await getDoc(codeRef);
    if (!snap.exists()) {
      $("pairError").textContent = "Code not found or expired. Regenerate on your phone.";
      return;
    }
    const data = snap.data();
    if (!data.active || data.shopUid !== currentUser.uid) {
      $("pairError").textContent = "Code belongs to a different account or is inactive.";
      return;
    }
    shopUid = data.shopUid;
    state.activeCode = code;
    const pcIp = await fetchPublicIp();
    await updateDoc(doc(db, "shops", shopUid, "pairing", "active"), {
      pcConnected: true, phoneStatus: "CONNECTED", pcConnectedAt: Date.now(), pcPublicIp: pcIp
    });
    $("headerNetworkInfo").textContent = `Phone: ${data.phoneWifiInfo || "Online"} • PC IP: ${pcIp || "Verified"}`;
    $("gateScreen").classList.add("hidden");
    $("appShell").classList.remove("hidden");
    startListeners();
  } catch (e) {
    $("pairError").textContent = e.message;
  }
};

$("btnUnpair").onclick = async () => {
  stopListeners();
  if (shopUid) {
    try {
      await updateDoc(doc(db, "shops", shopUid, "pairing", "active"), { pcConnected: false, phoneStatus: "WAITING" });
    } catch (_) {}
  }
  $("appShell").classList.add("hidden");
  $("gateScreen").classList.remove("hidden");
};

// Tabs
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(btn.dataset.tab).classList.add("active");
  };
});

function stopListeners() {
  unsubscribers.forEach((u) => u());
  unsubscribers = [];
}

function setLiveBadge(ok) {
  const b = $("liveBadge");
  b.textContent = ok ? "● Live" : "● Reconnecting";
  b.className = `pill ${ok ? "live-pill" : "reconn-pill"}`;
}

function startListeners() {
  stopListeners();
  if (!shopUid) return;

  unsubscribers.push(onSnapshot(doc(db, "shops", shopUid, "settings", "main"), (snap) => {
    if (snap.exists()) state.settings = { ...state.settings, ...snap.data() };
    $("headerShopName").textContent = state.settings.shopName;
    populateSettingsForm();
    renderCart();
  }, () => setLiveBadge(false)));

  unsubscribers.push(onSnapshot(query(collection(db, "shops", shopUid, "products"), orderBy("name")), (snap) => {
    state.products = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderCatalog();
  }));

  unsubscribers.push(onSnapshot(doc(db, "shops", shopUid, "liveCart", "current"), (snap) => {
    setLiveBadge(true);
    state.cart = snap.exists() ? { items: [], discountType: "FLAT", discountValue: 0, ...snap.data() }
      : { items: [], discountType: "FLAT", discountValue: 0, customerName: "", customerPhone: "", lastScannedText: "" };
    renderCart();
  }, () => setLiveBadge(false)));

  unsubscribers.push(onSnapshot(query(collection(db, "shops", shopUid, "bills"), orderBy("timestamp", "desc"), limit(200)), (snap) => {
    state.bills = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderHistory();
  }));
}

function computeTotals() {
  const items = state.cart.items || [];
  const subtotal = items.reduce((s, it) => s + Number(it.sellingPrice || 0) * Number(it.qty || 0), 0);
  const dType = state.cart.discountType || "FLAT";
  const dVal = Number(state.cart.discountValue || 0);
  const rawDisc = dType === "PERCENT" ? subtotal * Math.min(100, Math.max(0, dVal)) / 100 : Math.max(0, dVal);
  const discount = Math.min(subtotal, rawDisc);
  const ratio = subtotal > 0 ? (subtotal - discount) / subtotal : 1;
  let gst = 0;
  if (state.settings.gstEnabled) {
    items.forEach((it) => {
      gst += Number(it.sellingPrice || 0) * Number(it.qty || 0) * ratio * (Number(it.gstPercent || 0) / 100);
    });
  }
  const taxable = Math.max(0, subtotal - discount);
  const rawGrand = taxable + gst;
  const grand = state.settings.roundOff ? Math.round(rawGrand) : rawGrand;
  const roundAmt = state.settings.roundOff ? grand - rawGrand : 0;
  return { subtotal, discount, taxable, gst, cgst: gst / 2, sgst: gst / 2, roundAmt, grand };
}

async function pushCart(patch) {
  state.cart = { ...state.cart, ...patch, updatedBy: "PC", updatedAt: Date.now() };
  await setDoc(doc(db, "shops", shopUid, "liveCart", "current"), state.cart);
}

function renderCart() {
  const body = $("cartTableBody");
  body.innerHTML = "";
  const items = state.cart.items || [];
  if (!items.length) {
    body.innerHTML = `<tr><td colspan="6" class="center muted" style="padding:28px;">Cart is empty — scan a barcode on your phone or search above.</td></tr>`;
  }
  items.forEach((it, idx) => {
    const line = Number(it.sellingPrice || 0) * Number(it.qty || 0);
    const tr = document.createElement("tr");
    tr.innerHTML = `\n      <td><strong>${it.name}</strong><div class="small muted">${it.barcode}</div></td>
      <td class="num">${fmtInr(it.sellingPrice)}</td>
      <td class="num">${fmtQty(it.gstPercent)}%</td>
      <td class="center">
        <div class="row gap-xs" style="justify-content:center;">
          <button class="btn outline sm" data-dec="${idx}">−</button>
          <input type="number" min="0" step="0.01" value="${fmtQty(it.qty)}" data-qty="${idx}" style="width:62px;text-align:center;" />
          <button class="btn outline sm" data-inc="${idx}">+</button>
        </div>
      </td>
      <td class="num"><strong>${fmtInr(line)}</strong></td>
      <td><button class="btn danger-outline sm" data-rm="${idx}">✕</button></td>
    `;
    body.appendChild(tr);
  });

  body.querySelectorAll("[data-dec]").forEach((b) => b.onclick = () => changeQty(+b.dataset.dec, -1));
  body.querySelectorAll("[data-inc]").forEach((b) => b.onclick = () => changeQty(+b.dataset.inc, 1));
  body.querySelectorAll("[data-rm]").forEach((b) => b.onclick = () => setQty(+b.dataset.rm, 0));
  body.querySelectorAll("[data-qty]").forEach((inp) => inp.onchange = () => setQty(+inp.dataset.qty, Number(inp.value || 0)));

  $("lastScanToast").textContent = state.cart.lastScannedText || "Waiting for phone scan...";
  $("discountTypeSelect").value = state.cart.discountType || "FLAT";
  $("discountValueInput").value = state.cart.discountValue || 0;

  const t = computeTotals();
  $("sumSubtotal").textContent = fmtInr(t.subtotal);
  $("sumDiscount").textContent = `-${fmtInr(t.discount)}`;
  $("sumGstRow").style.display = state.settings.gstEnabled ? "flex" : "none";
  $("sumGst").textContent = fmtInr(t.gst);
  $("sumRoundRow").style.display = state.settings.roundOff ? "flex" : "none";
  $("sumRound").textContent = `${t.roundAmt >= 0 ? "+" : ""}${fmtInr(t.roundAmt)}`;
  $("sumGrand").textContent = fmtInr(t.grand);
  if (!$("webCashReceived").value) $("webCashReceived").value = t.grand.toFixed(2);
  updateChangeDue();
}

function changeQty(idx, delta) {
  const items = [...state.cart.items];
  const next = Number(items[idx].qty || 0) + delta;
  setQty(idx, next);
}
function setQty(idx, qty) {
  const items = [...state.cart.items];
  if (qty <= 0) items.splice(idx, 1);
  else items[idx] = { ...items[idx], qty };
  pushCart({ items });
}

$("discountTypeSelect").onchange = () => pushCart({ discountType: $("discountTypeSelect").value });
$("discountValueInput").onchange = () => pushCart({ discountValue: Number($("discountValueInput").value || 0) });
$("btnClearCartWeb").onclick = () => {
  if (confirm("Clear the live cart on both PC and phone?")) pushCart({ items: [], discountValue: 0, lastScannedText: "" });
};

$("quickProductSearch").oninput = () => {
  const q = $("quickProductSearch").value.trim().toLowerCase();
  const box = $("quickSearchResults");
  if (!q) { box.classList.add("hidden"); return; }
  const matches = state.products.filter((p) => (p.name || "").toLowerCase().includes(q) || (p.barcode || "").toLowerCase().includes(q)).slice(0, 8);
  box.innerHTML = matches.map((p) => `<div class="search-row" data-add="${p.barcode}"><span>${p.name} <small class="muted">${p.barcode}</small></span><strong>${fmtInr(p.sellingPrice)}</strong></div>`).join("");
  box.classList.toggle("hidden", !matches.length);
  box.querySelectorAll("[data-add]").forEach((row) => row.onclick = () => {
    const prod = state.products.find((p) => p.barcode === row.dataset.add);
    if (!prod) return;
    const items = [...(state.cart.items || [])];
    const idx = items.findIndex((i) => i.barcode === prod.barcode);
    if (idx >= 0) items[idx] = { ...items[idx], qty: Number(items[idx].qty) + 1 };
    else items.push({ barcode: prod.barcode, name: prod.name, sellingPrice: prod.sellingPrice, mrp: prod.mrp, gstPercent: prod.gstPercent || 0, unit: prod.unit || "pcs", qty: 1 });
    pushCart({ items, lastScannedText: `✓ ${prod.name} — ${fmtInr(prod.sellingPrice)} (PC)` });
    $("quickProductSearch").value = "";
    box.classList.add("hidden");
  });
};

$("webPayMode").onchange = () => {
  const m = $("webPayMode").value;
  $("webCashBox").classList.toggle("hidden", m !== "CASH");
  $("webSplitBox").classList.toggle("hidden", m !== "SPLIT");
};
function updateChangeDue() {
  const t = computeTotals();
  const rec = Number($("webCashReceived").value || 0);
  $("webChangeDue").textContent = fmtInr(Math.max(0, rec - t.grand));
}
$("webCashReceived").oninput = updateChangeDue;

$("btnCompletePrint").onclick = async () => {
  if (!state.cart.items?.length) { alert("Cart is empty!"); return; }
  const t = computeTotals();
  const mode = $("webPayMode").value;
  const now = Date.now();
  const invNo = `SB-PC-${now.toString().slice(-6)}`;
  const billRef = doc(collection(db, "shops", shopUid, "bills"));
  const cashAmount = mode === "SPLIT" ? Number($("webSplitCash").value || 0) : (mode === "CASH" ? t.grand : 0);
  const upiAmount = mode === "SPLIT" ? Number($("webSplitUpi").value || 0) : (mode === "UPI" ? t.grand : 0);
  const cardAmount = mode === "SPLIT" ? Number($("webSplitCard").value || 0) : (mode === "CARD" ? t.grand : 0);
  const bill = {
    id: billRef.id, invoiceNumber: invNo, timestamp: now, createdAt: now,
    items: state.cart.items, subtotal: t.subtotal, discountType: state.cart.discountType || "FLAT",
    discountValue: Number(state.cart.discountValue || 0), discountAmount: t.discount,
    taxableAmount: t.taxable, gstTotal: t.gst, cgst: t.cgst, sgst: t.sgst, roundOffAmount: t.roundAmt,
    grandTotal: t.grand, paymentMode: mode, cashAmount, upiAmount, cardAmount,
    amountReceived: mode === "CASH" ? Number($("webCashReceived").value || t.grand) : t.grand,
    changeDue: mode === "CASH" ? Math.max(0, Number($("webCashReceived").value || t.grand) - t.grand) : 0,
    customerName: $("webCustName").value.trim(), customerPhone: $("webCustPhone").value.trim(), source: "PC"
  };

  await runTransaction(db, async (tx) => {
    const reads = [];
    for (const it of state.cart.items) {
      const pRef = doc(db, "shops", shopUid, "products", sanitizeId(it.barcode));
      const pSnap = await tx.get(pRef);
      if (pSnap.exists() && pSnap.data().trackStock !== false) {
        const cur = Number(pSnap.data().stockQty || 0);
        reads.push([pRef, Math.max(0, cur - Number(it.qty || 0))]);
      }
    }
    tx.set(billRef, bill);
    reads.forEach(([ref, next]) => tx.update(ref, { stockQty: next, updatedAt: now }));
    tx.set(doc(db, "shops", shopUid, "liveCart", "current"), { items: [], discountType: "FLAT", discountValue: 0, customerName: "", customerPhone: "", lastScannedText: "", updatedBy: "PC", updatedAt: now });
  });
  printBill(bill);
};

function printBill(bill) {
  const s = state.settings;
  const lines = [
    s.shopName.toUpperCase(), s.address, s.phone ? `Ph: ${s.phone}` : "", s.gstin ? `GSTIN: ${s.gstin}` : "",
    "--------------------------------",
    `Bill: ${bill.invoiceNumber}`,
    `Date: ${new Date(bill.timestamp).toLocaleString("en-IN")}`,
    bill.customerName ? `Cust: ${bill.customerName} ${bill.customerPhone || ""}` : "",
    "--------------------------------",
    ...bill.items.map((it) => `${it.name}\n  ${fmtQty(it.qty)} x ${Number(it.sellingPrice).toFixed(2)} = ₹${(it.qty * it.sellingPrice).toFixed(2)}`),
    "--------------------------------",
    `Subtotal: ${fmtInr(bill.subtotal)}`,
    bill.discountAmount > 0 ? `Discount: -${fmtInr(bill.discountAmount)}` : "",
    s.gstEnabled && bill.gstTotal > 0 ? `GST: ${fmtInr(bill.gstTotal)}` : "",
    bill.roundOffAmount ? `Round-Off: ${bill.roundOffAmount.toFixed(2)}` : "",
    `GRAND TOTAL: ${fmtInr(bill.grandTotal)}`,
    `Mode: ${bill.paymentMode}`,
    "--------------------------------",
    s.footer || "Thank you for shopping!"
  ].filter(Boolean);
  $("printReceiptArea").textContent = lines.join("\n");
  window.print();
}

// Catalog
function renderCatalog() {
  const q = $("catalogSearch").value.trim().toLowerCase();
  const list = state.products.filter((p) => !q || (p.name || "").toLowerCase().includes(q) || (p.barcode || "").toLowerCase().includes(q));
  const body = $("catalogTableBody");
  body.innerHTML = list.map((p) => `\n    <tr>
      <td><code>${p.barcode}</code></td>
      <td>${p.name}</td>
      <td class="num">${fmtInr(p.sellingPrice)}</td>
      <td class="num">${fmtInr(p.mrp || p.sellingPrice)}</td>
      <td class="num">${fmtQty(p.gstPercent || 0)}%</td>
      <td class="num">${p.trackStock === false ? "Untracked" : `${fmtQty(p.stockQty || 0)} ${p.unit || "pcs"}`}</td>
      <td>
        <button class="btn outline sm" data-edit="${p.barcode}">Edit</button>
        <button class="btn danger-outline sm" data-del="${p.barcode}">Del</button>
      </td>
    </tr>
  `).join("");
  body.querySelectorAll("[data-edit]").forEach((b) => b.onclick = () => openProductModal(state.products.find((p) => p.barcode === b.dataset.edit)));
  body.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => {
    if (confirm("Delete this product?")) deleteDoc(doc(db, "shops", shopUid, "products", sanitizeId(b.dataset.del)));
  });
}
$("catalogSearch").oninput = renderCatalog;
$("btnNewProductWeb").onclick = () => openProductModal(null);
$("btnCancelProductModal").onclick = () => $("productModal").classList.add("hidden");

function openProductModal(p) {
  $("productModalTitle").textContent = p ? "Edit Product" : "Add Product";
  $("mBarcode").value = p?.barcode || "";
  $("mBarcode").disabled = !!p;
  $("mName").value = p?.name || "";
  $("mPrice").value = p?.sellingPrice ?? "";
  $("mMrp").value = p?.mrp ?? "";
  $("mGst").value = p?.gstPercent ?? 0;
  $("mUnit").value = p?.unit || "pcs";
  $("mStock").value = p?.stockQty ?? 0;
  $("mTrack").checked = p?.trackStock !== false;
  $("productModal").classList.remove("hidden");
}
$("btnSaveProductModal").onclick = async () => {
  const barcode = $("mBarcode").value.trim();
  const name = $("mName").value.trim();
  const price = Number($("mPrice").value || 0);
  if (!barcode || !name || price <= 0) { alert("Barcode, Name, and Price > 0 required."); return; }
  await setDoc(doc(db, "shops", shopUid, "products", sanitizeId(barcode)), {
    id: sanitizeId(barcode), barcode, name, sellingPrice: price,
    mrp: Number($("mMrp").value || price), gstPercent: Number($("mGst").value || 0),
    unit: $("mUnit").value.trim() || "pcs", stockQty: Number($("mStock").value || 0),
    trackStock: $("mTrack").checked, updatedAt: Date.now()
  }, { merge: true });
  $("productModal").classList.add("hidden");
};

$("btnExportCatalogWeb").onclick = () => {
  const rows = ["barcode,name,brand,sellingPrice,mrp,gstPercent,unit,stockQty,trackStock"];
  state.products.forEach((p) => rows.push([p.barcode, `"${(p.name || "").replaceAll('"', '""')}"`, p.brand || "", p.sellingPrice, p.mrp || p.sellingPrice, p.gstPercent || 0, p.unit || "pcs", p.stockQty || 0, p.trackStock !== false].join(",")));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([rows.join("\n")], { type: "text/csv" }));
  a.download = "SpotBill_Products.csv";
  a.click();
};

$("importCatalogInput").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  const lines = text.split(/\r?\n/).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    if (i === 0 && lines[i].toLowerCase().includes("barcode")) continue;
    const cols = lines[i].split(",");
    if (cols.length < 4) continue;
    const barcode = cols[0].trim();
    const name = cols[1].replace(/^"|"$/g, "").trim();
    if (!barcode || !name) continue;
    await setDoc(doc(db, "shops", shopUid, "products", sanitizeId(barcode)), {
      id: sanitizeId(barcode), barcode, name, brand: (cols[2] || "").trim(),
      sellingPrice: Number(cols[3] || 0), mrp: Number(cols[4] || cols[3] || 0),
      gstPercent: Number(cols[5] || 0), unit: (cols[6] || "pcs").trim(),
      stockQty: Number(cols[7] || 0), trackStock: (cols[8] || "true").trim() !== "false", updatedAt: Date.now()
    }, { merge: true });
  }
  alert("CSV import complete!");
};

// History
function renderHistory() {
  const filter = $("historyDateFilter").value;
  const q = $("historySearch").value.trim().toLowerCase();
  const now = new Date();
  let start = 0;
  if (filter === "TODAY") { start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(); }
  else if (filter === "7D") start = Date.now() - 7 * 86400000;
  else if (filter === "30D") start = Date.now() - 30 * 86400000;

  const list = state.bills.filter((b) => (b.timestamp || 0) >= start && (!q || (b.invoiceNumber || "").toLowerCase().includes(q) || (b.customerName || "").toLowerCase().includes(q)));
  const sales = list.reduce((s, b) => s + Number(b.grandTotal || 0), 0);
  const cash = list.reduce((s, b) => s + Number(b.cashAmount || 0), 0);
  const upi = list.reduce((s, b) => s + Number(b.upiAmount || 0), 0);
  const card = list.reduce((s, b) => s + Number(b.cardAmount || 0), 0);
  $("wStatSales").textContent = fmtInr(sales);
  $("wStatCount").textContent = list.length;
  $("wStatAvg").textContent = fmtInr(list.length ? sales / list.length : 0);
  $("wStatSplit").textContent = `${fmtInr(cash)} / ${fmtInr(upi)} / ${fmtInr(card)}`;

  const body = $("historyTableBody");
  body.innerHTML = list.map((b) => `\n    <tr>
      <td><strong>${b.invoiceNumber}</strong></td>
      <td>${new Date(b.timestamp).toLocaleString("en-IN")}</td>
      <td>${b.customerName || "Walk-in"}</td>
      <td>${b.paymentMode}</td>
      <td>${b.source || "PHONE"}</td>
      <td class="num"><strong>${fmtInr(b.grandTotal)}</strong></td>
      <td><button class="btn outline sm" data-print="${b.id}">Print</button></td>
    </tr>
  `).join("");
  body.querySelectorAll("[data-print]").forEach((btn) => btn.onclick = () => {
    const b = state.bills.find((x) => x.id === btn.dataset.print);
    if (b) printBill(b);
  });
}
$("historyDateFilter").onchange = renderHistory;
$("historySearch").oninput = renderHistory;

// Settings
function populateSettingsForm() {
  const s = state.settings;
  $("setShopName").value = s.shopName || "";
  $("setAddress").value = s.address || "";
  $("setPhone").value = s.phone || "";
  $("setGstin").value = s.gstin || "";
  $("setFooter").value = s.footer || "";
  $("setThreshold").value = s.lowStockThreshold ?? 5;
  $("setGstEnabled").checked = s.gstEnabled !== false;
  $("setCgstSplit").checked = s.cgstSgstSplit !== false;
  $("setRoundOff").checked = s.roundOff !== false;
}
$("btnSaveSettingsWeb").onclick = async () => {
  await setDoc(doc(db, "shops", shopUid, "settings", "main"), {
    shopName: $("setShopName").value.trim() || "SpotBill Retail Store",
    address: $("setAddress").value.trim(),
    phone: $("setPhone").value.trim(),
    gstin: $("setGstin").value.trim(),
    footer: $("setFooter").value.trim(),
    lowStockThreshold: Number($("setThreshold").value || 5),
    gstEnabled: $("setGstEnabled").checked,
    cgstSgstSplit: $("setCgstSplit").checked,
    roundOff: $("setRoundOff").checked,
    updatedAt: Date.now()
  }, { merge: true });
  alert("Settings saved to cloud!");
};

initFirebase();
