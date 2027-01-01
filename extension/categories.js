import { indexed, incoming, outgoing } from "./merges.js";

// Les données du navigateur restent dans le profil courant. Ce module n'ouvre
// aucun onglet et n'utilise ni le réseau ni les fichiers internes du moteur.
export const available = Object.freeze(["bookmarks", "history", "extensions", "settings", "tabs"]);

const labels = {
  bookmarks: "Favoris", history: "Historique", extensions: "Extensions",
  settings: "Paramètres", tabs: "Onglets", passwords: "Mots de passe",
  autofill: "Remplissage automatique",
};
const folderKey = "sillageBookmarksFolderId";
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const privateContext = () => chrome.extension?.inIncognitoContext === true;
const selected = categories => new Set(Array.isArray(categories) ? categories : []);
const readLocal = async key => (await chrome.storage.local.get(key))[key];

// Exclure les URL internes, les identifiants intégrés et les liens de retour
// d'authentification les plus courants. Ne jamais modifier le lien pour le
// rendre acceptable : il risquerait alors d'ouvrir une autre page.
const secret = /^(?:code|codechallenge|redirecturi|(?:access|refresh|id)?token|password|passwd|clientsecret|apikey|xamzsignature)$/i;
function sensitive(fields) {
  for (const name of fields.keys()) if (secret.test(name.replace(/[_-]/g, ""))) return true;
  return false;
}

export function webUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\r\n\t]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (["accounts.google.com","login.microsoftonline.com","login.live.com"].includes(url.hostname)) return null;
    if (url.search && sensitive(url.searchParams)) return null;
    if (url.hash) for (const part of url.hash.slice(1).split("?"))
      if (sensitive(new URLSearchParams(part))) return null;
    return url.href;
  } catch {
    return null;
  }
}

function tabEntry(tab) {
  const url = !tab?.incognito && webUrl(tab?.url);
  if (!url) return null;
  return { title: typeof tab.title === "string" && tab.title ? tab.title : url, url };
}

function extensionEntry(item) {
  if (!item || typeof item.id !== "string" || !/^[a-p]{32}$/.test(item.id) ||
      typeof item.name !== "string" || !item.name.trim() || item.id === chrome.runtime.id ||
      (item.type && item.type !== "extension") || (item.installType && item.installType !== "normal")) return null;
  return { name: item.name, id: item.id };
}

// L'ordre de deux favoris et celui des onglets peuvent avoir du sens.
// Conserver la première occurrence plutôt que de trier alphabétiquement.
function unique(items, parse, field) {
  const result = new Map();
  for (const item of items) {
    const row = parse(item);
    if (row && !result.has(row[field])) result.set(row[field], row);
  }
  return [...result.values()];
}

export async function getRemoteTabs() {
  if (privateContext()) return [];
  const items = await readLocal("remoteTabs");
  return unique(Array.isArray(items) ? items : [], tabEntry, "url");
}

function bookmarkEntry(item) {
  if (!record(item) || !Array.isArray(item.path) || item.path.length > 200 ||
      !item.path.every(part => typeof part === "string") || typeof item.title !== "string") return null;
  if (!Object.hasOwn(item, "url")) return { path: item.path, title: item.title };
  const url = webUrl(item.url);
  return url ? { path: item.path, title: item.title, url } : null;
}

function bookmarkKey(row) {
  return JSON.stringify([row.path, row.url ?? null, row.title]);
}

async function bookmarkSnapshot(keepVariants) {
  const [[root], savedId] = await Promise.all([chrome.bookmarks.getTree(), readLocal(folderKey)]);
  const roots = root.children.filter(node => !node.unmodifiable && node.folderType !== "managed" && !node.url);
  const destination = roots.find(node => node.folderType === "other") ??
    roots.find(node => node.id === "2") ?? roots[0];
  const rows = new Map();
  const references = new Map();
  const locations = new Set();
  const folders = new Set();
  const imported = new Map();
  const seen = new Set();

  function visit(node, path, inside = false, permanent = false) {
    if (seen.has(node.id) || node.unmodifiable || node.folderType === "managed") return;
    seen.add(node.id);
    if (path.length > 200) throw new Error("Un dossier de favoris dépasse la profondeur prise en charge.");
    const title = node.title ?? "";
    if (typeof node.url === "string") {
      const row = bookmarkEntry({ path, title, url: node.url });
      if (row) {
        const key = bookmarkKey(row);
        const location = JSON.stringify([row.path, row.url]);
        if (!keepVariants && !inside && locations.has(location)) return;
        locations.add(location);
        if (!rows.has(key)) {
          rows.set(key, row);
          references.set(key, {id: node.id, parentId: node.parentId});
        }
      }
      return;
    }
    // Le dossier d'import est une enveloppe locale. En le retirant du chemin
    // logique, un aller-retour entre deux PC ne crée pas RustChrome/RustChrome/...
    const container = typeof savedId === "string" && savedId === node.id && !permanent;
    const next = container ? [] : [...path, title];
    const key = JSON.stringify(next);
    folders.add(key);
    if (inside || container) imported.set(key, node.id);
    if (!node.children?.length && !permanent && !container) {
      const row = { path, title };
      rows.set(bookmarkKey(row), row);
    }
    for (const child of node.children ?? []) visit(child, next, inside || container);
  }
  for (const node of roots) visit(node, [], false, true);
  return { rows, folders, imported, destination, references };
}

