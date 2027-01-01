import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { apply, available, collect, getRemoteTabs } from "../../extension/categories.js";

// Profils simulés en mémoire. Aucun exécutable ni profil de navigateur n'est utilisé.
const memberId = "a".repeat(32);
const otherId = "b".repeat(32);
const selfId = "p".repeat(32);
const folder = (id, title, children = []) => ({ id, title, children });
const example = { title: "Accueil", url: "https://example.com/" };
const invalidUrls = [
  "javascript:alert(0)", "chrome://history", "file:///C:/test", "data:text/html,test",
  "https://test:example@example.com/", "https://example.com/#access_token=example",
  "https://example.com/callback?code=example", "https://example.com/?%74oken=example",
  "https://example.com/#access_token=example?tab=about", "https://example.com/#/return?code=example?tab=about",
  "https://example.com/?clientSecret=example", "https://example.com/#/return?redirect_uri=example",
  "https://example.com/?code-challenge=example", "https://example.com/\nabc",
];

function profile() {
  const bar = folder("1", "Barre de favoris");
  const other = folder("2", "Autres favoris");
  const root = folder("0", "", [bar, other]);
  const store = {};
  const calls = [];
  const history = [];
  const tabs = [];
  const extensions = [];
  const find = (id, node = root, seen = new Set()) => {
    if (seen.has(node)) return;
    seen.add(node);
    if (node.id === id) return node;
    for (const child of node.children ?? []) {
      const result = find(id, child, seen);
      if (result) return result;
    }
  };
  let serial = 100;
  const api = {
    runtime: { id: selfId },
    extension: { inIncognitoContext: false },
    storage: {
      local: {
        async get(key) {
          calls.push("get:" + key);
          return { [key]: structuredClone(store[key]) };
        },
        async set(fields) {
          calls.push("set:" + Object.keys(fields).join(","));
          Object.assign(store, structuredClone(fields));
        },
      },
    },
    bookmarks: {
      async getTree() {
        calls.push("tree");
        return [structuredClone(root)];
      },
      async get(id) {
        return [structuredClone(find(id))];
      },
      async update(id, {title}) {
        const node = find(id);
        assert.ok(node.url);
        calls.push("rename");
        node.title = title;
        return structuredClone(node);
      },
      async create({ parentId, title, url }) {
        const id = String(serial++);
        const entry = url ? { id, title, url } : folder(id, title);
        find(parentId).children.push(entry);
        calls.push("bookmark:" + title);
        return structuredClone(entry);
      },
    },
    history: {
      async search({ text, startTime, endTime = Infinity, maxResults }) {
        calls.push("search");
        assert.equal(text, "");
        assert.equal(startTime, 0);
        return history.filter(row => row.lastVisitTime < endTime)
          .sort((a, b) => b.lastVisitTime - a.lastVisitTime).slice(0, maxResults);
      },
      async addUrl({ url }) {
        calls.push("visit");
        history.push({ url, lastVisitTime: Date.now() });
      },
    },
    tabs: { async query() { calls.push("tabs"); return structuredClone(tabs); } },
    management: { async getAll() { calls.push("extensions"); return structuredClone(extensions); } },
  };
  globalThis.chrome = api;
  return { api, bar, other, store, calls, history, tabs, extensions };
}

afterEach(() => { delete globalThis.chrome; });

test("Sélection stricte, sans lecture des catégories désactivées ni des secrets", async () => {
  const { calls, tabs } = profile();
  tabs.push(example);
  assert.deepEqual(available, ["bookmarks", "history", "extensions", "settings", "tabs"]);
  const requested = ["tabs", "tabs", "passwords", "autofill", "__proto__"];
  assert.deepEqual(await collect(requested), { tabs: [example] });
  assert.deepEqual(calls, ["tabs"]);
  const report = await apply({ bookmarks: [example], settings: { theme: "light" } }, requested);
  assert.equal(report.skipped, 3);
  assert.equal(report.warnings.length, 3);
  assert.equal(report.changed, false);
  assert.deepEqual(calls, ["tabs"]);
});

