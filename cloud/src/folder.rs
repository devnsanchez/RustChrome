//! A user-selected directory. Each write creates an immutable encrypted file.
//! Synchronization tools can replicate different branches in either order. If
//! two writers choose the same sequence, neither file is replaced or preferred.
use crate::{
    Provider, Result, change_digest, error,
    remote::{CONFLICT, read_limited},
    required,
    vault::{self, Checkpoint, Key, LIMIT, Vault},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::Write,
    path::{Component, Path, PathBuf, Prefix},
};

const DIR: &str = "Sillage-Sync";
const INVALID: &str =
    "Dossier RustChrome indisponible ou incomplet. Vérifiez la synchronisation du dossier.";
const PICK: &str = "Choisissez un dossier local existant, distinct des données du navigateur.";
const DETACHED: &str = "Choisissez d’abord le dossier de synchronisation.";
const BRANCH: &str = "Deux versions concurrentes du dossier ont été détectées. Les copies chiffrées sont conservées. Arrêtez la synchronisation et vérifiez les deux versions.";
const KEY: &str = "Importez la clé de récupération fournie par le premier PC.";

fn local_path(path: &Path) -> bool {
    matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        && path.is_absolute()
        && path.parent().is_some()
        && path.to_str().is_some()
}

fn directory(root: &Path, chosen: &Path) -> Result<PathBuf> {
    if !local_path(chosen) {
        return Err(error(PICK));
    }
    let path = fs::canonicalize(chosen).map_err(|_| error(PICK))?;
    let app = fs::canonicalize(root).map_err(|_| error(INVALID))?;
    let app = app.as_os_str().to_string_lossy().to_lowercase();
    let lower = path.as_os_str().to_string_lossy().to_lowercase();
    if !local_path(&path) || !path.is_dir() || Path::new(&lower).starts_with(&app) {
        return Err(error(PICK));
    }
    let path = if path
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case(DIR))
    {
        path
    } else {
        path.join(DIR)
    };
    Ok(path)
}

#[derive(Clone, PartialEq, Eq)]
struct Head {
    sequence: u64,
    hash: String,
}

impl Head {
    fn filename(&self) -> String {
        format!("{:016}.{}.sillage", self.sequence, self.hash)
    }
    fn parse(name: &str) -> Result<Self> {
        let (seq, hash) = name
            .strip_suffix(".sillage")
            .and_then(|s| s.split_once('.'))
            .ok_or_else(|| error(BRANCH))?;
        if seq.len() != 16
            || !seq.bytes().all(|c| c.is_ascii_digit())
            || hash.len() != 64
            || !hash
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        {
            return Err(error(BRANCH));
        }
        let sequence = seq.parse().map_err(|_| error(INVALID))?;
        if sequence == 0 {
            return Err(error(INVALID));
        }
        Ok(Self {
            sequence,
            hash: hash.into(),
        })
    }
    fn read(&self, dir: &Path) -> Result<Vec<u8>> {
        let path = dir.join(self.filename());
        let info = fs::symlink_metadata(&path).map_err(|_| error(INVALID))?;
        if !info.is_file()
            || info.len() > LIMIT as u64
            || info.len() < 36
            || fs::canonicalize(&path).ok().as_ref() != Some(&path)
        {
            return Err(error(INVALID));
        }
        let bytes = read_limited(File::open(&path).map_err(|_| error(INVALID))?, LIMIT)?;
        if change_digest(&bytes) != self.hash {
            return Err(error(INVALID));
        }
        Ok(bytes)
    }

    fn append(dir: &Path, sequence: u64, bytes: &[u8]) -> Result<Self> {
        if !(1..=9_999_999_999_999_999).contains(&sequence) {
            return Err(error(INVALID));
        }
        let head = Self {
            sequence,
            hash: change_digest(bytes),
        };
        let mut file = tempfile::Builder::new()
            .prefix("Sillage-")
            .suffix(".tmp")
            .tempfile_in(dir)
            .map_err(|_| error(INVALID))?;
        file.write_all(bytes)
            .and_then(|_| file.as_file().sync_all())
            .map_err(|_| error(INVALID))?;
        file.persist_noclobber(dir.join(head.filename()))
            .map_err(|_| error(CONFLICT))?;
        Ok(head)
    }
}