async function mergeBookmarks(items, report, provider, paired, changes) {
  const modern = provider !== "local" || changes !== undefined;
  const { rows, folders, imported, destination, references } = await bookmarkSnapshot(modern);
  if (!destination) throw new Error("Aucun dossier de favoris disponible.");
  const ledger = await incoming("bookmarks", provider, paired, [...rows.values()], changes);
  const remote = await indexed("bookmarks", items.map(bookmarkEntry).filter(Boolean));
  report.skipped += items.length - remote.size;
  const positions = new Map();
  function remember(id, row) {
    if (!row.url) return;
    const key = JSON.stringify([row.path, row.url]);
    if (!positions.has(key)) positions.set(key, new Map());
    positions.get(key).set(id, row);
  }
  for (const [id, row] of ledger.current) remember(id, row);

  async function ensureFolder(path) {
    if (!imported.has("[]")) {
      const folder = await chrome.bookmarks.create({ parentId: destination.id, title: "RustChrome" });
      try {
        await chrome.storage.local.set({ [folderKey]: folder.id });
      } catch (error) {
        // Revenir uniquement sur la création du dossier encore vide. remove
        // refuse de toucher au dossier si un autre onglet y a ajouté un favori.
        try { await chrome.bookmarks.remove(folder.id); }
        catch { report.changed = true; }
        throw error;
      }
      imported.set("[]", folder.id);
      report.changed = true;
    }
    let parentId = imported.get("[]");
    const prefix = [];
    for (const title of path) {
      prefix.push(title);
      const key = JSON.stringify(prefix);
      if (!imported.has(key)) {
        const folder = await chrome.bookmarks.create({ parentId, title });
        imported.set(key, folder.id);
        folders.add(key);
        report.changed = true;
      }
      parentId = imported.get(key);
    }
    return parentId;
  }

  // Une modification de nom ne change ni le dossier ni l'URL. N'écrire que
  // si la version retirée est encore exactement celle observée sur ce PC.
  async function rename(matches, title) {
    if (matches.size !== 1) return false;
    const [[oldId, old]] = matches;
    if (!ledger.known.has(oldId) || !ledger.blocked(oldId)) return false;
    const ref = references.get(bookmarkKey(old));
    if (!ref) return false;
    const [node] = await chrome.bookmarks.get(ref.id);
    if (!node || node.unmodifiable || node.title !== old.title || webUrl(node.url) !== old.url ||
        ref.parentId !== node.parentId) return false;
    await chrome.bookmarks.update(ref.id, {title});
    matches.delete(oldId);
    ledger.current.delete(oldId);
    return true;
  }

  let conflict = false;
  try {
    for (const [id, row] of remote) {
      if (ledger.blocked(id) || ledger.current.has(id) ||
          (!row.url && folders.has(JSON.stringify([...row.path, row.title])))) {
        report.skipped++;
        continue;
      }
      if (row.url) {
        const matches = positions.get(JSON.stringify([row.path, row.url]));
        if (matches && !modern) {
          report.skipped++;
          continue;
        }
        if (!matches || !await rename(matches, row.title)) {
          const parentId = await ensureFolder(row.path);
          await chrome.bookmarks.create({ parentId, title: row.title, url: row.url });
          if (matches) conflict = true;
        }
      } else {
        await ensureFolder([...row.path, row.title]);
      }
      ledger.current.set(id, row);
      remember(id, row);
      report.added++;
      report.changed = true;
    }
  } finally {
    await ledger.save();
  }
  if (conflict) report.warnings.push("Favoris : deux titres différents ont été conservés pour une même adresse.");
  if ([...ledger.current.keys()].some(ledger.blocked)) {
    report.warnings.push("Favoris retirés à distance : les copies présentes sur ce PC sont conservées hors synchronisation.");
  }
}

