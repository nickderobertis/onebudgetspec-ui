//! The rows onebudgetspec last judged of one unit, kept so that its page, its folders and its
//! searches judge each of its budgets once.
//!
//! A list judges every budget of the units it names whatever it filters, and onebudgetspec keeps
//! no judged row: its derived file holds measurements alone. Here a unit's whole list is asked
//! for once and the narrower ones are picked from it with onebudgetspec's own filter, order and
//! totals. What is kept answers only while onebudgetspec would judge the same: the same unit and
//! window, the same settings, no look at the unit since.
//!
//! One unit's rows and no more, so that a server holds little however many units it answers for:
//! a list of several is onebudgetspec's to answer, which keeps no more rows than its page.

use std::num::NonZeroU32;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use onebudgetspec_core::config::{self, ConfigError, Configuration, Sources};
use onebudgetspec_core::history::{
    self, BudgetRow, Filter, HistoryList, ListQuery, Measurements, PAGE_ROWS, QueryError, Reader,
    Sort, Store, Totals, Unit,
};

/// How long a window asked for with no end keeps the end it was judged at: as long as the app
/// waits before it looks again.
const KEPT: Duration = Duration::from_mins(10);

/// The unit judged last: another replaces it.
#[derive(Default)]
pub(crate) struct Judged(Mutex<Option<Arc<JudgedUnit>>>);

/// Every row of one unit over a window.
struct JudgedUnit {
    unit: Unit,
    /// The window as it was asked for, either end left to onebudgetspec's default.
    since: Option<DateTime<Utc>>,
    until: Option<DateTime<Utc>>,
    settings: Configuration,
    /// When the unit was last looked at, as the cache said before it was judged.
    looked: Option<DateTime<Utc>>,
    at: Instant,
    /// Its whole list, the rows taken out.
    document: HistoryList,
    /// Every row, in [`Sort::Change`]'s order.
    rows: Vec<BudgetRow>,
}

impl Judged {
    fn kept(&self) -> MutexGuard<'_, Option<Arc<JudgedUnit>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The answer to `query` over `units`, from the rows kept; `None` when they do not hold it.
    pub(crate) fn answer(
        &self,
        store: &Store,
        sources: &Sources,
        units: &[Unit],
        query: &ListQuery,
    ) -> Option<HistoryList> {
        let unit = answerable(units, query)?;
        let kept = self.kept().clone()?;
        let stands = kept.unit == *unit
            && (kept.since, kept.until) == (query.since, query.until)
            && (query.until.is_some() || kept.at.elapsed() < KEPT)
            && history::refreshed_at(store, unit).is_ok_and(|looked| looked == kept.looked)
            && settings(sources).is_ok_and(|settings| settings == kept.settings);
        if stands { kept.pick(query) } else { None }
    }

    /// Judge every budget of the one unit of `units` over `query`'s window and keep the rows,
    /// then answer `query` from them; `None` when it is a question for onebudgetspec itself.
    pub(crate) fn judge(
        &self,
        store: &Store,
        reader: &Reader<'_>,
        sources: &Sources,
        units: &[Unit],
        query: &ListQuery,
    ) -> Result<Option<HistoryList>, QueryError> {
        let Some(unit) = answerable(units, query) else {
            return Ok(None);
        };
        // What this replaces is let go of first, so that two units are never held together.
        *self.kept() = None;
        // Read before the unit is, so that a change meanwhile leaves the rows behind it.
        let settings = settings(sources)?;
        let looked = history::refreshed_at(store, unit)?;
        let mut every = ListQuery::new();
        every.units = vec![unit.repository.clone()];
        (every.since, every.until) = (query.since, query.until);
        every.limit = Some(NonZeroU32::MAX);
        let mut document = history::list(reader, &every)?;
        let kept = JudgedUnit {
            unit: unit.clone(),
            since: query.since,
            until: query.until,
            settings,
            // One never looked at was looked at to answer this.
            looked: looked.or_else(|| document.units.first().and_then(|unit| unit.refreshed_at)),
            at: Instant::now(),
            rows: std::mem::take(&mut document.rows),
            document,
        };
        let answer = kept.pick(query);
        *self.kept() = Some(Arc::new(kept));
        Ok(answer)
    }

