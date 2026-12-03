import { detectIpamImportFormat, MAX_SHEET_IMPORT_BYTES, MAX_PORTABLE_IMPORT_BYTES } from "./ipam-import-format.mjs?v=1.7.2";
import { DETAIL_PREFIXES, detailGroupSize, rootVerticalLevels, tableBlockCount, treeDepth, visibleTableCount, visibleTableIndexes, viewportMapHeight, usageSegments } from "./subnet-model.mjs?v=1.7.2-sheet-jump1";
import { createTranslator, createKeyTranslator } from "./i18n-core.mjs?v=1.7.2";

const COLORS = ["#3157d5", "#2fa36f", "#d94b5b", "#e48a2d", "#805ad5", "#2b9ca8", "#c2418c", "#64748b"];
const STATUS_LABELS = { active: "فعال", reserved: "رزروشده", planned: "برنامه‌ریزی‌شده", quarantine: "قرنطینه", retired: "غیرفعال", offline: "خاموش", fault: "نیازمند بررسی", free: "آزاد" };
const HOST_COLORS = { active: "#3157d5", reserved: "#805ad5", offline: "#64748b", fault: "#d94b5b", free: "#b8c0cc" };

const state = {
  bootstrap: null,
  data: null,
  currentCompanyId: null,
  currentSpaceId: null,
  lastIpamSpaceId: localStorage.getItem("ems-last-ipam-space") || "",
  lastIpamSheetCidr: localStorage.getItem("ems-last-ipam-sheet") || "",
  lastIpamView: localStorage.getItem("ems-last-ipam-view") || "overview",
  view: "companies",
  sheetCidr: null,
  displayMode: localStorage.getItem("ems-display-mode") || "table",
  overviewMode: localStorage.getItem("ems-overview-mode") || "table",
  showInheritedSubnetColors: localStorage.getItem("ems-show-inherited-subnet-colors") === "true",
  radioViewMode: localStorage.getItem("ems-radio-view-mode") || "tree",
  drillPrefix: 24,
  paint: false,
  paintPrefix: 24,
  selectedCidr: null,
  scanning: false,
  events: null,
  reloadTimer: null,
  searchTimer: null,
  searchItems: [],
  searchIndex: -1,
  inventory: [],
  maps: [],
  currentMapId: null,
  mapData: null,
  linkSelection: [],
  treeFocusCidr: null,
  tableScopeCidr: null,
  tableVisibleBlocks: 8,
  sheetSearchScope: null,
  sheetSearchQuery: "",
  sheetSearchExtraBlock: null,
  companyData: null,
  importPackage: null,
  bulkIpamFile: null,
  bulkIpamPreview: null,
  inventoryQuery: "",
  inventoryType: "",
  deviceTypes: [],
  language: localStorage.getItem("ems-language") || "en",
  languages: [],
  routeBusy: false,
  currentModuleId: null,
  currentModuleRouteParts: [],
  hostReturnView: null,
  personnelReturnToSettings: false,
  usersReturnToSettings: false,
};

const $ = (id) => document.getElementById(id);
const page = $("page");
function setSidebarCollapsed(collapsed) {
  $("appView").classList.toggle("sidebar-collapsed", Boolean(collapsed));
  $("sidebarToggle").setAttribute("aria-expanded", String(!collapsed));
  $("sidebarToggle").setAttribute("aria-label", collapsed ? "باز کردن منوی کناری" : "جمع کردن منوی کناری");
  $("sidebarToggle").textContent = collapsed ? "☰" : "‹";
  localStorage.setItem("ems-sidebar-collapsed", collapsed ? "1" : "0");
}
setSidebarCollapsed(localStorage.getItem("ems-sidebar-collapsed") === "1");
$("sidebarToggle").addEventListener("click", () => setSidebarCollapsed(!$("appView").classList.contains("sidebar-collapsed")));

const compactNavigation = matchMedia("(max-width:720px)");
const ipamMenu = document.querySelector(".nav-group");
const syncNavigation = () => { ipamMenu.open = !compactNavigation.matches; };
compactNavigation.addEventListener("change", syncNavigation);
syncNavigation();
ipamMenu.querySelectorAll(".navbtn").forEach((button) => button.addEventListener("click", () => {
  if (compactNavigation.matches) ipamMenu.open = false;
}));

const savedTheme = localStorage.getItem("ems-theme") || "light";
document.documentElement.dataset.theme = savedTheme;

let translateValue = (value) => String(value ?? "");
let translateKey = (key, params = {}) => String(key ?? "");
const sourceTextNodes = new WeakMap();
const sourceAttributes = new WeakMap();
async function loadLanguageCatalog() {
  try {
    const response = await fetch("/i18n/languages.json?v=1.7.2", { cache: "no-store" });
    const items = response.ok ? await response.json() : [];
    state.languages = Array.isArray(items)
      ? items.filter((item) => /^[a-z0-9_-]+$/i.test(String(item?.id || "")) && item?.label)
      : [];
    if (!state.languages.some((item) => item.id === "en")) throw new Error("Language catalog must contain English.");
  } catch {
    state.languages = [{ id: "en", label: "English", dir: "ltr" }, { id: "fa", label: "فارسی", dir: "rtl" }];
  }
  if (!state.languages.some((item) => item.id === state.language)) {
    state.language = state.languages.find((item) => item.id === "en")?.id || state.languages[0].id;
    localStorage.setItem("ems-language", state.language);
  }
}
async function readLanguageFile(path) {
  try {
    const response = await fetch(path, { cache: "no-store" });
    return response.ok ? await response.json() : {};
  } catch { return {}; }
}
async function loadLanguagePack(lang) {
  const [english, localized, legacy] = await Promise.all([
    readLanguageFile("/i18n/en.json?v=1.7.2"),
    readLanguageFile(`/i18n/${encodeURIComponent(lang)}.json?v=1.7.2`),
    readLanguageFile("/i18n/legacy-fa.json?v=1.7.2"),
  ]);
  translateValue = createTranslator({ english, translations: localized, legacy, language: lang });
  translateKey = createKeyTranslator({ english, translations: localized, language: lang });
}
function t(key, params = {}) {
  return translateKey(key, params);
}
function translateTree(root = document) {
  const marked = [];
  if (root?.nodeType === 1 && root.matches?.("[data-i18n]")) marked.push(root);
  root.querySelectorAll?.("[data-i18n]").forEach((node) => marked.push(node));
  for (const node of marked) node.textContent = t(node.dataset.i18n);

  const placeholderNodes = [];
  if (root?.nodeType === 1 && root.matches?.("[data-i18n-placeholder]")) placeholderNodes.push(root);
  root.querySelectorAll?.("[data-i18n-placeholder]").forEach((node) => placeholderNodes.push(node));
  for (const node of placeholderNodes) node.setAttribute("placeholder", t(node.dataset.i18nPlaceholder));

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.nodeValue?.trim() || node.parentElement?.closest("script,style,textarea,[contenteditable],[translate=no]")) continue;
    const previous = sourceTextNodes.get(node);
    const original = previous && previous.output === node.nodeValue ? previous.original : node.nodeValue;
    const output = translateValue(original);
    sourceTextNodes.set(node, { original, output });
    if (node.nodeValue !== output) node.nodeValue = output;
  }
  root.querySelectorAll?.("input[placeholder],textarea[placeholder],[title],[aria-label]").forEach((el) => {
    const saved = sourceAttributes.get(el) || {};
    for (const attr of ["placeholder", "title", "aria-label"]) {
      if (!el.hasAttribute(attr)) continue;
      const current = el.getAttribute(attr);
      const previous = saved[attr];
      const original = previous && previous.output === current ? previous.original : current;
      const output = translateValue(original);
      saved[attr] = { original, output };
      if (current !== output) el.setAttribute(attr, output);
    }
    sourceAttributes.set(el, saved);
  });
}
async function applyLanguage() {
  await loadLanguageCatalog();
  await loadLanguagePack(state.language);
  const descriptor = state.languages.find((item) => item.id === state.language) || state.languages[0];
  document.documentElement.lang = state.language;
  document.documentElement.dir = "ltr"; // Sidebar/layout always stays on the left.
  document.documentElement.dataset.language = state.language;
  document.documentElement.dataset.contentDirection = descriptor?.dir === "rtl" ? "rtl" : "ltr";
  translateTree(document);
  const select = $("languageSelect");
  if (select) {
    select.innerHTML = state.languages.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label)}</option>`).join("");
    select.value = state.language;
  }
}
const langObserver = new MutationObserver((records)=>{ for(const record of records) for(const node of record.addedNodes) if(node.nodeType===1) translateTree(node); });
langObserver.observe(document.documentElement,{subtree:true,childList:true});
const nativeShowModal = HTMLDialogElement.prototype.showModal;
HTMLDialogElement.prototype.showModal = function showCleanDialog() {
  this.querySelectorAll("form").forEach((form) => markFormClean(form));
  return nativeShowModal.call(this);
};

function markFormClean(form) {
  if (form) form.dataset.dirty = "";
}

function navActive(name) {
  document.querySelectorAll(".navbtn").forEach((node) => node.classList.toggle("active",
    node.id === `${name}Button` || node.dataset.moduleId === name));
}

function rememberIpamContext(view = state.view) {
  if (!state.currentSpaceId || !["overview", "sheet"].includes(view)) return;
  state.lastIpamSpaceId = state.currentSpaceId;
  state.lastIpamView = view;
  state.lastIpamSheetCidr = view === "sheet" ? (state.sheetCidr || "") : "";
  localStorage.setItem("ems-last-ipam-space", state.lastIpamSpaceId);
  localStorage.setItem("ems-last-ipam-view", state.lastIpamView);
  if (state.lastIpamSheetCidr) localStorage.setItem("ems-last-ipam-sheet", state.lastIpamSheetCidr);
  else localStorage.removeItem("ems-last-ipam-sheet");
}

function syncIpamViewportHeight() {
  const container = page.querySelector(".root-table-container,.vertical-table-wrap");
  if (!container) return;
  const minimum = window.innerWidth <= 760 ? 300 : 420;
  const bottomGap = window.innerWidth <= 760 ? 76 : 24;
  const height = viewportMapHeight(window.innerHeight, container.getBoundingClientRect().top, { minimum, bottomGap });
  document.documentElement.style.setProperty("--ipam-map-height", `${height}px`);
}

function scheduleIpamViewportSync() {
  cancelAnimationFrame(scheduleIpamViewportSync.frame);
  scheduleIpamViewportSync.frame = requestAnimationFrame(syncIpamViewportHeight);
}

function setRoute(path, replace = false) {
  const hash = `#${path}`;
  if (location.hash === hash) return;
  history[replace ? "replaceState" : "pushState"]({}, "", hash);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]);
}

function formatNumber(value) {
  return new Intl.NumberFormat(state.language === "en" ? "en-US" : "fa-IR").format(Number(value || 0));
}

function formatDateTime(value) {
  return new Date(value).toLocaleString(state.language === "en" ? "en-US" : "fa-IR");
}

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(node._timer);
  node._timer = setTimeout(() => node.classList.remove("show"), 3200);
}

async function request(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && typeof options.body !== "string") {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(options.body);
  }
  if (options.method && options.method !== "GET") headers["X-EMS-CSRF"] = "1";
  const response = await fetch(url, { credentials: "same-origin", ...options, headers });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json") ? await response.json() : null;
  if (!response.ok) {
    const error = new Error(payload?.error || `خطای ${response.status}`);
    error.status = response.status;
    error.code = payload?.code;
    throw error;
  }
  return payload;
}

function ipv4ToInt(value) {
  const parts = String(value).trim().split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    out = (out * 256 + octet) >>> 0;
  }
  return out >>> 0;
}

function intToIpv4(value) {
  const n = Number(value) >>> 0;
  return `${n >>> 24}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
}

function parseCidr(value) {
  const match = String(value || "").trim().match(/^(.+)\/(\d|[12]\d|3[0-2])$/);
  if (!match) return null;
  const address = ipv4ToInt(match[1]);
  const prefix = Number(match[2]);
  if (address === null) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const start = (address & mask) >>> 0;
  const size = 2 ** (32 - prefix);
  return { cidr: `${intToIpv4(start)}/${prefix}`, prefix, start, end: start + size - 1, size, canonical: address === start };
}

function contains(container, candidate) {
  const a = typeof container === "string" ? parseCidr(container) : container;
  const b = candidate && typeof candidate === "object" ? candidate : typeof candidate === "string" && candidate.includes("/") ? parseCidr(candidate) : { start: typeof candidate === "number" ? candidate : ipv4ToInt(candidate), end: typeof candidate === "number" ? candidate : ipv4ToInt(candidate) };
  return Boolean(a && b && b.start !== null && b.start >= a.start && b.end <= a.end);
}

function networkAt(address, prefix) {
  return parseCidr(`${intToIpv4(address)}/${prefix}`);
}

function defaultGatewayForCidr(cidr) {
  const parsed = parseCidr(cidr);
  if (!parsed || parsed.prefix >= 32) return "";
  return intToIpv4(parsed.prefix === 31 ? parsed.start : parsed.start + 1);
}

function normalizedConnectionMethods(host = {}, configured = null) {
  const hasConfiguredList = Array.isArray(configured) || Array.isArray(host.connectionMethods);
  const methods = Array.isArray(configured) ? configured : Array.isArray(host.connectionMethods) ? host.connectionMethods : [];
  if (hasConfiguredList) return methods.map((item) => ({ ...item, type: String(item.type || "").toUpperCase().replace("WINBOX", "MIK") })).filter((item) => item.type);
  return Object.entries(host.ports || {}).filter(([, port]) => port !== "" && port !== null && port !== undefined).map(([type, port]) => ({ type: String(type).toUpperCase().replace("WINBOX", "MIK"), port }));
}

function hostConnectionLabel(host = {}) {
  return normalizedConnectionMethods(host).map((item) => item.type).join(" · ");
}

function canWrite() {
  return state.bootstrap?.user.role === "admin";
}

function isAdmin() {
  return state.bootstrap?.user.role === "admin";
}

function hasClientModule(id) {
  return isAdmin() || (state.bootstrap?.moduleIds || state.bootstrap?.user?.moduleIds || []).includes(id);
}
function isModuleInstalled(id) {
  const item=(state.bootstrap?.moduleCatalog||[]).find((entry)=>entry.id===id);
  return Boolean(item?.installed);
}

function canManageCompany(companyId) {
  return isAdmin() || (canWrite() && (state.bootstrap?.fullCompanyIds || []).includes(companyId));
}

function prefixInfo(item) {
  return parseCidr(item.cidr);
}

function hostMap() {
  return new Map((state.data?.hosts || []).map((item) => [item.ip, item]));
}

function pingMap() {
  return new Map((state.data?.pings || []).map((item) => [item.ip, item]));
}

function prefixesIn(start, end) {
  return (state.data?.prefixes || []).filter((item) => {
    const info = prefixInfo(item);
    return info && info.start <= end && info.end >= start;
  });
}

function mostSpecific(address) {
  return (state.data?.prefixes || [])
    .map((item) => ({ item, info: prefixInfo(item) }))
    .filter(({ info }) => info && contains(info, address))
    .sort((a, b) => b.info.prefix - a.info.prefix)[0]?.item || null;
}

function effectiveSubnetColor(cidr) {
  const range=parseCidr(cidr);
  if(!range)return '#eef2f7';
  const matches=(state.data?.prefixes||[]).map(item=>({item,info:prefixInfo(item)}))
    .filter(({item,info})=>info&&info.start<=range.start&&info.end>=range.end&&/^#[0-9a-f]{6}$/i.test(item.color||''));
  matches.sort((a,b)=>b.info.prefix-a.info.prefix);
  const nearest=matches[0];
  if(nearest?.info.cidr===range.cidr)return nearest.item.color;
  if(range.cidr===parseCidr(state.data?.space?.cidr)?.cidr)return state.data.space.color||'#eef2f7';
  if(!state.showInheritedSubnetColors)return '#eef2f7';
  if(nearest?.item.inheritColorToChildren===false)return '#eef2f7';
  return nearest?.item.color||state.data?.space?.color||'#eef2f7';
}

function inheritedColorToggleHtml() {
  return '<label class="ipam-inheritance-toggle"><input type="checkbox" class="ipam-inheritance-display" '+
   (state.showInheritedSubnetColors?'checked ':'')+
   'aria-label="نمایش رنگ ارثی زیرشبکه‌ها"><span>نمایش رنگ ارثی زیرشبکه‌ها</span></label>';
}
function attachInheritedColorToggle(render) {
 page.querySelectorAll('.ipam-inheritance-display').forEach(node=>node.addEventListener('change',event=>{
  const scrollY=window.scrollY;
  state.showInheritedSubnetColors=event.target.checked;
  localStorage.setItem('ems-show-inherited-subnet-colors',String(state.showInheritedSubnetColors));
  render();window.scrollTo(0,scrollY);
 }));
}

function existingPrefixAt(address) {
  return mostSpecific(address);
}

function roleLabel(role) {
  return role === "admin" ? "Administrator" : role === "support" ? "Support" : role === "helpdesk" ? "Helpdesk" : role === "branch" ? "Branch" : "Viewer";
}

const moduleUiCache = new Map();

async function createModuleTranslator(info) {
  const id = String(info?.id || "");
  const version = encodeURIComponent(info?.version || "0");
  if (!id) return t;
  const english = await readLanguageFile(`/m/${encodeURIComponent(id)}/i18n/en.json?v=${version}`);
  const localized = state.language === "en"
    ? english
    : await readLanguageFile(`/m/${encodeURIComponent(id)}/i18n/${encodeURIComponent(state.language)}.json?v=${version}`);
  const localT = createKeyTranslator({ english, translations: localized, language: state.language });
  return (key, params = {}) => Object.prototype.hasOwnProperty.call(english, key)
    ? localT(key, params)
    : t(key, params);
}

async function loadModuleUi(id) {
  if (moduleUiCache.has(id)) return moduleUiCache.get(id);
  const info = state.bootstrap?.modules?.find((item) => item.id === id);
  if (!info) throw new Error("ماژول مورد نیاز نصب یا فعال نیست.");
  const { createUi } = await import(`/m/${id}/index.mjs?v=${encodeURIComponent(info.version)}`);
  if (typeof createUi !== "function") throw new Error("رابط ماژول معتبر نیست.");
  if (![...document.querySelectorAll("link[data-module-style]")].some((node) => node.dataset.moduleStyle === id)) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.dataset.moduleStyle = id;
    link.href = `/m/${id}/style.css?v=${encodeURIComponent(info.version)}`;
    document.head.appendChild(link);
  }
  const moduleT = await createModuleTranslator(info);
  const ui = createUi({ state,$,page,isModuleInstalled,hasClientModule,ensureInventory,ensureDeviceTypes,
    updateSelectors,navActive,setRoute,toast,canWrite,isAdmin,ipv4ToInt,intToIpv4,request,prepareHostEditor,
    loadSpace,escapeHtml,formatNumber,formatDateTime,translateTree,t:moduleT,coreT:t,module:info,
    populateHostTypes,openPersonnelDialog,editPersonnel,openToolMenu });
  moduleUiCache.set(id,ui);
  return ui;
}

async function openGenericModulePage(id, routeParts = [], { fromRoute = false } = {}) {
  const info = state.bootstrap?.modules?.find((item) => item.id === id);
  if (!info || info.navigation?.panel !== true) throw new Error("این ماژول صفحه پنلی ثبت‌شده ندارد.");
  const ui = await loadModuleUi(id);
  if (typeof ui.openPage !== "function") throw new Error("ماژول تابع openPage ارائه نکرده است.");
  state.view = "module";
  state.currentModuleId = id;
  state.currentModuleRouteParts = Array.isArray(routeParts) ? routeParts.slice(0, 10) : [];
  state.currentSpaceId = null;
  state.data = null;
  navActive(id);
  if (!fromRoute) {
    const suffix = state.currentModuleRouteParts.length
      ? `/${state.currentModuleRouteParts.map((item) => encodeURIComponent(item)).join("/")}`
      : "";
    setRoute(`/module/${encodeURIComponent(id)}${suffix}`);
  }
  await ui.openPage({ routeParts: [...state.currentModuleRouteParts], fromRoute });
}

async function openNetworkAccessPage(tab = "mac") {
  try { return (await loadModuleUi("network-access")).openNetworkAccessPage(tab); } catch (error) { toast(error.message); }
}

function renderModuleNavigation() {
  const host = $("moduleNavigation");
  if (!host) return;
  const role = state.bootstrap?.user?.role || "viewer";
  const modules = Array.isArray(state.bootstrap?.modules) ? state.bootstrap.modules : [];
  host.innerHTML = modules
    .filter((item) => !["radio","ipam","network-access"].includes(item.id))
    .filter((item) => item.navigation && typeof item.navigation === "object")
    .filter((item) => !Array.isArray(item.roles) || !item.roles.length || item.roles.includes(role))
    .sort((a, b) => Number(a.navigation?.order || 100) - Number(b.navigation?.order || 100))
    .map((item) => {
      const labels = item.navigation?.labels && typeof item.navigation.labels === "object" ? item.navigation.labels : {};
      const label = labels[state.language] || labels.en || item.navigation?.label || item.name || item.id;
      const icon = item.navigation?.icon || "◫";
      if (item.navigation?.panel === true) {
        return `<button type="button" class="navbtn module-nav-link" data-module-id="${escapeHtml(item.id)}"><span class="nav-icon">${escapeHtml(icon)}</span><span>${escapeHtml(label)}</span><span class="module-badge">${escapeHtml(item.version || "")}</span></button>`;
      }
      const path = item.navigation?.path || `/m/${item.id}/`;
      return `<a class="navbtn module-nav-link" href="${escapeHtml(path)}"><span class="nav-icon">${escapeHtml(icon)}</span><span>${escapeHtml(label)}</span><span class="module-badge">${escapeHtml(item.version || "")}</span></a>`;
    }).join("");
  host.querySelectorAll("button.module-nav-link[data-module-id]").forEach((node) => node.addEventListener("click", () => {
    openGenericModulePage(node.dataset.moduleId).catch((error) => toast(error.message));
  }));
  if (state.view === "module" && state.currentModuleId) navActive(state.currentModuleId);
}

function applyTheme(theme) {
  const selected = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = selected;
  localStorage.setItem("ems-theme", selected);
  $("themeButton").textContent = selected === "dark" ? "☀" : "☾";
  if ($("appearanceTheme")) $("appearanceTheme").value = selected;
  return selected;
}

function toggleTheme() {
  return applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
}

function setLoginVisible(show) {
  $("loginView").classList.toggle("hidden", !show);
  $("appView").classList.toggle("hidden", show);
}

async function boot() {
  try {
    state.bootstrap = await request("/api/bootstrap");
    setLoginVisible(false);
    applyRoleVisibility();
    await applyLanguage();
    const savedCompany = localStorage.getItem("ems-company");
    state.currentCompanyId = state.bootstrap.companies.some((item) => item.id === savedCompany)
      ? savedCompany : "";
    if (!state.bootstrap.spaces.some((item) => item.id === state.lastIpamSpaceId)) {
      state.lastIpamSpaceId = "";
      state.lastIpamSheetCidr = "";
      state.lastIpamView = "overview";
      localStorage.removeItem("ems-last-ipam-space");
      localStorage.removeItem("ems-last-ipam-sheet");
      localStorage.removeItem("ems-last-ipam-view");
    }
    updateSelectors();
    await renderRoute(true);
    connectEvents();
  } catch (error) {
    if (error.status === 401) setLoginVisible(true);
    else {
      setLoginVisible(true);
      $("loginError").textContent = error.message;
      $("loginError").classList.remove("hidden");
    }
  }
}

function applyRoleVisibility() {
  document.querySelectorAll(".admin-only").forEach((node) => node.classList.toggle("hidden", !isAdmin()));
  $("networkMapButton")?.classList.toggle("hidden", true);
  $("topologyButton")?.classList.toggle("hidden", true);
  $("companiesButton")?.classList.toggle("hidden", !hasClientModule("ipam"));
  $("ipamButton")?.classList.toggle("hidden", !hasClientModule("ipam"));
  $("inventoryButton")?.classList.toggle("hidden", !hasClientModule("inventory"));
  $("radiosButton")?.classList.toggle("hidden", !isModuleInstalled("radio") || !hasClientModule("radio"));
  $("deviceTypesButton")?.classList.toggle("hidden", !isAdmin());
  $("networkAccessButton")?.classList.toggle("hidden", !isAdmin());
  document.querySelectorAll(".radio-module-field").forEach((node) => node.classList.toggle("hidden", !isModuleInstalled("radio")));
  const user = state.bootstrap?.user || {};
  if ($("loggedInUserName")) $("loggedInUserName").textContent = user.displayName || user.username || "User";
  if ($("userRoleName")) $("userRoleName").textContent = roleLabel(user.role);
  if ($("sidebarVersion")) $("sidebarVersion").textContent = `v${state.bootstrap?.version || ""}`;
  if ($("settingsVersion")) $("settingsVersion").textContent = state.bootstrap?.version || "";
  if ($("userMenuButton")?.querySelector(".avatar")) $("userMenuButton").querySelector(".avatar").textContent = String(user.displayName || user.username || "A").trim().charAt(0).toUpperCase() || "A";
  renderModuleNavigation();
}

function updateSelectors() {
  const companies = state.bootstrap?.companies || [];
  $("companySelect").innerHTML = `<option value="">همه شرکت‌ها</option>${companies.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("")}`;
  $("companySelect").value = state.currentCompanyId || "";
  const spaces = (state.bootstrap?.spaces || []).filter((item) => item.companyId === state.currentCompanyId);
  $("spaceSelect").innerHTML = `<option value="">نمای شرکت</option>${spaces.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.cidr)} — ${escapeHtml(item.name)}</option>`).join("")}`;
  $("spaceSelect").value = state.currentSpaceId || "";
}

