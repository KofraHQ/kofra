//! A small client for Kofra's REST API (docs/reference/api.md). It signs requests with the
//! read-only token from the app sign-in, and turns the store's problem+json errors into sentences.

use crate::model::*;
use crate::platform::{current_arch, current_os};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;

pub const CLIENT_NAME: &str = "Kofra Desktop";

#[derive(Clone)]
pub struct Client {
    pub base: String,
    token: Option<String>,
    http: reqwest::Client,
}

pub fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(format!(
            "KofraDesktop/{} ({}; {})",
            env!("CARGO_PKG_VERSION"),
            current_os(),
            current_arch()
        ))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .expect("HTTP client")
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Problem {
    title: Option<String>,
    detail: Option<serde_json::Value>,
}

/// The answer to `POST /api/v1/auth/token` and an approved `POST /api/v1/auth/device/token`.
#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct TokenGrant {
    pub status: Option<String>,
    pub token: Option<String>,
    pub user: Option<User>,
}

#[derive(Debug, Deserialize, Default, serde::Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DeviceStart {
    pub device_code: String,
    pub user_code: String,
    pub verification_path: String,
    pub expires_in: u64,
    pub interval: u64,
}

impl Client {
    pub fn new(base: &str, token: Option<String>) -> Self {
        Client {
            base: base.trim_end_matches('/').to_string(),
            token,
            http: http(),
        }
    }

    /// An absolute address for a path the store gave (`/media/icon/x`, `/download/id`).
    pub fn absolute(&self, path: &str) -> Result<String, String> {
        if path.starts_with("http://") || path.starts_with("https://") {
            // Only follow links to the store itself, so the token never leaves it.
            if path.starts_with(&format!("{}/", self.base)) {
                return Ok(path.to_string());
            }
            return Err("That link isn't on your store".into());
        }
        if !path.starts_with('/') || path.starts_with("//") {
            return Err("Unexpected address from the store".into());
        }
        Ok(format!("{}{}", self.base, path))
    }

    pub fn get(&self, path: &str) -> Result<reqwest::RequestBuilder, String> {
        let mut req = self.http.get(self.absolute(path)?);
        if let Some(t) = &self.token {
            req = req.bearer_auth(t);
        }
        Ok(req)
    }