test("Deux profils, dossiers vides, aller-retour et réimport concurrent sans doublons", async () => {
  const left = profile();
  left.bar.children.push(folder("3", "Voyages", [
    { id: "4", ...example }, { id: "5", ...example, title: "Autre titre" }, folder("6", "☀ / Été"),
  ]));
  left.other.children.push({ id: "7", title: "Privé", url: "chrome://bookmarks/" });
  left.other.children.push({ ...folder("8", "Géré", [{ id: "9", ...example }]), unmodifiable: "managed" });
  const data = await collect(["bookmarks"]);
  assert.deepEqual(data.bookmarks, [
    { path: ["Barre de favoris", "Voyages"], ...example },
    { path: ["Barre de favoris", "Voyages"], title: "☀ / Été" },
  ]);
  const right = profile();
  const [first, second] = await Promise.all([apply(data, ["bookmarks"]), apply(data, ["bookmarks"])]);
  assert.deepEqual(first, { added: 2, skipped: 0, changed: true, warnings: [] });
  assert.deepEqual(second, { added: 0, skipped: 2, changed: false, warnings: [] });
  assert.equal(right.other.children.length, 1);
  assert.equal(right.other.children[0].title, "RustChrome");
  const returned = await collect(["bookmarks"]);
  assert.deepEqual(returned, data);
  globalThis.chrome = left.api;
  assert.equal((await apply(returned, ["bookmarks"])).changed, false);
  assert.equal(left.other.children.length, 2);
});

test("Le dossier RustChrome de l'utilisateur reste intact et les cycles sont interrompus", async () => {
  const { bar, other } = profile();
  const custom = folder("7", "RustChrome");
  bar.children.push(custom);
  custom.children.push(bar);
  const bookmarks = [{ path: ["RustChrome"], ...example }, { path: [], title: "Nouveau" }];
  const first = await apply({ bookmarks }, ["bookmarks"]);
  assert.equal(first.added, 2);
  assert.equal(custom.children.length, 1);
  assert.equal(other.children[0].children[0].title, "RustChrome");
  assert.deepEqual((await collect(["bookmarks"])).bookmarks, bookmarks);
});

test("Un favori renommé et les entrées mal formées ne créent pas de doublon", async () => {
  const { bar, other } = profile();
  bar.children.push({ id: "3", ...example });
  const bookmarks = [
    { path: [bar.title], title: "Renommé", url: "https://example.com" },
    { path: "Barre", ...example }, { path: [null], ...example },
    { path: Array(201).fill("a"), ...example }, ...invalidUrls.map(url => ({ path: [], title: "", url })),
  ];
  assert.deepEqual(await apply({ bookmarks }, ["bookmarks"]),
    { added: 0, skipped: bookmarks.length, changed: false, warnings: [] });
  assert.equal(other.children.length, 0);
});

test("Historique paginé, dates ex æquo et réimport idempotent sans nouvelle visite", async () => {
  const { history, calls } = profile();
  for (let i = 0; i < 5010; i++) history.push({ url: "https://example.com/" + i, lastVisitTime: i < 40 ? 1 : i });
  const data = await collect(["history"]);
  assert.equal(data.history.length, 5010);
  assert.equal(calls.filter(item => item === "search").length, 2);
  const incoming = [data.history[0], example, example, ...invalidUrls.map(url => ({ url }))];
  const report = await apply({ history: incoming }, ["history"]);
  assert.equal(report.added, 1);
  assert.equal(report.skipped, incoming.length - 1);
  assert.match(report.warnings[0], /date d’import/);
  assert.equal((await apply({ history: incoming }, ["history"])).changed, false);
  assert.equal(calls.filter(item => item === "visit").length, 1);
});