async function renderRoute(replace = false) {
  if (state.routeBusy || !state.bootstrap) return;
  state.routeBusy = true;
  try {
    const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
    if (!parts.length) {
      setRoute("/companies", true);
      renderCompanies({ keepRoute: true });
    } else if (parts[0] === "company" && parts[1]) await openCompanyPage(parts[1], { fromRoute: true });
    else if (parts[0] === "ipam" && parts[1]) await loadSpace(parts[1], { sheetCidr: parts[2] || null, fromRoute: true });
    else if (parts[0] === "device-types") await openDeviceTypesPage();
    else if (parts[0] === "network-access") await openNetworkAccessPage(parts[1] || "mac");
    else if (parts[0] === "inventory") await openInventoryPage(true, { fromRoute: true });
    else if (parts[0] === "radios") await openRadiosPage(true, { fromRoute: true });
    else if (parts[0] === "topology") await openTopologyPage(true, { fromRoute: true });
    else if (parts[0] === "module" && parts[1]) await openGenericModulePage(parts[1], parts.slice(2), { fromRoute: true });
    else {
      setRoute("/companies", replace);
      renderCompanies({ keepRoute: true });
    }
  } finally { state.routeBusy = false; }
}

function connectEvents() {
  state.events?.close();
  const source = new EventSource("/api/events");
  state.events = source;
  source.addEventListener("open", () => $("liveBadge").classList.remove("offline"));
  source.addEventListener("error", () => $("liveBadge").classList.add("offline"));
  source.addEventListener("change", (event) => {
    const change = JSON.parse(event.data);
    clearTimeout(state.reloadTimer);
    state.reloadTimer = setTimeout(async () => {
      try {
        state.bootstrap = await request("/api/bootstrap");
        applyRoleVisibility();
        updateSelectors();
        if (state.currentSpaceId && (!change.spaceId || change.spaceId === state.currentSpaceId)) {
          state.data = await request(`/api/spaces/${encodeURIComponent(state.currentSpaceId)}/data`);
          renderCurrent();
        } else if (state.view === "topology" && change.type === "topology") await openTopologyPage(true);
        else if (state.view === "radios" && change.type === "host") await openRadiosPage(true);
        else if (state.view === "inventory" && change.type === "host") await openInventoryPage(true, { fromRoute: true });
        else if (state.view === "module" && state.currentModuleId) await openGenericModulePage(state.currentModuleId, state.currentModuleRouteParts, { fromRoute: true });
        else if (state.view === "company" && state.currentCompanyId) await openCompanyPage(state.currentCompanyId, { fromRoute: true });
        else if (state.view === "companies") renderCompanies();
      } catch (error) { console.warn(error); }
    }, 250);
  });
}

async function loadSpace(spaceId, { sheetCidr = null, fromRoute = false } = {}) {
  state.currentSpaceId = spaceId;
  const space = state.bootstrap.spaces.find((item) => item.id === spaceId);
  if (!space) return;
  state.currentCompanyId = space.companyId;
  state.data = await request(`/api/spaces/${encodeURIComponent(spaceId)}/data`);
  state.view = sheetCidr ? "sheet" : "overview";
  state.sheetCidr = sheetCidr;
  state.paint = false;
  state.selectedCidr = null;
  state.companyData = null;
  localStorage.setItem("ems-company", state.currentCompanyId);
  updateSelectors();
  navActive("ipam");
  if (!fromRoute) setRoute(`/ipam/${encodeURIComponent(spaceId)}${sheetCidr ? `/${encodeURIComponent(sheetCidr)}` : ""}`);
  rememberIpamContext(state.view);
  renderCurrent();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderCurrent() {
  if (state.view === "sheet") renderSheet();
  else if (state.view === "overview") renderOverview();
  else if (state.view === "radios") renderRadios();
  else if (state.view === "device-types") openDeviceTypesPage();
  else if (state.view === "network-access") openNetworkAccessPage(state.networkAccessTab);
  else if (state.view === "inventory") renderInventory();
  else if (state.view === "topology") renderTopology();
  else if (state.view === "module" && state.currentModuleId) openGenericModulePage(state.currentModuleId, state.currentModuleRouteParts, { fromRoute: true }).catch((error) => toast(error.message));
  else if (state.view === "company" && state.currentCompanyId) openCompanyPage(state.currentCompanyId, { fromRoute: true }).catch((error) => toast(error.message));
  else renderCompanies();
}

function renderCompanies({ keepRoute = false } = {}) {
  state.view = "companies";
  state.currentSpaceId = null;
  state.data = null;
  state.companyData = null;
  navActive("companies");
  if (!keepRoute) setRoute("/companies");
  updateSelectors();
  const companies = state.bootstrap?.companies || [];
  const cards = companies.map((company) => {
    const spaces = state.bootstrap.spaces.filter((item) => item.companyId === company.id);
    const parent = companies.find((item) => item.id === company.parentCompanyId);
    const kind = { company: "شرکت", branch: "شعبه", customer: "مشتری", site: "سایت" }[company.kind] || "شرکت";
    const scopeOnly = company.companyDetailsVisible === false;
    return `<article class="company-card">
      <div class="company-card-head"><div><span class="company-tree-badge">${escapeHtml(kind)}${parent ? ` زیرمجموعه ${escapeHtml(parent.name)}` : ""}</span><h3>${escapeHtml(company.name)}</h3><p>${escapeHtml(scopeOnly ? t("company.scopeOnly") : company.description || company.address || "بدون توضیح")}</p></div></div>
      ${scopeOnly ? `<div class="company-card-meta"><span>${escapeHtml(t("company.allowedSpaces"))}<b>${formatNumber(spaces.length)}</b></span></div>` : `<div class="company-card-meta"><span>مدیر<b>${escapeHtml(company.managerName || "ثبت نشده")}</b></span><span>شماره تماس<b class="ltr">${escapeHtml(company.phone || "—")}</b></span><span>رنج اصلی<b>${formatNumber(spaces.length)}</b></span><span>افراد تماس<b>${formatNumber(company.contactCount || 0)}</b></span></div>`}
      <div class="entity-actions"><button class="btn primary open-company" data-company="${escapeHtml(company.id)}">مشاهده شرکت</button>${canManageCompany(company.id) ? `<button class="btn edit-company" data-company="${escapeHtml(company.id)}">ویرایش</button><button class="btn add-space" data-company="${escapeHtml(company.id)}">افزودن رنج</button>` : ""}${isAdmin() ? `<button class="btn danger delete-company" data-company="${escapeHtml(company.id)}">حذف</button>` : ""}</div>
    </article>`;
  }).join("");
  page.innerHTML = `<div class="headline"><div><div class="crumb">نمای سازمانی و سرویس‌دهنده</div><h2>شرکت‌ها، شعبه‌ها و مشتریان</h2><div class="subtitle">برای مشاهده اطلاعات تماس، موقعیت، ارتباط‌ها و رنج‌ها یک شرکت را باز کنید.</div></div><div class="head-actions">${isAdmin() ? `<button id="addCompanyButton" class="btn primary">افزودن شرکت یا شعبه</button>` : ""}</div></div><section class="company-grid">${cards || `<div class="empty-state panel">شرکتی برای نمایش وجود ندارد.</div>`}</section>`;
  $("addCompanyButton")?.addEventListener("click", () => openCompanyDialog());
  page.querySelectorAll(".add-space").forEach((node) => node.addEventListener("click", () => openSpaceDialog(node.dataset.company)));
  page.querySelectorAll(".open-company").forEach((node) => node.addEventListener("click", () => openCompanyPage(node.dataset.company)));
  page.querySelectorAll(".edit-company").forEach((node) => node.addEventListener("click", () => openCompanyDialog(node.dataset.company)));
  page.querySelectorAll(".delete-company").forEach((node) => node.addEventListener("click", () => deleteCompany(node.dataset.company)));
}

async function openCompanyPage(companyId, { fromRoute = false } = {}) {
  const result = await request(`/api/companies/${encodeURIComponent(companyId)}`);
  state.companyData = result;
  state.currentCompanyId = companyId;
  state.currentSpaceId = null;
  state.data = null;
  state.view = "company";
  localStorage.setItem("ems-company", companyId);
  updateSelectors();
  navActive("companies");
  if (!fromRoute) setRoute(`/company/${encodeURIComponent(companyId)}`);
  const company = result.company;
  const kind = { company: "شرکت", branch: "شعبه", customer: "مشتری", site: "سایت" }[company.kind] || "شرکت";
  const parent = state.bootstrap.companies.find((item) => item.id === company.parentCompanyId);
  const mapUrl = company.latitude !== null && company.longitude !== null ? `https://www.google.com/maps?q=${encodeURIComponent(`${company.latitude},${company.longitude}`)}` : "";
  const contacts = (result.contacts || []).map((item) => `<article class="contact-card"><span class="contact-icon">${escapeHtml((item.fullName || "؟").slice(0, 1))}</span><div class="contact-body"><b>${escapeHtml(item.fullName)}</b><small>${escapeHtml(item.jobTitle || "بدون سمت")}</small><div class="contact-meta"><span><strong>تلفن:</strong> <span class="ltr">${escapeHtml(item.phone || "—")}</span></span><span><strong>موبایل:</strong> <span class="ltr">${escapeHtml(item.mobile || "—")}</span></span><span><strong>ایمیل:</strong> <span class="ltr">${escapeHtml(item.email || "—")}</span></span></div></div>${item.isPrimary ? `<span class="company-tree-badge">تماس اصلی</span>` : ""}</article>`).join("") || `<div class="empty-state compact-empty">فردی ثبت نشده است.</div>`;
  const connections = (result.connections || []).map((item) => `<article class="connection-card"><span class="contact-icon">↗</span><div><b>${escapeHtml(item.title)}</b><small>${escapeHtml(item.provider || "بدون شرکت اینترنتی")} — ${escapeHtml(item.deviceName || "تجهیز نامشخص")}</small></div><div><b class="connection-ip">${escapeHtml(item.ip)}</b>${normalizedConnectionMethods(item).length ? `<button class="btn sm company-tool" data-ip="${escapeHtml(item.ip)}">اتصال</button>` : ""}</div></article>`).join("") || `<div class="empty-state compact-empty">ارتباطی ثبت نشده است.</div>`;
  const personnel = (result.personnel || []).map((item) => `<article class="contact-card"><span class="contact-icon">${escapeHtml((item.fullName || "؟").slice(0,1))}</span><div><b>${escapeHtml(item.fullName)}</b><small>کد ${escapeHtml(item.employeeCode || "—")} — ${escapeHtml(item.department || item.jobTitle || "بدون واحد")} ${item.mobile ? `— ${escapeHtml(item.mobile)}` : ""}</small></div><span class="status-pill">${item.active === false ? "غیرفعال" : "فعال"}</span></article>`).join("") || `<div class="empty-state compact-empty">پرسنلی برای این شرکت ثبت نشده است.</div>`;
  const spaces = (result.spaces || []).map((space) => {
    const total = parseCidr(space.cidr)?.size || 0;
    const used = Number(space.hostCount || 0);
    const free = Math.max(0, total - used);
    const prefixCount = Number(space.prefixCount || 0);
    const percent = total ? Math.round((used / total) * 1000) / 10 : 0;
    return `<div class="space-card-wrap"><button class="space-card open-space" data-space="${escapeHtml(space.id)}" style="--space-color:${escapeHtml(space.color)}"><b>${escapeHtml(space.name)}</b><small>${escapeHtml(space.cidr)}</small><span class="space-usage"><span><strong>${formatNumber(used)}</strong> IP ثبت‌شده از ${formatNumber(total)} · <strong>${formatNumber(free)}</strong> آزاد</span><span>${formatNumber(prefixCount)} رنج تعریف‌شده · مصرف ${formatNumber(percent)}٪</span><i><em style="width:${Math.min(100, percent)}%"></em></i></span><div class="space-company-distribution" data-space="${escapeHtml(space.id)}" aria-label="موقعیت آدرس‌های ثبت‌شده"></div></button>${canManageCompany(companyId) ? `<div class="space-actions"><button class="btn sm company-import-ipam" data-space="${escapeHtml(space.id)}">Import</button><button class="btn sm edit-space" data-space="${escapeHtml(space.id)}">ویرایش</button><button class="btn sm danger delete-space" data-space="${escapeHtml(space.id)}">حذف</button></div>` : ""}</div>`;
  }).join("") || `<div class="empty-state compact-empty">رنج اصلی تعریف نشده است.</div>`;
  page.innerHTML = company.companyDetailsVisible === false ? `
    <section class="company-hero"><div class="company-identity"><h2>${escapeHtml(company.name)}</h2></div><button id="backCompanies" class="btn">${escapeHtml(t("company.back"))}</button></section>
    <section class="panel company-scope-notice">${escapeHtml(t("company.scopeOnly"))}</section>
    <section class="company-section"><div class="section-title"><h4>${escapeHtml(t("company.allowedSpaces"))}</h4></div><div class="company-section-body">${spaces}</div></section>` : `<section class="company-hero"><div class="company-identity"><span class="company-avatar">${escapeHtml(company.name.slice(0, 1))}</span><div><span class="company-tree-badge">${escapeHtml(kind)}${parent ? ` زیرمجموعه ${escapeHtml(parent.name)}` : ""}</span><h2>${escapeHtml(company.name)}</h2><p>${escapeHtml(company.description || company.address || "اطلاعات تکمیلی ثبت نشده است.")}</p></div></div><div class="company-hero-actions"><button id="backCompanies" class="btn">بازگشت به شرکت‌ها</button>${canManageCompany(companyId) ? `<button id="editCurrentCompany" class="btn">ویرایش اطلاعات</button><button id="addCurrentSpace" class="btn primary">افزودن رنج اصلی</button>` : ""}</div></section>
    <section class="company-quick-info"><article class="info-card"><span>مدیر شرکت</span><b>${escapeHtml(company.managerName || "ثبت نشده")}</b></article><article class="info-card"><span>شماره تماس</span><b class="ltr">${escapeHtml(company.phone || "—")}</b></article><article class="info-card"><span>کد پستی</span><b class="ltr">${escapeHtml(company.postalCode || "—")}</b></article><article class="info-card"><span>موقعیت</span>${mapUrl ? `<a href="${mapUrl}" target="_blank" rel="noopener noreferrer">نمایش در Google Maps</a>` : `<b>ثبت نشده</b>`}</article></section>
    <section class="company-layout"><div><article class="company-section"><div class="section-title"><div><h4>رنج‌ها و مدیریت IP</h4><span>${formatNumber(result.stats?.prefixes || 0)} زیرشبکه و ${formatNumber(result.stats?.hosts || 0)} تجهیز ثبت‌شده</span></div></div><div class="company-section-body">${spaces}</div></article><article class="company-section"><div class="section-title"><div><h4>یادداشت‌های شرکت</h4><span>اطلاعات آزاد پشتیبانی</span></div></div><div class="company-section-body company-notes">${escapeHtml(company.notes || "یادداشتی ثبت نشده است.")}</div></article></div><aside><article class="company-section"><div class="section-title split"><div><h4>پرسنل این شعبه / شرکت</h4><span>${formatNumber(result.personnel?.length || 0)} نفر</span></div>${isAdmin() ? `<button id="manageCompanyPersonnel" class="btn sm">مدیریت پرسنل</button>` : ""}</div><div class="company-section-body">${personnel}</div></article><article class="company-section"><div class="section-title"><div><h4>افراد تماس</h4><span>${formatNumber(result.contacts?.length || 0)} نفر</span></div></div><div class="company-section-body">${contacts}</div></article><article class="company-section"><div class="section-title"><div><h4>IP معتبر و ارتباط‌ها</h4><span>${formatNumber(result.connections?.length || 0)} ارتباط</span></div></div><div class="company-section-body">${connections}</div></article></aside></section>`;
  $("backCompanies").addEventListener("click", () => renderCompanies());
  $("editCurrentCompany")?.addEventListener("click", () => openCompanyDialog(companyId));
  $("addCurrentSpace")?.addEventListener("click", () => openSpaceDialog(companyId));
  $("manageCompanyPersonnel")?.addEventListener("click", () => openPersonnelDialog(companyId));
  page.querySelectorAll(".space-company-distribution").forEach(async (node) => {
    const spaceId = node.dataset.space;
    try {
      const result = await request('/api/spaces/' + encodeURIComponent(spaceId) + '/usage');
      if (node.isConnected) node.innerHTML = ipamDistributionHtml(result.segments);
    } catch { /* Aggregate counts remain visible when detail is unavailable. */ }
  });
  page.querySelectorAll(".company-import-ipam").forEach((node) => node.addEventListener("click", () => openBulkIpamDialog(node.dataset.space)));
  page.querySelectorAll(".open-space").forEach((node) => node.addEventListener("click", () => loadSpace(node.dataset.space)));
  page.querySelectorAll(".edit-space").forEach((node) => node.addEventListener("click", () => openSpaceDialog(null, node.dataset.space)));
  page.querySelectorAll(".delete-space").forEach((node) => node.addEventListener("click", () => deleteSpace(node.dataset.space)));
  page.querySelectorAll(".company-tool").forEach((node) => node.addEventListener("click", (event) => {
    const connection = result.connections.find((item) => item.ip === node.dataset.ip);
    openToolMenu(event, node.dataset.ip, connection?.connectionMethods || [], connection || {});
  }));
}


function ipamDistributionHtml(segments) {
  if (!Array.isArray(segments) || !segments.length) return "";
  const total = segments.reduce((sum, item) => sum + item.count, 0);
  return '<div class="ipam-distribution" role="img" aria-label="' + escapeHtml('موقعیت IPهای ثبت‌شده در رنج؛ مجموع ' + total) + '">' +
    segments.map((item) => '<i class="' + (item.count ? 'recorded' : item.allocated ? 'allocated' : 'empty') +
      '" style="--segment-color:' + escapeHtml(item.color) + '" title="' + escapeHtml('بلوک /24 شماره ' + item.index + ': ' + item.count + ' IP ثبت‌شده') + '"></i>').join('') + '</div>';
}

function syncBulkIpamSpaces() {
  const spaces = (state.bootstrap?.spaces || []).filter((item) => item.companyId === $("bulkIpamCompany").value);
  $("bulkIpamSpace").innerHTML = spaces.map((item) => {
    const label = item.cidr + ' — ' + item.name + ' — ' + t("space.domain.label") + ': ' +
      (item.routingDomainName ?? t("space.domain.unbound"));
    return '<option translate="no" value="' + escapeHtml(item.id) + '">' + escapeHtml(label) + '</option>';
  }).join('');
  if (spaces.some((item) => item.id === state.currentSpaceId)) $("bulkIpamSpace").value = state.currentSpaceId;
  resetBulkIpamPreview();
}
function resetBulkIpamPreview() {
  state.bulkIpamRevision = (state.bulkIpamRevision || 0) + 1;
  state.bulkIpamFile = null;
  state.bulkIpamPreview = null;
  $("bulkIpamCommit").disabled = true;
  $("bulkIpamPreview").textContent = "برای مشاهده خطاها، تکراری‌ها و پیش‌نمایش ابتدا «بررسی فایل» را بزنید.";
}
function openBulkIpamDialog(spaceId = state.currentSpaceId) {
  if (!isAdmin()) return toast("ورود گروهی فقط برای مدیر مجاز است.");
  $("bulkIpamForm").reset();
  state.bulkIpamFile = null;
  const companies = state.bootstrap.companies.filter((item) => canManageCompany(item.id));
  $("bulkIpamCompany").innerHTML = companies.map((item) => '<option value="' + escapeHtml(item.id) + '">' + escapeHtml(item.name) + '</option>').join('');
  const selected = state.bootstrap.spaces.find((item) => item.id === spaceId);
  $("bulkIpamCompany").value = selected?.companyId || state.currentCompanyId || companies[0]?.id || '';
  syncBulkIpamSpaces();
  if (selected) $("bulkIpamSpace").value = selected.id;
  $("bulkIpamDialog").showModal();
}
async function classifyIpamImportFile(file) {
  if(!file)throw new Error("ابتدا فایل را انتخاب کنید.");
  if (file.size > MAX_PORTABLE_IMPORT_BYTES) throw new Error("فایل بیش از حد بزرگ است (حداکثر ۸ مگابایت).");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = detectIpamImportFormat(bytes);
  if (format === "json") {
    let payload;
    try {payload=JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));} catch {throw new Error("ساختار JSON فایل معتبر نیست.");}
    if(payload?.format!=="EMS-IPAM-SUBNET" || Number(payload.formatVersion)!==1 || !Array.isArray(payload.prefixes) || !Array.isArray(payload.hosts)){
      throw new Error("فایل JSON بسته Portable Export معتبر EMS_IPAM نیست.");
    }
    return {kind:"portable",payload};
  }
  return { kind: "sheet", format };
}
function renderPortableImportPreview(preview) {
  const replace = $("bulkIpamMode").value === "update";
  const { summary, sample, sampleLimit } = preview;
  const sections = [["prefixes", "cidr", "Subnet"], ["hosts", "ip", "IP/تجهیز"]].map(([kind, key, label]) => {
    const counts = summary[kind];
    const rows = sample[kind].map(item => {
      const status = item.archived ? "موجود در سطل بازیافت" : item.existing ? "موجود" : "جدید";
      const action = !item.existing ? "ایجاد" : !replace ? "رد شدن بدون تغییر" : item.archived ? "بازیابی و جایگزینی" : "جایگزینی";
      return '<tr><td>' + escapeHtml(item[key]) + '</td><td>' + escapeHtml(item.name) + '</td><td>' + status + '</td><td>' + action + '</td></tr>';
    }).join("");
    return '<h4>' + label + ' · کل: ' + formatNumber(counts.total) + ' · جدید: ' + formatNumber(counts.newRecords) +
      ' · موجود: ' + formatNumber(counts.existing) + ' · از موجودها در سطل بازیافت: ' + formatNumber(counts.archived) +
      '</h4><p>نمونه تا ' + formatNumber(sampleLimit) + ' ردیف، ابتدا موارد تکراری:</p>' +
      '<div class="bulk-preview-scroll"><table><thead><tr><th>IP / CIDR</th><th>Name</th><th>وضعیت مقصد</th><th>عملیات انتخاب‌شده</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  });
  $("bulkIpamPreview").innerHTML = '<b>Portable JSON · محدوده ' + escapeHtml(preview.cidr) + '</b>' + sections.join("") +
    '<p>جایگزینی، مشخصات و پورت‌های رکورد موجود را با اطلاعات فایل عوض می‌کند و موارد حذف‌شده را بازیابی می‌کند؛ شناسه مقصد حفظ می‌شود. رمزهای تجهیزات منتقل نمی‌شوند.</p>' +
    '<p>این پیش‌نمایش داده‌ای ذخیره نمی‌کند. وضعیت مقصد ممکن است تغییر کند؛ مجوز، اعتبار فایل و تعارض‌ها هنگام ثبت دوباره بررسی می‌شوند.</p>';
}

function readBulkIpamFile(file) {
  if (!file || file.size > MAX_SHEET_IMPORT_BYTES) throw new Error("فقط xlsx یا csv تا ۷ مگابایت پذیرفته است.");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("خواندن فایل ممکن نیست."));
    reader.onload = () => resolve(String(reader.result).split(",").slice(1).join(","));
    reader.readAsDataURL(file);
  });
}

function rangeBand(item, row, column, span) {
  const title = item.name || item.cidr;
  return `<button class="range-band edit-prefix" data-id="${escapeHtml(item.id)}" style="grid-row:${row};grid-column:${column}/span ${span};background:${escapeHtml(item.color)}" title="${escapeHtml(`${title} — ${item.cidr}`)}">${escapeHtml(title)}</button>`;
}