async function historySnapshot() {
  // Par défaut, le navigateur limite la recherche à 100 URL des dernières 24 h.
  const rows = new Map();
  const pageSize = 5000;
  const query = { text: "", startTime: 0, maxResults: pageSize };
  while (true) {
    const page = await chrome.history.search(query);
    let oldest = Infinity;
    for (const item of page) {
      const url = webUrl(item?.url);
      const lastVisitTime = Number.isFinite(item?.lastVisitTime) ? item.lastVisitTime : 0;
      if (url && !rows.has(url)) rows.set(url, { url, lastVisitTime });
      if (lastVisitTime > 0) oldest = Math.min(oldest, lastVisitTime);
    }
    if (page.length < query.maxResults) break;
    // Recouvrir la dernière milliseconde pour ne perdre aucune visite en cas
    // d'égalité. Agrandir la page si le navigateur renvoie les mêmes horodatages.
    const endTime = Math.floor(oldest) + 1;
    if (endTime < (query.endTime ?? Infinity)) {
      query.endTime = endTime;
      query.maxResults = pageSize;
    } else {
      if (query.maxResults >= 160000) throw new Error("Historique trop volumineux pour une lecture fiable.");
      query.maxResults *= 2;
    }
  }
  return [...rows.values()];
}

async function mergeHistory(items, report, provider, paired, changes) {
  const ledger = await incoming("history", provider, paired, await historySnapshot(), changes);
  const rows = items.map(item => ({url: webUrl(item?.url)})).filter(row => row.url);
  const remote = await indexed("history", rows);
  report.skipped += items.length - remote.size;
  let warned = false;
  try {
    for (const [id, row] of remote) {
      if (ledger.blocked(id) || ledger.current.has(id)) {
        report.skipped++;
        continue;
      }
      await chrome.history.addUrl(row);
      if (!warned) {
        report.warnings.push("RustChrome ajoute les pages manquantes à l’historique à la date d’import, sans reprendre les dates ni le nombre de visites.");
        warned = true;
      }
      ledger.current.set(id, row);
      report.added++;
      report.changed = true;
    }
  } finally {
    await ledger.save();
  }
  if ([...ledger.current.keys()].some(ledger.blocked)) {
    report.warnings.push("Historique retiré à distance : les visites présentes sur ce PC sont conservées hors synchronisation.");
  }
}

async function mergeRemoteList(items, report, extensions) {
  const storageKey = extensions ? "remoteExtensions" : "remoteTabs";
  const field = extensions ? "id" : "url";
  const parse = extensions ? extensionEntry : tabEntry;
  const localIds = extensions ? new Set((await chrome.management.getAll()).map(item => item.id)) : new Set();
  const previous = await readLocal(storageKey) ?? [];
  const combined = new Map();
  for (const entry of unique(Array.isArray(previous) ? previous : [], parse, field)) {
    if (!localIds.has(entry[field])) combined.set(entry[field], entry);
  }
  let added = 0;
  for (const item of items) {
    const entry = parse(item);
    if (!entry || localIds.has(entry[field]) || combined.has(entry[field])) {
      report.skipped++;
      continue;
    }
    combined.set(entry[field], entry);
    added++;
  }
  const next = [...combined.values()];
  // Le moteur peut trier les clés des objets lors de la sérialisation.
  const value = extensions ? "name" : "title";
  if (!Array.isArray(previous) || previous.length !== next.length ||
      next.some((row, i) => row[field] !== previous[i]?.[field] || row[value] !== previous[i]?.[value])) {
    await chrome.storage.local.set({ [storageKey]: next });
    report.changed = true;
    report.added += added;
  }
  if (extensions && next.length) {
    report.warnings.push("Extensions : les extensions absentes sont proposées pour réinstallation manuelle. Leurs données et autorisations restent locales.");
  }
}

const choices = {
  theme: ["auto", "dark", "light"],
  engine: ["Google", "Bing", "DuckDuckGo", "Qwant", "Ecosia", "Brave"],
  wallpaper: ["fjord", "aube", "nuit", "minimal"],
};

