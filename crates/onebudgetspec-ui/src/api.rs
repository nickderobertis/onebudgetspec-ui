//! The budget API: onebudgetspec's history documents served over HTTP, as a library another
//! Rust server can mount at any path.
//!
//! [`BudgetApi::router`] answers these routes, relative to wherever it is mounted:
//!
//! | Route | Answers |
//! | --- | --- |
//! | `GET /units` `?since&until` | `history-list` with no rows: every unit and its totals |
//! | `GET /list` `?unit&path&label&search&state&sort&since&until&cursor&limit` | `history-list` |
//! | `GET /tree` `?unit&path&label&search&since&until` | `history-tree` |
//! | `GET /budget` `?unit&file&id&since&until` | `history-budget` |
//! | `GET /shifts` `?unit&since&until` | `history-shifts` |
//! | `GET /change` `?unit&ref&head&commit&search&state&sort&cursor&limit` | `history-change` |
//! | `POST /refresh` `{units?}` | [`Refreshed`] after looking for newer results |
//!
//! Every document is onebudgetspec's own, answered by `onebudgetspec_core::history`'s
//! queries exactly as `onebudgetspec history` answers them: nothing here calculates. With no
//! dates a route answers for the last 7 days. `unit`, `label` and `state` repeat; every other
//! parameter is given once. A failure is `{"error": {"code", "message"}}` ([`ApiError`]).
//!
//! A unit whose history cannot be given whole (more base pushes follow its newest checkpoint
//! than `checkpoints.fold_limit`, or their listing stopped short) says so by its
//! `past_fold_limit` or `listing_incomplete` in every document and holds no rows; `/budget`,
//! which has no row to give, refuses with [`ErrorCode::HistoryUnavailable`] and the reason.
//!
//! # Cached first, then newer
//!
//! A GET answers from the cache and sends nothing remote, except the first question about a
//! unit the cache has never held, which fetches it once. Only [`BudgetApi::refresh`] looks for
//! newer results: refreshes of one unit never run at once, and one asked for within
//! [`QUIET`] of the last sends nothing remote.
//!
//! Over the host cache, the rows the last list of one unit judged are kept in this process, as
//! are the first changed ones of the last list of several, and answer the lists of the same
//! units after that over the same window, until a history of theirs or the settings change. Such
//! a question naming no end is answered up to when they were judged, at most 10
//! minutes ago, as its `window` says.

use std::any::Any;
use std::collections::HashMap;
use std::fmt;
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Bytes;
use axum::extract::{RawQuery, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use chrono::{DateTime, NaiveDate, Utc};
use onebudgetspec_core::config::{self, Sources};
use onebudgetspec_core::history::cache::{
    Cache, CacheError, ClaimState, HostCache, Mark, ProgramCache,
};
use onebudgetspec_core::history::provider::{
    CommitListing, CommitsQuery, DEFAULT_PROVIDER, Downloaded, EntriesQuery, Listing,
    ProgramProvider, Provider, ProviderError, Workspace,
};
use onebudgetspec_core::history::{
    self, BudgetQuery, BudgetState, CacheChoice, ChangeQuery, ChangeRowsQuery, Cursor, Filter,
    HistoryBudget, HistoryChange, HistoryError, HistoryList, HistorySetup, HistoryShifts,
    HistoryTree, ListQuery, Measurements, QueryError, Reader, ShiftsQuery, Sort, Store, TreeQuery,
    Unit,
};
use onebudgetspec_plugin_onevcs::OnevcsProvider;
use serde::{Deserialize, Serialize};

use crate::judged::Judged;

/// One unit the API answers for: a repository, its base branch and where its measurements
/// are saved, as onebudgetspec's configuration names one.
pub type UnitSource = Unit;

/// How many questions and looks read histories at once: one, so what the store counts during a
/// look is that look's, and the server never holds more than one question's histories, however
/// many requests a page sends together. The first waiting is the first served.
const READS_AT_ONCE: usize = 1;

/// How long after a unit's last look a refresh of it sends nothing remote.
pub const QUIET: Duration = Duration::from_secs(60);

/// Why a question was not answered: a machine-readable code, the HTTP status it is served
/// with, and a sentence saying what was wrong.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    code: ErrorCode,
    message: String,
}

/// The codes an [`ApiError`] carries.
#[non_exhaustive]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    /// A parameter is unknown, repeated, missing or not a value it can be (400).
    BadQuery,
    /// A cursor no answer to this question gave (400).
    BadCursor,
    /// A unit this API does not answer for (404).
    UnknownUnit,
    /// A budget or change the history does not hold (404).
    NotFound,
    /// No route answers this path, or not with this method (404, 405).
    NoRoute,
    /// A setting is invalid, or the API could not be built from them (500).
    Settings,
    /// The cache or the provider failed; what was held before is kept (502).
    History,
    /// The unit's history cannot be given whole, for the reason the message says (503).
    HistoryUnavailable,
}

impl ErrorCode {
    /// Its name in an error document.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::BadQuery => "bad_query",
            Self::BadCursor => "bad_cursor",
            Self::UnknownUnit => "unknown_unit",
            Self::NotFound => "not_found",
            Self::NoRoute => "no_route",
            Self::Settings => "settings",
            Self::History => "history",
            Self::HistoryUnavailable => "history_unavailable",
        }
    }

    fn status(self) -> StatusCode {
        match self {
            Self::BadQuery | Self::BadCursor => StatusCode::BAD_REQUEST,
            Self::UnknownUnit | Self::NotFound | Self::NoRoute => StatusCode::NOT_FOUND,
            Self::Settings => StatusCode::INTERNAL_SERVER_ERROR,
            Self::History => StatusCode::BAD_GATEWAY,
            Self::HistoryUnavailable => StatusCode::SERVICE_UNAVAILABLE,
        }
    }
}