fn versions(path: &Path) -> Result<BTreeMap<u64, Head>> {
    if fs::canonicalize(path).ok().as_deref() != Some(path) {
        return Err(error(INVALID));
    }
    let mut list = BTreeMap::new();
    for file in fs::read_dir(path).map_err(|_| error(INVALID))? {
        let file = file.map_err(|_| error(INVALID))?;
        let name = file.file_name();
        let name = name.to_str().ok_or_else(|| error(INVALID))?;
        if !name.to_ascii_lowercase().contains(".sillage") {
            continue;
        }
        let head = Head::parse(name)?;
        if list.insert(head.sequence, head).is_some() {
            return Err(error(BRANCH));
        }
    }
    Ok(list)
}

struct Folder {
    path: PathBuf,
    binding: String,
}

// A replicated directory does not guarantee delivery order. Retain the last
// sequence observed from each writer *inside* the authenticated ciphertext.
// This also catches a late fork whose matching local file has been pruned.
#[derive(Serialize, Deserialize)]
struct Snapshot {
    writer: String,
    seen: BTreeMap<String, u64>,
    data: Value,
}

impl Snapshot {
    fn seed() -> Self {
        Self {
            writer: "initial".into(),
            seen: BTreeMap::from([("initial".into(), 1)]),
            data: json!({"format":1,"devices":{}}),
        }
    }

    fn seal(&self, key: &Key) -> Result<Vec<u8>> {
        let value = serde_json::to_value(self).map_err(|_| error(INVALID))?;
        vault::seal(&value, key, Provider::Folder)
    }

    fn load(dir: &Path, head: &Head, key: &Key) -> Result<Self> {
        let bytes = head.read(dir)?;
        let value = vault::unseal(&bytes, key, Provider::Folder)?;
        let snapshot: Self = serde_json::from_value(value).map_err(|_| error(INVALID))?;
        if snapshot.seen.get(&snapshot.writer) != Some(&head.sequence)
            || snapshot.seen.values().any(|&v| v == 0 || v > head.sequence)
            || snapshot.seen.get("initial") != Some(&1)
            || snapshot.data.is_null()
        {
            return Err(error(INVALID));
        }
        Ok(snapshot)
    }

    fn includes(&self, writer: &str, sequence: u64) -> bool {
        self.seen.get(writer).is_some_and(|&n| n >= sequence)
    }
}

struct Replica {
    files: BTreeMap<u64, Head>,
    head: Head,
    snapshot: Snapshot,
}

impl Replica {
    fn remember(&self, keys: &mut Vault) -> Result<()> {
        if keys
            .state
            .checkpoint
            .as_ref()
            .is_some_and(|v| v.hash == self.head.hash)
        {
            return Ok(());
        }
        keys.state.checkpoint = Some(Checkpoint {
            writer: self.snapshot.writer.clone(),
            sequence: self.head.sequence,
            hash: self.head.hash.clone(),
        });
        keys.save()
    }
}

impl Folder {
    fn open(&self, keys: &Vault) -> Result<Replica> {
        let key = keys.state.key.as_ref().ok_or_else(|| error(KEY))?;
        let files = versions(&self.path)?;
        if files.get(&1).map(|h| &h.hash) != Some(&self.binding) {
            return Err(error(INVALID));
        }
        let head = files
            .values()
            .next_back()
            .ok_or_else(|| error(INVALID))?
            .clone();
        let snapshot = Snapshot::load(&self.path, &head, key)?;
        if let Some(known) = &keys.state.checkpoint
            && (!snapshot.includes(&known.writer, known.sequence)
                || (known.sequence == head.sequence && known.hash != head.hash))
        {
            return Err(error(
                "Ce dossier a reculé ou divergé. Attendez la copie complète avant de réessayer.",
            ));
        }
        for (_, prior) in files.range(..head.sequence) {
            let previous = Snapshot::load(&self.path, prior, key)?;
            if previous
                .seen
                .iter()
                .any(|(writer, &seq)| !snapshot.includes(writer, seq))
            {
                return Err(error(BRANCH));
            }
        }
        if versions(&self.path)? != files {
            return Err(error(CONFLICT));
        }
        Ok(Replica {
            files,
            head,
            snapshot,
        })
    }