    fn send_json(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<reqwest::RequestBuilder, String> {
        let mut req = self.http.request(method, self.absolute(path)?);
        if let Some(t) = &self.token {
            req = req.bearer_auth(t);
        }
        if let Some(b) = body {
            req = req.json(&b);
        }
        Ok(req)
    }

    async fn read<T: DeserializeOwned>(res: reqwest::Response) -> Result<T, String> {
        let status = res.status();
        if status.is_success() {
            return res.json::<T>().await.map_err(|e| {
                format!("The store answered in a way this version doesn't understand ({e})")
            });
        }
        let problem: Problem = res.json().await.unwrap_or_default();
        Err(match (status.as_u16(), problem.title) {
            (401, _) => "Sign in to see this store".into(),
            (403, Some(t)) => t,
            (403, None) => "You don't have access to this".into(),
            (404, _) => "Not found. It may have been removed".into(),
            (_, Some(t)) => match problem.detail {
                Some(serde_json::Value::String(d)) if !d.is_empty() => format!("{t} {d}"),
                _ => t,
            },
            (code, None) => format!("The store answered with an error (HTTP {code})"),
        })
    }

    async fn call<T: DeserializeOwned>(req: reqwest::RequestBuilder) -> Result<T, String> {
        let res = req
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    "The store took too long to answer".to_string()
                } else {
                    "Couldn't reach the store. Check the address and your network connection."
                        .to_string()
                }
            })?;
        Self::read(res).await
    }

    pub async fn store(&self) -> Result<StoreInfo, String> {
        Self::call(self.get("/api/v1/store")?).await
    }

    pub async fn me(&self) -> Result<Option<User>, String> {
        #[derive(Deserialize, Default)]
        #[serde(default)]
        struct Session {
            user: Option<User>,
        }
        let s: Session = Self::call(self.get("/api/v1/auth/session")?).await?;
        Ok(s.user)
    }

    /// The catalogue for this computer: apps with a build for it come first.
    pub async fn apps(&self, q: Option<&str>, app_type: Option<&str>) -> Result<AppList, String> {
        let mut query = vec![
            ("os", current_os().to_string()),
            ("arch", current_arch().to_string()),
        ];
        if let Some(q) = q.filter(|q| !q.trim().is_empty()) {
            query.push(("q", q.trim().to_string()));
        }
        if let Some(t) = app_type.filter(|t| !t.is_empty()) {
            query.push(("type", t.to_string()));
        }
        Self::call(self.get("/api/v1/apps")?.query(&query)).await
    }

    pub async fn app(&self, slug: &str) -> Result<AppDetail, String> {
        let path = format!("/api/v1/apps/{}", urlencode(slug));
        Self::call(
            self.get(&path)?
                .query(&[("os", current_os()), ("arch", current_arch())]),
        )
        .await
    }

    pub async fn reviews(&self, slug: &str, page: u32) -> Result<ReviewPage, String> {
        let path = format!("/api/v1/apps/{}/reviews", urlencode(slug));
        Self::call(self.get(&path)?.query(&[("page", page.max(1))])).await
    }

    pub async fn put_review(
        &self,
        slug: &str,
        rating: u8,
        body: &str,
    ) -> Result<serde_json::Value, String> {
        let path = format!("/api/v1/apps/{}/review", urlencode(slug));
        Self::call(self.send_json(
            reqwest::Method::PUT,
            &path,
            Some(json!({ "rating": rating, "body": body })),
        )?)
        .await
    }

    pub async fn set_like(&self, slug: &str, liked: bool) -> Result<serde_json::Value, String> {
        let path = format!("/api/v1/apps/{}/like", urlencode(slug));
        let method = if liked {
            reqwest::Method::PUT
        } else {
            reqwest::Method::DELETE
        };
        Self::call(self.send_json(method, &path, None)?).await
    }

    pub async fn sign_in(&self, username: &str, password: &str) -> Result<TokenGrant, String> {
        let body = json!({ "username": username, "password": password, "client": CLIENT_NAME });
        Self::call(self.send_json(reqwest::Method::POST, "/api/v1/auth/token", Some(body))?).await
    }

    pub async fn device_start(&self) -> Result<DeviceStart, String> {
        Self::call(self.send_json(
            reqwest::Method::POST,
            "/api/v1/auth/device",
            Some(json!({ "client": CLIENT_NAME })),
        )?)
        .await
    }

    pub async fn device_poll(&self, device_code: &str) -> Result<TokenGrant, String> {
        Self::call(self.send_json(
            reqwest::Method::POST,
            "/api/v1/auth/device/token",
            Some(json!({ "deviceCode": device_code })),
        )?)
        .await
    }

    /// An image from the store (icon or screenshot) with its content type.
    pub async fn media(&self, path: &str) -> Result<(Vec<u8>, String), String> {
        let res = self
            .get(path)?
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|_| "Couldn't load the image".to_string())?;
        if !res.status().is_success() {
            return Err(format!(
                "Couldn't load the image (HTTP {})",
                res.status().as_u16()
            ));
        }
        let kind = res
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("image/png")
            .to_string();
        if !kind.starts_with("image/") {
            return Err("The store sent something that isn't an image".into());
        }
        let bytes = res
            .bytes()
            .await
            .map_err(|_| "Couldn't load the image".to_string())?;
        Ok((bytes.to_vec(), kind))
    }
}

pub fn urlencode(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_requests_on_the_store() {
        let c = Client::new("https://apps.example.com/store/", None);
        assert_eq!(
            c.absolute("/media/icon/x").unwrap(),
            "https://apps.example.com/store/media/icon/x"
        );
        assert!(c.absolute("https://evil.example.com/x").is_err());
        assert!(c.absolute("//evil.example.com/x").is_err());
        assert!(c
            .absolute("https://apps.example.com/store/download/1")
            .is_ok());
    }

    #[test]
    fn parses_a_list_from_the_store() {
        let json = r#"{"client":{"os":"linux","arch":"x64"},"items":[{"slug":"a","name":"A","type":"linux","summary":"S","rating":4.5,"ratingCount":2,"downloads30d":7,"match":{"id":"f","fileName":"a.deb","os":"linux","arch":"x64","size":10,"url":"/download/f"},"promoTone":3,"unknownField":1}],"total":1}"#;
        let list: AppList = serde_json::from_str(json).unwrap();
        assert_eq!(list.items[0].app_type, "linux");
        assert_eq!(list.items[0].downloads_30d, 7);
        assert_eq!(
            list.items[0].matched.as_ref().unwrap().url.as_deref(),
            Some("/download/f")
        );
        assert_eq!(list.items[0].promo_tone, Some(3));
    }
}
