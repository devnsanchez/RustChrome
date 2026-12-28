//! Both providers keep ONE encrypted document in their application folder.
//! Never send a Graph bearer token to a redirected download host.
use crate::{
    Provider, Result, error,
    vault::{self, LIMIT},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use reqwest::{
    StatusCode,
    blocking::{Client, RequestBuilder, Response},
    header::{CONTENT_TYPE, ETAG, IF_MATCH, IF_NONE_MATCH, LOCATION},
    redirect::Policy,
};
use serde_json::{Value, json};
use std::{io::Read, time::Duration};
use url::Url;

const FILE: &str = "sillage-v1.bin";
const GRAPH: &str = "https://graph.microsoft.com/v1.0/me/drive";
const GOOGLE: &str = "https://www.googleapis.com/drive/v3/files";
const UPLOAD: &str = "https://www.googleapis.com/upload/drive/v3/files";
const OFFLINE: &str = "Service de synchronisation inaccessible. Réessayez plus tard.";
const INVALID: &str = "Réponse de stockage invalide. Aucune suppression locale.";
pub const CONFLICT: &str =
    "Conflit de synchronisation. Récupérez la version distante avant de renvoyer les données.";

pub fn client() -> Result<Client> {
    Client::builder()
        .https_only(true)
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|_| error(OFFLINE))
}

pub fn read_limited(input: impl Read, max: usize) -> Result<Vec<u8>> {
    let mut bytes = vec![];
    input
        .take(max as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| error(OFFLINE))?;
    if bytes.len() > max {
        return Err(error("Document distant trop volumineux."));
    }
    Ok(bytes)
}

fn checked(response: Response) -> Result<Response> {
    match response.status().as_u16() {
        200..=299 => Ok(response),
        401 | 403 => Err(error(
            "Accès au stockage refusé. Vérifiez le compte et ses autorisations.",
        )),
        409 | 412 => Err(error(CONFLICT)),
        429 => Err(error(
            "Quota de requêtes dépassé. Patientez avant de réessayer.",
        )),
        507 => Err(error("Espace de stockage distant insuffisant.")),
        _ => Err(error(OFFLINE)),
    }
}

fn parse(response: Response) -> Result<Value> {
    let bytes = read_limited(checked(response)?, 65536)?;
    serde_json::from_slice(&bytes).map_err(|_| error(INVALID))
}

fn item_id(value: &Value) -> Result<&str> {
    value
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| {
            !s.is_empty()
                && s.bytes().all(|c| {
                    c.is_ascii_alphanumeric() || matches!(c, b'!' | b'_' | b'-' | b'.' | b',')
                })
                && !s.contains("..")
                && *s != "."
        })
        .ok_or_else(|| error(INVALID))
}

#[derive(Debug, PartialEq, Eq)]
pub struct Document {
    pub id: String,
    pub etag: Option<String>,
    pub revision: String,
}

pub trait Store {
    fn lookup(&self) -> Result<Option<Document>>;
    fn download(&self, doc: &Document) -> Result<Vec<u8>>;
    fn upload(&self, doc: Option<&Document>, bytes: &[u8]) -> Result<()>;
}

pub struct Drive<'a> {
    pub client: &'a Client,
    pub token: &'a str,
    pub provider: Provider,
}

fn google_id(list: &Value) -> Result<Option<&str>> {
    let files = list["files"].as_array().ok_or_else(|| error(INVALID))?;
    if list.get("nextPageToken").is_some() || files.len() > 1 {
        return Err(error(CONFLICT));
    }
    if list["incompleteSearch"].as_bool() == Some(true) {
        return Err(error(INVALID));
    }
    files.first().map(item_id).transpose()
}

fn download_url(location: &str) -> Result<Url> {
    let url = Url::parse(location).map_err(|_| error(INVALID))?;
    let host = url.domain().ok_or_else(|| error(INVALID))?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || ![
            ".1drv.com",
            ".sharepoint.com",
            ".live.com",
            ".onedrive.com",
            ".onedriveusercontent.com",
        ]
        .iter()
        .any(|suffix| host.ends_with(suffix))
    {
        return Err(error(INVALID));
    }
    Ok(url)
}