impl ApiError {
    fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn bad(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::BadQuery, message)
    }

    /// Its code.
    #[must_use]
    pub fn code(&self) -> ErrorCode {
        self.code
    }

    /// What was wrong.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for ApiError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code.name(), self.message)
    }
}

impl std::error::Error for ApiError {}

impl From<QueryError> for ApiError {
    fn from(error: QueryError) -> Self {
        match error {
            QueryError::Settings(error) => Self::new(ErrorCode::Settings, error.to_string()),
            QueryError::History(error) => Self::new(ErrorCode::History, error.to_string()),
            QueryError::Unavailable(unavailable) => {
                Self::new(ErrorCode::HistoryUnavailable, unavailable.reason)
            }
            // `Invalid`, and a kind of refusal this version does not know: the question's.
            other => {
                let reason = other.to_string();
                if reason.contains("is not a cursor") {
                    Self::new(ErrorCode::BadCursor, reason)
                } else {
                    Self::new(ErrorCode::NotFound, reason)
                }
            }
        }
    }
}

#[derive(Serialize)]
struct ErrorDocument<'a> {
    error: ErrorBody<'a>,
}

#[derive(Serialize)]
struct ErrorBody<'a> {
    code: &'a str,
    message: &'a str,
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = ErrorDocument {
            error: ErrorBody {
                code: self.code.name(),
                message: &self.message,
            },
        };
        (self.code.status(), json(&body)).into_response()
    }
}

/// What [`BudgetApi::refresh`] did: the units whose history changed, and the remote requests
/// it sent and of those the ones the host charged.
#[non_exhaustive]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Refreshed {
    /// The units with newer results, in the order asked.
    // llmlint: ignore[invalid_states_unrepresentable] onebudgetspec names a repository with a `String` in every type and document this repeats; a type of our own would only be unwrapped again.
    pub changed: Vec<String>,
    /// The remote requests sent.
    pub requests: u32,
    /// Of those, the ones the host charged.
    pub charged: u32,
}

type Units = Arc<dyn Fn() -> Vec<UnitSource> + Send + Sync>;

/// Builds a [`BudgetApi`]: where settings come from, and, when not the defaults, the provider,
/// the cache and the units.
#[must_use]
pub struct BudgetApiBuilder {
    sources: Option<Sources>,
    provider: Option<Box<dyn Provider>>,
    cache: Option<AnyCache>,
    units: Option<Units>,
    quiet: Duration,
}

/// A cache, and where it keeps its files when it is onebudgetspec's host cache.
struct AnyCache {
    cache: Box<dyn Cache>,
    host: Option<PathBuf>,
}

impl AnyCache {
    fn new(cache: impl Cache + 'static) -> Self {
        let host = (&cache as &dyn Any)
            .downcast_ref::<HostCache>()
            .map(|host| host.directory().to_owned());
        Self {
            cache: Box::new(cache),
            host,
        }
    }
}

impl fmt::Debug for BudgetApiBuilder {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("BudgetApiBuilder")
            .field("sources", &self.sources)
            .field("quiet", &self.quiet)
            .finish_non_exhaustive()
    }
}

impl BudgetApiBuilder {
    /// Resolve every setting from `sources`, as `onebudgetspec` does; this process's
    /// environment and working directory with no flags when not given.
    pub fn config(mut self, sources: Sources) -> Self {
        self.sources = Some(sources);
        self
    }

    /// Ask `provider` in place of the one the settings name.
    pub fn provider(mut self, provider: impl Provider + 'static) -> Self {
        self.provider = Some(Box::new(provider));
        self
    }

    /// Keep answers in `cache` in place of the one the settings name.
    pub fn cache(mut self, cache: impl Cache + 'static) -> Self {
        self.cache = Some(AnyCache::new(cache));
        self
    }

    /// Answer for the units `units` gives, asked on every question, in place of the
    /// repositories the settings name.
    pub fn units(mut self, units: impl Fn() -> Vec<UnitSource> + Send + Sync + 'static) -> Self {
        self.units = Some(Arc::new(units));
        self
    }

    /// Send nothing remote for a refresh asked within `quiet` of a unit's last look;
    /// [`QUIET`] by default.
    pub fn quiet(mut self, quiet: Duration) -> Self {
        self.quiet = quiet;
        self
    }

