use super::*;
use reqwest::header::{HeaderValue, AUTHORIZATION, LOCATION};
use zeroize::Zeroizing;

pub(super) struct GithubAuth(String);

impl GithubAuth {
    pub fn new(root: &Path) -> Self {
        Self(format!(
            "WinCMux:GitHub:{}",
            digest(root.to_string_lossy().as_bytes())
        ))
    }

    pub fn status(&self) -> Result<Value> {
        Ok(json!({"connected": crate::ssh_credentials::read(&self.0)?.is_some()}))
    }

    pub fn remove(&self) -> Result<Value> {
        crate::ssh_credentials::remove(&self.0)?;
        self.status()
    }

    pub async fn connect(&self, p: &mut Value) -> Result<Value> {
        let token = if p["operation"] == "github-auth-cli" {
            tokio::task::spawn_blocking(|| -> Result<_> {
                let output = crate::terminal::hidden_command("gh")
                    .args(["auth", "token", "--hostname", "github.com"])
                    .output()
                    .map_err(|_| "Install GitHub CLI or enter a GitHub access token.")?;
                let bytes = Zeroizing::new(output.stdout);
                if !output.status.success() {
                    return Err("Sign in with GitHub CLI first.".into());
                }
                Ok(Zeroizing::new(
                    std::str::from_utf8(&bytes)?.trim().to_owned(),
                ))
            })
            .await??
        } else {
            match p["token"].take() {
                Value::String(token) => Zeroizing::new(token),
                _ => return Err("Enter a GitHub access token.".into()),
            }
        };
        let client = client()?;
        let response = client
            .get("https://api.github.com/user")
            .header(AUTHORIZATION, authorization(&token)?)
            .send()
            .await
            .map_err(|_| "Could not reach GitHub to verify the token.")?;
        if !response.status().is_success() {
            return Err(api_error(&response).into());
        }
        let data: Value = serde_json::from_slice(&read_bytes(response, 64 * 1024).await?)?;
        let login = data["login"]
            .as_str()
            .ok_or("GitHub did not confirm the account.")?;
        crate::ssh_credentials::save(&self.0, token.trim())?;
        Ok(json!({"connected":true,"login":login}))
    }

    pub async fn archive(
        &self,
        client: &reqwest::Client,
        repo: &str,
        reference: &str,
    ) -> Result<Vec<u8>> {
        let public = archive_url(
            &format!("https://codeload.github.com/{repo}/tar.gz/"),
            reference,
        )?;
        let response = client.get(public).send().await?;
        if response.status().is_success() {
            return read_bytes(response, MAX_DOWNLOAD).await;
        }
        match response.status().as_u16() {
            401 | 403 | 404 | 429 => (),
            _ => return Err("GitHub archive download failed. Try again later.".into()),
        }
        let Some(token) = crate::ssh_credentials::read(&self.0)? else {
            return Err(if response.status().as_u16() == 404 {
                "GitHub could not find the repository or reference. Check the address or connect GitHub for a private repository."
            } else {
                "GitHub is refusing archive requests. Try again later or connect GitHub."
            }.into());
        };
        let url = archive_url(
            &format!("https://api.github.com/repos/{repo}/tarball/"),
            reference,
        )?;
        let response = client
            .get(url)
            .header(AUTHORIZATION, authorization(&token)?)
            .send()
            .await
            .map_err(|_| "Could not reach GitHub to download the repository.")?;
        if response.status().as_u16() != 302 {
            return Err(api_error(&response).into());
        }
        let url = archive_redirect(response.headers().get(LOCATION))?;
        // The signed archive URL authorizes this request on its own.
        let response = client
            .get(url)
            .send()
            .await
            .map_err(|_| "GitHub archive download failed. Try again later.")?;
        if !response.status().is_success() {
            return Err("GitHub archive download failed. Try again later.".into());
        }
        read_bytes(response, MAX_DOWNLOAD)
            .await
            .map_err(|_| "GitHub archive download failed or exceeded the size limit.".into())
    }
}

fn archive_url(base: &str, reference: &str) -> Result<Url> {
    let mut url = Url::parse(base)?;
    url.path_segments_mut()
        .map_err(|_| "Invalid GitHub URL.")?
        .pop_if_empty()
        .push(reference);
    Ok(url)
}

fn archive_redirect(header: Option<&HeaderValue>) -> Result<Url> {
    let blocked = "GitHub returned an unexpected archive address.";
    let url = Url::parse(
        header
            .and_then(|value| value.to_str().ok())
            .ok_or(blocked)?,
    )
    .map_err(|_| blocked)?;
    if url.scheme() != "https"
        || url.host_str() != Some("codeload.github.com")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return Err(blocked.into());
    }
    Ok(url)
}

fn authorization(token: &str) -> Result<HeaderValue> {
    let token = token.trim();
    if token.len() < 10
        || token.len() > 512
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err("Enter a valid GitHub access token.".into());
    }
    let value = Zeroizing::new(format!("Bearer {token}"));
    let mut header =
        HeaderValue::from_str(&value).map_err(|_| "Enter a valid GitHub access token.")?;
    header.set_sensitive(true);
    Ok(header)
}

fn api_error(response: &reqwest::Response) -> &'static str {
    match response.status().as_u16() {
        401 => "GitHub rejected the token. Check whether it expired or was revoked.",
        403 if response.headers().get("x-ratelimit-remaining").is_some_and(|value| value == "0") =>
            "The authenticated GitHub request limit was reached. Try again later.",
        429 => "The authenticated GitHub request limit was reached. Try again later.",
        403 | 404 => "GitHub denied access or could not find the repository or reference. Check Contents read access.",
        _ => "GitHub could not complete this request. Try again later.",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_github_archive_redirects() {
        for blocked in [
            "http://codeload.github.com/repo",
            "https://codeload.github.com.evil.test/repo",
            "https://person@codeload.github.com/repo",
            "https://codeload.github.com:4433/repo",
            "https://api.github.com/repo",
            "/repo",
        ] {
            assert!(archive_redirect(Some(&HeaderValue::from_str(blocked).unwrap())).is_err());
        }
        assert!(archive_redirect(Some(&HeaderValue::from_static(
            "https://codeload.github.com/owner/repo/legacy.tar.gz/HEAD?token=fixture"
        )))
        .is_ok());
    }
}