function preferences(value) {
  const result = {};
  if (!record(value)) return result;
  for (const [key, values] of Object.entries(choices)) {
    if (values.includes(value[key])) result[key] = value[key];
  }
  for (const key of ["showClock", "showShortcuts"]) {
    if (typeof value[key] === "boolean") result[key] = value[key];
  }
  if (Array.isArray(value.shortcuts)) {
    const shortcuts = value.shortcuts.map(item => {
      const url = webUrl(item?.url);
      if (!url || typeof item.title !== "string") return null;
      return { title: item.title, url };
    });
    // Une entrée invalide ne doit pas vider les raccourcis locaux.
    if (shortcuts.every(Boolean)) result.shortcuts = shortcuts;
  }
  return result;
}

async function mergeSettings(input, report) {
  const previous = await readLocal("preferences") ?? {};
  const settings = preferences(input);
  const keys = Object.keys(settings);
  const changed = keys.filter(key => JSON.stringify(previous[key]) !== JSON.stringify(settings[key]));
  report.skipped += Object.keys(input).length - changed.length;
  if (!changed.length) return;
  await chrome.storage.local.set({
    preferencesBeforeSync: previous,
    preferences: { ...previous, ...settings },
  });
  report.added += changed.length;
  report.changed = true;
}

async function snapshot(categories, provider, paired) {
  if (privateContext()) throw new Error("Synchronisation indisponible en navigation privée.");
  const data = {};
  for (const key of selected(categories)) {
    switch (key) {
      case "bookmarks": await outgoing(data, key, provider, paired, [...(await bookmarkSnapshot(provider !== "local")).rows.values()]); break;
      case "history": await outgoing(data, key, provider, paired, await historySnapshot()); break;
      case "tabs": data.tabs = unique(await chrome.tabs.query({}), tabEntry, "url"); break;
      case "extensions": data.extensions = unique(await chrome.management.getAll(), extensionEntry, "id"); break;
      case "settings": data.settings = preferences(await readLocal("preferences")); break;
    }
  }
  return data;
}

async function merge(data, categories, provider, paired) {
  const report = { added: 0, skipped: 0, warnings: [], changed: false };
  if (privateContext()) {
    report.warnings.push("Synchronisation indisponible en navigation privée.");
    return report;
  }
  for (const key of selected(categories)) {
    if (!available.includes(key)) {
      report.skipped++;
      const label = typeof key === "string" && Object.hasOwn(labels, key) ? labels[key] : "Catégorie inconnue";
      report.warnings.push(label + " : synchronisation indisponible via les API de l’extension.");
      continue;
    }
    if (!record(data)) continue;
    const changes = key === "history" || key === "bookmarks" ? data.changes?.[key] : undefined;
    if (!Object.hasOwn(data, key) && changes === undefined) continue;
    const input = Object.hasOwn(data, key) ? data[key] : [];
    if (!(key === "settings" ? record(input) : Array.isArray(input))) {
      report.skipped++;
      report.warnings.push(labels[key] + " : format invalide, données ignorées.");
      continue;
    }
    try {
      switch (key) {
        case "bookmarks": await mergeBookmarks(input, report, provider, paired, changes); break;
        case "history": await mergeHistory(input, report, provider, paired, changes); break;
        case "tabs": await mergeRemoteList(input, report, false); break;
        case "extensions": await mergeRemoteList(input, report, true); break;
        case "settings": await mergeSettings(input, report); break;
      }
    } catch {
      // Une erreur du navigateur peut contenir des URL privées. Le rapport reste
      // explicite sans les exposer et les autres catégories restent utilisables.
      report.warnings.push(labels[key] + " : import incomplet. Vérifiez les autorisations et l’espace disponible, puis réessayez.");
    }
  }
  return report;
}

// Deux événements du même service worker peuvent arriver avant que le premier
// import ait créé son dossier ou achevé son écriture dans le stockage local.
let pending = Promise.resolve();
function serial(action) {
  const run = pending.then(action);
  // Ne garder que la fin du travail, jamais le contenu du dernier envoi
  // dans le worker si le transfert échoue avant l'import correspondant.
  pending = run.then(() => {}, () => {});
  return run;
}

export async function collect(categories, provider = "local", paired = false) {
  return serial(() => snapshot(categories, provider, paired));
}

export async function apply(data, categories, provider = "local", paired = false) {
  return serial(() => merge(data, categories, provider, paired));
}