    /// The API.
    ///
    /// # Errors
    /// When a setting is invalid, the settings name a host cache and the environment names no
    /// directory for it, or no units are given or configured and the provider cannot name the
    /// working directory's repository.
    pub fn build(self) -> Result<BudgetApi, ApiError> {
        let sources = match self.sources {
            Some(sources) => sources,
            None => Sources::from_process(Vec::new(), None)
                .map_err(|error| ApiError::new(ErrorCode::Settings, error.to_string()))?,
        };
        let configuration = config::resolve(&sources)
            .map_err(|error| ApiError::new(ErrorCode::Settings, error.to_string()))?;
        let setup = configuration.history().clone();
        let provider: Arc<dyn Provider> = self
            .provider
            .unwrap_or_else(|| default_provider(&setup))
            .into();
        let cache = match self.cache {
            Some(cache) => cache,
            None => default_cache(&setup, &sources)?,
        };
        let asking = Asking::default();
        let judged = cache.host.is_some().then(Judged::default);
        let store = store_over(provider, cache, asking.clone(), &setup);
        let units = if let Some(units) = self.units {
            units
        } else {
            let units = store
                .units(&setup, &[])
                .map_err(|error| ApiError::new(ErrorCode::Settings, error.reason))?;
            Arc::new(move || units.clone())
        };
        Ok(BudgetApi {
            inner: Arc::new(Inner {
                store,
                judged,
                sources,
                setup,
                units,
                quiet: self.quiet,
                asking,
                turns: Arc::new(tokio::sync::Semaphore::new(READS_AT_ONCE)),
                looks: Mutex::new(HashMap::new()),
                changes: Mutex::new(HashMap::new()),
            }),
        })
    }
}

/// The store `setup` describes: the provider and the cache it names, as an API given neither
/// reads history.
pub(crate) fn configured_store(setup: &HistorySetup, sources: &Sources) -> Result<Store, ApiError> {
    let cache = default_cache(setup, sources)?;
    Ok(store_over(
        default_provider(setup).into(),
        cache,
        Asking::default(),
        setup,
    ))
}

fn store_over(
    provider: Arc<dyn Provider>,
    AnyCache { cache, host }: AnyCache,
    asking: Asking,
    setup: &HistorySetup,
) -> Store {
    // onebudgetspec reads a budget's part of a file at a time only from a [`HostCache`] it is
    // handed itself, not one behind [`AskedCache`], from which it gets every file whole.
    match host {
        Some(directory) => Store::new(Shared(provider), HostCache::new(directory)),
        None => Store::new(Shared(provider), AskedCache { cache, asking }),
    }
    .with_fold_limit(setup.checkpoints.fold_limit())
    .with_notice(|line| eprintln!("onebudgetspec-ui: {line}"))
}

/// The provider the settings name: the linked [`OnevcsProvider`] for onebudgetspec's default
/// program, so nothing else has to be installed, else that program.
fn default_provider(setup: &HistorySetup) -> Box<dyn Provider> {
    if setup.provider.program() == DEFAULT_PROVIDER && setup.provider.arguments().is_empty() {
        Box::new(OnevcsProvider)
    } else {
        Box::new(ProgramProvider::new(setup.provider.clone()))
    }
}

/// The cache the settings name: the host's shared directory, or a cache program.
fn default_cache(setup: &HistorySetup, sources: &Sources) -> Result<AnyCache, ApiError> {
    match &setup.cache {
        CacheChoice::Program { command } => Ok(AnyCache::new(ProgramCache::new(command.clone()))),
        // `Host`, and a kind of cache this version does not know, which it reads as the host's.
        _ => HostCache::default_directory(&sources.environment)
            .map(|directory| AnyCache::new(HostCache::new(directory)))
            .ok_or_else(|| {
                ApiError::new(
                    ErrorCode::Settings,
                    "the host cache has no directory: set ONEBUDGETSPEC_CACHE_DIR, or HOME \
                     (LOCALAPPDATA on Windows)",
                )
            }),
    }
}

/// The mark of the question whose turn it is, set once nobody waits for its answer. A look has
/// none: what it finds is kept whoever asked for it.
#[derive(Clone, Default)]
struct Asking(Arc<Mutex<Option<GivenUp>>>);

type GivenUp = Arc<AtomicBool>;

impl Asking {
    /// Take the turn for a question marked `given_up` once nobody waits for it, or for a look.
    fn turn(&self, given_up: Option<GivenUp>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = given_up;
    }

    fn is_given_up(&self) -> bool {
        let asking = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        asking
            .as_ref()
            .is_some_and(|given_up| given_up.load(Ordering::Relaxed))
    }
}

/// Sets a question's mark when dropped, as its future is when its client hangs up.
struct Waiting(GivenUp);

impl Drop for Waiting {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// The store's cache, which refuses to read for a question nobody waits for any more, so that
/// it ends there and the next one waiting has its turn.
struct AskedCache {
    cache: Box<dyn Cache>,
    asking: Asking,
}

/// The provider, as each store takes it.
struct Shared<T: ?Sized>(Arc<T>);

impl Provider for Shared<dyn Provider> {
    fn workspace(&self, directory: &Path) -> Result<Workspace, ProviderError> {
        self.0.workspace(directory)
    }

    fn entries(&self, query: &EntriesQuery) -> Result<Listing, ProviderError> {
        self.0.entries(query)
    }

    fn entry(
        &self,
        repository: &str,
        key: &str,
        output: &Path,
    ) -> Result<Downloaded, ProviderError> {
        self.0.entry(repository, key, output)
    }

    fn commits(&self, query: &CommitsQuery) -> Result<CommitListing, ProviderError> {
        self.0.commits(query)
    }
}

impl Cache for AskedCache {
    fn get(&self, key: &str) -> Result<Option<Vec<u8>>, CacheError> {
        if self.asking.is_given_up() {
            return Err(CacheError::new("nobody waits for this answer any more"));
        }
        self.cache.get(key)
    }

    fn put(&self, key: &str, value: &[u8]) -> Result<(), CacheError> {
        self.cache.put(key, value)
    }

    fn claim(
        &self,
        key: &str,
        seconds: u64,
        claim: Option<&Mark>,
    ) -> Result<ClaimState, CacheError> {
        self.cache.claim(key, seconds, claim)
    }