test("Seuls les onglets Web ordinaires sont proposés à la réouverture", async () => {
  const { tabs, store } = profile();
  tabs.push(example, example, { url: "https://private.example.com", incognito: true },
    ...invalidUrls.map(url => ({ url })));
  assert.deepEqual(await collect(["tabs"]), { tabs: [example] });
  const report = await apply({ tabs }, ["tabs"]);
  assert.equal(report.added, 1);
  assert.deepEqual(store.remoteTabs, [example]);
  assert.deepEqual(await getRemoteTabs(), [example]);
  assert.equal((await apply({ tabs }, ["tabs"])).changed, false);
  assert.equal(tabs.length, invalidUrls.length + 3);
});

test("Extensions normales uniquement, file manuelle sans réinstallation automatique", async () => {
  const { extensions, store } = profile();
  const member = { name: "Exemple", id: memberId };
  const other = { name: "Lecture", id: otherId };
  extensions.push({ ...member, type: "extension", installType: "normal" }, { id: selfId, name: "RustChrome" },
    { ...other, installType: "development" }, { ...other, installType: "admin" }, { ...other, type: "theme" });
  assert.deepEqual(await collect(["extensions"]), { extensions: [member] });
  extensions.splice(2);
  const data = { extensions: [member, other, other, { id: "../invalid", name: "test" }] };
  const first = await apply(data, ["extensions"]);
  assert.equal(first.added, 1);
  assert.match(first.warnings[0], /manuelle/);
  assert.deepEqual(store.remoteExtensions, [other]);
  // Le stockage de Le moteur peut trier les clés des objets.
  store.remoteExtensions = [{ id: other.id, name: other.name }];
  assert.equal((await apply(data, ["extensions"])).changed, false);
  extensions.push(other);
  assert.equal((await apply(data, ["extensions"])).changed, true);
  assert.deepEqual(store.remoteExtensions, []);
});

test("Réglages RustChrome, copie locale antérieure et conservation des clés privées", async () => {
  const { store } = profile();
  const safe = { theme: "dark", wallpaper: "fjord", showClock: false, engine: "Qwant",
    showShortcuts: true, shortcuts: [example] };
  const before = { ...safe, localOnly: true };
  store.preferences = before;
  assert.deepEqual(await collect(["settings"]), { settings: safe });
  const data = { settings: { theme: "light", showClock: true, wallpaper: "external",
    shortcuts: [{ title: "test", url: "javascript:void(0)" }], engine: "Unknown", localOnly: false } };
  const first = await apply(data, ["settings"]);
  assert.equal(first.added, 2);
  assert.deepEqual(store.preferencesBeforeSync, before);
  assert.deepEqual(store.preferences, { ...before, theme: "light", showClock: true });
  assert.equal((await apply(data, ["settings"])).changed, false);
  assert.deepEqual(store.preferencesBeforeSync, before);
});

test("Les contextes privés n'importent et n'exportent rien", async () => {
  const { api, calls } = profile();
  api.extension.inIncognitoContext = true;
  await assert.rejects(collect(available), /privée/);
  assert.equal((await apply({ history: [example] }, available)).changed, false);
  assert.deepEqual(await getRemoteTabs(), []);
  assert.deepEqual(calls, []);
});

test("Une erreur locale ne révèle pas son URL et ne bloque pas les autres catégories", async () => {
  const { api, store } = profile();
  api.history.search = async () => { throw new Error("URL privée https://example.com/"); };
  const report = await apply({ history: [example], bookmarks: {}, tabs: [example] }, available);
  assert.equal(report.warnings.length, 2);
  assert.doesNotMatch(JSON.stringify(report.warnings), /example.com/);
  assert.equal(report.added, 1);
  assert.deepEqual(store.remoteTabs, [example]);
});

test("Un espace local saturé ne multiplie pas les dossiers RustChrome", async () => {
  const { api, other } = profile();
  const save = api.storage.local.set;
  api.storage.local.set = async () => { throw new Error("Quota"); };
  api.bookmarks.remove = async id => {
    const node = other.children.at(-1);
    assert.equal(node.id, id);
    assert.equal(node.title, "RustChrome");
    assert.deepEqual(node.children, []);
    other.children.pop();
  };
  const data = { bookmarks: [{ path: [], ...example }] };
  const failed = await apply(data, ["bookmarks"]);
  assert.equal(failed.added, 0);
  assert.equal(failed.changed, false);
  assert.equal(failed.warnings.length, 1);
  assert.deepEqual(other.children, []);
  api.storage.local.set = save;
  const retry = await apply(data, ["bookmarks"]);
  assert.equal(retry.added, 1);
  assert.equal(other.children.length, 1);
});

