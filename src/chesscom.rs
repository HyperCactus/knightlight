//! Opt-in read-only import of finished games. All requests go to the
//! documented public archive endpoints. No login, cookies or token store.
use crate::{bad, error, history, library, unavailable, ApiError, Game, Shared};
use axum::{extract::State, http::StatusCode, Json};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};

const PATH: &str = "data/chesscom.json";
const CHECK_INTERVAL: i64 = 12 * 3600;
const INITIAL: usize = 25;
const MAX_BYTES: usize = 64 * 1024 * 1024;
const RATE_LIMITED: &str = "Chess.com asked us to wait. Try again later.";
const OFFLINE: &str = "Couldn’t reach Chess.com. Check your connection and try again.";
const UNEXPECTED: &str = "Chess.com returned an unreadable archive. Try again later.";

#[derive(Clone, Hash, Serialize, Deserialize)]
pub struct Account {
    pub owner: String,
    pub username: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Connection {
    username: String,
    automatic: bool,
    checked: i64,
    next_check: i64,
    retry_after: i64,
    newest: i64,
    first: i64,
    imported: usize,
    skipped: usize,
    problem: Option<String>,
    history: Option<ArchiveImport>,
}

#[derive(Default, Serialize, Deserialize)]
struct ArchiveImport {
    // Oldest first, with the next month at the end. Save progress only after
    // its games are stored so an interrupted import can retry safely.
    pending: Vec<String>,
    checked: usize,
    imported: usize,
    skipped: usize,
}
impl Connection {
    fn load() -> Result<Self, ApiError> {
        Ok(history::read_json(Path::new(PATH))
            .map_err(unavailable)?
            .unwrap_or_default())
    }
    fn save(&self) -> Result<(), ApiError> {
        history::write_json(Path::new(PATH), self).map_err(unavailable)
    }
    fn response(&self, indices: &[usize]) -> Json<Value> {
        let history = self.history.as_ref().map(|history| {
            json!({
                "remaining": history.pending.len(),
                "checked": history.checked,
                "imported": history.imported,
                "skipped": history.skipped,
            })
        });
        Json(json!({
            "username":self.username,"automatic":self.automatic,"checked":self.checked,
            "next_check":self.next_check,"retry_after":self.retry_after,"problem":self.problem,
            "imported":self.imported, "skipped":self.skipped, "indices":indices, "history":history
        }))
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Connect { username: String, automatic: bool },
    Automatic { enabled: bool },
    Check,
    Now,
    History,
    Disconnect,
}

fn username(raw: &str) -> Result<String, ApiError> {
    let name = raw.trim();
    if !(2..=50).contains(&name.len())
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err(bad(
            "Enter your Chess.com username using letters, numbers, hyphens or underscores.",
        ));
    }
    Ok(name.to_ascii_lowercase())
}

#[derive(Deserialize)]
struct Archives {
    archives: Vec<String>,
}
#[derive(Deserialize)]
struct Month {
    games: Vec<OnlineGame>,
}
#[derive(Deserialize)]
struct OnlineGame {
    #[serde(default)]
    rules: String,
    #[serde(default)]
    end_time: i64,
    #[serde(default)]
    pgn: Option<String>,
}

#[derive(Debug)]
struct Failure(&'static str, i64);
impl Failure {
    fn archive() -> Self {
        Self(UNEXPECTED, 3600)
    }
    fn offline() -> Self {
        Self(OFFLINE, 900)
    }
}

// Parse only year/month suffixes, then rebuild the URL from a fixed origin.
// Never follow an absolute URL supplied by an archive or a redirect.
fn months(list: Archives, name: &str, since: i64) -> Result<Vec<String>, Failure> {
    let prefix = format!("https://api.chess.com/pub/player/{name}/games/");
    let earliest = DateTime::from_timestamp(since, 0)
        .ok_or_else(Failure::archive)?
        .format("%Y/%m")
        .to_string();
    let mut out = vec![];
    for raw in list.archives {
        let raw = raw.to_ascii_lowercase();
        let v = raw.strip_prefix(&prefix).ok_or_else(Failure::archive)?;
        if !valid_month(v) {
            return Err(Failure::archive());
        }
        if v >= earliest.as_str() {
            out.push(v.to_string());
        }
    }
    out.sort_unstable_by(|a, b| b.cmp(a));
    out.dedup();
    Ok(out)
}

fn valid_month(value: &str) -> bool {
    value.split_once('/').is_some_and(|(year, month)| {
        year.len() == 4
            && month.len() == 2
            && year
                .bytes()
                .chain(month.bytes())
                .all(|b| b.is_ascii_digit())
            && matches!(month.parse::<u8>(), Ok(1..=12))
    })
}

struct Remote {
    client: reqwest::Client,
    remaining: usize,
}
impl Remote {
    fn new() -> Result<Self, Failure> {
        // Share the same TLS provider as the desktop updater.
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        let client = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!(
                "Knightlight/",
                env!("CARGO_PKG_VERSION"),
                " (+https://github.com/HyperCactus/knightlight)"
            ))
            .timeout(Duration::from_secs(25))
            .connect_timeout(Duration::from_secs(8))
            .build()
            .map_err(|_| Failure::offline())?;
        Ok(Self {
            client,
            remaining: MAX_BYTES,
        })
    }
    async fn archives(&mut self, name: &str, since: i64) -> Result<Vec<String>, Failure> {
        let list = self.read(name, "archives").await?;
        months(
            serde_json::from_slice(&list).map_err(|_| Failure::archive())?,
            name,
            since,
        )
    }
    async fn read(&mut self, name: &str, part: &str) -> Result<Vec<u8>, Failure> {
        #[cfg(test)]
        if tests::FIXTURE.get().is_some() {
            return tests::fixture_read(name, part).await;
        }
        let url = format!("https://api.chess.com/pub/player/{name}/games/{part}");
        let mut response = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|_| Failure::offline())?;
        match response.status() {
            StatusCode::OK => {}
            StatusCode::NOT_FOUND | StatusCode::GONE => {
                return Err(Failure(
                    "No public archive found. Check the Chess.com username.",
                    CHECK_INTERVAL,
                ))
            }
            StatusCode::TOO_MANY_REQUESTS => {
                let wait = response
                    .headers()
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(3600);
                return Err(Failure(RATE_LIMITED, wait.clamp(60, 86400)));
            }
            code if code.is_redirection() => {
                return Err(Failure(
                    "This Chess.com username may have changed. Check the current name.",
                    CHECK_INTERVAL,
                ))
            }
            _ => {
                return Err(Failure(
                    "Chess.com is temporarily unavailable. Try again later.",
                    3600,
                ))
            }
        }
        let mut bytes = vec![];
        while let Some(chunk) = response.chunk().await.map_err(|_| Failure::offline())? {
            self.remaining = self.remaining.checked_sub(chunk.len()).ok_or(Failure(
                "This archive is too large. Import a PGN file instead.",
                CHECK_INTERVAL,
            ))?;
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }
}

fn game(entry: OnlineGame, name: &str) -> Option<Game> {
    if entry.rules != "chess" || entry.end_time <= 0 {
        return None;
    }
    let text = entry.pgn?;
    if text.len() > 512 * 1024 {
        return None;
    }
    let mut parsed = library::parse(&text).ok()?;
    if parsed.games.len() != 1 || !parsed.rejected.is_empty() {
        return None;
    }
    let mut g = parsed.games.pop()?;
    if !matches!(g.result.as_str(), "1-0" | "0-1" | "1/2-1/2")
        || !(g.white.eq_ignore_ascii_case(name) ^ g.black.eq_ignore_ascii_case(name))
        || g.white.is_empty()
        || g.black.is_empty()
        || g.tags.keys().any(|k| k.starts_with("ChessStudy"))
    {
        return None;
    }
    let end = DateTime::from_timestamp(entry.end_time, 0)?;
    if g.date.is_empty() {
        g.date = end.format("%Y.%m.%d").to_string();
    }
    g.played_at = Some(end.to_rfc3339());
    Some(g)
}

#[derive(Default)]
struct Batch {
    games: Vec<Game>,
    skipped: usize,
    newest: i64,
    oldest: i64,
}
impl Batch {
    fn add(&mut self, mut month: Month, name: &str, since: i64, limit: usize) {
        month
            .games
            .sort_by_key(|entry| std::cmp::Reverse(entry.end_time));
        for entry in month.games {
            if entry.end_time < since || self.games.len() >= limit {
                break;
            }
            let stamp = entry.end_time;
            if let Some(g) = game(entry, name) {
                self.games.push(g);
                self.newest = self.newest.max(stamp);
                if self.oldest == 0 || stamp < self.oldest {
                    self.oldest = stamp;
                }
            } else {
                self.skipped += 1;
            }
        }
    }