impl Drive<'_> {
    fn send(&self, request: RequestBuilder) -> Result<Response> {
        request
            .bearer_auth(self.token)
            .send()
            .map_err(|_| error(OFFLINE))
    }

    fn app_root(&self) -> Result<String> {
        let response = self.send(
            self.client
                .get(format!("{GRAPH}/special/approot"))
                .query(&[("$select", "id")]),
        )?;
        Ok(item_id(&parse(response)?)?.to_owned())
    }

    fn google_lookup(&self) -> Result<Option<Document>> {
        let query = format!("name = '{FILE}' and trashed = false");
        let request = self.client.get(GOOGLE).query(&[
            ("spaces", "appDataFolder"),
            ("q", query.as_str()),
            ("pageSize", "2"),
            ("fields", "nextPageToken,incompleteSearch,files(id)"),
        ]);
        let files = parse(self.send(request)?)?;
        let Some(id) = google_id(&files)? else {
            return Ok(None);
        };
        let response = self.send(self.client.get(format!("{GOOGLE}/{id}?fields=id,version")))?;
        let etag = response
            .headers()
            .get(ETAG)
            .and_then(|h| h.to_str().ok())
            .map(str::to_owned);
        let file = parse(response)?;
        let revision = file["version"]
            .as_str()
            .ok_or_else(|| error(INVALID))?
            .to_owned();
        Ok(Some(Document {
            id: id.into(),
            etag,
            revision,
        }))
    }

    fn microsoft_lookup(&self) -> Result<Option<Document>> {
        let parent = self.app_root()?;
        let response = self.send(
            self.client
                .get(format!("{GRAPH}/items/{parent}:/{FILE}"))
                .query(&[("$select", "id,eTag")]),
        )?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let file = parse(response)?;
        let etag = file["eTag"]
            .as_str()
            .ok_or_else(|| error(INVALID))?
            .to_owned();
        Ok(Some(Document {
            id: item_id(&file)?.into(),
            etag: Some(etag.clone()),
            revision: etag,
        }))
    }

    fn google_create(&self, data: &[u8]) -> Result<RequestBuilder> {
        let boundary = B64.encode(vault::random::<24>()?);
        let meta = json!({"name": FILE, "parents": ["appDataFolder"], "mimeType":"application/octet-stream"});
        let mut body = format!("--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n--{boundary}\r\nContent-Type: application/octet-stream\r\n\r\n").into_bytes();
        body.extend_from_slice(data);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        Ok(self
            .client
            .post(format!("{UPLOAD}?uploadType=multipart"))
            .header(
                CONTENT_TYPE,
                format!("multipart/related; boundary={boundary}"),
            )
            .body(body))
    }
}

impl Store for Drive<'_> {
    fn lookup(&self) -> Result<Option<Document>> {
        match self.provider {
            Provider::Folder => Err(error(INVALID)),
            Provider::Google => self.google_lookup(),
            Provider::Microsoft => self.microsoft_lookup(),
        }
    }

    fn download(&self, doc: &Document) -> Result<Vec<u8>> {
        let url = match self.provider {
            Provider::Folder => return Err(error(INVALID)),
            Provider::Microsoft => format!("{GRAPH}/items/{}/content", doc.id),
            Provider::Google => format!("{GOOGLE}/{}?alt=media", doc.id),
        };
        let mut response = self.send(self.client.get(url))?;
        if self.provider == Provider::Microsoft && response.status() == StatusCode::FOUND {
            let location = response
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| error(INVALID))?;
            response = self
                .client
                .get(download_url(location)?)
                .send()
                .map_err(|_| error(OFFLINE))?;
        }
        read_limited(checked(response)?, LIMIT)
    }

    fn upload(&self, doc: Option<&Document>, bytes: &[u8]) -> Result<()> {
        let mut request = match (self.provider, doc) {
            (Provider::Folder, _) => return Err(error(INVALID)),
            (Provider::Google, None) => self.google_create(bytes)?,
            (Provider::Google, Some(file)) => self
                .client
                .patch(format!("{UPLOAD}/{}?uploadType=media", file.id))
                .header(CONTENT_TYPE, "application/octet-stream")
                .body(bytes.to_vec()),
            (Provider::Microsoft, None) => self
                .client
                .put(format!(
                    "{GRAPH}/items/{}:/{FILE}:/content",
                    self.app_root()?
                ))
                .query(&[("@microsoft.graph.conflictBehavior", "fail")])
                .header(IF_NONE_MATCH, "*")
                .header(CONTENT_TYPE, "application/octet-stream")
                .body(bytes.to_vec()),
            (Provider::Microsoft, Some(file)) => self
                .client
                .put(format!("{GRAPH}/items/{}/content", file.id))
                .header(CONTENT_TYPE, "application/octet-stream")
                .body(bytes.to_vec()),
        };
        if let Some(tag) = doc.and_then(|d| d.etag.as_ref()) {
            request = request.header(IF_MATCH, tag);
        }
        checked(self.send(request)?)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ambiguities_are_not_treated_as_an_empty_drive() {
        assert_eq!(google_id(&json!({"files":[]})), Ok(None));
        assert_eq!(
            google_id(&json!({"files":[{"id":"abc123"}]})),
            Ok(Some("abc123"))
        );
        assert!(google_id(&json!({"files":[{"id":"a"},{"id":"b"}]})).is_err());
        assert!(google_id(&json!({"files":[{"id":".."}]})).is_err());
        assert!(google_id(&json!({"files":[],"incompleteSearch":true})).is_err());
        assert!(google_id(&json!({"files":[],"nextPageToken":"a"})).is_err());
        assert!(google_id(&json!({})).is_err());
    }

    #[test]
    fn only_https_microsoft_redirects_and_limited_payloads() {
        assert!(download_url("https://public.dm.files.1drv.com/download").is_ok());
        assert!(download_url("https://domain.sharepoint.com/url").is_ok());
        assert!(download_url("https://1drv.com.example.com/download").is_err());
        assert!(download_url("http://public.dm.files.1drv.com/download").is_err());
        assert_eq!(read_limited(&b"abc"[..], 3), Ok(b"abc".to_vec()));
        assert!(read_limited(&b"abcd"[..], 3).is_err());
    }
}