    fn release(&self, key: &str, claim: &Mark) -> Result<(), CacheError> {
        self.cache.release(key, claim)
    }
}

/// onebudgetspec's history documents for a set of units, over HTTP or called directly.
#[derive(Clone)]
pub struct BudgetApi {
    inner: Arc<Inner>,
}

impl fmt::Debug for BudgetApi {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("BudgetApi")
            .field("setup", &self.inner.setup)
            .finish_non_exhaustive()
    }
}

struct Inner {
    /// What questions and looks read through: the host cache itself, a file's part at a time,
    /// else a cache that stops a question given up on at the next unit it reads.
    store: Store,
    /// The rows the last lists judged, where the cache is the host's: only there does it cost
    /// next to nothing to tell that they still stand.
    judged: Option<Judged>,
    sources: Sources,
    setup: HistorySetup,
    units: Units,
    quiet: Duration,
    asking: Asking,
    /// Turns for reading histories, shared by questions and looks ([`READS_AT_ONCE`]).
    turns: Arc<tokio::sync::Semaphore>,
    /// Each unit's look: held while one runs, so two never run at once.
    looks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Look>>>>,
    /// Each repository a change was asked of: a look at one lists its results too, which a
    /// rolling history's own look does not.
    changes: Mutex<HashMap<String, AskedChange>>,
}

/// The first change asked about of a repository: any one makes a look list every change's results.
struct AskedChange {
    // llmlint: ignore[invalid_states_unrepresentable] As onebudgetspec's own `ChangeQuery` holds it, a `String`; only one that question answered is kept, and it refuses a blank one.
    reference: String,
    newer_base: NewerBase,
}

/// Whether refreshes have said what looks at the base history found.
#[derive(Clone, Copy, PartialEq, Eq)]
enum NewerBase {
    Said,
    /// A look found newer results and then failed to list the change's, so its refresh failed
    /// and none has said the repository changed yet.
    Unsaid,
}

/// What the API remembers of a unit's last look.
#[derive(Default)]
struct Look {
    at: Option<Instant>,
    /// What its history held then, for a unit saved in a folder.
    held: Option<HeldMark>,
}

impl BudgetApi {
    /// A builder, every setting resolved from this process unless told otherwise.
    pub fn builder() -> BudgetApiBuilder {
        BudgetApiBuilder {
            sources: None,
            provider: None,
            cache: None,
            units: None,
            quiet: QUIET,
        }
    }

    /// The routes, relative, to mount wherever the caller serves them.
    ///
    /// They ask nobody who they are: the server that mounts them, or whatever stands in front of
    /// `serve`, decides who may reach them.
    // llmlint: ignore[authorization_enforced_server_side] A library router cannot know its host server's accounts: who may ask is that server's layer around it, as the documentation above and the README say, and `serve` binds this host alone unless told otherwise.
    pub fn router(&self) -> Router {
        Router::new()
            .route("/units", get(units_route))
            .route("/list", get(list_route))
            .route("/tree", get(tree_route))
            .route("/budget", get(budget_route))
            .route("/shifts", get(shifts_route))
            .route("/change", get(change_route))
            .route("/refresh", post(refresh_route))
            .fallback(no_route)
            .method_not_allowed_fallback(wrong_method)
            .with_state(self.clone())
    }

    /// The units answered for.
    #[must_use]
    pub fn unit_sources(&self) -> Vec<UnitSource> {
        (self.inner.units)()
    }

    /// `GET /units`: every unit and its totals over the window, with no rows.
    ///
    /// # Errors
    /// As [`BudgetApi::list`].
    pub async fn units(
        &self,
        since: Option<DateTime<Utc>>,
        until: Option<DateTime<Utc>>,
    ) -> Result<HistoryList, ApiError> {
        let mut query = ListQuery::new();
        query.since = since;
        query.until = until;
        query.limit = Some(NonZeroU32::MIN);
        let mut list = self.list(query).await?;
        list.rows.clear();
        list.next_cursor = None;
        Ok(list)
    }

    /// `GET /list`.
    ///
    /// # Errors
    /// When a unit is not one answered for, the window or cursor is refused, a setting is
    /// invalid, or the cache or provider fails.
    pub async fn list(&self, query: ListQuery) -> Result<HistoryList, ApiError> {
        let known = self.known(&query.units)?;
        window(query.since, query.until)?;
        let units: Vec<Unit> = if query.units.is_empty() {
            known
        } else {
            query
                .units
                .iter()
                .filter_map(|name| known.iter().find(|unit| unit.repository == *name))
                .cloned()
                .collect()
        };
        if self.inner.judged.is_none() {
            return self.ask(move |reader| history::list(reader, &query)).await;
        }
        // Rows judged already are answered from without a turn: no history is read for them.
        let inner = Arc::clone(&self.inner);
        let (kept, query, units) =
            tokio::task::spawn_blocking(move || (inner.kept(&units, &query), query, units))
                .await
                .map_err(|e| stopped(&e))?;
        if let Some(answer) = kept {
            return Ok(answer);
        }
        let inner = Arc::clone(&self.inner);
        self.ask(move |reader| {
            // The question whose turn was before this one may have judged them.
            if let Some(answer) = inner.kept(&units, &query) {
                return Ok(answer);
            }
            let judged = match &inner.judged {
                Some(judged) => {
                    judged.judge(&inner.store, reader, &inner.sources, &units, &query)?
                }
                None => None,
            };
            match judged {
                Some(answer) => Ok(answer),
                None => history::list(reader, &query),
            }
        })
        .await
    }