    async fn read_month(
        mut self,
        remote: &mut Remote,
        name: &str,
        month: &str,
        since: i64,
        limit: usize,
    ) -> Result<Self, Failure> {
        if !valid_month(month) {
            return Err(Failure::archive());
        }
        let bytes = remote.read(name, month).await?;
        let name = name.to_owned();
        tokio::task::spawn_blocking(move || {
            let archive = serde_json::from_slice(&bytes).map_err(|_| Failure::archive())?;
            self.add(archive, &name, since, limit);
            Ok(self)
        })
        .await
        .map_err(|_| Failure::archive())?
    }
}
async fn fetch(c: &Connection) -> Result<Batch, Failure> {
    let mut remote = Remote::new()?;
    let name = &c.username;
    username(name).map_err(|_| Failure::archive())?;
    // Re-read overlapping dates for delayed publication, including the
    // previous month at a boundary. Existing games are deduplicated locally.
    let since = c.first.max(c.newest - 2 * 86400);
    let archives = remote.archives(name, since).await?;
    let limit = if since == 0 { INITIAL } else { usize::MAX };
    let mut batch = Batch::default();
    for month in archives.iter().take(if since == 0 { 3 } else { 12 }) {
        batch = batch
            .read_month(&mut remote, name, month, since, limit)
            .await?;
        if batch.games.len() >= limit {
            break;
        }
    }
    Ok(batch)
}

async fn fetch_history(c: &mut Connection) -> Result<Batch, Failure> {
    let mut remote = Remote::new()?;
    let name = username(&c.username).map_err(|_| Failure::archive())?;
    let history = match &mut c.history {
        Some(history) => history,
        slot @ None => {
            let mut pending = remote.archives(&name, 0).await?;
            pending.reverse();
            slot.insert(ArchiveImport {
                pending,
                ..Default::default()
            })
        }
    };
    let Some(month) = history.pending.last() else {
        return Ok(Batch::default());
    };
    let batch = Batch::default()
        .read_month(&mut remote, &name, month, 0, usize::MAX)
        .await?;
    history.pending.pop();
    history.checked += 1;
    history.skipped += batch.skipped;
    Ok(batch)
}

pub async fn status() -> Result<Json<Value>, ApiError> {
    Ok(Connection::load()?.response(&[]))
}
pub async fn action(
    State(app): State<Shared>,
    Json(action): Json<Action>,
) -> Result<Json<Value>, ApiError> {
    // Multiple windows share the same schedule. A pending request never holds
    // the library lock while waiting for the network.
    let gate = app
        .sync_gate
        .clone()
        .try_lock_owned()
        .map_err(|_| error(StatusCode::CONFLICT, "A Chess.com sync is already running."))?;
    let now = Utc::now().timestamp();
    let mut c = Connection::load()?;
    let connecting = matches!(action, Action::Connect { .. });
    let historical = matches!(action, Action::History);
    match action {
        Action::Disconnect => {
            for path in [format!("{PATH}.bak"), PATH.to_string()] {
                match std::fs::remove_file(path) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(unavailable(e)),
                }
            }
            return Ok(Connection::default().response(&[]));
        }
        Action::Connect {
            username: raw,
            automatic,
        } => {
            if !c.username.is_empty() {
                return Err(bad("Disconnect your current Chess.com username first."));
            }
            c.username = username(&raw)?;
            c.automatic = automatic;
        }
        Action::Check if !c.automatic || c.next_check > now => return Ok(c.response(&[])),
        _ if c.username.is_empty() => return Err(bad("Connect a Chess.com username first.")),
        Action::Automatic { enabled } => {
            c.automatic = enabled;
            c.save()?;
            return Ok(c.response(&[]));
        }
        Action::History
            if c.history
                .as_ref()
                .is_some_and(|history| history.pending.is_empty()) =>
        {
            return Ok(c.response(&[]));
        }
        Action::Now | Action::Check | Action::History => {}
    }
    if c.retry_after > now {
        return Err(error(StatusCode::TOO_MANY_REQUESTS, RATE_LIMITED));
    }
    let fetch = async {
        if historical {
            fetch_history(&mut c).await
        } else {
            fetch(&c).await
        }
    };
    let batch = match tokio::time::timeout(Duration::from_secs(60), fetch)
        .await
        .unwrap_or_else(|_| Err(Failure::offline()))
    {
        Ok(batch) => batch,
        Err(Failure(message, wait)) => {
            if !connecting {
                c.problem = Some(message.into());
                if !historical || message == RATE_LIMITED {
                    c.next_check = now + wait;
                }
                if message == RATE_LIMITED {
                    c.retry_after = c.next_check;
                }
                c.save()?;
            }
            let code = if message == RATE_LIMITED {
                StatusCode::TOO_MANY_REQUESTS
            } else {
                StatusCode::SERVICE_UNAVAILABLE
            };
            return Err(error(code, message));
        }
    };
    let history = app.history_write.clone().lock_owned().await;
    tokio::task::spawn_blocking(move || {
        let (_gate, _history) = (gate, history);
        let result = library::merge(
            &app,
            library::Parsed {
                games: batch.games,
                rejected: vec![],
            },
            Some(&c.username),
        )?;
        let indices: Vec<usize> =
            serde_json::from_value(result["indices"].clone()).map_err(unavailable)?;
        c.retry_after = 0;
        c.problem = None;
        if historical {
            if let Some(history) = &mut c.history {
                history.imported += indices.len();
            }
        } else {
            c.checked = now;
            c.next_check = now + CHECK_INTERVAL;
            c.newest = c.newest.max(batch.newest);
            if c.first == 0 {
                c.first = batch.oldest;
            }
            c.imported = indices.len();
            c.skipped = batch.skipped;
        }
        c.save()?;
        let mut response = c.response(&indices);
        response.0["linked"] = result["linked"].clone();
        Ok(response)
    })
    .await
    .map_err(unavailable)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::OnceLock;
    pub(super) static FIXTURE: OnceLock<()> = OnceLock::new();