// Simulation du contrat de sync.rs, indépendante du code de l'extension. Seul
// l'état du dernier envoi est retenu par appareil et catégorie. Aucune URL
// supprimée n'entre dans la table des retraits, même dans cette simulation.
const sha = value => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
const fingerprint = (key, row) => key === "history" ? sha([row.url]) : sha([row.path, row.url ?? null, row.title]);
const use = device => { globalThis.chrome = device.api; };
const synced = ["bookmarks", "history"];
const visit = {url: "https://example.org/secret-de-test", lastVisitTime: 123};
const link = {url: "https://example.com/ressource", title: "L’été à Béziers"};
const importedBar = device => device.other.children[0].children[0];
function server() {
  const devices = new Map();
  const markers = {bookmarks: new Set(), history: new Set()};
  return async (device, categories = synced) => {
    use(device);
    const sent = await collect(categories, "google");
    const answer = {changes: {}};
    const current = devices.get(device) ?? {};
    devices.set(device, current);
    for (const key of categories) {
      for (const id of sent.changes?.[key] ?? []) markers[key].add(id);
      for (const id of sent.restored?.[key] ?? []) markers[key].delete(id);
      current[key] = structuredClone(sent[key]);
      const peers = new Map();
      for (const [other, content] of devices) {
        if (!(key in content)) continue;
        content[key] = content[key].filter(row => !markers[key].has(fingerprint(key, row)));
        if (other !== device) for (const row of content[key]) peers.set(fingerprint(key, row), row);
      }
      answer[key] = [...peers.values()];
      answer.changes[key] = [...markers[key]];
    }
    return {sent, answer, report: await apply(answer, categories, "google")};
  };
}

test("Deux PC • renommer le favori importé met à jour le bon titre, y compris après un nouvel échange", async () => {
  const a = profile(), b = profile(), exchange = server();
  a.bar.children.push({id: "3", ...link});
  a.other.children.push({id: "4", ...link});
  await exchange(a);
  await exchange(b);
  importedBar(b).children[0].title = "Nouveau nom";
  const {sent} = await exchange(b);
  assert.deepEqual(sent.changes.bookmarks, [sha([[a.bar.title], link.url, link.title])]);
  assert.equal((await exchange(a)).report.changed, true);
  assert.equal(a.bar.children[0].title, "Nouveau nom");
  assert.equal(a.other.children[0].title, link.title);
  assert.equal(a.bar.children.length, 1);
  assert.equal((await exchange(b)).report.changed, false);
  assert.equal((await exchange(a)).report.changed, false);
  assert.equal(a.calls.filter(op => op === "rename").length, 1);
});

test("Deux PC • des renommages concurrents gardent les deux versions sans recréer l’ancienne", async () => {
  const a = profile(), b = profile(), exchange = server();
  a.bar.children.push({id: "3", ...link});
  await exchange(a);
  await exchange(b);
  a.bar.children[0].title = "Version A";
  importedBar(b).children[0].title = "Version B";
  await exchange(a);
  const conflict = await exchange(b);
  assert.match(conflict.report.warnings.join(" "), /deux titres/);
  await exchange(a);
  for (const device of [a, b]) {
    const {sent, report} = await exchange(device);
    assert.deepEqual(sent.bookmarks.map(row => row.title).sort(), ["Version A", "Version B"]);
    assert.equal(report.changed, false);
    assert.equal(device.calls.includes("rename"), false);
  }
});