function overviewBands(rowStartIndex, rowTileCount, root, tileSize) {
  const rowStart = root.start + rowStartIndex * tileSize;
  const rowEnd = rowStart + rowTileCount * tileSize - 1;
  const relevant = prefixesIn(rowStart, rowEnd).map((item) => ({ item, info: prefixInfo(item) })).filter(({ info }) => info.prefix <= 24);
  const defaults = [20, 21, 22, 23, 24].filter((prefix) => prefix > root.prefix);
  const levels = [...new Set([...defaults, ...relevant.map(({ info }) => info.prefix)])].sort((a, b) => a - b);
  let html = `<div class="band-stack">${levels.map((prefix, index) => `<i class="band-guide" style="grid-row:${index + 1}" data-label="/${prefix}"></i>`).join("")}`;
  for (const { item, info } of relevant) {
    const segmentStart = Math.max(rowStart, info.start);
    const segmentEnd = Math.min(rowEnd, info.end);
    const column = Math.floor((segmentStart - rowStart) / tileSize) + 2;
    const span = Math.floor((segmentEnd - segmentStart + 1) / tileSize);
    html += rangeBand(item, levels.indexOf(info.prefix) + 1, column, Math.max(1, span));
  }
  return html + `</div>`;
}

function tileVisual(start) {
  const prefix = mostSpecific(start);
  const samples = [];
  for (let offset = 0; offset < 256; offset += 16) samples.push(mostSpecific(start + offset)?.color || "#eef1f6");
  const stripe = `linear-gradient(90deg,${samples.map((color, index) => `${color} ${index * 6.25}%,${color} ${(index + 1) * 6.25}%`).join(",")})`;
  return { color: prefix?.color || "#eef1f6", stripe, has: samples.some((color) => color !== "#eef1f6") };
}

function renderRootVerticalTable(root, hosts) {
  const space = state.data.space;
  const rowCount = 2 ** (24 - root.prefix);
  const levels = rootVerticalLevels(root.prefix);
  const exactPrefixes = new Map(state.data.prefixes.map((item) => [item.cidr, item]));
  const hostCounts = new Map();
  for (const ip of hosts.keys()) {
    const address = ipv4ToInt(ip);
    if (address === null || !contains(root, address)) continue;
    const index = Math.floor((address - root.start) / 256);
    hostCounts.set(index, (hostCounts.get(index) || 0) + 1);
  }
  let html = `<div class="root-vertical-wrap"><table class="root-range-table"><thead><tr><th>شبکه /24</th>${levels.map((prefix) => `<th>/${prefix}</th>`).join("")}</tr></thead><tbody>`;
  for (let row = 0; row < rowCount; row += 1) {
    const start = root.start + row * 256;
    const cidr = `${intToIpv4(start)}/24`;
    const exact = exactPrefixes.get(cidr);
    html += `<tr><td class="root-network-cell"><div class="range-cell-wrap"><button class="root-row-open" data-cidr="${cidr}" style="--range-color:${escapeHtml(effectiveSubnetColor(cidr))}"><span class="root-octet">${(start >>> 8) & 255}</span><span><b class="mono ltr">${cidr}</b><small>${escapeHtml(exact?.name || "بدون نام")} — ${formatNumber(hostCounts.get(row) || 0)} IP</small></span></button>${canWrite() ? `<button class="range-label-action" data-cidr="${cidr}" data-prefix-id="${escapeHtml(exact?.id || "")}" style="--label-color:${escapeHtml(effectiveSubnetColor(cidr))}" title="نام‌گذاری و رنگ‌کردن همین /24">■</button>` : ""}</div></td>`;
    for (const prefix of levels) {
      const span = 2 ** (24 - prefix);
      if (row % span !== 0) continue;
      const info = networkAt(start, prefix);
      const item = exactPrefixes.get(info.cidr);
      const isRoot = info.cidr === root.cidr;
      const color = effectiveSubnetColor(info.cidr);
      const label = item?.name || (isRoot ? space.name : "آزاد");
      const detail = [item?.role, item?.description].filter(Boolean).join(" — ");
      const first = (start >>> 8) & 255;
      const last = ((start + span * 256 - 1) >>> 8) & 255;
      html += `<td rowspan="${span}" class="root-prefix-span" style="--range-color:${escapeHtml(color)}"><div class="range-cell-wrap"><button class="root-prefix-open ${item || isRoot ? "named" : ""}" data-cidr="${escapeHtml(info.cidr)}" title="${escapeHtml([label, detail, info.cidr].filter(Boolean).join(" — "))}"><b class="mono ltr">${escapeHtml(info.cidr)}</b><span>${first}–${last}</span><strong>${escapeHtml(label)}</strong>${detail ? `<small>${escapeHtml(detail)}</small>` : ""}</button>${canWrite() ? `<button class="range-label-action ${isRoot ? "root-space-label" : ""}" data-cidr="${escapeHtml(info.cidr)}" data-prefix-id="${escapeHtml(item?.id || "")}" style="--label-color:${escapeHtml(color)}" title="${isRoot ? "ویرایش نام و رنگ رنج اصلی" : "نام‌گذاری و رنگ‌کردن همین رنج"}">■</button>` : ""}</div></td>`;
    }
    html += `</tr>`;
  }
  return html + `</tbody></table></div>`;
}

function usedIntervals() {
  const intervals = [];
  for (const item of state.data?.prefixes || []) {
    if (item.status === "free") continue;
    const info = prefixInfo(item);
    if (info) intervals.push([info.start, info.end]);
  }
  for (const item of state.data?.hosts || []) {
    if (item.status === "free") continue;
    const address = ipv4ToInt(item.ip);
    if (address !== null) intervals.push([address, address]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const current of intervals) {
    const previous = merged.at(-1);
    if (!previous || current[0] > previous[1] + 1) merged.push([...current]);
    else previous[1] = Math.max(previous[1], current[1]);
  }
  return merged;
}

function attachPrefixEditHandlers() {
  page.querySelectorAll(".edit-prefix").forEach((node) => node.addEventListener("click", (event) => {
    event.stopPropagation();
    openPrefixDialog(null, node.dataset.id);
  }));
}

function attachPrefixDeleteHandlers() {
  page.querySelectorAll(".quick-delete-prefix").forEach((node) => node.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (!confirm("این رنج حذف شود؟ اطلاعات جداگانهٔ IPها حذف نمی‌شود.")) return;
    try {
      await request(`/api/prefixes/${encodeURIComponent(node.dataset.id)}`, { method: "DELETE" });
      state.data = await request(`/api/spaces/${encodeURIComponent(state.currentSpaceId)}/data`);
      renderCurrent(); toast("رنج حذف شد.");
    } catch (error) { toast(error.message); }
  }));
}

function prefixButtons(minimum, maximum) {
  const items = [];
  const selected = state.paint ? state.paintPrefix : state.drillPrefix;
  for (let prefix = maximum; prefix >= minimum; prefix -= 1) items.push(`<button class="paint-prefix ${selected === prefix ? "active" : ""}" data-prefix="${prefix}">/${prefix}</button>`);
  return `<div class="segmented">${items.join("")}</div>`;
}

function renderOverview() {
  navActive("ipam");
  rememberIpamContext("overview");
  if (state.currentSpaceId) setRoute(`/ipam/${encodeURIComponent(state.currentSpaceId)}`);
  const space = state.data.space;
  const root = parseCidr(space.cidr);
  const tileCount = 2 ** (24 - root.prefix);
  const tilesPerRow = 16;
  const rows = Math.ceil(tileCount / tilesPerRow);
  const hosts = hostMap();
  const used = usedIntervals().reduce((sum, interval) => sum + interval[1] - interval[0] + 1, 0);
  const percent = Math.round((used / root.size) * 1000) / 10;
  const distribution = ipamDistributionHtml(usageSegments(space.cidr, state.data.prefixes, state.data.hosts, space.color));
  let grid = `<div class="visual-map"><div class="visual-row axis-row"><div></div>${Array.from({ length: 16 }, (_, index) => `<div class="axis">${index}</div>`).join("")}</div>`;
  for (let row = 0; row < rows; row += 1) {
    const rowStartIndex = row * tilesPerRow;
    const rowCount = Math.min(tilesPerRow, tileCount - rowStartIndex);
    grid += overviewBands(rowStartIndex, rowCount, root, 256);
    grid += `<div class="visual-row"><div class="axis row-axis">${formatNumber(rowStartIndex)}–${formatNumber(rowStartIndex + rowCount - 1)}</div>`;
    for (let col = 0; col < 16; col += 1) {
      const index = rowStartIndex + col;
      if (index >= tileCount) { grid += `<div></div>`; continue; }
      const start = root.start + index * 256;
      const cidr = `${intToIpv4(start)}/24`;
      const third = (start >>> 8) & 255;
      const count = [...hosts.keys()].filter((ip) => {
        const value = ipv4ToInt(ip); return value >= start && value <= start + 255;
      }).length;
      const exact = state.data.prefixes.find((item) => item.cidr === cidr);
      grid += `<button class="subnet-tile open-tile" data-cidr="${cidr}" style="--tile-color:${escapeHtml(effectiveSubnetColor(cidr))};--stripe:${escapeHtml(effectiveSubnetColor(cidr))}" title="${escapeHtml(exact?.name || cidr)}"><i class="fill"></i><span class="octet">${third}</span>${exact && exact.name !== exact.cidr ? `<div class="tile-name">${escapeHtml(exact.name)}</div>` : ""}<div class="cidr">${cidr}</div><div class="count">${count ? `${formatNumber(count)} IP` : "—"}</div></button>`;
    }
    grid += `</div>`;
  }
  grid += `</div>`;
  const rangeRows = [...state.data.prefixes].sort((a, b) => prefixInfo(a).start - prefixInfo(b).start || prefixInfo(a).prefix - prefixInfo(b).prefix).map((item) => {
    const info = prefixInfo(item);
    return `<div class="range-row"><i class="swatch" style="background:${escapeHtml(item.color)}"></i><div><div class="range-name">${escapeHtml(item.name)}</div><small class="ltr mono">${escapeHtml(item.cidr)}</small></div><small>${formatNumber(info.size)} آدرس</small><span class="status-pill">${escapeHtml(STATUS_LABELS[item.status] || item.status)}</span><div class="row-actions">${info.prefix <= 24 ? `<button class="btn sm open-prefix-sheet" data-cidr="${escapeHtml(item.cidr)}">نمایش</button>` : ""}${canWrite() ? `<button class="btn sm edit-prefix" data-id="${escapeHtml(item.id)}">ویرایش</button><button class="btn sm danger quick-delete-prefix" data-id="${escapeHtml(item.id)}">حذف</button>` : ""}</div></div>`;
  }).join("");
  const selectionMinimum = root.prefix;
  if (state.paintPrefix < selectionMinimum || state.paintPrefix > 24) state.paintPrefix = 24;
  if (state.drillPrefix < selectionMinimum || state.drillPrefix > 24) state.drillPrefix = 24;
  const overviewContent = state.overviewMode === "table" ? renderRootVerticalTable(root, hosts) : grid;
  page.innerHTML = `<div class="headline"><div><div class="crumb">${escapeHtml(space.companyName)} ← رنج اصلی</div><h2 class="ltr mono">${escapeHtml(space.cidr)}</h2><div class="subtitle">${escapeHtml(space.name)} — هر ردیف یک شبکهٔ /24 است و ستون‌ها مرز دقیق رنج‌های بزرگ‌تر را نشان می‌دهند.</div></div><div class="head-actions"><button class="btn" id="companyBack">نمای شرکت</button><button class="btn" id="ipamCsvExport">خروجی CSV</button>${canWrite() ? `<button class="btn primary" id="ipamExcelImport">Import</button><button class="btn" id="editCurrentSpace">ویرایش رنج اصلی</button>` : ""}</div></div>
    <section class="stats"><div class="stat"><div class="label">کل آدرس‌ها</div><div class="value">${formatNumber(root.size)}</div><div class="foot ltr">${intToIpv4(root.start)} – ${intToIpv4(root.end)}</div></div><div class="stat"><div class="label">فضای تخصیص‌یافته</div><div class="value">${formatNumber(used)}</div><div class="progress"><i style="width:${Math.min(100, percent)}%"></i></div></div><div class="stat"><div class="label">فضای ثبت‌نشده</div><div class="value">${formatNumber(Math.max(0, root.size - used))}</div><div class="foot">${formatNumber(Math.max(0, 100 - percent))}٪ از کل شبکه</div></div><div class="stat"><div class="label">IP دارای اطلاعات</div><div class="value">${formatNumber(state.data.hosts.length)}</div><div class="foot">صرف‌نظر از نتیجهٔ پینگ</div></div></section>
    <section class="panel"><div class="ipam-distribution-header"><b>نقشه موقعیت IPهای ثبت‌شده و زیرشبکه‌ها</b><span>رنگ پر: دارای IP ثبت‌شده · رنگ کم‌رنگ: زیرشبکه تعریف‌شده</span></div>${distribution}<div class="toolbar"><div class="toolgroup">${state.overviewMode === "table" ? `<b>نقشه رنج‌ها</b><span class="mode-note">روی متن CIDR برای ورود به همان رنج کلیک کنید؛ مربع کوچک کنار هر کادر فقط نام‌گذاری و رنگ همان رنج را باز می‌کند.</span>` : `<b>${state.paint ? "اندازه رنج جدید" : "اندازه نمایش"}</b>${prefixButtons(selectionMinimum, 24)}${canWrite() ? `<button class="btn ${state.paint ? "paint-active" : ""}" id="paintToggle">${state.paint ? "پایان ثبت رنج" : "ثبت رنج جدید"}</button>` : ""}`}${inheritedColorToggleHtml()}<div class="segmented"><button class="overview-mode ${state.overviewMode === "table" ? "active" : ""}" data-mode="table">جدول عمودی</button><button class="overview-mode ${state.overviewMode === "cards" ? "active" : ""}" data-mode="cards">نمای کاشی</button></div></div><div class="legend"><span><i class="dot used"></i>گروه ثبت‌شده</span><span><i class="dot record"></i>IP دارای اطلاعات</span><span><i class="dot free"></i>خالی/بدون گروه</span></div></div><div class="map-wrap ${state.overviewMode === "table" ? "root-table-container" : ""}">${overviewContent}</div></section>
    <div class="lower-grid"><section class="panel"><div class="section-title"><h3>رنج‌های ثبت‌شده</h3><span class="subtitle">${formatNumber(state.data.prefixes.length)} رنج</span></div><div class="range-list">${rangeRows || `<div class="empty-state">هنوز رنجی ثبت نشده است.</div>`}</div></section><section class="panel"><div class="section-title"><h3>خلاصه</h3></div><div class="summary-list"><div class="summary-item"><span>شرکت</span><b>${escapeHtml(space.companyName)}</b></div><div class="summary-item"><span>رنج اصلی</span><b class="ltr mono">${escapeHtml(space.cidr)}</b></div><div class="summary-item"><span>زیررنج‌ها</span><b>${formatNumber(state.data.prefixes.length)}</b></div><div class="summary-item"><span>درصد استفاده</span><b>${formatNumber(percent)}٪</b></div></div></section></div>`;
  attachInheritedColorToggle(renderOverview);
  $("companyBack").addEventListener("click", () => openCompanyPage(space.companyId));
  $("ipamExcelImport")?.addEventListener("click", () => openBulkIpamDialog(space.id));
  $("ipamCsvExport")?.addEventListener("click", () => window.location.assign(`/api/spaces/${encodeURIComponent(space.id)}/hosts.csv`));
  $("editCurrentSpace")?.addEventListener("click", () => openSpaceDialog(null, space.id));
  $("paintToggle")?.addEventListener("click", () => { state.paint = !state.paint; renderOverview(); });
  page.querySelectorAll(".overview-mode").forEach((node) => node.addEventListener("click", () => {
    state.overviewMode = node.dataset.mode;
    localStorage.setItem("ems-overview-mode", state.overviewMode);
    renderOverview();
  }));
  page.querySelectorAll(".paint-prefix").forEach((node) => node.addEventListener("click", () => {
    if (state.paint) state.paintPrefix = Number(node.dataset.prefix);
    else state.drillPrefix = Number(node.dataset.prefix);
    renderOverview();
  }));
  page.querySelectorAll(".open-tile").forEach((node) => node.addEventListener("click", () => {
    const tile = parseCidr(node.dataset.cidr);
    const target = networkAt(tile.start, state.paint ? state.paintPrefix : state.drillPrefix);
    if (state.paint) {
      const existing = existingPrefixAt(tile.start);
      openPrefixDialog(existing?.cidr || target.cidr, existing?.id || null);
    } else { state.view = "sheet"; state.sheetCidr = target.cidr; renderSheet(); window.scrollTo(0, 0); }
  }));
  page.querySelectorAll(".root-row-open,.root-prefix-open").forEach((node) => node.addEventListener("click", () => {
    state.paint = false;
    state.view = "sheet";
    state.sheetCidr = node.dataset.cidr;
    state.treeFocusCidr = null;
    renderSheet();
    window.scrollTo(0, 0);
  }));
  page.querySelectorAll(".range-label-action").forEach((node) => node.addEventListener("click", (event) => {
    event.stopPropagation();
    if (node.classList.contains("root-space-label")) return openSpaceDialog(state.data.space.companyId, state.data.space.id);
    openPrefixDialog(node.dataset.cidr, node.dataset.prefixId || null);
  }));
  page.querySelectorAll(".open-prefix-sheet").forEach((node) => node.addEventListener("click", (event) => {
    event.stopPropagation();
    state.view = "sheet"; state.sheetCidr = node.dataset.cidr; state.paint = false; renderSheet();
  }));
  attachPrefixEditHandlers();
  attachPrefixDeleteHandlers();
  scheduleIpamViewportSync();
}

function pingClass(ip, system, pings) {
  if (system) return "system";
  if (state.scanning) return "scanning";
  const item = pings.get(ip);
  if (!item) return "unknown";
  return item.online ? "online" : "offline";
}

function renderIpGrid(sheet) {
  const hosts = hostMap();
  const pings = pingMap();
  let grid = `<div class="visual-map ip-map"><div class="visual-row axis-row"><div></div>${Array.from({ length: 16 }, (_, index) => `<div class="axis">${index}</div>`).join("")}</div>`;
  for (let row = 0; row < 16; row += 1) {
    grid += `<div class="visual-row"><div class="axis row-axis">${row * 16}–${row * 16 + 15}</div>`;
    for (let col = 0; col < 16; col += 1) {
      const last = row * 16 + col;
      const address = sheet.start + last;
      const ip = intToIpv4(address);
      const host = hosts.get(ip);
      const explicitHostPrefix = state.data.prefixes.find((item) => item.cidr === `${ip}/32`);
      const system = last === 0 || last === 255;
      const connectable = !system && host && normalizedConnectionMethods(host).length > 0;
      grid += `<div class="ip-cell ${host ? "recorded" : ""} ${system ? "system" : ""}" data-ip="${ip}" style="--cell-color:${explicitHostPrefix?.color || "#eef1f6"};--host-color:${HOST_COLORS[host?.status] || "#3157d5"}" title="${escapeHtml(host?.name || ip)}"><i class="fill"></i><button class="ping-dot ${pingClass(ip, system, pings)} ${connectable ? "connectable" : ""}" data-ip="${ip}" title="${connectable ? "ابزارهای اتصال" : "وضعیت IP"}"></button><span class="last">${last}</span>${host ? `<div class="host-name">${escapeHtml(host.name || host.type || STATUS_LABELS[host.status])}</div>` : system ? `<div class="host-name">${last === 0 ? "Network" : "Broadcast"}</div>` : ""}</div>`;
    }
    grid += `</div>`;
  }
  return grid + `</div>`;
}

function renderVerticalTable(sheet) {
  const exactPrefixes = new Map(state.data.prefixes.map((item) => [item.cidr, item]));
  const hosts = hostMap();
  const pings = pingMap();
  let html = `<div class="vertical-table-wrap"><table class="vertical-subnet-table"><thead><tr><th>IP و نام تجهیز</th><th>وضعیت</th><th>اتصال</th>${DETAIL_PREFIXES.map((prefix) => `<th>/${prefix}</th>`).join("")}</tr></thead><tbody>`;
  for (let last = 0; last < 256; last += 1) {
    const ip = intToIpv4(sheet.start + last);
    const host = hosts.get(ip);
    const system = last === 0 || last === 255;
    const ping = pings.get(ip);
    const status = system ? (last === 0 ? "Network" : "Broadcast") : host ? (STATUS_LABELS[host.status] || host.status) : "آزاد";
    const connectionLabel = host ? hostConnectionLabel(host) : "";
    html += `<tr class="${host ? "recorded" : ""} ${system ? "system" : ""}"><td><button class="ip-line map-ip-cell" data-ip="${ip}"><span class="mono ltr">${escapeHtml(ip)}</span>${host?.name ? `<b>${escapeHtml(host.name)}</b>` : ""}</button></td><td><span class="table-status"><i class="${ping ? (ping.online ? "online" : "offline") : "unknown"}"></i>${escapeHtml(status)}</span></td><td class="table-connect">${connectionLabel ? `<button class="table-connect-button" data-ip="${escapeHtml(ip)}" title="${escapeHtml(`اتصال با ${connectionLabel}`)}">${escapeHtml(connectionLabel)}</button>` : `<span>—</span>`}</td>`;
    for (const prefix of DETAIL_PREFIXES) {
      const size = detailGroupSize(prefix);
      if (last % size !== 0) continue;
      const cidr = `${intToIpv4(sheet.start + last)}/${prefix}`;
      const item = exactPrefixes.get(cidr);
      const detail = [item?.role, item?.description].filter(Boolean).join(" — ");
      html += `<td rowspan="${size}" class="subnet-span prefix-${prefix}" style="--range-color:${escapeHtml(effectiveSubnetColor(cidr))}"><div class="range-cell-wrap detail-range-wrap"><button class="table-prefix focus-detail-prefix ${item ? "named" : ""}" data-cidr="${cidr}" title="${escapeHtml([item?.name, detail, cidr].filter(Boolean).join(" — "))}"><b class="mono ltr">${escapeHtml(cidr)}</b><span>${last}–${last + size - 1}</span><strong>${escapeHtml(item?.name || "آزاد")}</strong>${detail ? `<small>${escapeHtml(detail)}</small>` : ""}</button>${canWrite() ? `<button class="detail-range-label" data-cidr="${cidr}" data-prefix-id="${escapeHtml(item?.id || "")}" style="--label-color:${escapeHtml(effectiveSubnetColor(cidr))}" title="نام‌گذاری و رنگ‌کردن همین رنج">■</button>` : ""}</div></td>`;
    }
    html += `</tr>`;
  }
  return html + `</tbody></table></div>`;
}

function renderSubnetSelector(selected) {
  const hosts = hostMap();
  const count = selected.size / 256;
  const tiles = Array.from({ length: count }, (_, index) => {
    const start = selected.start + index * 256;
    const cidr = `${intToIpv4(start)}/24`;
    const exact = state.data.prefixes.find((item) => item.cidr === cidr);
    const hostCount = [...hosts.keys()].filter((ip) => { const value = ipv4ToInt(ip); return value >= start && value <= start + 255; }).length;
    return `<button class="drill-tile open-drill-tile" data-cidr="${cidr}" style="--range-color:${escapeHtml(effectiveSubnetColor(cidr))}"><b class="mono ltr">${cidr}</b>${exact?.name ? `<span>${escapeHtml(exact.name)}</span>` : `<span>بدون نام</span>`}<small>${formatNumber(hostCount)} IP ثبت‌شده</small></button>`;
  }).join("");
  return `<div class="subnet-selector">${tiles}</div>`;
}

function treeBranch(info, remaining) {
  const exact = state.data.prefixes.find((item) => item.cidr === info.cidr);
  const isHost = info.prefix === 32;
  const name = isHost ? hostMap().get(intToIpv4(info.start))?.name : exact?.name;
  let html = `<li><div class="tree-node-wrap"><button class="tree-node ${isHost ? "host-node" : ""}" data-cidr="${escapeHtml(info.cidr)}" style="--range-color:${escapeHtml(effectiveSubnetColor(info.cidr))}"><b class="mono ltr">${escapeHtml(info.cidr)}</b><small>${escapeHtml(name || (isHost ? "IP آزاد" : "رنج بدون نام"))}</small></button>${canWrite() && info.prefix <= 31 ? `<button class="tree-edit-prefix" data-cidr="${escapeHtml(info.cidr)}" title="ثبت یا ویرایش">✎</button>` : ""}</div>`;
  if (remaining > 0 && info.prefix < 32) {
    const childPrefix = info.prefix + 1;
    const half = info.size / 2;
    html += `<ul>${treeBranch(networkAt(info.start, childPrefix), remaining - 1)}${treeBranch(networkAt(info.start + half, childPrefix), remaining - 1)}</ul>`;
  }
  return html + `</li>`;
}