    /// `GET /tree`.
    ///
    /// # Errors
    /// As [`BudgetApi::list`].
    pub async fn tree(&self, query: TreeQuery) -> Result<HistoryTree, ApiError> {
        self.known(std::slice::from_ref(&query.unit))?;
        window(query.since, query.until)?;
        self.ask(move |reader| history::tree(reader, &query)).await
    }

    /// `GET /budget`.
    ///
    /// # Errors
    /// As [`BudgetApi::list`], when the history holds no such budget, and when the unit's
    /// history is unavailable.
    pub async fn budget(&self, query: BudgetQuery) -> Result<HistoryBudget, ApiError> {
        self.known(std::slice::from_ref(&query.unit))?;
        window(query.since, query.until)?;
        self.ask(move |reader| history::budget(reader, &query))
            .await
    }

    /// `GET /shifts`.
    ///
    /// # Errors
    /// As [`BudgetApi::list`].
    pub async fn shifts(&self, query: ShiftsQuery) -> Result<HistoryShifts, ApiError> {
        self.known(&query.units)?;
        window(query.since, query.until)?;
        self.ask(move |reader| history::shifts(reader, &query))
            .await
    }

    /// `GET /change`: one change's result judged against its unit's history.
    ///
    /// # Errors
    /// As [`BudgetApi::list`].
    pub async fn change(&self, query: ChangeRowsQuery) -> Result<HistoryChange, ApiError> {
        let units = self.known(std::slice::from_ref(&query.unit))?;
        let (unit, reference) = (query.unit.clone(), query.change.reference.clone());
        let answer = self
            .ask(move |reader| history::query::change(reader, &query))
            .await?;
        // Asking for the base branch's own newest result lists nothing, so it is not kept.
        if !units
            .iter()
            .any(|known| known.repository == unit && known.base_ref == reference)
        {
            self.inner
                .changes()
                .entry(unit)
                .or_insert_with(|| AskedChange {
                    reference,
                    newer_base: NewerBase::Said,
                });
        }
        Ok(answer)
    }

    /// `POST /refresh`: look for newer results of `units`, every unit when empty, and say
    /// which changed and what the looks cost.
    ///
    /// # Errors
    /// When a unit is not one answered for, or the cache or provider fails; what was held
    /// before is kept.
    pub async fn refresh(&self, units: &[String]) -> Result<Refreshed, ApiError> {
        let every = self.known(units)?;
        let chosen: Vec<Unit> = if units.is_empty() {
            every
        } else {
            units
                .iter()
                .filter_map(|name| every.iter().find(|unit| unit.repository == *name))
                .cloned()
                .collect()
        };
        let spent = self.inner.store.spent();
        let mut looking = tokio::task::JoinSet::new();
        for (index, unit) in chosen.into_iter().enumerate() {
            let api = self.clone();
            looking.spawn(async move {
                // Turn by turn with questions, so a refresh never holds two histories at once.
                let turn = Arc::clone(&api.inner.turns).acquire_owned().await.ok();
                (index, api.look(unit, turn).await)
            });
        }
        let mut done = Vec::new();
        while let Some(joined) = looking.join_next().await {
            let (index, look) = joined.map_err(|e| stopped(&e))?;
            done.push((index, look?));
        }
        done.sort_by_key(|(index, _)| *index);
        // What every request since the first look cost, counted once however looks overlapped.
        let cost = self.inner.store.spent().since(spent);
        Ok(Refreshed {
            changed: done
                .into_iter()
                .filter_map(|(_, (repository, moved))| moved.then_some(repository))
                .collect(),
            requests: cost.requests(),
            charged: cost.charged(),
        })
    }

    /// Look for `unit`'s newer results unless it was looked at within the quiet time:
    /// its repository, and whether its history changed. `turn` is given back once the look ends.
    async fn look(
        &self,
        unit: Unit,
        turn: Option<tokio::sync::OwnedSemaphorePermit>,
    ) -> Result<(String, bool), ApiError> {
        let gate = {
            let mut looks = self
                .inner
                .looks
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            Arc::clone(looks.entry(unit.repository.clone()).or_default())
        };
        let mut look = gate.lock().await;
        let repository = unit.repository.clone();
        if look.at.is_some_and(|at| at.elapsed() < self.inner.quiet) {
            return Ok((repository, false));
        }
        let inner = Arc::clone(&self.inner);
        let remembered = look.held.clone();
        let (moved, held) = tokio::task::spawn_blocking(move || {
            // Held by the blocking work itself, so a refresh given up on still waits for it.
            let _turn = turn;
            inner.asking.turn(None);
            inner.look(&unit, remembered)
        })
        .await
        .map_err(|e| stopped(&e))??;
        look.at = Some(Instant::now());
        look.held = held;
        Ok((repository, moved))
    }