    // The browser suite launches just this fixture in its disposable profile.
    // This branch and the local fixtures are absent from both shipping binaries.
    #[tokio::test]
    #[ignore = "disposable server for npm run test:chesscom"]
    async fn browser_fixture() {
        assert!(Path::new("mock-archives").is_dir());
        FIXTURE.set(()).unwrap();
        let listener = tokio::net::TcpListener::bind((
            "127.0.0.1",
            std::env::var("PORT").unwrap().parse::<u16>().unwrap(),
        ))
        .await
        .unwrap();
        crate::serve(listener).await.unwrap();
    }
    pub(super) async fn fixture_read(name: &str, part: &str) -> Result<Vec<u8>, Failure> {
        use std::io::Write;
        let dir = Path::new("mock-archives");
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(dir.join("requests"))
            .unwrap();
        writeln!(file, "{name}/{part}").unwrap();
        if dir.join("slow").exists() {
            tokio::time::sleep(Duration::from_millis(450)).await;
        }
        if dir.join("rate-limit").exists() {
            return Err(Failure(RATE_LIMITED, 3600));
        }
        std::fs::read(dir.join(name).join(part)).map_err(|_| Failure::offline())
    }

    fn online(n: i64) -> OnlineGame {
        OnlineGame {rules:"chess".into(),end_time:n,pgn:Some(
            "[White \"Guest\"]\n[Black \"Speedy\"]\n[Date \"2026.01.01\"]\n[Result \"0-1\"]\n\n1. f3 e5 2. g4 Qh4# 0-1".into()
        )}
    }