    fn exchange(&self, profile: &str, cmd: &Value, keys: &mut Vault) -> Result<Value> {
        let mut replica = self.open(keys)?;
        replica.remember(keys)?;
        if cmd["op"] == "pull" {
            return Ok(json!({"data":replica.snapshot.data,"version":replica.head.hash}));
        }
        if cmd["version"] != replica.head.hash {
            return Err(error(CONFLICT));
        }
        if cmd["data"].is_null() {
            return Err(error("Document manquant."));
        }
        if cmd["data"] == replica.snapshot.data {
            return Ok(json!({"version":replica.head.hash}));
        }
        let sequence = replica.head.sequence + 1;
        let writer = change_digest(format!("Sillage-writer:{profile}:{}", self.binding).as_bytes());
        replica.snapshot.seen.insert(writer.clone(), sequence);
        replica.snapshot.writer = writer;
        replica.snapshot.data = cmd["data"].clone();
        let bytes = replica
            .snapshot
            .seal(keys.state.key.as_ref().ok_or_else(|| error(KEY))?)?;
        if versions(&self.path)? != replica.files {
            return Err(error(CONFLICT));
        }
        let next = Head::append(&self.path, sequence, &bytes)?;
        let mut committed = replica.files.clone();
        committed.insert(sequence, next.clone());
        if next.read(&self.path)? != bytes || versions(&self.path)? != committed {
            return Err(error(CONFLICT));
        }
        replica.head = next;
        replica.remember(keys)?;
        // Keep the empty seed plus the last three encrypted revisions. Only
        // retire acknowledged ancestors already authenticated by open().
        for old in replica
            .files
            .values()
            .filter(|h| h.sequence > 1 && h.sequence + 3 <= sequence)
        {
            if old.read(&self.path).is_ok() {
                let _ = fs::remove_file(self.path.join(old.filename()));
            }
        }
        Ok(json!({"version":replica.head.hash}))
    }
}

fn keys(root: &Path, profile: &str, binding: &str) -> Result<Vault> {
    let name = change_digest(format!("Sillage-folder-key:{profile}:{binding}").as_bytes());
    Vault::acquire(root, Provider::Folder, &format!("key-{name}"))
}

fn disconnected() -> Value {
    json!({"configured":true,"connected":false,"hasKey":false,"needsKey":false,"folderName":null,"binding":null})
}
fn connected(folder: &Folder, keys: &Vault) -> Value {
    let name = folder
        .path
        .parent()
        .and_then(Path::file_name)
        .and_then(|s| s.to_str())
        .unwrap_or(DIR);
    json!({"configured":true,"connected":true,"hasKey":keys.state.key.is_some(),"needsKey":keys.state.key.is_none(),"folderName":name,"binding":folder.binding})
}

/// Native-only handoff from the Windows folder picker. A path is never
/// accepted by the JSON protocol, including for automatic sync.
pub fn bind_selected_folder(
    root: &Path,
    profile: &str,
    provider: &str,
    selection: &Path,
) -> Result<Value> {
    if !matches!(provider, "folder" | "folder2") {
        return Err(error(INVALID));
    }
    // Both bindings are locked in the same order during the choice. Two settings
    // pages cannot accidentally select the same account at the same time.
    let first = Vault::acquire(root, Provider::Folder, profile)?;
    let second = Vault::acquire(root, Provider::Folder, &format!("b-{profile}"))?;
    let (mut slot, other) = if provider == "folder" {
        (first, second)
    } else {
        (second, first)
    };
    let path = directory(root, selection)?;
    let duplicate = "Ce dossier est déjà associé à l’autre emplacement du profil.";
    if other
        .state
        .folder_path
        .as_deref()
        .is_some_and(|p| Path::new(p) == path)
    {
        return Err(error(duplicate));
    }
    let fresh = match fs::create_dir(&path) {
        Ok(()) => true,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => false,
        _ => return Err(error(PICK)),
    };
    let files = versions(&path)?;
    let binding = if fresh
        || (files.is_empty()
            && fs::read_dir(&path)
                .map_err(|_| error(INVALID))?
                .next()
                .is_none())
    {
        if !files.is_empty() {
            return Err(error(CONFLICT));
        }
        let key = vault::random()?;
        let seed = Snapshot::seed().seal(&key)?;
        // Persist the key before publishing the first file. If the machine
        // stops here, choosing this directory again can still recover it.
        let binding = change_digest(&seed);
        let mut local = keys(root, profile, &binding)?;
        local.state.key = Some(key);
        local.save()?;
        Head::append(&path, 1, &seed)?;
        binding
    } else {
        let seed = files.get(&1).ok_or_else(|| error(INVALID))?;
        seed.read(&path)?;
        seed.hash.clone()
    };
    if other.state.binding.as_ref() == Some(&binding) {
        return Err(error(duplicate));
    }
    let folder = Folder { path, binding };
    let mut keys = keys(root, profile, &folder.binding)?;
    if keys.state.key.is_some() {
        folder.open(&keys)?.remember(&mut keys)?;
    }
    slot.state.folder_path = Some(folder.path.to_str().ok_or_else(|| error(PICK))?.into());
    slot.state.binding = Some(folder.binding.clone());
    slot.save()?;
    Ok(connected(&folder, &keys))
}