function renderTreeView(selected) {
  const focus = parseCidr(state.treeFocusCidr || selected.cidr);
  const safeFocus = focus && contains(selected, focus) ? focus : selected;
  state.treeFocusCidr = safeFocus.cidr;
  const depth = treeDepth(safeFocus.prefix);
  const endPrefix = safeFocus.prefix + depth;
  const trail = [];
  for (let prefix = selected.prefix; prefix <= safeFocus.prefix; prefix += 1) trail.push(networkAt(safeFocus.start, prefix).cidr);
  return `<div class="tree-toolbar"><div class="tree-current"><span>مسیر انتخاب</span><span class="tree-breadcrumbs">${trail.map((cidr, index) => `<button class="tree-jump" data-cidr="${escapeHtml(cidr)}">${index ? "← " : ""}${escapeHtml(cidr)}</button>`).join("")}</span><small>نمایش فعلی تا /${endPrefix}</small></div><div>${safeFocus.prefix > selected.prefix ? `<button class="btn sm tree-up" data-cidr="${escapeHtml(networkAt(safeFocus.start, safeFocus.prefix - 1).cidr)}">یک سطح بالاتر</button>` : ""}${canWrite() && safeFocus.prefix <= 31 ? `<button class="btn sm primary tree-edit-prefix" data-cidr="${escapeHtml(safeFocus.cidr)}">ثبت مشخصات این رنج</button>` : ""}</div></div><div class="tree-scroll" tabindex="0"><ul class="subnet-tree">${treeBranch(safeFocus, depth)}</ul></div><p class="mode-note tree-note">برای رسیدن به /30 و /32 روی شاخهٔ موردنظر کلیک کنید. کادر درخت در هر دو جهت اسکرول می‌شود و کلیک روی /32 فرم همان IP را باز می‌کند.</p>`;
}

function sheetSearchTarget(query, selected) {
  const ip = ipv4ToInt(String(query || '').trim());
  return ip !== null && selected && contains(selected, ip) ? Math.floor((ip - selected.start) / 256) : null;
}

function applySheetLiveSearch(query, jump=false) {
  const search=document.getElementById('sheetLiveSearch');
  const status=document.getElementById('sheetSearchCount');
  if(!search||!status)return;
  const label=(fa,en)=>state.language==='fa'?fa:en;
  state.sheetSearchQuery=String(query||'');
  const term=state.sheetSearchQuery.trim().toLocaleLowerCase();
  const selected=parseCidr(state.sheetCidr),ip=ipv4ToInt(term);
  if(state.displayMode!=='table'){
    status.textContent=label('برای جست‌وجو، جدول عمودی را انتخاب کنید','Select the vertical table to search');return;
  }
  const target=sheetSearchTarget(term,selected);
  const extra=target!==null&&target>=state.tableVisibleBlocks?target:null;
  if(extra!==state.sheetSearchExtraBlock){
    renderSheet();
    applySheetLiveSearch(query,jump);
    document.getElementById('sheetLiveSearch')?.focus({preventScroll:true});
    return;
  }
  const rows=[...page.querySelectorAll('.detail-block .vertical-subnet-table tbody tr')];
  let hits=0,first=null;
  for(const row of rows){
    // Never hide rows: /24 through /30 cells span them and must retain their geometry.
    const match=Boolean(term)&&(ip!==null
      ? row.querySelector('.map-ip-cell')?.dataset.ip===intToIpv4(ip)
      : row.textContent.toLocaleLowerCase().includes(term));
    row.classList.toggle('sheet-search-hit',match);
    if(match){hits++;first ||= row;}
  }
  status.textContent=!term?label('برای جست‌وجو تایپ کنید','Type to search')
    :ip!==null&&target===null?label('IP خارج از رنج انتخاب‌شده است','IP is outside the selected range')
    :hits?label(`${hits} ردیف در جدول‌های نمایش‌داده‌شده مشخص شد`,`${hits} matching rows in displayed tables`)
    :label('در جدول‌های نمایش‌داده‌شده نتیجه‌ای نیست','No match in displayed tables');
  if(jump&&first)first.scrollIntoView({block:'center'});
}

function renderSheet() {
  navActive("ipam");
  const selected = parseCidr(state.sheetCidr);
  const space = state.data.space;
  const root = parseCidr(space.cidr);
  if (!selected || selected.prefix > 24 || !contains(root, selected)) { state.view = "overview"; renderOverview(); return; }
  rememberIpamContext("sheet");
  if (state.currentSpaceId) setRoute(`/ipam/${encodeURIComponent(state.currentSpaceId)}/${encodeURIComponent(selected.cidr)}`);
  const blockCount = tableBlockCount(selected.prefix);
  const hosts = hostMap();
  const pings = pingMap();
  const relevant = prefixesIn(selected.start, selected.end);
  const hostCount = [...hosts.keys()].filter((ip) => contains(selected, ip)).length;
  const onlineCount = [...pings.values()].filter((item) => contains(selected, item.ip) && item.online).length;
  const searchScope = JSON.stringify([space.id, selected.cidr]);
  if (state.tableScopeCidr !== searchScope) {
    state.tableScopeCidr = searchScope;
    state.tableVisibleBlocks = visibleTableCount(blockCount, 8);
  }
  if (state.sheetSearchScope !== searchScope) {
    state.sheetSearchScope = searchScope;
    state.sheetSearchQuery = "";
  }
  const visibleBlockCount = state.displayMode === "table" ? Math.min(blockCount, state.tableVisibleBlocks) : blockCount;
  const targetBlock = state.displayMode === "table" ? sheetSearchTarget(state.sheetSearchQuery, selected) : null;
  state.sheetSearchExtraBlock = targetBlock !== null && targetBlock >= visibleBlockCount ? targetBlock : null;
  const tableIndexes = visibleTableIndexes(blockCount, visibleBlockCount, state.sheetSearchExtraBlock);
  const detailTables = (mode, count = blockCount) => (mode === "table" ? tableIndexes : visibleTableIndexes(blockCount, count)).map(index => {
    const sheet = parseCidr(`${intToIpv4(selected.start + index * 256)}/24`);
    const content = mode === "table" ? renderVerticalTable(sheet) : renderIpGrid(sheet);
    return `<section class="panel detail-block"><div class="section-title"><div><h3 class="ltr mono">${escapeHtml(sheet.cidr)}</h3><span class="subtitle">IP 0–255 — جدول ${formatNumber(index + 1)} از ${formatNumber(blockCount)}</span></div>${canWrite() ? `<button class="btn sm edit-exact-prefix" data-cidr="${escapeHtml(sheet.cidr)}">ثبت / ویرایش مشخصات /24</button>` : ""}</div><div class="ip-wrap">${content}</div></section>`;
  }).join("");
  const blocks = state.displayMode === "tree"
    ? `<section class="panel detail-block"><div class="ip-wrap">${renderTreeView(selected)}</div></section>`
    : state.displayMode === "table"
      ? `${detailTables("table", visibleBlockCount)}${visibleBlockCount < blockCount ? `<section class="panel table-load-more"><div><b>${formatNumber(tableIndexes.length)} از ${formatNumber(blockCount)} جدول /24 نمایش داده شده</b><span>جدول‌های بعدی برای جلوگیری از کندشدن مرورگر مرحله‌ای اضافه می‌شوند.</span></div><button id="loadMoreTables" class="btn primary">نمایش ${formatNumber(Math.min(8, blockCount - visibleBlockCount))} جدول بعدی</button></section>` : ""}`
    : selected.prefix < 23
      ? `<section class="panel detail-block"><div class="section-title"><div><h3>زیرشبکه‌های /24</h3><span class="subtitle">برای مشاهده IPها یک شبکه را باز کنید.</span></div></div><div class="ip-wrap">${renderSubnetSelector(selected)}</div></section>`
      : detailTables("classic");
  const selectionIndex = Math.floor((selected.start - root.start) / selected.size);
  const selectionCount = Math.floor(root.size / selected.size);
  const options = Array.from({ length: selectionCount }, (_, index) => {
    const cidr = `${intToIpv4(root.start + index * selected.size)}/${selected.prefix}`;
    return `<option value="${cidr}" ${cidr === selected.cidr ? "selected" : ""}>${cidr}</option>`;
  }).join("");
  const rangeRows = relevant.sort((a, b) => prefixInfo(a).start - prefixInfo(b).start || prefixInfo(a).prefix - prefixInfo(b).prefix).map((item) => `<div class="range-row"><i class="swatch" style="background:${escapeHtml(item.color)}"></i><div><div class="range-name">${escapeHtml(item.name)}</div><small class="ltr mono">${escapeHtml(item.cidr)}</small></div><small>${formatNumber(prefixInfo(item).size)} آدرس</small><span class="status-pill">${escapeHtml(STATUS_LABELS[item.status] || item.status)}</span><div class="row-actions">${canWrite() ? `<button class="btn sm edit-prefix" data-id="${escapeHtml(item.id)}">ویرایش</button><button class="btn sm danger quick-delete-prefix" data-id="${escapeHtml(item.id)}">حذف</button>` : ""}</div></div>`).join("");
  const containingRanges = (state.data.prefixes || [])
    .map((item) => ({ item, info: prefixInfo(item) }))
    .filter(({ info }) => info && contains(info, selected))
    .sort((a, b) => b.info.prefix - a.info.prefix);
  const contextRange = containingRanges[0]?.item || null;
  const contextInfo = contextRange ? prefixInfo(contextRange) : root;
  const contextIsExact = contextInfo.cidr === selected.cidr;
  const sheetColor = effectiveSubnetColor(selected.cidr);
  const contextTitle = contextRange?.name || space.name;
  const contextDescription = contextRange?.description || contextRange?.role || space.description || "بدون توضیح ثبت‌شده";
  const usable = blockCount * 254;
  page.innerHTML = `<section class="sheet-banner" style="--sheet-color:${escapeHtml(sheetColor)}"><div class="sheet-color"></div><div class="sheet-main"><div class="sheet-title"><button id="overviewBack" class="back">← نمای رنج اصلی</button><div><div class="subtitle">رنج انتخاب‌شده</div><h2 class="ltr mono">${escapeHtml(selected.cidr)}</h2><p>${escapeHtml(space.companyName)} ← ${escapeHtml(space.name)} — ${formatNumber(blockCount)} جدول /24</p></div><div class="sheet-context"><i></i><div><span>${contextIsExact ? "مشخصات همین رنج" : `رنج ثبت‌شدهٔ والد /${contextInfo.prefix}`}</span><b>${escapeHtml(contextTitle)}</b><small class="mono ltr">${escapeHtml(contextInfo.cidr)}</small><em>${escapeHtml(contextDescription)}</em></div></div></div><div class="util"><div><b>${formatNumber(hostCount)}</b><div class="subtitle">IP ثبت‌شده</div></div><div class="ring" style="--p:${Math.round(hostCount / Math.max(1, usable) * 100)}" data-value="${formatNumber(Math.round(hostCount / Math.max(1, usable) * 100))}٪"></div></div><div class="sheet-nav"><button class="btn sm" id="prevSheet" ${selectionIndex <= 0 ? "disabled" : ""}>قبلی</button><select id="sheetSelect">${options}</select><button class="btn sm" id="nextSheet" ${selectionIndex >= selectionCount - 1 ? "disabled" : ""}>بعدی</button></div></div></section>
    <section class="panel view-controls"><div class="toolbar"><div class="toolgroup"><b>حالت نمایش</b><div class="segmented"><button class="display-mode ${state.displayMode === "classic" ? "active" : ""}" data-mode="classic">نمای تصویری</button><button class="display-mode ${state.displayMode === "table" ? "active" : ""}" data-mode="table">جدول عمودی</button><button class="display-mode ${state.displayMode === "tree" ? "active" : ""}" data-mode="tree">نمای درختی</button></div>${canWrite() && selected.prefix === 24 ? `<button class="btn" id="scanButton" ${state.scanning ? "disabled" : ""}>${state.scanning ? "در حال پینگ…" : "پینگ مجدد"}</button>` : ""}</div><span class="mode-note">در جدول عمودی، هر سطر یک IP است و گروه‌های /30 تا /24 در ستون‌های کنار آن قرار دارند.</span>${canWrite() ? `<button type="button" class="btn sm" id="sheetPortableImport">Import</button>` : ""}</div></section>
    <div class="ipam-inheritance-control">${inheritedColorToggleHtml()}<small>خاموش: فقط رنگ اختصاصی هر زیرSubnet نمایش داده می‌شود؛ رنگ‌های ذخیره‌شده حذف نمی‌شوند.</small></div>
    <div class="sheet-search-bar"><label for="sheetLiveSearch">جست‌وجو در جدول</label><input type="search" id="sheetLiveSearch" value="${escapeHtml(state.sheetSearchQuery)}" ${state.displayMode === "table" ? "" : "disabled"} autocomplete="off" placeholder="IP، Hostname، نام Subnet…" aria-describedby="sheetSearchCount"><small id="sheetSearchCount" aria-live="polite">برای جست‌وجو تایپ کنید</small></div>
    <div class="detail-stack">${blocks}</div>
    <div class="lower-grid"><section class="panel"><div class="section-title"><h3>رنج‌های مرتبط</h3><span class="subtitle">${formatNumber(relevant.length)} رنج</span></div><div class="range-list">${rangeRows || `<div class="empty-state">برای این محدوده رنجی تعریف نشده است.</div>`}</div></section><section class="panel"><div class="section-title"><h3>خلاصه</h3></div><div class="summary-list"><div class="summary-item"><span>تعداد جدول /24</span><b>${formatNumber(blockCount)}</b></div><div class="summary-item"><span>IP ثبت‌شده</span><b>${formatNumber(hostCount)}</b></div><div class="summary-item"><span>پاسخ پینگ</span><b>${formatNumber(onlineCount)}</b></div><div class="summary-item"><span>رنج مرتبط</span><b>${formatNumber(relevant.length)}</b></div></div></section></div>`;
  attachInheritedColorToggle(renderSheet);
  $("sheetLiveSearch")?.addEventListener("input", (event) => applySheetLiveSearch(event.target.value,true));
  $("sheetPortableImport")?.addEventListener("click", () => openBulkIpamDialog(space.id));
  $("overviewBack").addEventListener("click", () => { state.view = "overview"; state.paint = false; renderOverview(); });
  $("prevSheet").addEventListener("click", () => { if (selectionIndex > 0) { state.sheetCidr = `${intToIpv4(root.start + (selectionIndex - 1) * selected.size)}/${selected.prefix}`; renderSheet(); } });
  $("nextSheet").addEventListener("click", () => { if (selectionIndex < selectionCount - 1) { state.sheetCidr = `${intToIpv4(root.start + (selectionIndex + 1) * selected.size)}/${selected.prefix}`; renderSheet(); } });
  $("sheetSelect").addEventListener("change", (event) => { state.sheetCidr = event.target.value; renderSheet(); });
  $("scanButton")?.addEventListener("click", runPing);
  page.querySelectorAll(".display-mode").forEach((node) => node.addEventListener("click", () => { state.displayMode = node.dataset.mode; state.treeFocusCidr = selected.cidr; state.tableScopeCidr = null; localStorage.setItem("ems-display-mode", state.displayMode); renderSheet(); }));
  $("loadMoreTables")?.addEventListener("click", () => {
    const top = window.scrollY;
    state.tableVisibleBlocks = Math.min(blockCount, state.tableVisibleBlocks + 8);
    renderSheet();
    window.scrollTo(0, top);
  });
  page.querySelectorAll(".ip-cell").forEach((node) => node.addEventListener("click", (event) => {
    if (event.target.closest(".ping-dot")) return;
    openHostDialog(node.dataset.ip);
  }));
  page.querySelectorAll(".map-ip-cell").forEach((node) => node.addEventListener("click", () => openHostDialog(node.dataset.ip)));
  page.querySelectorAll(".edit-exact-prefix").forEach((node) => node.addEventListener("click", () => openPrefixDialog(node.dataset.cidr)));
  page.querySelectorAll(".detail-range-label").forEach((node) => node.addEventListener("click", (event) => { event.stopPropagation(); openPrefixDialog(node.dataset.cidr, node.dataset.prefixId || null); }));
  page.querySelectorAll(".focus-detail-prefix").forEach((node) => node.addEventListener("click", () => {
    const info = parseCidr(node.dataset.cidr);
    if (!info) return;
    const firstIp = intToIpv4(info.start);
    const row = page.querySelector(`.map-ip-cell[data-ip="${CSS.escape(firstIp)}"]`);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
    page.querySelectorAll(".focus-detail-prefix").forEach((item) => item.classList.toggle("range-selected", item === node));
  }));
  page.querySelectorAll(".open-drill-tile").forEach((node) => node.addEventListener("click", () => { state.sheetCidr = node.dataset.cidr; state.treeFocusCidr = null; renderSheet(); window.scrollTo(0, 0); }));
  page.querySelectorAll(".tree-node").forEach((node) => node.addEventListener("click", () => {
    const info = parseCidr(node.dataset.cidr);
    if (info.prefix === 32) openHostDialog(intToIpv4(info.start));
    else { state.treeFocusCidr = info.cidr; renderSheet(); }
  }));
  page.querySelectorAll(".tree-edit-prefix").forEach((node) => node.addEventListener("click", (event) => { event.stopPropagation(); openPrefixDialog(node.dataset.cidr); }));
  page.querySelector(".tree-up")?.addEventListener("click", (event) => { state.treeFocusCidr = event.currentTarget.dataset.cidr; renderSheet(); });
  page.querySelectorAll(".tree-jump").forEach((node) => node.addEventListener("click", () => { state.treeFocusCidr = node.dataset.cidr; renderSheet(); }));
  page.querySelectorAll(".ping-dot.connectable,.table-connect-button").forEach((node) => node.addEventListener("click", (event) => { event.stopPropagation(); openToolMenu(event, node.dataset.ip); }));
  attachPrefixEditHandlers();
  attachPrefixDeleteHandlers();
  applySheetLiveSearch(state.sheetSearchQuery);
  scheduleIpamViewportSync();
}

async function runPing() {
  state.scanning = true; renderSheet();
  try {
    const result = await request("/api/ping", { method: "POST", body: { spaceId: state.currentSpaceId, cidr: state.sheetCidr } });
    state.data = await request(`/api/spaces/${encodeURIComponent(state.currentSpaceId)}/data`);
    toast(`${formatNumber(result.online)} IP پاسخ داد.`);
  } catch (error) { toast(error.message); }
  finally { state.scanning = false; renderSheet(); }
}

function renderCompanyContacts(items = []) {
  $("companyContacts").innerHTML = items.map((item) => `<div class="repeat-row contact-row" data-id="${escapeHtml(item.id || "")}"><input class="contact-name" value="${escapeHtml(item.fullName || "")}" placeholder="نام و نام خانوادگی"><input class="contact-title" value="${escapeHtml(item.jobTitle || "")}" placeholder="سمت"><input class="contact-phone ltr" value="${escapeHtml(item.phone || "")}" placeholder="تلفن"><input class="contact-mobile ltr" value="${escapeHtml(item.mobile || "")}" placeholder="موبایل"><input class="contact-email ltr" value="${escapeHtml(item.email || "")}" placeholder="ایمیل"><button class="btn sm danger remove-repeat" type="button">حذف</button><label class="check-field"><input class="contact-primary" type="checkbox" ${item.isPrimary ? "checked" : ""}> تماس اصلی</label></div>`).join("") || `<div class="empty-state compact-empty">با دکمه «افزودن شخص» اولین فرد را ثبت کنید.</div>`;
  $("companyContacts").querySelectorAll(".remove-repeat").forEach((node) => node.addEventListener("click", () => { node.closest(".repeat-row").remove(); $("companyForm").dataset.dirty = "1"; }));
}

function collectCompanyContacts() {
  return [...$("companyContacts").querySelectorAll(".contact-row")].map((row) => ({ id: row.dataset.id || undefined, fullName: row.querySelector(".contact-name").value, jobTitle: row.querySelector(".contact-title").value, phone: row.querySelector(".contact-phone").value, mobile: row.querySelector(".contact-mobile").value, email: row.querySelector(".contact-email").value, isPrimary: row.querySelector(".contact-primary").checked })).filter((item) => item.fullName.trim());
}

function formatConnectionMethods(methods = []) {
  return methods.map((method) => `${method.type}${method.port !== null && method.port !== undefined ? `:${method.port}` : ""}`).join(", ");
}

function parseConnectionMethods(value) {
  return String(value || "").split(/[,،\s]+/).filter(Boolean).map((token) => {
    const match = token.match(/^([A-Za-z]+)(?::(\d{1,5}))?$/);
    if (!match) return null;
    const port = match[2] === undefined ? null : Number(match[2]);
    if (port !== null && (port < 0 || port > 65535)) return null;
    return { type: match[1].toUpperCase(), port };
  }).filter(Boolean);
}

function renderCompanyConnections(items = []) {
  $("companyConnections").innerHTML = items.map((item) => `<div class="repeat-row connection-row" data-id="${escapeHtml(item.id || "")}"><input class="connection-title" value="${escapeHtml(item.title || "")}" placeholder="عنوان ارتباط"><input class="connection-ip ltr mono" value="${escapeHtml(item.ip || "")}" placeholder="Public IP"><input class="connection-provider" value="${escapeHtml(item.provider || "")}" placeholder="شرکت اینترنتی"><select class="connection-role"><option value="primary" ${item.linkRole === "primary" ? "selected" : ""}>اصلی</option><option value="backup" ${item.linkRole === "backup" ? "selected" : ""}>پشتیبان</option><option value="other" ${item.linkRole === "other" ? "selected" : ""}>سایر</option></select><input class="connection-device" value="${escapeHtml(item.deviceName || "")}" placeholder="نام روتر"><button class="btn sm danger remove-repeat" type="button">حذف</button><input class="connection-methods ltr" value="${escapeHtml(formatConnectionMethods(item.connectionMethods || []))}" placeholder="WINBOX:8291, SSH:22, HTTPS:443"></div>`).join("") || `<div class="empty-state compact-empty">با دکمه «افزودن ارتباط» IP معتبر شرکت را ثبت کنید.</div>`;
  $("companyConnections").querySelectorAll(".remove-repeat").forEach((node) => node.addEventListener("click", () => { node.closest(".repeat-row").remove(); $("companyForm").dataset.dirty = "1"; }));
}

function collectCompanyConnections() {
  return [...$("companyConnections").querySelectorAll(".connection-row")].map((row) => ({
    id: row.dataset.id || undefined,
    title: row.querySelector(".connection-title").value,
    ip: row.querySelector(".connection-ip").value,
    provider: row.querySelector(".connection-provider").value,
    linkRole: row.querySelector(".connection-role").value,
    deviceName: row.querySelector(".connection-device").value,
    username: "",
    connectionMethods: parseConnectionMethods(row.querySelector(".connection-methods").value),
  })).filter((item) => item.ip.trim());
}

async function openCompanyDialog(id = null) {
  const base = id ? state.bootstrap.companies.find((entry) => entry.id === id) : null;
  const detail = id ? await request(`/api/companies/${encodeURIComponent(id)}`) : null;
  const item = detail?.company || base;
  $("companyForm").reset();
  $("companyId").value = item?.id || "";
  $("companyName").value = item?.name || "";
  $("companyKind").value = item?.kind || "company";
  $("companyCode").value = item?.code || "";
  $("companyManager").value = item?.managerName || "";
  $("companyPhone").value = item?.phone || "";
  $("companyPostalCode").value = item?.postalCode || "";
  $("companyAddress").value = item?.address || "";
  $("companyLatitude").value = item?.latitude ?? "";
  $("companyLongitude").value = item?.longitude ?? "";
  $("companyDescription").value = item?.description || "";
  $("companyNotes").value = item?.notes || "";
  $("companyParent").innerHTML = `<option value="">بدون شرکت مادر</option>${state.bootstrap.companies.filter((company) => company.id !== id).map((company) => `<option value="${escapeHtml(company.id)}">${escapeHtml(company.name)}</option>`).join("")}`;
  $("companyParent").value = item?.parentCompanyId || "";
  renderCompanyContacts(detail?.contacts || []);
  renderCompanyConnections(detail?.connections || []);
  $("companyDialogTitle").textContent = item ? "ویرایش شرکت" : "افزودن شرکت";
  $("deleteCompanyButton").classList.toggle("hidden", !item || !isAdmin());
  markFormClean($("companyForm"));
  $("companyDialog").showModal();
}