    /// After a look at `unit` that ended at `now`: its rows are let go of when it found newer
    /// results, or when another program had looked since they were judged, as `before` tells;
    /// else they stand, looked at `now`.
    pub(crate) fn looked(
        &self,
        unit: &Unit,
        found_newer: bool,
        before: Option<DateTime<Utc>>,
        now: Option<DateTime<Utc>>,
    ) {
        let mut slot = self.kept();
        let Some(kept) = slot.take_if(|kept| kept.unit.repository == unit.repository) else {
            return;
        };
        if found_newer || kept.looked != before {
            return;
        }
        // Held by a question answering just now: it is judged again rather than waited for.
        if let Ok(mut kept) = Arc::try_unwrap(kept) {
            kept.looked = now;
            if let Some(listed) = kept.document.units.first_mut() {
                listed.refreshed_at = now;
            }
            *slot = Some(Arc::new(kept));
        }
    }
}

impl JudgedUnit {
    /// `query`'s page of these rows; `None` for a cursor past the ones it matches, which
    /// onebudgetspec refuses.
    fn pick(&self, query: &ListQuery) -> Option<HistoryList> {
        let mut totals = self.document.totals;
        let mut rows: Vec<&BudgetRow> = self.rows.iter().collect();
        if query.filter != Filter::new() {
            rows.retain(|row| query.filter.keeps(row));
            totals = Totals::default();
            for row in &rows {
                add(&mut totals, &history::totals(std::slice::from_ref(*row)));
            }
        }
        if !query.states.is_empty() {
            rows.retain(|row| query.states.contains(&row.state));
        }
        if query.sort == Sort::Name {
            // `Sort::Name`'s order, which onebudgetspec offers no comparison of.
            rows.sort_by_cached_key(|row| (row.id.to_lowercase(), &row.id, &row.file));
        }
        let start = match query.cursor {
            None => 0,
            Some(cursor) => cursor.to_string().parse::<usize>().ok()?,
        };
        let limit = usize::try_from(query.limit.unwrap_or(PAGE_ROWS).get()).unwrap_or(usize::MAX);
        let end = start.saturating_add(limit).min(rows.len());
        let page = rows.get(start..end)?;

        let mut answer = self.document.clone();
        answer.observed_at = Utc::now();
        answer.totals = totals;
        if let Some(listed) = answer.units.first_mut() {
            listed.totals = totals;
        }
        answer.next_cursor = (end < rows.len()).then(|| end.to_string());
        answer.rows = page.iter().map(|row| (*row).clone()).collect();
        Some(answer)
    }
}

/// Every setting a unit is judged by but those its own saved results state, which change only as
/// its history does: resolved as a unit's are, so that none hides behind the project file, which
/// no unit is judged by.
fn settings(sources: &Sources) -> Result<Configuration, ConfigError> {
    config::resolve_for_unit(sources, None, "no saved result")
}

/// The one unit `query` asks about, when kept rows can answer it: in an order known here, of a
/// unit whose looks are all that changes it, which a folder's files are not.
fn answerable<'u>(units: &'u [Unit], query: &ListQuery) -> Option<&'u Unit> {
    let [unit] = units else {
        return None;
    };
    (matches!(query.sort, Sort::Change | Sort::Name)
        && !query.refresh
        && matches!(unit.measurements, Measurements::Ci { .. }))
    .then_some(unit)
}

fn add(sum: &mut Totals, more: &Totals) {
    sum.budgets += more.budgets;
    sum.worse += more.worse;
    sum.fixed += more.fixed;
    sum.accepted += more.accepted;
    sum.better += more.better;
    sum.normal += more.normal;
    sum.learning += more.learning;
    sum.unmeasured += more.unmeasured;
    sum.over_limit += more.over_limit;
}