pub fn handle(root: &Path, profile: &str, op: &str, command: &Value) -> Result<Value> {
    if op == "connect" {
        if command.get("path").is_some() || command.get("folder").is_some() {
            return Err(error(PICK));
        }
        let selection = rfd::FileDialog::new()
            .set_title("RustChrome • Choisissez le dossier de synchronisation")
            .pick_folder()
            .ok_or_else(|| error("Sélection du dossier annulée."))?;
        return bind_selected_folder(root, profile, required(command, "provider")?, &selection);
    }
    let slot_name = if command["provider"] == "folder2" {
        format!("b-{profile}")
    } else {
        profile.to_owned()
    };
    let mut slot = Vault::acquire(root, Provider::Folder, &slot_name)?;
    if op == "disconnect" {
        slot.state.folder_path = None;
        slot.state.binding = None;
        slot.save()?;
        return Ok(disconnected());
    }
    let (Some(path), Some(id)) = (&slot.state.folder_path, &slot.state.binding) else {
        return if op == "status" {
            Ok(disconnected())
        } else {
            Err(error(DETACHED))
        };
    };
    let folder = Folder {
        path: PathBuf::from(path),
        binding: id.clone(),
    };
    if command.get("binding").is_some_and(|v| v != id) {
        return Err(error(
            "Le dossier a changé. Vérifiez les catégories choisies.",
        ));
    }
    let mut keys = keys(root, profile, id)?;
    match op {
        "status" => Ok(connected(&folder, &keys)),
        "recovery" => {
            Ok(json!({"key":vault::recovery(keys.state.key.as_ref().ok_or_else(||error(KEY))?)}))
        }
        "restore" => {
            let key = vault::parse_recovery(required(command, "key")?)?;
            keys.state.key = Some(key);
            folder.open(&keys)?.remember(&mut keys)?;
            Ok(connected(&folder, &keys))
        }
        "pull" | "push" => folder.exchange(profile, command, &mut keys),
        _ => Err(error("Commande de synchronisation inconnue.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(root: &Path, profile: &str, provider: &str, mut cmd: Value) -> Result<Value> {
        cmd["profile"] = json!(profile);
        cmd["provider"] = json!(provider);
        crate::handle(root, &cmd)
    }

    #[test]
    fn slots_reject_duplicates_injection_and_old_preferences() {
        let temp = tempfile::tempdir().unwrap();
        let app = temp.path().join("app");
        let one = temp.path().join("Dossier un");
        let two = temp.path().join("Dossier deux");
        let third = temp.path().join("Autre");
        for dir in [&one, &two, &third] {
            fs::create_dir(dir).unwrap();
        }
        let request = |slot, cmd| run(&app, "test", slot, cmd);
        let bind = |slot, dir: &Path| bind_selected_folder(&app, "test", slot, dir);
        assert_eq!(
            request("folder", json!({"op":"status"})).unwrap(),
            disconnected()
        );
        assert!(request("folder", json!({"op":"connect","path":one})).is_err());
        assert!(bind("folder", Path::new("relatif")).is_err());
        assert!(bind("folder", Path::new(r"\\exemple.invalid\partage")).is_err());
        assert!(bind("folder", &app).is_err());
        assert!(bind("folder", &app.join("sillage-cloud")).is_err());
        assert!(bind("folder", &temp.path().join("absent")).is_err());
        let status = bind("folder", &one).unwrap();
        assert_eq!(status["folderName"], "Dossier un");
        assert!(
            !status
                .to_string()
                .contains(&temp.path().to_string_lossy().to_string())
        );
        assert!(bind("folder2", &one).is_err());
        assert!(bind("folder2", &one.join(DIR)).is_err());
        let alternate = bind("folder2", &two).unwrap();
        assert_ne!(alternate["binding"], status["binding"]);
        let key = request("folder", json!({"op":"recovery"})).unwrap();
        let other = request("folder2", json!({"op":"recovery"})).unwrap();
        assert_ne!(key, other);
        assert!(request("folder2", json!({"op":"restore","key":key["key"]})).is_err());
        assert_eq!(request("folder2", json!({"op":"recovery"})).unwrap(), other);
        assert_eq!(
            request("folder", json!({"op":"disconnect"})).unwrap(),
            disconnected()
        );
        assert!(request("folder", json!({"op":"recovery"})).is_err());
        assert!(bind("folder", &two).is_err());
        let new = bind("folder", &third).unwrap();
        assert_ne!(new["binding"], status["binding"]);
        assert_ne!(request("folder", json!({"op":"recovery"})).unwrap(), key);
        assert!(request("folder", json!({"op":"pull","binding":status["binding"]})).is_err());
        assert_eq!(bind("folder", &one).unwrap(), status);
        assert_eq!(request("folder", json!({"op":"recovery"})).unwrap(), key);
    }

    #[test]
    fn authenticated_snapshots_reject_rollback_damage_and_stale_writes() {
        let temp = tempfile::tempdir().unwrap();
        let app = temp.path().join("app");
        let dir = temp.path().join("choice");
        fs::create_dir(&dir).unwrap();
        bind_selected_folder(&app, "a", "folder", &dir).unwrap();
        let folder = fs::canonicalize(dir.join(DIR)).unwrap();
        let rpc = |cmd| run(&app, "a", "folder", cmd);
        let first = rpc(json!({"op":"pull"})).unwrap();
        let update =
            json!({"op":"push","version":first["version"],"data":{"name":"faux document"}});
        let second = rpc(update.clone()).unwrap();
        assert_eq!(rpc(update), Err(error(CONFLICT)));
        assert_eq!(
            rpc(json!({"op":"push","version":second["version"],"data":{"name":"faux document"}}))
                .unwrap(),
            second
        );
        let files = versions(&folder).unwrap();
        assert_eq!(files.len(), 2);
        let path = folder.join(files[&2].filename());
        let original = fs::read(&path).unwrap();
        fs::write(&path, b"INVALID").unwrap();
        assert!(rpc(json!({"op":"pull"})).is_err());
        fs::remove_file(&path).unwrap();
        assert!(rpc(json!({"op":"pull"})).is_err());
        fs::write(&path, &original).unwrap();
        assert_eq!(
            rpc(json!({"op":"pull"})).unwrap()["version"],
            second["version"]
        );
        assert!(Head::append(&folder, 2, &original).is_err());
        Head::append(&folder, 2, &[0; 40]).unwrap();
        assert_eq!(rpc(json!({"op":"pull"})), Err(error(BRANCH)));
        assert_eq!(fs::read(path).unwrap(), original);
    }

    #[test]
    fn an_offline_fork_is_detected_even_after_pruning_old_files() {
        let temp = tempfile::tempdir().unwrap();
        let app = temp.path().join("app");
        let one = temp.path().join("machine A");
        let two = temp.path().join("machine B");
        fs::create_dir(&one).unwrap();
        fs::create_dir_all(two.join(DIR)).unwrap();
        let rpc = |id, cmd| run(&app, id, "folder", cmd);
        bind_selected_folder(&app, "a", "folder", &one).unwrap();
        let key = rpc("a", json!({"op":"recovery"})).unwrap();
        let dir_a = fs::canonicalize(one.join(DIR)).unwrap();
        let dir_b = fs::canonicalize(two.join(DIR)).unwrap();
        let seed = versions(&dir_a).unwrap()[&1].filename();
        fs::copy(dir_a.join(&seed), dir_b.join(&seed)).unwrap();
        bind_selected_folder(&app, "b", "folder", &two).unwrap();
        rpc("b", json!({"op":"restore","key":key["key"]})).unwrap();
        let write = |id, counter| {
            let current = rpc(id, json!({"op":"pull"})).unwrap();
            rpc(id,json!({"op":"push","version":current["version"],"data":{"sender":id,"counter":counter}})).unwrap();
        };
        write("b", 1);
        for i in 1..=5 {
            write("a", i);
        }
        assert_eq!(
            versions(&dir_a)
                .unwrap()
                .keys()
                .copied()
                .collect::<Vec<_>>(),
            [1, 4, 5, 6]
        );
        let late = versions(&dir_b).unwrap()[&2].filename();
        fs::copy(dir_b.join(&late), dir_a.join(&late)).unwrap();
        assert_eq!(rpc("a", json!({"op":"pull"})), Err(error(BRANCH)));
        assert_eq!(versions(&dir_a).unwrap().len(), 5);
        assert_eq!(
            rpc("b", json!({"op":"pull"})).unwrap()["data"]["sender"],
            "b"
        );
    }
}