function openSpaceDialog(companyId, id = null) {
  const item = id ? state.bootstrap.spaces.find((entry) => entry.id === id) : null;
  $("spaceForm").reset();
  $("spaceFormError").textContent = "";
  $("spaceId").value = item?.id || "";
  $("spaceName").value = item?.name || "";
  $("spaceCidr").value = item?.cidr || "";
  $("spaceColor").value = item?.color || COLORS[(state.bootstrap.spaces.length + 1) % COLORS.length];
  $("spaceDescription").value = item?.description || "";
  const ownerId = item?.companyId || companyId;
  $("spaceForm").dataset.company = ownerId;
  const owner = state.bootstrap.companies.find(company => company.id === ownerId);
  $("spaceOwnerName").value = owner?.name || ownerId;
  const domains = owner?.routingDomains || [];
  const select = $("spaceRoutingDomain");
  const initial = item ? item.routingDomainId : domains.find(domain => domain.isDefault)?.id;
  select.replaceChildren(...domains.map(domain => new Option(domain.name, domain.id)));
  if (!initial || !domains.some(domain => domain.id === initial)) {
    select.prepend(new Option(item?.routingDomainName ?? t(item ? "space.domain.unbound" : "space.domain.default"), initial || ""));
  }
  select.value = initial || "";
  select.dataset.initialValue = select.value;
  $("spaceDialogTitle").textContent = item ? "ویرایش رنج اصلی" : "افزودن رنج اصلی";
  $("deleteSpaceButton").classList.toggle("hidden", !item);
  $("spaceDialog").showModal();
}

async function deleteCompany(id) {
  const item = state.bootstrap.companies.find((entry) => entry.id === id);
  if (!item || !confirm(`شرکت «${item.name}» به سطل بازیافت منتقل شود؟`)) return;
  try {
    await request(`/api/companies/${encodeURIComponent(id)}`, { method: "DELETE" });
    markFormClean($("companyForm")); $("companyDialog").close(); state.bootstrap = await request("/api/bootstrap");
    state.currentCompanyId = ""; renderCompanies(); toast("شرکت به سطل بازیافت منتقل شد.");
  } catch (error) { toast(error.message); }
}

async function deleteSpace(id) {
  const item = state.bootstrap.spaces.find((entry) => entry.id === id);
  if (!item || !confirm(`رنج اصلی ${item.cidr} به سطل بازیافت منتقل شود؟`)) return;
  try {
    await request(`/api/spaces/${encodeURIComponent(id)}`, { method: "DELETE" });
    $("spaceDialog").close(); state.bootstrap = await request("/api/bootstrap"); state.currentSpaceId = null;
    if (state.currentCompanyId) await openCompanyPage(state.currentCompanyId); else renderCompanies(); toast("رنج اصلی به سطل بازیافت منتقل شد.");
  } catch (error) { toast(error.message); }
}

function nextRangeColor(cidr) {
  const palette = ["#3157d5","#2fa36f","#d94b5b","#e48a2d","#805ad5","#2b9ca8","#c2418c","#64748b","#0f9f82","#d97706","#7c3aed","#0369a1","#be123c","#4d7c0f","#a16207","#4338ca"];
  const info = parseCidr(cidr);
  const used = new Set((state.data?.prefixes || []).filter((item) => { const p = prefixInfo(item); return p && info && p.prefix === info.prefix; }).map((item) => String(item.color || "").toLowerCase()));
  return palette.find((color) => !used.has(color.toLowerCase())) || palette[(state.data?.prefixes?.length || 0) % palette.length];
}

function openPrefixDialog(cidr, id = null) {
  const item = id ? state.data.prefixes.find((entry) => entry.id === id) : state.data.prefixes.find((entry) => entry.cidr === cidr) || null;
  const value = item
    ? { ...item, gateway: item.gateway || defaultGatewayForCidr(item.cidr) }
    : { id: "", cidr, name: "", status: "active", role: "", vlan: "", gateway: defaultGatewayForCidr(cidr), color: nextRangeColor(cidr), description: "" };
  if (!value.cidr) return;
  $("prefixDialogTitle").textContent = item ? "ویرایش رنج" : "ثبت و رنگ‌کردن رنج";
  $("prefixCidrTitle").textContent = value.cidr;
  for (const [key, field] of [["id", "prefixId"], ["cidr", "prefixCidr"], ["name", "prefixName"], ["status", "prefixStatus"], ["role", "prefixRole"], ["vlan", "prefixVlan"], ["gateway", "prefixGateway"], ["color", "prefixColor"], ["description", "prefixDescription"]]) $(field).value = value[key] || "";
  $("prefixInheritColorToChildren").checked = item ? value.inheritColorToChildren !== false : false;
  $("deletePrefixButton").classList.toggle("hidden", !item || !canWrite());
  $("exportPrefixButton").classList.toggle("hidden", !item);
  setFormWritable($("prefixForm"), canWrite());
  markFormClean($("prefixForm"));
  $("prefixSaveNext")?.classList.toggle("hidden", !canWrite());
  $("prefixDialog").showModal();
}

function setFormWritable(form, writable) {
  form.querySelectorAll("input:not([type=hidden]),select,textarea").forEach((node) => { node.disabled = !writable; });
  form.querySelector("button[type=submit]")?.classList.toggle("hidden", !writable);
}

function renderHostPorts(host = {}) {
  $("hostPorts").innerHTML = state.bootstrap.tools.map((tool) => {
    const override = Object.prototype.hasOwnProperty.call(host.ports || {}, tool.tool) ? host.ports[tool.tool] : "";
    const fallback = tool.defaultPort === 0 ? "بدون پورت اختصاصی" : `پیش‌فرض ${tool.defaultPort}`;
    return `<label class="port-item"><span style="color:${escapeHtml(tool.color)}">${escapeHtml(tool.tool)}</span><input class="host-port" data-tool="${escapeHtml(tool.tool)}" type="number" min="0" max="65535" value="${escapeHtml(override)}" placeholder="${escapeHtml(tool.defaultPort)}"><small>${escapeHtml(fallback)}</small></label>`;
  }).join("");
}

function renderHostConnections(host = {}) {
  const configured = new Set((host.connectionMethods || []).map((item) => String(item.type || "").toUpperCase()).map((type) => type === "WINBOX" ? "MIK" : type));
  const legacy = new Set(normalizedConnectionMethods(host).map((item) => item.type));
  const selected = configured.size ? configured : legacy;
  $("hostConnections").innerHTML = state.bootstrap.tools.map((tool) => `<label class="connection-choice"><input type="checkbox" value="${escapeHtml(tool.tool)}" ${selected.has(tool.tool) ? "checked" : ""}><b style="color:${escapeHtml(tool.color)}">${escapeHtml(tool.label || tool.tool)}</b></label>`).join("");
}

function collectHostConnections() {
  return [...$("hostConnections").querySelectorAll("input:checked")].map((node) => ({ type: node.value === "MIK" ? "WINBOX" : node.value }));
}

function renderDevicePorts(items = []) {
  $("devicePortsList").innerHTML = items.map((item) => `<div class="device-port-row" data-id="${escapeHtml(item.id || "")}"><input class="device-port-name ltr" value="${escapeHtml(item.name || "")}" placeholder="ether1 / Gi1/0/1"><input class="device-port-description" value="${escapeHtml(item.description || "")}" placeholder="توضیح پورت"><select class="device-port-type"><option value="ethernet" ${item.portType === "ethernet" ? "selected" : ""}>Ethernet</option><option value="fiber" ${item.portType === "fiber" ? "selected" : ""}>Fiber</option><option value="wireless" ${item.portType === "wireless" ? "selected" : ""}>Wireless</option><option value="virtual" ${item.portType === "virtual" ? "selected" : ""}>Virtual</option></select><input class="device-port-speed ltr" value="${escapeHtml(item.speed || "")}" placeholder="1G"><input class="device-port-vlan ltr" value="${escapeHtml(item.vlan || "")}" placeholder="VLAN / Trunk"><button class="btn sm danger remove-device-port" type="button">حذف</button></div>`).join("");
  $("devicePortsList").querySelectorAll(".remove-device-port").forEach((node) => node.addEventListener("click", () => node.closest(".device-port-row").remove()));
}

function appendDevicePort(item = {}) {
  const current = collectDevicePorts();
  current.push(item);
  renderDevicePorts(current);
}

function collectDevicePorts() {
  return [...$("devicePortsList").querySelectorAll(".device-port-row")].map((row) => ({
    id: row.dataset.id || undefined,
    name: row.querySelector(".device-port-name").value,
    description: row.querySelector(".device-port-description").value,
    portType: row.querySelector(".device-port-type").value,
    speed: row.querySelector(".device-port-speed").value,
    vlan: row.querySelector(".device-port-vlan").value,
    enabled: true,
  })).filter((item) => item.name.trim());
}

async function ensureInventory(force = false) {
  if (!force && state.inventory.length) return state.inventory;
  const result = await request("/api/inventory");
  state.inventory = result.items || [];
  return state.inventory;
}

function monitorDisplay(item) {
  if (item.radioParentHostId) return { className: "", label: item.signal || "ثبت دستی" };
  return { className: "", label: "پایش خودکار خاموش" };
}

async function openInventoryPage(force = false, { fromRoute = false } = {}) {
  await Promise.all([ensureInventory(force), ensureDeviceTypes(force)]);
  state.view = "inventory";
  state.data = null;
  state.currentSpaceId = null;
  navActive("inventory");
  if (!fromRoute) setRoute("/inventory");
  renderInventory();
}

async function ensureDeviceTypes(force = false) {
  if (!force && state.deviceTypes.length) return state.deviceTypes;
  const result = await request("/api/device-types");
  state.deviceTypes = result.items || [];
  return state.deviceTypes;
}

function populateHostTypes(selected = "") {
  const el = $("hostType"); if (!el) return;
  const names = [...new Set(state.deviceTypes.map((item)=>item.name).concat(selected ? [selected] : []))].sort((a,b)=>a.localeCompare(b));
  el.innerHTML = `<option value="">انتخاب نوع تجهیز</option>${names.map((name)=>`<option value="${escapeHtml(name)}" ${name===selected?"selected":""}>${escapeHtml(name)}</option>`).join("")}`;
}

function renderInventory() {
  state.view = "inventory"; navActive("inventory"); setRoute("/inventory"); updateSelectors();
  const query = state.inventoryQuery.trim().toLowerCase();
  const all = (state.inventory || []).filter((item) => !state.currentCompanyId || item.companyId === state.currentCompanyId);
  const types = [...new Set(state.deviceTypes.map((item)=>item.name).concat(all.map((item)=>item.type).filter(Boolean)))].sort((a,b)=>a.localeCompare(b));
  const items = all.filter((item) => (!state.inventoryType || item.type === state.inventoryType) && (!query || [item.name,item.ip,item.mac,item.type,item.vendor,item.model,item.serial,item.owner,item.location,item.companyName,item.spaceName].some((value)=>String(value||"").toLowerCase().includes(query))));
  const typeCount = state.inventoryType ? all.filter((item)=>item.type===state.inventoryType).length : all.length;
  page.innerHTML = `<div class="headline"><div><div class="crumb">Inventory</div><h2>تجهیزات و اطلاعات IP</h2><div class="subtitle">هر تجهیز از همان رکورد IPAM استفاده می‌کند؛ نوع تجهیزات قابل مدیریت است.</div></div><div class="head-actions">${canWrite() ? `<button id="newInventoryDevice" class="btn primary">تجهیز جدید</button>` : ""}${isAdmin() ? `<button id="manageDeviceTypes" class="btn">انواع تجهیزات</button>` : ""}<button id="exportInventory" class="btn">Export CSV</button></div></div><section class="stats"><article class="stat"><div class="label">کل تجهیزات</div><div class="value">${formatNumber(all.length)}</div></article><article class="stat"><div class="label">نتیجه فیلتر</div><div class="value">${formatNumber(items.length)}</div></article><article class="stat"><div class="label">نوع انتخاب‌شده</div><div class="value">${formatNumber(typeCount)}</div></article><article class="stat"><div class="label">انواع تجهیزات</div><div class="value">${formatNumber(types.length)}</div></article></section><div class="inventory-toolbar"><div class="inventory-filters"><input id="inventorySearch" value="${escapeHtml(state.inventoryQuery)}" placeholder="نام، IP، MAC، مدل، سریال یا مالک…"><select id="inventoryType"><option value="">همه انواع تجهیزات</option>${types.map((type)=>`<option value="${escapeHtml(type)}" ${type===state.inventoryType?"selected":""}>${escapeHtml(type)} (${formatNumber(all.filter((i)=>i.type===type).length)})</option>`).join("")}</select></div><button id="refreshInventory" class="btn">به‌روزرسانی فهرست</button></div><div class="inventory-table-wrap"><table class="inventory-table"><thead><tr><th>تجهیز</th><th>IP و MAC</th><th>شرکت و رنج</th><th>نوع و مدل</th><th>مالک / موقعیت</th><th>عملیات</th></tr></thead><tbody>${items.map((item)=>`<tr><td class="inventory-name"><b>${escapeHtml(item.name||"بدون نام")}</b><small>${escapeHtml(item.serial||"—")}</small></td><td><b class="ltr mono">${escapeHtml(item.ip)}</b><small class="ltr mono">${escapeHtml(item.mac||"—")}</small></td><td>${escapeHtml(item.companyName)}<small>${escapeHtml(item.spaceName)}</small></td><td>${escapeHtml(item.type||"نامشخص")}<small>${escapeHtml([item.vendor,item.model].filter(Boolean).join(" ")||"—")}</small></td><td>${escapeHtml(item.owner||"—")}<small>${escapeHtml(item.location||"—")}</small></td><td><div class="row-actions"><button class="btn sm edit-inventory" data-id="${escapeHtml(item.id)}">مشاهده و ویرایش</button>${normalizedConnectionMethods(item).length?`<button class="btn sm inventory-tools" data-id="${escapeHtml(item.id)}">اتصال</button>`:""}</div></td></tr>`).join("")||`<tr><td colspan="6"><div class="empty-state">تجهیزی مطابق فیلتر پیدا نشد.</div></td></tr>`}</tbody></table></div>`;
  $("inventorySearch").addEventListener("input",(event)=>{state.inventoryQuery=event.target.value;renderInventory();requestAnimationFrame(()=>{$("inventorySearch")?.focus();$("inventorySearch")?.setSelectionRange(state.inventoryQuery.length,state.inventoryQuery.length);});});
  $("inventoryType").addEventListener("change",(event)=>{state.inventoryType=event.target.value;renderInventory();});
  $("refreshInventory").addEventListener("click",()=>openInventoryPage(true));
  $("exportInventory").addEventListener("click",()=>window.location.assign(`/api/inventory/export?q=${encodeURIComponent(state.inventoryQuery)}&type=${encodeURIComponent(state.inventoryType)}&companyId=${encodeURIComponent(state.currentCompanyId || "")}`));
  $("newInventoryDevice")?.addEventListener("click", openInventoryCreateDialog);
  $("manageDeviceTypes")?.addEventListener("click",()=>openDeviceTypesPage());
  page.querySelectorAll(".edit-inventory").forEach((node)=>node.addEventListener("click",()=>openInventoryItem(state.inventory.find((item)=>item.id===node.dataset.id)).catch((error)=>toast(error.message))));
  page.querySelectorAll(".inventory-tools").forEach((node)=>node.addEventListener("click",(event)=>{const item=state.inventory.find((entry)=>entry.id===node.dataset.id);if(item)openToolMenu(event,item.ip);}));
  translateTree(page);
}

function updateRadioFields(selectedParent = "") {
  const mode = $("hostRadioMode").value;
  $("radioParentField").classList.toggle("hidden", mode !== "station");
  const aps = state.inventory.filter((item) => item.radioMode === "ap" && item.id !== $("hostId").value);
  const query = $("hostRadioParentSearch").value.trim().toLowerCase();
  const matches = aps.filter((item) => !query || [item.name, item.ip, item.ssid, item.mac, item.companyName, item.spaceName, item.location].some((value) => String(value || "").toLowerCase().includes(query)));
  const visible = selectedParent && !matches.some((item) => item.id === selectedParent) ? [aps.find((item) => item.id === selectedParent), ...matches].filter(Boolean) : matches;
  $("hostRadioParent").innerHTML = `<option value="">انتخاب نشده</option>${visible.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === selectedParent ? "selected" : ""}>${escapeHtml(item.name || item.ip)} — ${escapeHtml(item.ssid || "بدون SSID")} — ${escapeHtml(item.ip)} — ${escapeHtml(item.companyName || "")}</option>`).join("")}`;
  $("hostRadioParentHint").textContent = `${formatNumber(matches.length)} AP پیدا شد${query ? "؛ نتیجه با نوشتن فیلتر می‌شود." : "؛ برای جست‌وجوی سریع تایپ کنید."}`;
  $("ssidSuggestions").innerHTML = aps.filter((item) => item.ssid).map((item) => `<option value="${escapeHtml(item.ssid)}">${escapeHtml(item.name || item.ip)}</option>`).join("");
  if (mode === "station") {
    const parent = aps.find((item) => item.id === $("hostRadioParent").value);
    if (parent?.ssid && !$("hostSsid").value) $("hostSsid").value = parent.ssid;
  }
}

function monitorPortFor(driver) {
  return driver === "mikrotik-api" ? 8728 : driver === "mikrotik-api-ssl" ? 8729 : 443;
}

function updateMonitorDriverUi({ syncPort = false, script = false } = {}) {
  if (!script) return;
  const driver = $("scriptTransport").value;
  if (syncPort) $("scriptPort").value = monitorPortFor(driver);
  $("scriptCertificateField").classList.toggle("hidden", driver === "mikrotik-api");
}

function renderHostCustomFields(fields = {}) {
  const list = Object.entries(fields || {});
  $("hostCustomFields").innerHTML = list.map(([key, value]) => `<div class="custom-field-row"><input class="custom-field-key" value="${escapeHtml(key)}" placeholder="نام فیلد"><input class="custom-field-value" value="${escapeHtml(value ?? "")}" placeholder="مقدار"><button class="btn sm danger remove-custom-field" type="button">حذف</button></div>`).join("") || `<div class="empty-state compact-empty">فیلد سفارشی ثبت نشده است.</div>`;
  $("hostCustomFields").querySelectorAll(".remove-custom-field").forEach((button) => button.addEventListener("click", () => { button.closest(".custom-field-row").remove(); if (!$("hostCustomFields").querySelector(".custom-field-row")) $("hostCustomFields").innerHTML = `<div class="empty-state compact-empty">فیلد سفارشی ثبت نشده است.</div>`; $("hostForm").dataset.dirty = "1"; }));
}

function addHostCustomFieldRow(key = "", value = "") {
  const empty = $("hostCustomFields").querySelector(".compact-empty");
  if (empty) empty.remove();
  const row = document.createElement("div");
  row.className = "custom-field-row";
  row.innerHTML = `<input class="custom-field-key" value="${escapeHtml(key)}" placeholder="نام فیلد"><input class="custom-field-value" value="${escapeHtml(value)}" placeholder="مقدار"><button class="btn sm danger remove-custom-field" type="button">حذف</button>`;
  row.querySelector(".remove-custom-field").addEventListener("click", () => { row.remove(); if (!$("hostCustomFields").querySelector(".custom-field-row")) $("hostCustomFields").innerHTML = `<div class="empty-state compact-empty">فیلد سفارشی ثبت نشده است.</div>`; });
  $("hostCustomFields").appendChild(row);
}

function collectHostCustomFields() {
  const result = {};
  $("hostCustomFields").querySelectorAll(".custom-field-row").forEach((row) => {
    const key = row.querySelector(".custom-field-key").value.trim();
    const value = row.querySelector(".custom-field-value").value.trim();
    if (key) result[key] = value;
  });
  return result;
}

function openHostDialog(ip, overrides = {}) {
  const item = state.data.hosts.find((entry) => entry.ip === ip) || null;
  const base = item || { id: "", ip, name: "", status: "active", type: "", os: "", mac: "", vlan: "", username: "", owner: "", location: "", secretRef: "", notes: "", ports: {}, devicePorts: [] };
  const value = { ...base, ...overrides, id: base.id || "", ip };
  $("hostIpTitle").textContent = ip;
  $("hostFormError").textContent = "";
  populateHostTypes(value.type || "");
  ensureDeviceTypes().then(()=>populateHostTypes(value.type || "")).catch(()=>{});
  for (const [key, field] of [["id", "hostId"], ["ip", "hostIp"], ["name", "hostName"], ["status", "hostStatus"], ["type", "hostType"], ["os", "hostOs"], ["mac", "hostMac"], ["vlan", "hostVlan"], ["username", "hostUsername"], ["owner", "hostOwner"], ["location", "hostLocation"], ["vendor", "hostVendor"], ["model", "hostModel"], ["serial", "hostSerial"], ["firmware", "hostFirmware"], ["radioMode", "hostRadioMode"], ["ssid", "hostSsid"], ["frequency", "hostFrequency"], ["channel", "hostChannel"], ["signal", "hostSignal"], ["secretRef", "hostSecretRef"], ["notes", "hostNotes"]]) $(field).value = value[key] || "";
  $("hostRadioParentSearch").value = "";
  renderHostPorts(value);
  renderHostConnections(value);
  renderDevicePorts(value.devicePorts || []);
  renderHostCustomFields(value.customFields || {});
  const selectedParent = value.radioParentHostId || "";
  if (state.inventory.length) updateRadioFields(selectedParent);
  else ensureInventory().then(() => {
    if ($("hostDialog").open && $("hostIp").value === ip) updateRadioFields(selectedParent);
  }).catch(() => updateRadioFields(selectedParent));
  $("deleteHostButton").classList.toggle("hidden", !item || !canWrite());
  setFormWritable($("hostForm"), canWrite());
  const sheet = parseCidr(state.sheetCidr || `${ip}/24`);
  const current = ipv4ToInt(ip);
  const prev = current > sheet.start ? intToIpv4(current - 1) : "";
  const next = current < sheet.end ? intToIpv4(current + 1) : "";
  $("prevHostButton").disabled = !prev; $("prevHostButton").dataset.ip = prev;
  $("nextHostButton").disabled = !next; $("nextHostButton").dataset.ip = next;
  markFormClean($("hostForm"));
  $("hostDialog").showModal();
}

async function prepareHostEditor(spaceId, ip, returnView, overrides = {}, { requireEmpty = false } = {}) {
  const space = (state.bootstrap?.spaces || []).find((item) => item.id === spaceId);
  const address = ipv4ToInt(ip);
  if (!space || address === null || !contains(space.cidr, address)) throw new Error("IP یا رنج انتخاب‌شده معتبر نیست.");
  state.hostReturnView = returnView;
  state.currentSpaceId = spaceId;
  state.currentCompanyId = space.companyId;
  state.sheetCidr = `${intToIpv4(address & 0xffffff00)}/24`;
  state.data = await request(`/api/spaces/${encodeURIComponent(spaceId)}/data`);
  if (requireEmpty && (state.data.hosts || []).some((host) => host.ip === ip)) {
    throw new Error(t("inventory.error.ipAlreadyRegistered"));
  }
  updateSelectors();
  openHostDialog(ip, overrides);
}

function openToolMenu(event, ip, allowedMethods = null, connection = {}) {
  event?.stopPropagation?.();
  const host = state.data?.hosts?.find((item) => item.ip === ip) || state.inventory.find((item) => item.ip === ip) || { ports: {} };
  const configured = normalizedConnectionMethods(host, Array.isArray(allowedMethods) ? allowedMethods : null);
  const allowed = new Set(configured.map((item) => item.type));
  const connectionPorts = new Map(configured.filter((item) => item?.port !== null && item?.port !== undefined).map((item) => [item.type, Number(item.port)]));
  const username = connection.username || host.username || "";
  const tools = state.bootstrap.tools.filter((tool) => allowed.has(tool.tool));
  if (!tools.length) return toast("برای این تجهیز روش اتصالی انتخاب نشده است.");
  const menu = $("toolMenu");
  menu.innerHTML = `<div class="tool-menu-title">${escapeHtml(ip)} — انتخاب ابزار</div><div class="tool-buttons">${tools.map((tool) => {
    const port = connectionPorts.has(tool.tool) ? connectionPorts.get(tool.tool) : Object.prototype.hasOwnProperty.call(host.ports || {}, tool.tool) ? host.ports[tool.tool] : tool.defaultPort;
    return `<button class="tool-square" data-tool="${escapeHtml(tool.tool)}" data-port="${escapeHtml(port)}" style="background:${escapeHtml(tool.color)}">${escapeHtml(tool.tool)}<small>${port ? `:${port}` : "پیش‌فرض"}</small></button>`;
  }).join("")}</div>`;
  menu.style.left = `${Math.min(event.clientX, window.innerWidth - 265)}px`;
  menu.style.top = `${Math.min(event.clientY + 10, window.innerHeight - 90)}px`;
  menu.classList.remove("hidden");
  menu.querySelectorAll(".tool-square").forEach((node) => node.addEventListener("click", () => {
    if (node.dataset.tool === "HTTP" || node.dataset.tool === "HTTPS") {
      const scheme = node.dataset.tool.toLowerCase();
      const port = node.dataset.port && !(["80", "443"].includes(node.dataset.port)) ? `:${node.dataset.port}` : "";
      window.open(`${scheme}://${ip}${port}`, "_blank", "noopener");
      menu.classList.add("hidden");
      return;
    }
    const url = new URL("emsipam-client://open");
    url.searchParams.set("tool", node.dataset.tool);
    url.searchParams.set("host", ip);
    url.searchParams.set("port", node.dataset.port || "0");
    if (username) url.searchParams.set("username", username);
    const target = node.dataset.tool === "MIK" && ["0", "8291", ""].includes(node.dataset.port || "") ? ip : `${ip}${node.dataset.port && node.dataset.port !== "0" ? `:${node.dataset.port}` : ""}`;
    $("clientTarget").value = target;
    $("clientLaunchLink").href = url.toString();
    $("clientToolName").textContent = node.dataset.tool === "MIK" ? "WinBox" : node.dataset.tool;
    $("clientLaunchDialog").showModal();
    window.location.href = url.toString();
    menu.classList.add("hidden");
  }));
}