    #[test]
    fn only_documented_month_paths_for_the_requested_player() {
        for name in [
            "user@example.org",
            "../test",
            "/",
            "name/other",
            "..",
            "",
            "a?url=test",
        ] {
            assert!(username(name).is_err());
        }
        assert_eq!(username("  Ana-B_3 ").unwrap(), "ana-b_3");
        let list = |suffix: &str| Archives {
            archives: vec![format!("https://api.chess.com/pub/player/{suffix}")],
        };
        for v in [
            "user/games/2026/02?u=x",
            "other/games/2026/02",
            "user/games/2026/13",
            "user/games/2026/../",
        ] {
            assert!(months(list(v), "user", 0).is_err());
        }
        let input = Archives {
            archives: ["2025/12", "2026/01", "2025/11", "2025/12"]
                .map(|s| format!("https://api.chess.com/pub/player/User/games/{s}"))
                .into(),
        };
        assert_eq!(
            months(input, "user", 1764547200).unwrap(),
            ["2026/01", "2025/12"]
        );
    }

    #[test]
    fn latest_finished_standard_games_only() {
        let mut variant = online(102);
        variant.rules = "chess960".into();
        let mut invalid = online(101);
        invalid.pgn = Some("[White \"Speedy\"]\n[Black \"Guest\"]\n\n1. e5 *".into());
        let mut games: Vec<_> = (1..=100).map(online).collect();
        games.extend([variant, invalid]);
        let mut batch = Batch::default();
        batch.add(Month { games }, "speedy", 0, INITIAL);
        assert_eq!(
            (batch.games.len(), batch.newest, batch.oldest, batch.skipped),
            (25, 100, 76, 2)
        );
        assert!(game(online(100), "another").is_none());
        let mut unfinished = online(101);
        unfinished.pgn = Some("[White \"Speedy\"]\n[Black \"Guest\"]\n\n1. e4 *".into());
        assert!(game(unfinished, "speedy").is_none());
        let mut forged = online(101);
        forged.pgn = Some(format!(
            "[ChessStudySession \"local\"]\n{}",
            forged.pgn.unwrap()
        ));
        assert!(game(forged, "speedy").is_none());
    }

    #[test]
    fn linked_identity_preserves_names_and_local_training_side() {
        let mut g = game(online(100), "speedy").unwrap();
        let original = library::duplicate_key(&g);
        g.chesscom = Some(Account {
            owner: "Coach".into(),
            username: "speedy".into(),
        });
        assert_eq!(g.player("coach"), "speedy");
        assert_eq!(g.player("guest"), "guest");
        assert_eq!(crate::rating::result(&g, "Coach"), Some(1.));
        let pgn = library::export(&g).unwrap();
        assert!(pgn.contains("[Black \"Speedy\"]"));
        assert!(!pgn.contains("Coach"));
        assert_eq!(
            original,
            library::duplicate_key(&library::parse(&pgn).unwrap().games[0])
        );
    }
}