test("Deux PC • retirer des données juste après le premier import empêche leur retour même après une panne", async () => {
  const a = profile(), b = profile(), exchange = server();
  a.bar.children.push({id: "3", ...link});
  a.history.push(visit);
  await exchange(a);
  const previous = await exchange(b);
  importedBar(b).children.length = 0;
  b.history.length = 0;
  // La première collecte n'atteint jamais le serveur.
  const failed = await collect(synced, "google");
  assert.deepEqual(failed.changes, {
    history: [sha([visit.url])], bookmarks: [sha([[a.bar.title], link.url, link.title])],
  });
  assert.equal((await apply(previous.answer, synced, "google")).changed, false);
  assert.equal(b.history.length, 0);
  assert.equal(importedBar(b).children.length, 0);
  const retried = await exchange(b);
  assert.deepEqual(retried.sent.changes, failed.changes);
  for (const text of [visit.url, link.url, link.title]) {
    assert.equal(JSON.stringify([b.store, retried]).includes(text), false);
  }
  const stale = await exchange(a);
  assert.match(stale.report.warnings.join(" "), /hors synchronisation/);
  assert.equal(a.bar.children[0].url, link.url);
  assert.equal(a.history[0].url, visit.url);
  const quiet = await exchange(a);
  assert.equal(quiet.sent.bookmarks.some(row => row.url === link.url), false);
  assert.deepEqual(quiet.sent.history, []);
  assert.equal(quiet.sent.restored, undefined);
  assert.equal((await exchange(b)).report.changed, false);
  assert.equal(b.history.length, 0);
  assert.equal(importedBar(b).children.length, 0);
});

test("Une suppression survenue pendant le transfert bloque aussi la réponse en cours", async () => {
  const a = profile();
  a.history.push(visit);
  const initial = await collect(["history"], "google");
  a.history.pop();
  const result = await apply({...initial, changes: {history: []}}, ["history"], "google");
  assert.equal(result.changed, false);
  assert.equal(a.history.length, 0);
  assert.deepEqual((await collect(["history"], "google")).changes.history, [sha([visit.url])]);
});

test("Deux PC • revisiter une adresse après retrait lève le marqueur une seule fois", async () => {
  const a = profile(), b = profile(), exchange = server();
  a.history.push(visit);
  await exchange(a);
  await exchange(b);
  b.history.pop();
  await exchange(b);
  await exchange(a);
  b.history.push({...visit, lastVisitTime: 456});
  const {sent, answer} = await exchange(b);
  assert.deepEqual(sent.restored.history, [sha([visit.url])]);
  assert.deepEqual(answer.changes.history, []);
  assert.equal((await exchange(b)).sent.restored, undefined);
  assert.equal((await exchange(a)).report.changed, false);
  assert.equal((await exchange(a)).sent.history.length, 1);
  assert.equal(a.history.length, 1);
});

test("Une restauration sans accusé de réception ne peut pas annuler un retrait plus récent", async () => {
  const a = profile(), categories = ["history"], marker = sha([visit.url]);
  await apply({changes: {history: [marker]}}, categories, "google");
  a.history.push(visit);
  assert.deepEqual((await collect(categories, "google")).restored.history, [marker]);
  a.history.pop();
  const newer = await collect(categories, "google");
  assert.deepEqual(newer, {history: [], changes: {history: [marker]}});
  await apply({changes: {history: []}, history: [visit]}, categories, "google");
  assert.equal(a.history.length, 0);
});

test("Profils non associés • les retraits restent isolés par fournisseur, dossier et catégorie", async () => {
  const a = profile();
  a.history.push(visit);
  await collect(["history"], "google");
  await apply({changes: {history: [sha([visit.url])] }}, ["history"], "google");
  assert.deepEqual((await collect(["history"], "google")).history, []);
  for (const name of ["microsoft", "folder_une-liaison", "folder_autre", "folder2"]) {
    assert.deepEqual(await collect(["history"], name), {history: [visit]});
  }
  const saved = structuredClone(a.store);
  await apply({changes: {history: []}}, ["tabs"], "google");
  assert.deepEqual(a.store, saved);
});