function activateSearchResult(index) {
  const nodes = [...$("searchResults").querySelectorAll(".search-item")];
  if (!nodes.length) { state.searchIndex = -1; return; }
  state.searchIndex = Math.max(0, Math.min(index, nodes.length - 1));
  nodes.forEach((node, i) => node.classList.toggle("keyboard-active", i === state.searchIndex));
  nodes[state.searchIndex]?.scrollIntoView({ block: "nearest" });
}

async function chooseSearchItem(item) {
  ++searchGeneration;
  searchPages = {};
  clearTimeout(state.searchTimer);
  $("searchResults").classList.add("hidden");
  state.searchIndex = -1;
  if (!item) return;
  if (item.kind === "company") { await openCompanyPage(item.companyId || item.id); return; }
  if (item.kind === "personnel") {
    if (isAdmin()) { await openPersonnelDialog(); editPersonnel(item); }
    else if (item.companyId) await openCompanyPage(item.companyId);
    return;
  }
  const address = item.ip ? ipv4ToInt(item.ip) : parseCidr(item.cidr)?.start;
  const sheetCidr = `${intToIpv4(address & 0xffffff00)}/24`;
  await loadSpace(item.spaceId, { sheetCidr });
  if (item.kind === "prefix") openPrefixDialog(item.cidr, item.id);
  else openHostDialog(item.ip);
}

let searchGeneration = 0;
let searchPages = {};
const searchPageButtons = { host: "searchMoreHosts", prefix: "searchMorePrefixes", "free-ip": "searchMoreFreeIps" };

function renderSearchItems() {
  const resultsNode = $("searchResults");
  const items = state.searchItems;
      resultsNode.innerHTML = items.map((item, index) => {
        const title = item.kind === "company" ? item.name : item.kind === "personnel" ? item.fullName : item.kind === "prefix" ? (item.name || item.cidr) : (item.name || item.ip);
        const detail = item.kind === "company" ? (item.address || item.phone || "اطلاعات شرکت") : item.kind === "personnel" ? `${item.employeeCode || ""}${item.department ? ` — ${item.department}` : ""}` : item.kind === "prefix" ? item.cidr : item.ip;
        const badge = item.kind === "company" ? "شرکت" : item.kind === "personnel" ? "پرسنل" : item.kind === "free-ip" ? "IP ثبت‌نشده" : item.kind === "prefix" ? "رنج" : "IP";
        const en = state.language === "en";
        const hostContext = (item.kind === "host" || item.kind === "prefix" || item.kind === "free-ip") ? [
          `${en ? "Branch" : "شعبه"}: ${item.companyName || "—"}`,
          `Space: ${item.spaceName || "—"} (${item.spaceCidr || "—"})`,
          `${en ? "Routing domain" : "دامنهٔ مسیریابی"}: ${item.routingDomainName ?? (en ? "Not recorded" : "ثبت نشده")}`,
          `${en ? "Source" : "منبع"}: ${item.source || "—"}`,
          `${en ? "Record updated" : "ویرایش رکورد"}: ${item.recordUpdatedAt && Number.isFinite(Date.parse(item.recordUpdatedAt)) ? formatDateTime(item.recordUpdatedAt) : "—"}`,
          en ? "Live observation: unavailable" : "مشاهده زنده: ناموجود",
          ...(item.kind === "free-ip" ? [en ? "Not in inventory; availability unverified" : "در موجودی ثبت نشده؛ آزادبودن تأیید نشده"] : []),
        ].map(value => `<small translate="no">${escapeHtml(value)}</small>`).join("") : "";
        return `<button class="search-item" data-index="${index}"><span><b>${escapeHtml(title)}</b><em>${escapeHtml(badge)}</em></span><small>${escapeHtml(detail)}${!hostContext && item.spaceName ? ` — ${escapeHtml(item.spaceName)}` : ""}</small>${hostContext}</button>`;
      }).join("") || `<div class="empty-state">نتیجه‌ای پیدا نشد.</div>`;
      resultsNode.querySelectorAll(".search-item").forEach((node) => node.addEventListener("click", () => chooseSearchItem(items[Number(node.dataset.index)])));
  for (const [kind, page] of Object.entries(searchPages)) {
    if (page.nextOffset !== null) {
      const button = document.createElement("button");
      button.id = searchPageButtons[kind];
      button.className = "btn";
      button.disabled = page.loading;
      if (page.loading) {
        button.textContent = t("search.page.loading");
      } else {
        const action = page.error ? "retry" : page.started ? "more" : "first";
        button.textContent = t(`search.page.${kind}.${action}`);
      }
      button.addEventListener("click", event => {
        // Rendering detaches this button before the document outside-click handler runs.
        event.stopPropagation();
        void loadMoreSearchItems(kind);
      });
      resultsNode.append(button);
    }
    if (page.error) {
      const error = document.createElement("div");
      error.setAttribute("role", "alert");
      error.textContent = page.error;
      resultsNode.append(error);
    }
  }
}

async function loadMoreSearchItems(kind) {
  const page = searchPages[kind];
  if (!page || page.loading || page.nextOffset === null) return;
  page.loading = true; page.error = "";
  renderSearchItems();
  try {
    const result = await request(`/api/search?kind=${kind}&q=${encodeURIComponent(page.query)}&limit=40&offset=${page.nextOffset}`);
    if (searchPages[kind] !== page || page.generation !== searchGeneration) return;
    const retained = page.started ? state.searchItems : state.searchItems.filter(item => item.kind !== kind);
    // Each unregistered result represents this query's IP in one Space and has no host ID.
    const key = item => kind === "free-ip" ? item.spaceId : item.id;
    const seen = new Set(retained.filter(item => item.kind === kind).map(key));
    const merged = [...retained];
    for (const item of result.items || []) {
      if (item.kind !== kind || seen.has(key(item))) continue;
      seen.add(key(item));
      merged.push(item);
    }
    state.searchItems = merged;
    state.searchIndex = -1;
    page.started = true;
    page.nextOffset = result.pagination?.hasMore ? result.pagination.nextOffset : null;
  } catch (error) {
    if (searchPages[kind] !== page || page.generation !== searchGeneration) return;
    page.error = error.message;
  } finally {
    if (searchPages[kind] === page && page.generation === searchGeneration) {
      page.loading = false;
      renderSearchItems();
    }
  }
}

function doSearch(query) {
  const resultsNode = $("searchResults");
  const value = String(query || "").trim();
  const generation = ++searchGeneration;
  searchPages = {};
  clearTimeout(state.searchTimer);
  state.searchItems = [];
  state.searchIndex = -1;
  if (!value) { resultsNode.classList.add("hidden"); return; }
  resultsNode.innerHTML = `<div class="search-loading">در حال جست‌وجو…</div>`;
  resultsNode.classList.remove("hidden");
  state.searchTimer = setTimeout(async () => {
    try {
      const result = await request(`/api/search?q=${encodeURIComponent(value)}`);
      if (generation !== searchGeneration) return;
      const items = result.items || [];
      state.searchItems = items;
      searchPages = Object.fromEntries(["host", "prefix"].map(kind => [kind, { query: value, generation, nextOffset: 0, started: false, loading: false, error: "" }]));
      if (Number.isInteger(result.nextFreeIpOffset)) {
        searchPages["free-ip"] = { query: value, generation, nextOffset: result.nextFreeIpOffset, started: true, loading: false, error: "" };
      }
      renderSearchItems();
    } catch (error) { if (generation === searchGeneration) resultsNode.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`; }
  }, 180);
}

async function openDeviceTypesPage() {
  try { return (await loadModuleUi("ipam")).openDeviceTypesPage(); } catch (error) { toast(error.message); }
}

function parseCsv(text) {
  const rows=[]; let row=[],cell="";
  let quoted=false;
  for(let i=0;i<text.length;i++){const ch=text[i]; if(quoted){if(ch==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(ch==='"'){quoted=false;}else cell+=ch;}else if(ch==='"'){quoted=true;}else if(ch===','){row.push(cell);cell="";}else if(ch==='\n'){row.push(cell.replace(/\r$/,""));rows.push(row);row=[];cell="";}else cell+=ch;}
  if(cell||row.length){row.push(cell);rows.push(row);} return rows;
}

async function refreshPersonnel(query = "") {
  const result = await request(`/api/personnel${query ? `?q=${encodeURIComponent(query)}` : ""}`);
  const items = result.items || [];
  $("personnelList").innerHTML = items.map((item) => `<div class="personnel-row"><div><b>${escapeHtml(item.fullName)}</b><small><span class="meta-label">${escapeHtml(t("personnel.meta.code"))}</span> ${escapeHtml(item.employeeCode || "—")} · <span class="meta-label">${escapeHtml(t("personnel.meta.department"))}</span> ${escapeHtml(item.department || "—")} · <span class="meta-label">${escapeHtml(t("personnel.meta.company"))}</span> ${escapeHtml(item.companyName || "—")}</small><div class="contact-meta"><span>📱 ${escapeHtml(item.mobile || "—")}</span><span>☎ ${escapeHtml(item.phone || "—")}</span><span>✉ ${escapeHtml(item.email || "—")}</span></div></div><div class="row-actions"><button class="btn sm edit-personnel" data-id="${escapeHtml(item.id)}">${escapeHtml(t("common.edit"))}</button><button class="btn sm danger delete-personnel" data-id="${escapeHtml(item.id)}">${escapeHtml(t("common.delete"))}</button></div></div>`).join("") || `<div class="empty-state">${escapeHtml(t("personnel.empty"))}</div>`;
  $("personnelList").querySelectorAll(".edit-personnel").forEach((node) => node.addEventListener("click", () => editPersonnel(items.find((item) => item.id === node.dataset.id))));
  $("personnelList").querySelectorAll(".delete-personnel").forEach((node) => node.addEventListener("click", async () => {
    const item = items.find((entry) => entry.id === node.dataset.id); if (!item || !confirm(t("personnel.confirmDelete", { name: item.fullName }))) return;
    try { await request(`/api/personnel/${encodeURIComponent(item.id)}`, { method: "DELETE" }); resetPersonnelForm(); await refreshPersonnel($("personnelSearch").value); toast(t("personnel.toast.deleted")); } catch (error) { toast(error.message); }
  }));
}

function resetPersonnelForm() {
  $("personnelForm").reset(); $("personnelId").value = ""; $("personnelActive").checked = true; $("personnelFormTitle").textContent = t("personnel.form.new"); $("cancelPersonnelEdit").classList.add("hidden");
}

function editPersonnel(item) {
  if (!item) return; $("personnelId").value = item.id; $("personnelCode").value = item.employeeCode || ""; $("personnelName").value = item.fullName || ""; $("personnelMobile").value = item.mobile || ""; $("personnelPhone").value = item.phone || ""; $("personnelEmail").value = item.email || ""; $("personnelDepartment").value = item.department || ""; $("personnelJobTitle").value = item.jobTitle || ""; $("personnelCompany").value = item.companyId || ""; $("personnelNotes").value = item.notes || ""; $("personnelActive").checked = item.active !== false; $("personnelFormTitle").textContent = t("personnel.form.edit"); $("cancelPersonnelEdit").classList.remove("hidden");
}

async function openPersonnelDialog(companyId = "", { returnToSettings = false } = {}) {
  state.personnelReturnToSettings = returnToSettings;
  $("personnelCompany").innerHTML = `<option value="">${escapeHtml(t("personnel.company.none"))}</option>${(state.bootstrap?.companies || []).map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("")}`;
  resetPersonnelForm();
  if (companyId) $("personnelCompany").value = companyId;
  $("personnelSearch").value = ""; await refreshPersonnel(); $("personnelDialog").showModal();
}

async function openUsersDialog({ returnToSettings = false } = {}) {
  state.usersReturnToSettings = returnToSettings;
  resetUserForm();
  renderCompanyAccess();
  $("usersDialog").showModal();
  await refreshUsers();
}

function renderModuleAccess(selectedModules = []) {
  const isGlobal = $("userRole").value === "admin";
  const catalog = Array.isArray(state.bootstrap?.moduleCatalog) ? state.bootstrap.moduleCatalog : [];
  $("moduleAccessList").innerHTML = catalog.map((item) => {
    const checked = isGlobal || selectedModules.includes(item.id);
    const installState = item.installed ? "فعال/آماده" : "ماژول آینده";
    return `<label class="module-access-item"><input class="module-access-check" type="checkbox" value="${escapeHtml(item.id)}" ${checked ? "checked" : ""} ${isGlobal ? "disabled" : ""}><span><b>${escapeHtml(item.name || item.id)}</b><small>${escapeHtml(item.description || "")} — ${escapeHtml(installState)}</small></span></label>`;
  }).join("") || `<div class="empty-state compact-empty">ماژولی تعریف نشده است.</div>`;
}

function renderCompanyAccess(selectedCompanies = [], selectedSpaces = [], selectedModules = []) {
  renderModuleAccess(selectedModules);
  const isGlobal = $("userRole").value === "admin";
  $("companyAccessList").innerHTML = state.bootstrap.companies.map((company) => `<label><input class="company-access-check" type="checkbox" value="${escapeHtml(company.id)}" ${selectedCompanies.includes(company.id) ? "checked" : ""}>${escapeHtml(company.name)} <small>همه شبکه‌ها</small></label>`).join("");
  $("spaceAccessList").innerHTML = state.bootstrap.companies.map((company) => {
    const spaces = state.bootstrap.spaces.filter((space) => space.companyId === company.id);
    return `<div class="space-access-group"><b>${escapeHtml(company.name)}</b>${spaces.map((space) => `<label><input class="space-access-check" data-company="${escapeHtml(company.id)}" type="checkbox" value="${escapeHtml(space.id)}" ${selectedSpaces.includes(space.id) ? "checked" : ""}> <span class="ltr mono">${escapeHtml(space.cidr)}</span> — ${escapeHtml(space.name)}</label>`).join("") || `<small>شبکه‌ای وجود ندارد.</small>`}</div>`;
  }).join("");
  $("companyAccessField").classList.toggle("hidden", isGlobal);
  $("spaceAccessField").classList.toggle("hidden", isGlobal);
  const sync = () => {
    const fullCompanies = new Set([...$("companyAccessList").querySelectorAll("input:checked")].map((node) => node.value));
    $("spaceAccessList").querySelectorAll(".space-access-check").forEach((node) => {
      node.disabled = fullCompanies.has(node.dataset.company);
      if (node.disabled) node.checked = false;
    });
  };
  $("companyAccessList").querySelectorAll("input").forEach((node) => node.addEventListener("change", sync));
  sync();
}

async function refreshUsers() {
  const result = await request("/api/users");
  $("usersList").innerHTML = result.users.map((user) => `<div class="user-row"><div><b>${escapeHtml(user.displayName || user.username)}</b><small>${escapeHtml(user.username)}</small></div><span class="status-pill">${user.role === "admin" ? "مدیر" : user.role === "support" ? "پشتیبانی" : user.role === "helpdesk" ? "هلپ‌دسک" : user.role === "branch" ? "کاربر شعبه" : "مشاهده‌گر"}</span><small>${user.role === "admin" ? "همه ماژول‌ها" : `${formatNumber((user.moduleIds || []).length)} دسترسی`}</small><div class="row-actions"><button class="btn sm edit-user" data-id="${escapeHtml(user.id)}">ویرایش</button><button class="btn sm danger delete-user" data-id="${escapeHtml(user.id)}">حذف</button></div></div>`).join("");
  $("usersList").querySelectorAll(".edit-user").forEach((node) => node.addEventListener("click", () => editUser(result.users.find((item) => item.id === node.dataset.id))));
  $("usersList").querySelectorAll(".delete-user").forEach((node) => node.addEventListener("click", async () => {
    const account = result.users.find((item) => item.id === node.dataset.id);
    if (!account || !confirm(`کاربر «${account.username}» حذف شود؟`)) return;
    try { await request(`/api/users/${encodeURIComponent(account.id)}`, { method: "DELETE" }); resetUserForm(); await refreshUsers(); toast("کاربر حذف شد."); }
    catch (error) { toast(error.message); }
  }));
}

function resetUserForm() {
  $("userForm").reset(); $("userId").value = ""; $("userUsername").disabled = false; $("userFormTitle").textContent = "کاربر جدید"; $("passwordHint").textContent = "هر رمز دلخواه؛ برای کاربر جدید خالی نباشد"; $("userActiveWrap").classList.add("hidden"); $("cancelUserEdit").classList.add("hidden"); renderCompanyAccess([], [], ["ipam","inventory"]);
}

function editUser(user) {
  $("userId").value = user.id; $("userUsername").value = user.username; $("userUsername").disabled = true; $("userDisplayName").value = user.displayName || ""; $("userPassword").value = ""; $("userRole").value = user.role; $("userActive").checked = user.active; $("userFormTitle").textContent = "ویرایش کاربر"; $("passwordHint").textContent = "برای حفظ رمز فعلی خالی بماند"; $("userActiveWrap").classList.remove("hidden"); $("cancelUserEdit").classList.remove("hidden"); renderCompanyAccess(user.companyIds || [], user.spaceIds || [], user.moduleIds || []);
}

async function openInventoryItem(item) {
  if (!item) return;
  await prepareHostEditor(item.spaceId, item.ip, "inventory");
}

function openInventoryCreateDialog() {
  const spaces = state.bootstrap?.spaces || [];
  const select = $("inventoryCreateSpace");
  select.innerHTML = spaces.map((item)=>`<option value="${escapeHtml(item.id)}">${escapeHtml(item.companyName || state.bootstrap.companies.find((c)=>c.id===item.companyId)?.name || "")} — ${escapeHtml(item.name)} — ${escapeHtml(item.cidr)}</option>`).join("");
  $("inventoryCreateIp").value = "";
  $("inventoryCreateError").textContent = spaces.length ? "" : t("inventory.error.noSpaces");
  $("inventoryCreateForm").querySelector('[type="submit"]').disabled = !spaces.length;
  markFormClean($("inventoryCreateForm"));
  $("inventoryCreateDialog").showModal();
}

async function continueInventoryCreate() {
  const spaceId = $("inventoryCreateSpace").value;
  const ip = $("inventoryCreateIp").value.trim();
  const space = (state.bootstrap?.spaces || []).find((item)=>item.id===spaceId);
  const info = parseCidr(space?.cidr || "");
  const ipValue = ipv4ToInt(ip);
  if (!space || ipValue === null || !info || ipValue < info.start || ipValue > info.end) {
    $("inventoryCreateError").textContent = t("inventory.error.ipOutsideNetwork");
    return;
  }
  await prepareHostEditor(spaceId, ip, "inventory", {}, { requireEmpty: true });
  $("inventoryCreateDialog").close();
}

async function quickOpenIp(ip) {
  const value = String(ip || "").trim();
  if (ipv4ToInt(value) === null) return toast("یک IP معتبر وارد کنید.");
  try {
    const result = await request(`/api/search?q=${encodeURIComponent(value)}`);
    const item = (result.items || []).find((entry) => entry.ip === value);
    if (!item) return toast("این IP داخل شبکه‌های قابل دسترسی نیست.");
    await loadSpace(item.spaceId, { sheetCidr: `${intToIpv4(ipv4ToInt(value) & 0xffffff00)}/24` });
    openHostDialog(value);
  } catch (error) { toast(error.message); }
}

async function openRadiosPage(...args) {
  try { return (await loadModuleUi("radio")).openRadiosPage(...args); } catch (error) { toast(error.message); }
}
async function renderRadios() {
  try { return (await loadModuleUi("radio")).renderRadios(); } catch (error) { toast(error.message); }
}

async function openTopologyPage(force = false, { fromRoute = false } = {}) {
  try {
    const [mapsResult] = await Promise.all([request("/api/maps"), ensureInventory(force)]);
    state.maps = mapsResult.items || [];
    if (!state.maps.some((item) => item.id === state.currentMapId)) state.currentMapId = state.maps[0]?.id || null;
    state.mapData = state.currentMapId ? await request(`/api/maps/${encodeURIComponent(state.currentMapId)}/data`) : null;
    state.view = "topology";
    state.currentSpaceId = null;
    state.data = null;
    state.linkSelection = [];
    updateSelectors();
    document.querySelectorAll(".navbtn").forEach((node) => node.classList.remove("active"));
    if (!fromRoute) setRoute("/topology");
    renderTopology();
  } catch (error) { toast(error.message); }
}

function topologyIcon(type, radioMode) {
  if (radioMode === "ap") return "AP";
  if (radioMode === "station") return "ST";
  if (type === "روتر") return "R";
  if (type === "سوئیچ") return "SW";
  if (type === "فایروال") return "FW";
  if (type === "سرور" || type === "ماشین مجازی") return "SRV";
  return "IP";
}

function renderTopology() {
  const map = state.mapData?.map;
  const canEditMap = Boolean(map && canManageCompany(map.companyId));
  const nodes = state.mapData?.nodes || [];
  const links = state.mapData?.links || [];
  const nodeMap = new Map(nodes.map((item) => [item.id, item]));
  const lines = links.map((link) => {
    const from = nodeMap.get(link.fromNodeId); const to = nodeMap.get(link.toNodeId);
    if (!from || !to) return "";
    const x1 = from.x + from.width / 2; const y1 = from.y + from.height / 2; const x2 = to.x + to.width / 2; const y2 = to.y + to.height / 2;
    const label = link.label || [link.fromPortName, link.toPortName].filter(Boolean).join(" ↔ ") || link.speed || link.medium;
    return `<g class="topology-link-group" data-id="${escapeHtml(link.id)}"><line class="topology-link" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${escapeHtml(link.color)}"></line><text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 7}">${escapeHtml(label)}</text></g>`;
  }).join("");
  const cards = nodes.map((node) => `<article class="topology-node" data-id="${escapeHtml(node.id)}" style="left:${node.x}px;top:${node.y}px;width:${node.width}px;height:${node.height}px"><button class="node-drag" type="button" title="جابه‌جایی">⠿</button><button class="node-main node-open" data-id="${escapeHtml(node.id)}"><span class="node-icon">${topologyIcon(node.type, node.radioMode)}</span><span><b>${escapeHtml(node.name || node.ip)}</b><small class="mono ltr">${escapeHtml(node.ip)}</small></span></button><div class="node-actions">${normalizedConnectionMethods(node).length ? `<button class="node-connect" data-id="${escapeHtml(node.id)}" title="اتصال">↗</button>` : ""}${canEditMap ? `<button class="node-link" data-id="${escapeHtml(node.id)}" title="ساخت لینک">⌁</button><button class="node-remove" data-id="${escapeHtml(node.id)}" title="حذف از نقشه">×</button>` : ""}</div></article>`).join("");
  const mapOptions = state.maps.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === state.currentMapId ? "selected" : ""}>${escapeHtml(item.name)} — ${escapeHtml(item.companyName || "")}</option>`).join("");
  page.innerHTML = `<div class="headline"><div><div class="crumb">مدیریت تصویری شبکه</div><h2>نقشه اتصال تجهیزات و پورت‌ها</h2><div class="subtitle">هر گره به همان IP و دستگاه ثبت‌شده در سامانه متصل است.</div></div><div class="head-actions">${state.maps.length ? `<select id="mapSelect" class="map-select">${mapOptions}</select>` : ""}${(state.bootstrap.fullCompanyIds || []).length ? `<button id="addMapButton" class="btn">نقشه جدید</button>` : ""}${canEditMap ? `<button id="editMapButton" class="btn">ویرایش نقشه</button><button id="addMapNodeButton" class="btn primary">افزودن تجهیز</button><button id="deleteMapButton" class="btn danger">حذف نقشه</button>` : ""}</div></div>${map ? `<section class="panel topology-panel"><div class="topology-toolbar"><div><b>${escapeHtml(map.name)}</b><span>${escapeHtml(map.description || map.companyName || "")}</span></div><div class="legend"><span><i class="dot used"></i>برای اتصال، دکمه زنجیر دو تجهیز را بزنید.</span></div></div><div class="topology-scroll"><div class="topology-canvas"><svg class="topology-svg" width="1800" height="900">${lines}</svg>${cards}</div></div></section>` : `<section class="panel empty-state">هنوز نقشه‌ای ساخته نشده است.${(state.bootstrap.fullCompanyIds || []).length ? " با دکمه «نقشه جدید» شروع کنید." : ""}</section>`}`;
  $("mapSelect")?.addEventListener("change", async (event) => { state.currentMapId = event.target.value; state.mapData = await request(`/api/maps/${encodeURIComponent(state.currentMapId)}/data`); renderTopology(); });
  $("addMapButton")?.addEventListener("click", () => openMapDialog());
  $("editMapButton")?.addEventListener("click", () => openMapDialog(map));
  $("addMapNodeButton")?.addEventListener("click", openMapNodeDialog);
  $("deleteMapButton")?.addEventListener("click", async () => {
    if (!confirm(`نقشه «${map.name}» حذف شود؟ اطلاعات IP و تجهیزات حذف نمی‌شود.`)) return;
    try { await request(`/api/maps/${encodeURIComponent(map.id)}`, { method: "DELETE" }); state.currentMapId = null; await openTopologyPage(true); toast("نقشه حذف شد."); } catch (error) { toast(error.message); }
  });
  page.querySelectorAll(".node-open").forEach((button) => button.addEventListener("click", () => {
    const node = nodeMap.get(button.dataset.id); openInventoryItem(state.inventory.find((item) => item.id === node?.hostId));
  }));
  page.querySelectorAll(".node-connect").forEach((button) => button.addEventListener("click", (event) => {
    const node = nodeMap.get(button.dataset.id); if (node) openToolMenu(event, node.ip);
  }));
  page.querySelectorAll(".node-link").forEach((button) => button.addEventListener("click", () => {
    if (!state.linkSelection.includes(button.dataset.id)) state.linkSelection.push(button.dataset.id);
    button.closest(".topology-node").classList.add("link-selected");
    if (state.linkSelection.length === 2) openMapLinkDialog();
    else toast("حالا دکمه اتصال تجهیز دوم را انتخاب کنید.");
  }));
  page.querySelectorAll(".node-remove").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("این تجهیز از نقشه حذف شود؟ رکورد IP باقی می‌ماند.")) return;
    try { await request(`/api/maps/${encodeURIComponent(map.id)}/nodes/${encodeURIComponent(button.dataset.id)}`, { method: "DELETE" }); await openTopologyPage(true); } catch (error) { toast(error.message); }
  }));
  page.querySelectorAll(".topology-link-group").forEach((group) => group.addEventListener("click", () => {
    if (!canEditMap) return;
    openMapLinkDialog(links.find((item) => item.id === group.dataset.id));
  }));
  enableTopologyDrag(map);
}