    /// The units `named` names, every one answered for; refused when one is not.
    fn known(&self, named: &[String]) -> Result<Vec<Unit>, ApiError> {
        let units = (self.inner.units)();
        if let Some(unknown) = named
            .iter()
            .find(|name| !units.iter().any(|unit| unit.repository == **name))
        {
            return Err(ApiError::new(
                ErrorCode::UnknownUnit,
                format!(
                    "no unit {unknown}: this API answers for {}",
                    units
                        .iter()
                        .map(|unit| unit.repository.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
            ));
        }
        Ok(units)
    }

    /// Answer with `question` on a thread that may block, reading through the store.
    async fn ask<T: Send + 'static>(
        &self,
        question: impl FnOnce(&Reader<'_>) -> Result<T, QueryError> + Send + 'static,
    ) -> Result<T, ApiError> {
        // Held by the blocking work itself, so a request given up on still waits for it.
        let turn = Arc::clone(&self.inner.turns).acquire_owned().await;
        let inner = Arc::clone(&self.inner);
        let given_up = GivenUp::default();
        let _waiting = Waiting(Arc::clone(&given_up));
        tokio::task::spawn_blocking(move || {
            let _turn = turn;
            inner.asking.turn(Some(given_up));
            let mut setup = inner.setup.clone();
            setup.repositories = (inner.units)();
            let reader = Reader::new(&inner.store, &inner.sources, &setup);
            question(&reader).map_err(ApiError::from)
        })
        .await
        .map_err(|e| stopped(&e))?
    }
}

/// A blocking question or look that stopped before it answered, which only a panic in it does.
fn stopped(error: &tokio::task::JoinError) -> ApiError {
    ApiError::new(ErrorCode::History, format!("the question stopped: {error}"))
}

/// What a folder's history holds, to tell a look that found something from one that did not.
type HeldMark = (Option<String>, usize);

impl Inner {
    fn changes(&self) -> MutexGuard<'_, HashMap<String, AskedChange>> {
        self.changes.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// `query`'s answer over `units` from the rows judged last, where they hold it.
    fn kept(&self, units: &[Unit], query: &ListQuery) -> Option<HistoryList> {
        self.judged
            .as_ref()?
            .answer(&self.store, &self.sources, units, query)
    }

    /// [`Inner::look_now`], and what it found said of the rows judged before it. A look that
    /// failed says nothing: the rows stand only if it left the cache as they were judged from.
    fn look(
        &self,
        unit: &Unit,
        remembered: Option<HeldMark>,
    ) -> Result<(bool, Option<HeldMark>), ApiError> {
        let Some(judged) = &self.judged else {
            return self.look_now(unit, remembered);
        };
        let looked = || {
            history::refreshed_at(&self.store, unit)
                .map_err(|error| ApiError::new(ErrorCode::History, error.reason))
        };
        let before = looked()?;
        let (found_newer, held) = self.look_now(unit, remembered)?;
        judged.looked(unit, found_newer, before, looked()?);
        Ok((found_newer, held))
    }

    /// One look at `unit`: whether it found newer results, and for a unit saved in a folder,
    /// what its history holds now. `remembered` is what a folder's history held at the last
    /// look, when known; otherwise what it holds is read first.
    ///
    /// A unit saved by CI is asked of a host that answers a listing that found nothing new
    /// uncharged, and charges for one that found something and for each download: a look the
    /// host charged for found newer results, and one it did not found none, with nothing read.
    /// Looks run one at a time, so what the store counts during one is that look's.
    fn look_now(
        &self,
        unit: &Unit,
        remembered: Option<HeldMark>,
    ) -> Result<(bool, Option<HeldMark>), ApiError> {
        let ci = matches!(unit.measurements, Measurements::Ci { .. });
        let before = match (ci, remembered) {
            (true, _) => None,
            (false, Some(mark)) => Some(mark),
            (false, None) => Some(self.mark(unit)?),
        };
        let failed = |error: HistoryError| ApiError::new(ErrorCode::History, error.reason);
        let spent = self.store.spent();
        history::refresh(&self.store, std::slice::from_ref(unit)).map_err(failed)?;
        let charged = || self.store.spent().since(spent).charged();
        let mut before_this = NewerBase::Said;
        let asked = self
            .changes()
            .get(&unit.repository)
            .map(|asked| asked.reference.clone());
        if let Some(reference) = asked {
            // Asked for the listing it makes where the refresh made none, so that the page's
            // next question about the change reads the cache.
            let listed = history::held_branch_head(&self.store, unit, &reference);
            if let Some(asked) = self.changes().get_mut(&unit.repository) {
                before_this = asked.newer_base;
                asked.newer_base = match &listed {
                    Err(_) if charged() > 0 => NewerBase::Unsaid,
                    Err(_) => before_this,
                    Ok(_) => NewerBase::Said,
                };
            }
            listed.map_err(failed)?;
        }
        let charged = charged();
        match before {
            None => Ok((charged > 0 || before_this == NewerBase::Unsaid, None)),
            Some(before) => {
                let after = self.mark(unit)?;
                Ok((before != after, Some(after)))
            }
        }
    }

    /// What `unit`'s history holds now: its newest run and how many runs.
    fn mark(&self, unit: &Unit) -> Result<HeldMark, ApiError> {
        let held = history::held(&self.store, unit)
            .map_err(|error| ApiError::new(ErrorCode::History, error.reason))?;
        Ok((
            held.newest.as_ref().map(|newest| newest.run_id.clone()),
            held.commits().len(),
        ))
    }
}

/// The window refused when it would start after it ends, as onebudgetspec refuses it.
fn window(since: Option<DateTime<Utc>>, until: Option<DateTime<Utc>>) -> Result<(), ApiError> {
    match (since, until) {
        (Some(since), Some(until)) if since > until => Err(ApiError::bad(format!(
            "the window would start at {} after it ends at {}; give a start no later than its end",
            since.to_rfc3339(),
            until.to_rfc3339()
        ))),
        _ => Ok(()),
    }
}

/// A route's parameters, each checked against the ones it takes.
struct Params(Vec<(String, String)>);

/// Parameters that may repeat.
const REPEATED: [&str; 3] = ["unit", "label", "state"];

impl Params {
    fn read(raw: Option<&str>, route: &str, takes: &[&str]) -> Result<Self, ApiError> {
        let pairs: Vec<(String, String)> =
            form_urlencoded::parse(raw.unwrap_or_default().as_bytes())
                .map(|(name, value)| (name.into_owned(), value.into_owned()))
                .collect();
        for (index, (name, _)) in pairs.iter().enumerate() {
            if !takes.contains(&name.as_str()) {
                return Err(ApiError::bad(format!(
                    "/{route} takes no parameter {name:?}; it takes {}",
                    takes.join(", ")
                )));
            }
            if !REPEATED.contains(&name.as_str())
                && pairs[..index].iter().any(|(earlier, _)| earlier == name)
            {
                return Err(ApiError::bad(format!("{name} is given more than once")));
            }
        }
        Ok(Self(pairs))
    }

    /// The value of `name`; absent when not given or given empty.
    fn one(&self, name: &str) -> Option<String> {
        self.0
            .iter()
            .find(|(given, value)| given == name && !value.is_empty())
            .map(|(_, value)| value.clone())
    }

    fn required(&self, name: &str, route: &str) -> Result<String, ApiError> {
        self.one(name)
            .ok_or_else(|| ApiError::bad(format!("/{route} needs {name}")))
    }

    fn all(&self, name: &str) -> Vec<String> {
        self.0
            .iter()
            .filter(|(given, value)| given == name && !value.is_empty())
            .map(|(_, value)| value.clone())
            .collect()
    }

    fn date(&self, name: &str) -> Result<Option<DateTime<Utc>>, ApiError> {
        self.one(name).map(|text| date(name, &text)).transpose()
    }

    fn filter(&self) -> Filter {
        let mut filter = Filter::new();
        filter.path = self.one("path");
        filter.labels = self.all("label");
        filter.search = self.one("search");
        filter
    }

    fn states(&self) -> Result<Vec<BudgetState>, ApiError> {
        self.all("state")
            .iter()
            .map(|name| {
                BudgetState::ALL
                    .into_iter()
                    .find(|state| state.name() == name)
                    .ok_or_else(|| {
                        ApiError::bad(format!(
                            "no state {name:?}; a state is one of {}",
                            BudgetState::ALL.map(BudgetState::name).join(", ")
                        ))
                    })
            })
            .collect()
    }

    fn sort(&self) -> Result<Sort, ApiError> {
        match self.one("sort") {
            None => Ok(Sort::Change),
            Some(name) => Sort::ALL
                .into_iter()
                .find(|sort| sort.name() == name)
                .ok_or_else(|| ApiError::bad(format!("no order {name:?}; sort by change or name"))),
        }
    }

    fn limit(&self) -> Result<Option<NonZeroU32>, ApiError> {
        self.one("limit")
            .map(|text| {
                text.parse::<NonZeroU32>().map_err(|_| {
                    ApiError::bad(format!(
                        "limit {text:?} is not a whole number of rows above 0"
                    ))
                })
            })
            .transpose()
    }

    fn cursor(&self) -> Result<Option<Cursor>, ApiError> {
        self.one("cursor")
            .map(|text| {
                Cursor::from_str(&text)
                    .map_err(|error| ApiError::new(ErrorCode::BadCursor, error.to_string()))
            })
            .transpose()
    }
}

/// `2026-12-01` (its midnight, UTC) or an RFC 3339 time, as `onebudgetspec` reads a date.
fn date(name: &str, text: &str) -> Result<DateTime<Utc>, ApiError> {
    if let Ok(time) = DateTime::parse_from_rfc3339(text) {
        return Ok(time.with_timezone(&Utc));
    }
    NaiveDate::parse_from_str(text, "%Y-%m-%d")
        .ok()
        .and_then(|day| day.and_hms_opt(0, 0, 0))
        .map(|midnight| midnight.and_utc())
        .ok_or_else(|| {
            ApiError::bad(format!(
                "{name} {text:?} is not a date: give 2026-12-01 or 2026-12-01T09:00:00Z"
            ))
        })
}

/// `value` as a JSON response no cache keeps.
fn json<T: Serialize>(value: &T) -> Response {
    (
        [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        axum::Json(value),
    )
        .into_response()
}

fn answered<T: Serialize>(answer: Result<T, ApiError>) -> Response {
    match answer {
        Ok(document) => json(&document),
        Err(error) => error.into_response(),
    }
}

type Api = State<BudgetApi>;

async fn units_route(State(api): Api, RawQuery(raw): RawQuery) -> Response {
    let answer = async {
        let params = Params::read(raw.as_deref(), "units", &["since", "until"])?;
        api.units(params.date("since")?, params.date("until")?)
            .await
    };
    answered(answer.await)
}

async fn list_route(State(api): Api, RawQuery(raw): RawQuery) -> Response {
    let answer = async {
        let params = Params::read(
            raw.as_deref(),
            "list",
            &[
                "unit", "path", "label", "search", "state", "sort", "since", "until", "cursor",
                "limit",
            ],
        )?;
        let mut query = ListQuery::new();
        query.units = params.all("unit");
        query.filter = params.filter();
        query.states = params.states()?;
        query.sort = params.sort()?;
        query.since = params.date("since")?;
        query.until = params.date("until")?;
        query.cursor = params.cursor()?;
        query.limit = params.limit()?;
        api.list(query).await
    };
    answered(answer.await)
}

async fn tree_route(State(api): Api, RawQuery(raw): RawQuery) -> Response {
    let answer = async {
        let params = Params::read(
            raw.as_deref(),
            "tree",
            &["unit", "path", "label", "search", "since", "until"],
        )?;
        let mut query = TreeQuery::new(params.required("unit", "tree")?);
        query.filter = params.filter();
        query.since = params.date("since")?;
        query.until = params.date("until")?;
        api.tree(query).await
    };
    answered(answer.await)
}

async fn budget_route(State(api): Api, RawQuery(raw): RawQuery) -> Response {
    let answer = async {
        let params = Params::read(
            raw.as_deref(),
            "budget",
            &["unit", "file", "id", "since", "until"],
        )?;
        let mut query = BudgetQuery::new(
            params.required("unit", "budget")?,
            params.required("id", "budget")?,
        );
        query.file = params.one("file");
        query.since = params.date("since")?;
        query.until = params.date("until")?;
        api.budget(query).await
    };
    answered(answer.await)
}

async fn shifts_route(State(api): Api, RawQuery(raw): RawQuery) -> Response {
    let answer = async {
        let params = Params::read(raw.as_deref(), "shifts", &["unit", "since", "until"])?;
        let mut query = ShiftsQuery::new();
        query.units = params.all("unit");
        query.since = params.date("since")?;
        query.until = params.date("until")?;
        api.shifts(query).await
    };
    answered(answer.await)
}

async fn change_route(State(api): Api, RawQuery(raw): RawQuery) -> Response {
    let answer = async {
        let params = Params::read(
            raw.as_deref(),
            "change",
            &[
                "unit", "ref", "head", "commit", "search", "state", "sort", "cursor", "limit",
            ],
        )?;
        let mut change = ChangeQuery::new(params.required("ref", "change")?);
        if let Some(head) = params.one("head") {
            change = change.head(head);
        }
        if let Some(commit) = params.one("commit") {
            change = change.landed(commit);
        }
        let mut query = ChangeRowsQuery::new(params.required("unit", "change")?, change);
        query.search = params.one("search");
        query.states = params.states()?;
        query.sort = params.sort()?;
        query.cursor = params.cursor()?;
        query.limit = params.limit()?;
        api.change(query).await
    };
    answered(answer.await)
}

/// The body `POST /refresh` takes: the units to look at, every unit when absent.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RefreshBody {
    #[serde(default)]
    // llmlint: ignore[invalid_states_unrepresentable] Each is held against the units answered for by `BudgetApi::known` before anything is asked, which no shape of text could do.
    units: Option<Vec<String>>,
}

async fn refresh_route(State(api): Api, RawQuery(raw): RawQuery, body: Bytes) -> Response {
    let answer = async {
        Params::read(raw.as_deref(), "refresh", &[])?;
        let asked: RefreshBody = if body.iter().all(u8::is_ascii_whitespace) {
            RefreshBody { units: None }
        } else {
            serde_json::from_slice(&body).map_err(|error| {
                ApiError::bad(format!(
                    "the body is not {{\"units\"?: [unit names]}}: {error}"
                ))
            })?
        };
        api.refresh(&asked.units.unwrap_or_default()).await
    };
    answered(answer.await)
}

async fn no_route() -> Response {
    ApiError::new(
        ErrorCode::NoRoute,
        "no such route: the API answers units, list, tree, budget, shifts, change and refresh",
    )
    .into_response()
}

async fn wrong_method() -> Response {
    let mut response = ApiError::new(
        ErrorCode::NoRoute,
        "refresh takes POST and every other route GET",
    )
    .into_response();
    *response.status_mut() = StatusCode::METHOD_NOT_ALLOWED;
    response
}

#[cfg(test)]
mod tests {
    use onebudgetspec_core::config::{self, Sources};
    use onebudgetspec_core::history::QueryError;

    use super::{ApiError, BudgetApi, ErrorCode};

    #[test]
    fn each_code_has_its_name_and_status() {
        let codes = [
            (ErrorCode::BadQuery, "bad_query", 400),
            (ErrorCode::BadCursor, "bad_cursor", 400),
            (ErrorCode::UnknownUnit, "unknown_unit", 404),
            (ErrorCode::NotFound, "not_found", 404),
            (ErrorCode::NoRoute, "no_route", 404),
            (ErrorCode::Settings, "settings", 500),
            (ErrorCode::History, "history", 502),
            (ErrorCode::HistoryUnavailable, "history_unavailable", 503),
        ];
        for (code, name, status) in codes {
            assert_eq!((code.name(), code.status().as_u16()), (name, status));
        }
    }

    #[test]
    fn an_invalid_setting_found_while_answering_is_a_settings_error() {
        let mut sources = Sources::new(".");
        sources.sets = vec!["analysis.confidence=7".into()];
        let refused = config::resolve(&sources).unwrap_err();
        let error = ApiError::from(QueryError::Settings(refused));
        assert_eq!(error.code(), ErrorCode::Settings);
        assert!(error.message().contains("analysis.confidence"), "{error}");
    }

    #[test]
    fn the_builder_and_the_api_describe_themselves() {
        let builder = BudgetApi::builder().units(Vec::new);
        assert!(format!("{builder:?}").starts_with("BudgetApiBuilder"));
    }
}