test("Profils associés • le relais transmet le retrait une fois sans propager une restauration involontaire", async () => {
  const a = profile();
  a.history.push(visit);
  const marker = sha([visit.url]);
  await collect(["history"], "google");
  const response = {history: [], changes: {history: [marker]}};
  await apply(response, ["history"], "google", true);
  assert.deepEqual(await collect(["history"], "microsoft", true), response);
  await apply(response, ["history"], "microsoft", true);
  await apply(response, ["history"], "google", true);
  assert.deepEqual(await collect(["history"], "google", true), {history: []});
  assert.deepEqual(await collect(["history"], "microsoft", true), {history: []});
  assert.equal(a.history.length, 1);
});

test("Deux dossiers • relais limité à la liaison active, dissociation avant l’envoi et réactivation", async () => {
  const a = profile();
  a.history.push(visit);
  const marker = sha([visit.url]);
  const first = "folder_aaa", second = "folder2_bbb", cat = ["history"];
  const empty = {history: [], changes: {history: []}};
  const response = {history: [], changes: {history: [marker]}};
  await collect(cat, first, second);
  await apply(response, cat, first, second);
  assert.deepEqual(await collect(cat, second, first), response);
  assert.deepEqual(await collect(cat, second, false), {history: [visit]});
  assert.deepEqual(await collect(cat, second, "folder_other"), {history: [visit]});
  await apply(response, cat, second, first);
  assert.deepEqual(await collect(cat, second, first), {history: []});
  await apply(empty, cat, first, second);
  assert.deepEqual(await collect(cat, second, first), {
    history: [visit], restored: {history: [marker]},
  });
  await apply(empty, cat, second, first);
  assert.deepEqual(await collect(cat, first, second), {history: [visit]});
  assert.deepEqual(await collect(cat, second, first), {history: [visit]});
});

test("Un retrait mal formé ne déclenche ni import ni suppression", async () => {
  const a = profile();
  const report = await apply({history: [visit], changes: {history: ["invalid"]}}, ["history"], "google");
  assert.equal(report.changed, false);
  assert.match(report.warnings.join(" "), /incomplet/);
  assert.deepEqual(a.history, []);
  assert.deepEqual(a.store, {});
});

test("Aucune réécriture des journaux inchangés, sauvegarde des retraits et des ajouts effectifs", async () => {
  const a = profile(), exchange = server();
  a.history.push(visit);
  a.bar.children.push({id:"3", ...link});
  await exchange(a);
  const writes = () => a.calls.filter(s => s.startsWith("set:sillage.revisions."));
  a.calls.length = 0;
  await exchange(a);
  assert.deepEqual(writes(), []);
  a.history.pop();
  const {sent} = await exchange(a);
  assert.deepEqual(sent.changes.history, [sha([visit.url])]);
  // Retrait local puis accusé de réception, sans écriture de favoris.
  assert.deepEqual(writes(), Array(2).fill("set:sillage.revisions.history.google"));
  a.calls.length = 0;
  await exchange(a);
  assert.deepEqual(writes(), []);
  const other = {url:"https://example.test/other"};
  const report = await apply({history:[other]}, ["history"], "google");
  assert.equal(report.added, 1);
  assert.deepEqual(writes(), ["set:sillage.revisions.history.google"]);
  assert.deepEqual(a.store["sillage.revisions.history.google"].seen, [sha([other.url])]);
});

test("Un changement de titre à nombre de favoris constant est écrit et une erreur reste récupérable", async () => {
  const a = profile();
  a.bar.children.push({id:"3", ...link});
  await collect(["bookmarks"], "google");
  const prior = structuredClone(a.store);
  const save = a.api.storage.local.set;
  a.api.storage.local.set = async () => { throw Error("Quota"); };
  await collect(["bookmarks"], "google");
  a.bar.children[0].title = "Renommé";
  await assert.rejects(collect(["bookmarks"], "google"), /Quota/);
  assert.deepEqual(a.store, prior);
  a.api.storage.local.set = save;
  const retried = await collect(["bookmarks"], "google");
  assert.deepEqual(retried.changes.bookmarks, [sha([[a.bar.title], link.url, link.title])]);
  assert.deepEqual(a.store["sillage.revisions.bookmarks.google"].seen, [sha([[a.bar.title], link.url, "Renommé"])]);
});