function enableTopologyDrag(map) {
  if (!map || !canManageCompany(map.companyId)) return;
  page.querySelectorAll(".topology-node").forEach((node) => {
    const handle = node.querySelector(".node-drag");
    handle.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      const startX = event.clientX; const startY = event.clientY; const originX = parseInt(node.style.left, 10); const originY = parseInt(node.style.top, 10);
      handle.setPointerCapture(event.pointerId); node.classList.add("dragging");
      const move = (moveEvent) => { node.style.left = `${Math.max(0, originX + moveEvent.clientX - startX)}px`; node.style.top = `${Math.max(0, originY + moveEvent.clientY - startY)}px`; };
      const up = async () => {
        handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", up); node.classList.remove("dragging");
        try { await request(`/api/maps/${encodeURIComponent(map.id)}/nodes/${encodeURIComponent(node.dataset.id)}`, { method: "PUT", body: { x: parseInt(node.style.left, 10), y: parseInt(node.style.top, 10) } }); state.mapData = await request(`/api/maps/${encodeURIComponent(map.id)}/data`); renderTopology(); } catch (error) { toast(error.message); }
      };
      handle.addEventListener("pointermove", move); handle.addEventListener("pointerup", up);
    });
  });
}

function openMapDialog(item = null) {
  $("mapForm").reset(); $("mapId").value = item?.id || "";
  const allowed = new Set(state.bootstrap.fullCompanyIds || []);
  $("mapCompany").innerHTML = state.bootstrap.companies.filter((company) => allowed.has(company.id)).map((company) => `<option value="${escapeHtml(company.id)}">${escapeHtml(company.name)}</option>`).join("");
  $("mapCompany").value = item?.companyId || state.currentCompanyId || state.bootstrap.companies[0]?.id || "";
  $("mapCompany").disabled = Boolean(item); $("mapName").value = item?.name || ""; $("mapDescription").value = item?.description || ""; $("mapDialog").showModal();
}

function openMapNodeDialog() {
  if (!state.mapData?.map) return;
  const existing = new Set(state.mapData.nodes.map((item) => item.hostId));
  const items = state.inventory.filter((item) => item.companyId === state.mapData.map.companyId && !existing.has(item.id));
  $("mapNodeHost").innerHTML = items.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name || item.ip)} — ${escapeHtml(item.ip)} — ${escapeHtml(item.type || "تجهیز")}</option>`).join("");
  if (!items.length) return toast("همه تجهیزات این شرکت روی نقشه قرار گرفته‌اند یا هنوز تجهیزی ثبت نشده است.");
  $("mapNodeDialog").showModal();
}

function openMapLinkDialog(existing = null) {
  if (existing) state.linkSelection = [existing.fromNodeId, existing.toNodeId];
  const [fromNode, toNode] = state.linkSelection.map((id) => state.mapData.nodes.find((item) => item.id === id));
  if (!fromNode || !toNode) { state.linkSelection = []; return; }
  const fromHost = state.inventory.find((item) => item.id === fromNode.hostId); const toHost = state.inventory.find((item) => item.id === toNode.hostId);
  const options = (ports) => `<option value="">بدون انتخاب</option>${(ports || []).map((port) => `<option value="${escapeHtml(port.id)}">${escapeHtml(port.name)}${port.description ? ` — ${escapeHtml(port.description)}` : ""}</option>`).join("")}`;
  $("mapLinkTitle").textContent = `${fromNode.name || fromNode.ip} ↔ ${toNode.name || toNode.ip}`;
  $("mapFromPort").innerHTML = options(fromHost?.devicePorts); $("mapToPort").innerHTML = options(toHost?.devicePorts);
  $("mapLinkForm").reset(); $("mapLinkId").value = existing?.id || ""; $("mapFromPort").value = existing?.fromPortId || ""; $("mapToPort").value = existing?.toPortId || ""; $("mapLinkMedium").value = existing?.medium || "ethernet"; $("mapLinkSpeed").value = existing?.speed || ""; $("mapLinkVlan").value = existing?.vlan || ""; $("mapLinkLabel").value = existing?.label || ""; $("mapLinkColor").value = existing?.color || "#64748b"; $("deleteMapLink").classList.toggle("hidden", !existing); $("mapLinkDialog").showModal();
}

async function refreshBackups() {
  const result = await request("/api/backups");
  $("backupPath").textContent = result.path;
  $("backupEnabled").checked = result.settings?.enabled !== false;
  $("backupIntervalDays").value = result.settings?.intervalDays || 1;
  $("backupHour").value = result.settings?.hour ?? 2;
  $("backupRetentionDays").value = result.settings?.retentionDays || 30;
  $("backupNextRun").textContent = result.nextRunAt ? formatDateTime(result.nextRunAt) : "غیرفعال";
  markFormClean($("backupSettingsForm"));
  $("backupsList").innerHTML = (result.items || []).map((item) => `<div class="backup-row"><div><b class="ltr mono">${escapeHtml(item.name)}</b><small>${formatDateTime(item.createdAt)} — ${formatNumber(Math.ceil(item.size / 1024))} KB</small></div><div class="row-actions"><a class="btn sm" href="/api/backups/${encodeURIComponent(item.name)}/download">دانلود</a><button class="btn sm danger delete-backup" data-name="${escapeHtml(item.name)}">حذف</button></div></div>`).join("") || `<div class="empty-state">هنوز فایل پشتیبانی وجود ندارد.</div>`;
  $("backupsList").querySelectorAll(".delete-backup").forEach((node) => node.addEventListener("click", async () => {
    if (!confirm("این فایل پشتیبان حذف شود؟")) return;
    try { await request(`/api/backups/${encodeURIComponent(node.dataset.name)}`, { method: "DELETE" }); await refreshBackups(); } catch (error) { toast(error.message); }
  }));
}

async function openBackupsDialog() {
  $("backupsDialog").showModal();
  try { await refreshBackups(); } catch (error) { toast(error.message); }
}

function ensureSettingsDeviceActions() {
  const pane = document.querySelector('[data-settings-pane="general"]');
  if (!pane || $("settingsManageDevices")) return;
  const actions = document.createElement("div");
  actions.className = "row-actions settings-device-actions";
  actions.innerHTML = `<button id="settingsManageDevices" class="btn" type="button">${escapeHtml(t("settings.general.manageDevices"))}</button><button id="settingsManageDeviceTypes" class="btn" type="button">${escapeHtml(t("settings.general.manageDeviceTypes"))}</button>`;
  pane.querySelector("p")?.insertAdjacentElement("afterend", actions);
  $("settingsManageDevices").addEventListener("click", async () => {
    $("settingsDialog").close();
    try { await openInventoryPage(true); } catch (error) { toast(error.message); }
  });
  $("settingsManageDeviceTypes").addEventListener("click", async () => {
    $("settingsDialog").close();
    try { await openDeviceTypesPage(); } catch (error) { toast(error.message); }
  });
}

function openSettingsDialog(tab = "general") {
  ensureSettingsDeviceActions();
  $("settingsManageDevices")?.classList.toggle("hidden", !hasClientModule("inventory"));
  $("settingsManageDeviceTypes")?.classList.toggle("hidden", !isAdmin());
  if ($("appearanceTheme")) $("appearanceTheme").value = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  if ($("settingsModulesList")) {
    const modules = Array.isArray(state.bootstrap?.modules) ? state.bootstrap.modules : [];
    $("settingsModulesList").innerHTML = modules.length ? modules.map((item) => `<div class="user-row"><div><b>${escapeHtml(item.name || item.id)}</b><small>${escapeHtml(item.description || item.id)}</small></div><span class="status-pill">v${escapeHtml(item.version || "0.0.0")}</span></div>`).join("") : `<div class="empty-state compact-empty">${escapeHtml(t("settings.modules.empty"))}</div>`;
  }
  $("toolsSettings").innerHTML = state.bootstrap.tools.map((tool) => `<div class="tool-setting" data-tool="${escapeHtml(tool.tool)}"><b style="color:${escapeHtml(tool.color)}">${escapeHtml(tool.tool)}</b><input class="tool-label" value="${escapeHtml(tool.label)}"><input class="tool-port" type="number" min="0" max="65535" value="${escapeHtml(tool.defaultPort)}"><input class="tool-color" type="color" value="${escapeHtml(tool.color)}"></div>`).join("");
  if ($("settingsVersion")) $("settingsVersion").textContent = state.bootstrap?.version || "";
  document.querySelectorAll(".settings-tab").forEach((node) => node.classList.toggle("active", node.dataset.settingsTab === tab));
  document.querySelectorAll(".settings-pane").forEach((node) => node.classList.toggle("active", node.dataset.settingsPane === tab));
  $("settingsDialog").showModal();
  translateTree($("settingsDialog"));
}

function syncImportSpaces() {
  const companyId = $("importCompany").value;
  const spaces = state.bootstrap.spaces.filter((item) => item.companyId === companyId);
  $("importSpace").innerHTML = spaces.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} — ${escapeHtml(item.cidr)}</option>`).join("");
}

function openImportDialog(destinationSpaceId = null) {
  $("importForm").reset();
  state.importPackage = null;
  const companies = state.bootstrap.companies.filter((item) => canManageCompany(item.id));
  $("importCompany").innerHTML = companies.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("");
  const destination = destinationSpaceId ? state.bootstrap.spaces.find((item) => item.id === destinationSpaceId) : null;
  const preferredCompany = destination?.companyId || state.currentCompanyId;
  $("importCompany").value = companies.some((item) => item.id === preferredCompany) ? preferredCompany : companies[0]?.id || "";
  syncImportSpaces();
  if (destination && [...$("importSpace").options].some((option) => option.value === destination.id)) $("importSpace").value = destination.id;
  $("importFileSummary").textContent = "هنوز فایلی انتخاب نشده است.";
  markFormClean($("importForm"));
  $("importDialog").showModal();
}

async function openTrashDialog() {
  if (!$("trashDialog").open) $("trashDialog").showModal();
  try {
    const result = await request("/api/trash");
    const labels = { company: "شرکت", space: "رنج اصلی", prefix: "زیرشبکه", host: "تجهیز / IP" };
    $("trashList").innerHTML = (result.items || []).map((item) => `<div class="trash-row"><b>${labels[item.kind] || item.kind}</b><div><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.companyName || "")}</small></div><small>${formatDateTime(item.deletedAt)}</small><div class="row-actions"><button class="btn sm restore-trash" data-kind="${item.kind}" data-id="${escapeHtml(item.id)}">بازگردانی</button><button class="btn sm danger purge-trash" data-kind="${item.kind}" data-id="${escapeHtml(item.id)}">حذف نهایی</button></div></div>`).join("") || `<div class="empty-state">سطل بازیافت خالی است.</div>`;
    $("trashList").querySelectorAll(".restore-trash").forEach((node) => node.addEventListener("click", async () => { try { await request(`/api/trash/${node.dataset.kind}/${encodeURIComponent(node.dataset.id)}`, { method: "POST" }); state.bootstrap = await request("/api/bootstrap"); await openTrashDialog(); toast("اطلاعات بازگردانده شد."); } catch (error) { toast(error.message); } }));
    $("trashList").querySelectorAll(".purge-trash").forEach((node) => node.addEventListener("click", async () => { if (!confirm("این مورد برای همیشه حذف شود؟")) return; try { await request(`/api/trash/${node.dataset.kind}/${encodeURIComponent(node.dataset.id)}`, { method: "DELETE" }); await openTrashDialog(); toast("حذف نهایی انجام شد."); } catch (error) { toast(error.message); } }));
  } catch (error) { toast(error.message); }
}

function openAboutDialog() {
  $("aboutVersion").textContent = state.bootstrap?.version || "";
  $("donationCopyStatus").textContent = "";
  $("aboutDialog").showModal();
}

// The panel may be served over LAN HTTP, where Clipboard API is unavailable.
document.querySelectorAll("[data-copy-donation]").forEach((button) => {
  button.addEventListener("click", async () => {
    const input = $(button.dataset.copyDonation);
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(input.value);
        copied = true;
      }
    } catch { /* Fall back to copying the selected address on HTTP/denied permission. */ }
    if (!copied) {
      input.focus();
      input.select();
      input.setSelectionRange(0, input.value.length);
      try { copied = document.execCommand("copy"); } catch { /* Keep manual selection available. */ }
    }
    $("donationCopyStatus").textContent = t(copied ? "donation.copied" : "donation.copyManually");
  });
});

function openMikrotikScriptDialog() {
  $("mikrotikScriptForm").reset();
  $("scriptTransport").value = "mikrotik-api";
  $("scriptUsername").value = "ems-ipam";
  $("scriptPassword").value = "";
  $("scriptPort").value = 8728;
  $("scriptOutput").value = "";
  updateMonitorDriverUi({ script: true });
  markFormClean($("mikrotikScriptForm"));
  $("mikrotikScriptDialog").showModal();
}

document.addEventListener("click", (event) => {
  if (!event.target.closest("#toolMenu") && !event.target.closest(".ping-dot") && !event.target.closest(".table-connect-button")) $("toolMenu").classList.add("hidden");
  if (!event.target.closest(".searchbox")) $("searchResults").classList.add("hidden");
});

document.querySelectorAll("dialog form").forEach((form) => form.addEventListener("input", () => { form.dataset.dirty = "1"; }));
$("clientTarget").addEventListener("click", () => $("clientTarget").select());
document.querySelectorAll("[data-close]").forEach((node) => node.addEventListener("click", () => {
  const dialog = node.closest("dialog");
  const form = dialog.querySelector("form");
  if (form?.dataset.dirty === "1" && !confirm("تغییرات ذخیره نشده است. بدون ذخیره خارج می‌شوید؟")) return;
  markFormClean(form);
  dialog.close();
}));
document.querySelectorAll("dialog").forEach((dialog) => dialog.addEventListener("cancel", (event) => {
  const form = dialog.querySelector("form");
  if (form?.dataset.dirty === "1" && !confirm("تغییرات ذخیره نشده است. بدون ذخیره خارج می‌شوید؟")) event.preventDefault();
  else markFormClean(form);
}));
window.addEventListener("beforeunload", (event) => {
  if ([...document.querySelectorAll("dialog[open] form")].some((form) => form.dataset.dirty === "1")) { event.preventDefault(); event.returnValue = ""; }
});
window.addEventListener("popstate", () => renderRoute().catch((error) => toast(error.message)));
window.addEventListener("resize", () => {
  if (state.view === "overview" || state.view === "sheet") scheduleIpamViewportSync();
});

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault(); $("loginError").classList.add("hidden");
  try {
    await request("/api/auth/login", { method: "POST", body: { username: $("loginUsername").value, password: $("loginPassword").value } });
    $("loginPassword").value = ""; await boot();
  } catch (error) { $("loginError").textContent = error.message; $("loginError").classList.remove("hidden"); }
});

$("logoutButton").addEventListener("click", async () => { $("userMenu").classList.add("hidden"); await request("/api/auth/logout", { method: "POST" }); state.events?.close(); state.bootstrap = null; state.data = null; setLoginVisible(true); });
$("homeButton").addEventListener("click", () => renderCompanies());
$("companiesButton").addEventListener("click", () => renderCompanies());
$("ipamButton").addEventListener("click", () => {
  const target = state.bootstrap.spaces.some((item) => item.id === state.lastIpamSpaceId)
    ? state.lastIpamSpaceId
    : state.currentSpaceId || state.bootstrap.spaces.find((item) => !state.currentCompanyId || item.companyId === state.currentCompanyId)?.id;
  const sheetCidr = target === state.lastIpamSpaceId && state.lastIpamView === "sheet" ? state.lastIpamSheetCidr : null;
  if (target) loadSpace(target, { sheetCidr }); else toast("ابتدا برای یک شرکت رنج اصلی تعریف کنید.");
});
$("inventoryButton").addEventListener("click", () => openInventoryPage(true));
$("radiosButton").addEventListener("click", () => openRadiosPage(true));
$("deviceTypesButton").addEventListener("click", () => openDeviceTypesPage());
$("networkAccessButton").addEventListener("click", () => openNetworkAccessPage("mac"));
$("networkMapButton").addEventListener("click", () => { window.location.href = "/network-map/"; });
$("topologyButton").addEventListener("click", () => { window.location.href = "/network-map/"; });
$("backupsButton").addEventListener("click", openBackupsDialog);
$("trashButton").addEventListener("click", openTrashDialog);
$("importButton").addEventListener("click", () => openBulkIpamDialog());

$("bulkIpamCompany").addEventListener("change", syncBulkIpamSpaces);
$("bulkIpamSpace").addEventListener("change", resetBulkIpamPreview);
$("bulkIpamDialog").addEventListener("close", resetBulkIpamPreview);
$("bulkIpamMode").addEventListener("change", () => {
  if (state.bulkIpamPreview?.kind === "portable") renderPortableImportPreview(state.bulkIpamPreview);
});
$("bulkIpamFile").addEventListener("change", async () => {
  state.bulkIpamFile=null;
  resetBulkIpamPreview();
  const file=$("bulkIpamFile").files?.[0];
  if(!file)return;
  try {
    const detected=await classifyIpamImportFile(file);
    if ($("bulkIpamFile").files?.[0] !== file || !$("bulkIpamDialog").open) return;
    $("bulkIpamFileTypeHint").textContent=detected.kind==="portable"
      ? "Portable JSON شناسایی شد؛ شامل Subnetها، IPها و مشخصات تجهیزات."
      : "Excel/CSV شناسایی شد؛ ستون‌های A=IP، B=Name، C=Description.";
    $("bulkIpamUpdateMode").textContent=detected.kind==="portable"
      ? "جایگزینی موارد تکراری از بسته JSON"
      : "به‌روزرسانی فقط نام و توضیحات (Excel/CSV)";
  }catch(error){
    if ($("bulkIpamFile").files?.[0] !== file || !$("bulkIpamDialog").open) return;
    $("bulkIpamFileTypeHint").textContent=error.message;toast(error.message);
  }
});
$("bulkIpamForm").addEventListener("submit",async event=>{
  event.preventDefault();
  resetBulkIpamPreview();
  const revision = state.bulkIpamRevision;
  const file = $("bulkIpamFile").files?.[0];
  const destinationSpaceId = $("bulkIpamSpace").value;
  const isCurrent = () => revision === state.bulkIpamRevision && $("bulkIpamDialog").open;
  const button=event.currentTarget.querySelector('[type="submit"]');button.disabled=true;
  try {
    const identified=await classifyIpamImportFile(file);
    if (!isCurrent()) return;
    if(identified.kind==="portable"){
      const payload = identified.payload;
      const response = await request("/api/imports/subnet/preview", {
        method: "POST", body: { destinationSpaceId, package: payload },
      });
      if (!isCurrent()) return;
      state.bulkIpamFile = { kind: "portable", destinationSpaceId, payload };
      state.bulkIpamPreview = { kind: "portable", ...response };
      renderPortableImportPreview(response);
      $("bulkIpamCommit").disabled = !(response.summary.prefixes.total || response.summary.hosts.total);
    }else{
      const base64=await readBulkIpamFile(file);
      if (!isCurrent()) return;
      const body={destinationSpaceId,filename:file.name,base64};
      const response=await request("/api/imports/ipam/preview",{method:"POST",body});
      if (!isCurrent()) return;
      state.bulkIpamFile={kind:"sheet",...body};
      state.bulkIpamPreview=response;
      const summary=response.summary;
      const samples=response.sample.map(item=>'<tr><td>'+escapeHtml(item.ip)+'</td><td>'+escapeHtml(item.name)+'</td><td>'+escapeHtml(item.notes)+'</td></tr>').join("");
      const errors=(response.errors||[]).map(item=>'<li>سطر '+item.row+' — '+escapeHtml(item.ip+': '+item.reason)+'</li>').join("");
      $("bulkIpamPreview").innerHTML='<b>Excel/CSV · کل: '+formatNumber(summary.total)+' · معتبر: '+formatNumber(summary.valid)+
        ' · جدید: '+formatNumber(summary.newRecords)+' · موجود: '+formatNumber(summary.existing)+
        ' · خطا: '+formatNumber(summary.invalid)+'</b><div class="bulk-preview-scroll"><table><thead><tr><th>IP</th><th>Name</th><th>Description</th></tr></thead><tbody>'+samples+'</tbody></table></div>'+
        (errors?'<p>خطاها:</p><ul>'+errors+'</ul>':'');
      $("bulkIpamCommit").disabled=summary.valid===0;
    }
  }catch(error){
    if (!isCurrent()) return;
    resetBulkIpamPreview();$("bulkIpamPreview").textContent=error.message;toast(error.message);
  }
  finally{button.disabled=false;}
});
$("bulkIpamCommit").addEventListener("click",async()=>{
  const source=state.bulkIpamFile;
  if(!source||!state.bulkIpamPreview)return;
  if(!confirm("ورود اطلاعات با نحوه برخورد انتخاب‌شده تأیید می‌شود؟"))return;
  const button=$("bulkIpamCommit");button.disabled=true;
  try{
    let result;
    if(source.kind==="portable"){
      const mode=$("bulkIpamMode").value==="update"?"replace":"skip";
      const saved=await request("/api/imports/subnet",{method:"POST",body:{destinationSpaceId:source.destinationSpaceId,mode,package:source.payload}});
      result=saved.result;
      toast(formatNumber(result.prefixesCreated+result.prefixesUpdated)+" زیرSubnet و "+
        formatNumber(result.hostsCreated+result.hostsUpdated)+" IP/تجهیز وارد شد.");
    }else{
      const saved=await request("/api/imports/ipam/commit",{method:"POST",body:{destinationSpaceId:source.destinationSpaceId,filename:source.filename,base64:source.base64,mode:$("bulkIpamMode").value}});
      result=saved.result;
      toast(formatNumber(result.created)+" جدید، "+formatNumber(result.updated)+" به‌روزرسانی، "+
        formatNumber(result.skipped)+" تکراری، "+formatNumber(result.invalid)+" خطادار");
    }
    $("bulkIpamDialog").close();
    state.bootstrap=await request("/api/bootstrap");
    await loadSpace(source.destinationSpaceId);
    state.bulkIpamFile=null;state.bulkIpamPreview=null;
  }catch(error){toast(error.message);}
  finally{button.disabled=false;}
});

$("aboutButton").addEventListener("click", openAboutDialog);
$("themeButton").addEventListener("click", toggleTheme);
$("languageSelect").addEventListener("change", (event) => { localStorage.setItem("ems-language", event.target.value); location.reload(); });
$("themeButton").textContent = savedTheme === "dark" ? "☀" : "☾";
$("userMenuButton").addEventListener("click", () => { const menu = $("userMenu"); const show = menu.classList.contains("hidden"); menu.classList.toggle("hidden", !show); $("userMenuButton").setAttribute("aria-expanded", show ? "true" : "false"); });
document.addEventListener("click", (event) => { if (!$("userMenuButton").contains(event.target) && !$("userMenu").contains(event.target)) $("userMenu").classList.add("hidden"); });
document.addEventListener("keydown", (event) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); $("searchInput").focus(); $("searchInput").select(); } });
$("searchInput").addEventListener("keydown", async (event) => { if (event.key === "ArrowDown") { event.preventDefault(); activateSearchResult(state.searchIndex + 1); } else if (event.key === "ArrowUp") { event.preventDefault(); activateSearchResult(state.searchIndex <= 0 ? 0 : state.searchIndex - 1); } else if (event.key === "Enter" && state.searchIndex >= 0) { event.preventDefault(); await chooseSearchItem(state.searchItems[state.searchIndex]); } else if (event.key === "Escape") { $("searchResults").classList.add("hidden"); } });
$("companySelect").addEventListener("change", (event) => {
  state.currentCompanyId = event.target.value;
  localStorage.setItem("ems-company", state.currentCompanyId);
  if (state.view === "inventory") renderInventory();
  else if (state.view === "radios") renderRadios();
  else if (state.view === "device-types") openDeviceTypesPage();
  else if (state.view === "network-access") openNetworkAccessPage(state.networkAccessTab);
  else if (state.view === "module" && state.currentModuleId) openGenericModulePage(state.currentModuleId, state.currentModuleRouteParts, { fromRoute: true }).catch((error) => toast(error.message));
  else if (state.currentCompanyId) openCompanyPage(state.currentCompanyId);
  else renderCompanies();
});
$("spaceSelect").addEventListener("change", (event) => event.target.value ? loadSpace(event.target.value) : (state.currentCompanyId ? openCompanyPage(state.currentCompanyId) : renderCompanies()));
$("searchInput").addEventListener("input", (event) => doSearch(event.target.value));
$("usersButton").addEventListener("click", () => openUsersDialog());
$("settingsButton").addEventListener("click", () => openSettingsDialog("general"));
$("openUsersFromSettings").addEventListener("click", () => { $("settingsDialog").close(); openUsersDialog({ returnToSettings: true }); });

$("usersBackSettings").addEventListener("click", () => { $("usersDialog").close(); if (state.usersReturnToSettings) openSettingsDialog("users"); });
$("personnelBackSettings").addEventListener("click", () => $("personnelDialog").close());
$("personnelDialog").addEventListener("close", () => {
  if (state.view === "network-access") openNetworkAccessPage("personnel");
});
$("openBackupsFromSettings").addEventListener("click", () => { $("settingsDialog").close(); openBackupsDialog(); });
$("applyAppearance").addEventListener("click", () => { applyTheme($("appearanceTheme").value); toast(t("settings.appearance.applied")); });
document.querySelectorAll(".settings-tab").forEach((node) => node.addEventListener("click", () => { document.querySelectorAll(".settings-tab").forEach((n) => n.classList.toggle("active", n === node)); document.querySelectorAll(".settings-pane").forEach((pane) => pane.classList.toggle("active", pane.dataset.settingsPane === node.dataset.settingsTab)); }));
$("exportButton").addEventListener("click", () => state.currentSpaceId ? window.location.assign(`/api/spaces/${encodeURIComponent(state.currentSpaceId)}/export`) : toast("ابتدا یک رنج اصلی را باز کنید."));

$("companyForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = $("companyId").value;
  const body = { parentCompanyId: $("companyParent").value || null, kind: $("companyKind").value, code: $("companyCode").value, name: $("companyName").value, managerName: $("companyManager").value, phone: $("companyPhone").value, postalCode: $("companyPostalCode").value, address: $("companyAddress").value, latitude: $("companyLatitude").value, longitude: $("companyLongitude").value, description: $("companyDescription").value, notes: $("companyNotes").value, contacts: collectCompanyContacts(), connections: collectCompanyConnections() };
  try { const result = await request(id ? `/api/companies/${encodeURIComponent(id)}` : "/api/companies", { method: id ? "PUT" : "POST", body }); markFormClean(event.currentTarget); $("companyDialog").close(); state.bootstrap = await request("/api/bootstrap"); state.currentCompanyId = id || result.id; updateSelectors(); await openCompanyPage(state.currentCompanyId); toast(id ? "اطلاعات شرکت ویرایش شد." : "شرکت اضافه شد."); } catch (error) { toast(error.message); }
});

$("addCompanyContact").addEventListener("click", () => { const items = collectCompanyContacts(); items.push({}); renderCompanyContacts(items); $("companyForm").dataset.dirty = "1"; });
$("addCompanyConnection").addEventListener("click", () => { const items = collectCompanyConnections(); items.push({}); renderCompanyConnections(items); $("companyForm").dataset.dirty = "1"; });

$("deleteCompanyButton").addEventListener("click", () => deleteCompany($("companyId").value));

$("spaceForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = $("spaceId").value;
  const form = event.currentTarget;
  const body = {
    companyId: form.dataset.company, name: $("spaceName").value, cidr: $("spaceCidr").value,
    color: $("spaceColor").value, description: $("spaceDescription").value,
  };
  const domain = $("spaceRoutingDomain");
  if (domain.value && domain.value !== domain.dataset.initialValue) body.routingDomainId = domain.value;
  const errorBox = $("spaceFormError");
  errorBox.textContent = "";
  let result;
  try {
    result = await request(id ? `/api/spaces/${encodeURIComponent(id)}` : "/api/spaces", { method: id ? "PUT" : "POST", body });
  } catch (error) {
    const messages = { SPACE_CIDR_CONFLICT: "space.error.duplicateCidr", SPACE_OWNER_MISMATCH: "space.error.ownerMismatch", SPACE_DOMAIN_MISMATCH: "space.error.domainMismatch" };
    errorBox.textContent = messages[error.code] ? t(messages[error.code]) : error.message;
    return;
  }
  markFormClean(form);
  $("spaceDialog").close();
  try {
    state.bootstrap = await request("/api/bootstrap");
    await loadSpace(id || result.id);
    toast(id ? "رنج اصلی ویرایش شد." : "رنج اصلی اضافه شد.");
  } catch (error) { toast(error.message); }
});

$("deleteSpaceButton").addEventListener("click", () => deleteSpace($("spaceId").value));

let prefixSaveAndNext=false;
$("prefixSaveNext")?.addEventListener("click",()=>{prefixSaveAndNext=true;$("prefixForm").requestSubmit();});
$("prefixForm").addEventListener("submit",async event=>{
  event.preventDefault();
  const move=prefixSaveAndNext;prefixSaveAndNext=false;
  const current=parseCidr($("prefixCidr").value),root=parseCidr(state.data?.space?.cidr);
  const next=current&&root&&current.end<root.end?networkAt(current.end+1,current.prefix):null;
  const oldScroll=window.scrollY;
  try {
    await request("/api/prefixes",{method:"POST",body:{id:$("prefixId").value||undefined,spaceId:state.currentSpaceId,cidr:$("prefixCidr").value,name:$("prefixName").value,status:$("prefixStatus").value,role:$("prefixRole").value,vlan:$("prefixVlan").value,gateway:$("prefixGateway").value,color:$("prefixColor").value,inheritColorToChildren:$("prefixInheritColorToChildren").checked,description:$("prefixDescription").value}});
    $("prefixDialog").close();
    state.data=await request(`/api/spaces/${encodeURIComponent(state.currentSpaceId)}/data`);
    state.selectedCidr=null;renderCurrent();window.scrollTo(0,oldScroll);
    if(move&&next&&contains(root,next))openPrefixDialog(next.cidr);
    toast("رنج ذخیره شد.");
  }catch(error){toast(error.message);}
});

$("deletePrefixButton").addEventListener("click", async () => {
  if (!confirm("این رنج حذف شود؟ اطلاعات جداگانهٔ IPها حذف نمی‌شود.")) return;
  try { await request(`/api/prefixes/${encodeURIComponent($("prefixId").value)}`, { method: "DELETE" }); $("prefixDialog").close(); state.data = await request(`/api/spaces/${encodeURIComponent(state.currentSpaceId)}/data`); renderCurrent(); toast("رنج حذف شد."); } catch (error) { toast(error.message); }
});

$("exportPrefixButton").addEventListener("click", () => {
  const id = $("prefixId").value;
  if (id) window.location.assign(`/api/prefixes/${encodeURIComponent(id)}/export`);
});

$("inventoryCreateForm")?.addEventListener("submit", async (event)=>{
  event.preventDefault();
  $("inventoryCreateError").textContent = "";
  try { await continueInventoryCreate(); }
  catch (error) { $("inventoryCreateError").textContent = error.message; }
});
$("hostForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submittedForm = event.currentTarget;
  $("hostFormError").textContent = "";
  const ports = {};
  $("hostPorts").querySelectorAll(".host-port").forEach((node) => { if (node.value !== "") ports[node.dataset.tool] = Number(node.value); });
  const body = {
    id: $("hostId").value || undefined,
    spaceId: state.currentSpaceId,
    ip: $("hostIp").value,
    name: $("hostName").value,
    status: $("hostStatus").value,
    type: $("hostType").value,
    os: $("hostOs").value,
    mac: $("hostMac").value,
    vlan: $("hostVlan").value,
    username: $("hostUsername").value,
    owner: $("hostOwner").value,
    location: $("hostLocation").value,
    vendor: $("hostVendor").value,
    model: $("hostModel").value,
    serial: $("hostSerial").value,
    firmware: $("hostFirmware").value,
    radioMode: $("hostRadioMode").value,
    ssid: $("hostSsid").value,
    frequency: $("hostFrequency").value,
    channel: $("hostChannel").value,
    signal: $("hostSignal").value,
    radioParentHostId: $("hostRadioParent").value || null,
    secretRef: $("hostSecretRef").value,
    notes: $("hostNotes").value,
    connectionMethods: collectHostConnections(),
    ports,
    devicePorts: collectDevicePorts(),
    customFields: collectHostCustomFields(),
  };
  try { await request("/api/hosts", { method: "PUT", body }); markFormClean(submittedForm); $("hostDialog").close(); state.data = await request(`/api/spaces/${encodeURIComponent(state.currentSpaceId)}/data`); await ensureInventory(true); const returnView=state.hostReturnView; state.hostReturnView=null; if(returnView==="inventory") await openInventoryPage(true); else if(returnView==="radios") await openRadiosPage(false); else renderCurrent(); toast("اطلاعات IP ذخیره شد؛ هیچ رمز تجهیزی نگهداری نشد."); } catch (error) { $("hostFormError").textContent = error.message; toast(error.message); }
});

$("addDevicePort").addEventListener("click", () => appendDevicePort());
$("addHostCustomField").addEventListener("click", () => { addHostCustomFieldRow(); $("hostForm").dataset.dirty = "1"; });
$("hostRadioMode").addEventListener("change", () => updateRadioFields($("hostRadioParent").value));
$("hostRadioParentSearch").addEventListener("input", () => updateRadioFields($("hostRadioParent").value));
$("hostRadioParent").addEventListener("change", () => {
  const parent = state.inventory.find((item) => item.id === $("hostRadioParent").value);
  if (parent?.ssid) $("hostSsid").value = parent.ssid;
});
$("scriptTransport").addEventListener("change", () => updateMonitorDriverUi({ syncPort: true, script: true }));

function navigateHostFromDialog(button) {
  const ip = button.dataset.ip;
  if (!ip) return;
  if ($("hostForm").dataset.dirty === "1" && !confirm("تغییرات این IP ذخیره نشده است. بدون ذخیره به IP بعدی برویم؟")) return;
  markFormClean($("hostForm"));
  openHostDialog(ip);
}
$("prevHostButton").addEventListener("click", () => navigateHostFromDialog($("prevHostButton")));
$("nextHostButton").addEventListener("click", () => navigateHostFromDialog($("nextHostButton")));

$("deleteHostButton").addEventListener("click", async () => {
  if (!confirm("اطلاعات این IP حذف شود؟")) return;
  try { await request(`/api/hosts/${encodeURIComponent(state.currentSpaceId)}/${encodeURIComponent($("hostIp").value)}`, { method: "DELETE" }); $("hostDialog").close(); state.data = await request(`/api/spaces/${encodeURIComponent(state.currentSpaceId)}/data`); await ensureInventory(true); const returnView=state.hostReturnView; state.hostReturnView=null; if(returnView==="inventory") await openInventoryPage(true); else if(returnView==="radios") await openRadiosPage(false); else renderCurrent(); toast("اطلاعات IP حذف شد."); } catch (error) { toast(error.message); }
});

$("userRole").addEventListener("change", () => renderCompanyAccess(
  [...$("companyAccessList").querySelectorAll("input:checked")].map((node) => node.value),
  [...$("spaceAccessList").querySelectorAll("input:checked")].map((node) => node.value),
  [...$("moduleAccessList").querySelectorAll("input:checked")].map((node) => node.value),
));
$("cancelUserEdit").addEventListener("click", resetUserForm);
$("userForm").addEventListener("submit", async (event) => {
  event.preventDefault(); const id = $("userId").value; const companyIds = [...$("companyAccessList").querySelectorAll("input:checked")].map((node) => node.value); const spaceIds = [...$("spaceAccessList").querySelectorAll("input:checked:not(:disabled)")].map((node) => node.value); const moduleIds = [...$("moduleAccessList").querySelectorAll("input:checked:not(:disabled)")].map((node) => node.value);
  const body = { username: $("userUsername").value, displayName: $("userDisplayName").value, password: $("userPassword").value, role: $("userRole").value, active: $("userActive").checked, companyIds, spaceIds, moduleIds };
  try { await request(id ? `/api/users/${encodeURIComponent(id)}` : "/api/users", { method: id ? "PUT" : "POST", body }); resetUserForm(); await refreshUsers(); toast("کاربر ذخیره شد."); } catch (error) { toast(error.message); }
});

$("settingsForm").addEventListener("submit", (event) => event.preventDefault());
$("saveToolsSettings").addEventListener("click", async () => {
  const tools = [...$("toolsSettings").querySelectorAll(".tool-setting")].map((node) => ({ tool: node.dataset.tool, label: node.querySelector(".tool-label").value, defaultPort: Number(node.querySelector(".tool-port").value), color: node.querySelector(".tool-color").value }));
  try { await request("/api/tools", { method: "PUT", body: { tools } }); state.bootstrap = await request("/api/bootstrap"); toast(t("settings.tools.saved")); } catch (error) { toast(error.message); }
});

$("personnelForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submittedForm = event.currentTarget;
  const id = $("personnelId").value;
  const fullName = $("personnelName").value.trim();
  if (!fullName) return toast(t("personnel.validation.fullName"));
  const body = {
    employeeCode: $("personnelCode").value.trim(),
    fullName,
    mobile: $("personnelMobile").value,
    phone: $("personnelPhone").value,
    email: $("personnelEmail").value,
    department: $("personnelDepartment").value,
    jobTitle: $("personnelJobTitle").value,
    companyId: $("personnelCompany").value || null,
    notes: $("personnelNotes").value,
    active: $("personnelActive").checked,
  };
  try {
    await request(id ? `/api/personnel/${encodeURIComponent(id)}` : "/api/personnel", { method: id ? "PUT" : "POST", body });
    markFormClean(submittedForm);
    resetPersonnelForm();
    await refreshPersonnel($("personnelSearch").value);
    toast(id ? t("personnel.toast.updated") : t("personnel.toast.added"));
  } catch (error) { toast(error.message); }
});
$("cancelPersonnelEdit").addEventListener("click", resetPersonnelForm);
$("exportPersonnel").addEventListener("click",()=>window.location.assign(`/api/personnel/export?q=${encodeURIComponent($("personnelSearch").value||"")}`));
$("importPersonnel").addEventListener("click",()=>$("personnelImportFile").click());
$("personnelImportFile").addEventListener("change",async(event)=>{const file=event.target.files?.[0];if(!file)return;try{const rows=parseCsv(await file.text());if(rows.length<2)throw new Error(t("personnel.csv.empty"));const head=rows[0].map((x)=>x.trim().toLowerCase());const col=(...names)=>names.map((n)=>head.indexOf(n)).find((i)=>i>=0);const ix={code:col("employee code","employee_code","code"),name:col("full name","full_name","name"),mobile:col("mobile"),phone:col("phone"),email:col("email"),department:col("department"),job:col("job title","job_title"),company:col("company"),notes:col("notes"),active:col("active")};if(ix.name<0)throw new Error(t("personnel.csv.fullNameRequired"));const items=rows.slice(1).filter((r)=>r.some(Boolean)).map((r)=>({employeeCode:ix.code>=0?r[ix.code]||"":"",fullName:r[ix.name]||"",mobile:ix.mobile>=0?r[ix.mobile]:"",phone:ix.phone>=0?r[ix.phone]:"",email:ix.email>=0?r[ix.email]:"",department:ix.department>=0?r[ix.department]:"",jobTitle:ix.job>=0?r[ix.job]:"",companyName:ix.company>=0?r[ix.company]:"",notes:ix.notes>=0?r[ix.notes]:"",active:ix.active<0||String(r[ix.active]).toLowerCase()!=="false"}));const result=await request("/api/personnel/import",{method:"POST",body:{items}});await refreshPersonnel();toast(t("personnel.csv.importSummary",{created:result.created,updated:result.updated,skipped:result.skipped}));}catch(error){toast(error.message);}finally{event.target.value="";}});

$("createBackupButton").addEventListener("click", async () => {
  const button = $("createBackupButton"); button.disabled = true; button.textContent = "در حال ساخت…";
  try { await request("/api/backups", { method: "POST" }); await refreshBackups(); toast("فایل پشتیبان ساخته شد."); }
  catch (error) { toast(error.message); }
  finally { button.disabled = false; button.textContent = "ساخت پشتیبان جدید"; }
});

$("backupSettingsForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await request("/api/backups/settings", { method: "PUT", body: { enabled: $("backupEnabled").checked, intervalDays: Number($("backupIntervalDays").value), hour: Number($("backupHour").value), retentionDays: Number($("backupRetentionDays").value) } });
    markFormClean(event.currentTarget); await refreshBackups(); toast("برنامه پشتیبان‌گیری خودکار ذخیره شد.");
  } catch (error) { toast(error.message); }
});

$("importCompany").addEventListener("change", syncImportSpaces);
$("importFile").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  state.importPackage = null;
  if (!file) return;
  try {
    const payload = JSON.parse(await file.text());
    if (payload.format !== "EMS-IPAM-SUBNET" || Number(payload.formatVersion) !== 1) throw new Error("فایل انتخاب‌شده بسته معتبر EMS IPAM نیست.");
    state.importPackage = payload;
    $("importFileSummary").textContent = `${payload.source?.cidr || "رنج نامشخص"} — ${formatNumber(payload.summary?.prefixes || payload.prefixes?.length || 0)} زیرشبکه، ${formatNumber(payload.summary?.hosts || payload.hosts?.length || 0)} تجهیز`;
  } catch (error) { event.target.value = ""; $("importFileSummary").textContent = error.message; toast(error.message); }
});
$("importForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.importPackage) return toast("ابتدا فایل بسته معتبر را انتخاب کنید.");
  const button = event.currentTarget.querySelector("button[type=submit]"); button.disabled = true; button.textContent = "در حال ورود…";
  try {
    const response = await request("/api/imports/subnet", { method: "POST", body: { destinationSpaceId: $("importSpace").value, mode: $("importMode").value, package: state.importPackage } });
    markFormClean(event.currentTarget); $("importDialog").close(); state.bootstrap = await request("/api/bootstrap"); await loadSpace($("importSpace").value); const r = response.result; toast(`${formatNumber(r.prefixesCreated + r.prefixesUpdated)} زیرشبکه و ${formatNumber(r.hostsCreated + r.hostsUpdated)} تجهیز وارد شد.`);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; button.textContent = "بررسی و ورود اطلاعات"; }
});

$("mikrotikScriptForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const result = await request("/api/mikrotik/script", { method: "POST", body: { username: $("scriptUsername").value, password: $("scriptPassword").value, certificateName: $("scriptCertificate").value, port: Number($("scriptPort").value), transport: $("scriptTransport").value } });
    $("scriptOutput").value = result.script;
    $("scriptPassword").value = "";
    markFormClean(event.currentTarget); toast("اسکریپت آماده شد؛ رمز واردشده در فرم پاک شد.");
  } catch (error) { toast(error.message); }
});
$("copyMikrotikScript").addEventListener("click", async () => { if (!$("scriptOutput").value) return toast("ابتدا اسکریپت را بسازید."); await navigator.clipboard.writeText($("scriptOutput").value); toast("اسکریپت کپی شد."); });

$("mapForm").addEventListener("submit", async (event) => {
  event.preventDefault(); const id = $("mapId").value;
  try {
    const result = await request(id ? `/api/maps/${encodeURIComponent(id)}` : "/api/maps", { method: id ? "PUT" : "POST", body: { companyId: $("mapCompany").value, name: $("mapName").value, description: $("mapDescription").value } });
    $("mapDialog").close(); state.currentMapId = id || result.id; await openTopologyPage(true); toast("نقشه ذخیره شد.");
  } catch (error) { toast(error.message); }
});

$("mapNodeForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const offset = state.mapData.nodes.length * 35;
    await request(`/api/maps/${encodeURIComponent(state.currentMapId)}/nodes`, { method: "POST", body: { hostId: $("mapNodeHost").value, x: 80 + (offset % 900), y: 90 + (offset % 500) } });
    $("mapNodeDialog").close(); await openTopologyPage(true); toast("تجهیز به نقشه اضافه شد.");
  } catch (error) { toast(error.message); }
});

$("mapLinkForm").addEventListener("submit", async (event) => {
  event.preventDefault(); const [fromNodeId, toNodeId] = state.linkSelection; const id = $("mapLinkId").value;
  try {
    await request(id ? `/api/maps/${encodeURIComponent(state.currentMapId)}/links/${encodeURIComponent(id)}` : `/api/maps/${encodeURIComponent(state.currentMapId)}/links`, { method: id ? "PUT" : "POST", body: { fromNodeId, toNodeId, fromPortId: $("mapFromPort").value || null, toPortId: $("mapToPort").value || null, medium: $("mapLinkMedium").value, speed: $("mapLinkSpeed").value, vlan: $("mapLinkVlan").value, color: $("mapLinkColor").value, label: $("mapLinkLabel").value } });
    $("mapLinkDialog").close(); state.linkSelection = []; await openTopologyPage(true); toast("اتصال ثبت شد.");
  } catch (error) { toast(error.message); }
});

$("deleteMapLink").addEventListener("click", async () => {
  const id = $("mapLinkId").value;
  if (!id || !confirm("این اتصال از نقشه حذف شود؟")) return;
  try { await request(`/api/maps/${encodeURIComponent(state.currentMapId)}/links/${encodeURIComponent(id)}`, { method: "DELETE" }); $("mapLinkDialog").close(); state.linkSelection = []; await openTopologyPage(true); toast("اتصال حذف شد."); } catch (error) { toast(error.message); }
});

$("mapLinkDialog").addEventListener("close", () => { if (!$("mapLinkDialog").open) state.linkSelection = []; });

await applyLanguage();
boot();

export { contains, intToIpv4, ipv4ToInt, networkAt, parseCidr };
