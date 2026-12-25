//! The rows onebudgetspec last judged, kept so that a unit's page, its folders and its searches
//! judge each of its budgets once, and so do the lists of an overview.
//!
//! A list judges every budget of the units it names whatever it filters, and onebudgetspec keeps
//! no judged row: its derived file holds measurements alone. Here the wider list is asked
//! for once and the narrower ones are picked from it with onebudgetspec's own filter, order and
//! totals. What is kept answers only while onebudgetspec would judge the same: the same units and
//! window, the same settings, no look at a unit since.
//!
//! Of a list of several units only the first [`CHANGED_KEPT`] changed budgets are kept, which are
//! what an overview shows, and every row of one unit alone, so that a server holds little however
//! many units it answers for.

use std::num::NonZeroU32;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use onebudgetspec_core::config::{self, ConfigError, Configuration, Sources};
use onebudgetspec_core::history::{
    self, BudgetRow, BudgetState, Filter, HistoryError, HistoryList, ListQuery, Measurements,
    PAGE_ROWS, QueryError, Reader, Sort, Store, Totals, Unit,
};

/// How long a window asked for with no end keeps the end it was judged at: as long as the app
/// waits before it looks again.
const KEPT: Duration = Duration::from_mins(10);

/// How many changed budgets are kept of a list of several units: many times what an overview's
/// lists show, and a few megabytes.
const CHANGED_KEPT: NonZeroU32 = NonZeroU32::new(1000).unwrap();

/// The states of a budget that changed, which an overview lists.
const CHANGED: [BudgetState; 4] = [
    BudgetState::Worse,
    BudgetState::Fixed,
    BudgetState::Accepted,
    BudgetState::Better,
];

/// The unit judged last, and the units last judged together: others replace them.
#[derive(Default)]
pub(crate) struct Judged {
    one: Slot,
    several: Slot,
}

type Slot = Mutex<Option<Arc<JudgedUnits>>>;

fn slot(slot: &Slot) -> MutexGuard<'_, Option<Arc<JudgedUnits>>> {
    slot.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The rows judged of some units over a window.
struct JudgedUnits {
    units: Vec<Unit>,
    /// The window as it was asked for, either end left to onebudgetspec's default.
    since: Option<DateTime<Utc>>,
    until: Option<DateTime<Utc>>,
    settings: Configuration,
    /// When each unit was last looked at, as the cache said before it was judged.
    looked: Vec<Option<DateTime<Utc>>>,
    at: Instant,
    /// The whole list, the rows taken out: its totals count every budget, kept or not.
    document: HistoryList,
    /// In [`Sort::Change`]'s order: every row of one unit, else the first [`CHANGED_KEPT`] in a
    /// [`CHANGED`] state.
    rows: Vec<BudgetRow>,
}

impl Judged {
    fn slot_of(&self, units: &[Unit]) -> &Slot {
        if units.len() == 1 {
            &self.one
        } else {
            &self.several
        }
    }

    /// The answer to `query` over `units`, from the rows kept; `None` when they do not hold it.
    pub(crate) fn answer(
        &self,
        store: &Store,
        sources: &Sources,
        units: &[Unit],
        query: &ListQuery,
    ) -> Option<HistoryList> {
        if !answerable(units, query) {
            return None;
        }
        let kept = slot(self.slot_of(units)).clone()?;
        let stands = kept.units == units
            && (kept.since, kept.until) == (query.since, query.until)
            && (query.until.is_some() || kept.at.elapsed() < KEPT)
            && looked(store, units).is_ok_and(|looked| looked == kept.looked)
            && settings(sources).is_ok_and(|settings| settings == kept.settings);
        if stands { kept.pick(query) } else { None }
    }

    /// Judge every budget of `units` over `query`'s window and keep the rows, then answer
    /// `query` from them; `None` when it is a question for onebudgetspec itself.
    pub(crate) fn judge(
        &self,
        store: &Store,
        reader: &Reader<'_>,
        sources: &Sources,
        units: &[Unit],
        query: &ListQuery,
    ) -> Result<Option<HistoryList>, QueryError> {
        if !answerable(units, query) {
            return Ok(None);
        }
        // What this replaces is let go of first, so that both are never held together.
        *slot(self.slot_of(units)) = None;
        // Read before the units are, so that a change meanwhile leaves the rows behind it.
        let settings = settings(sources)?;
        let looked = looked(store, units)?;
        let mut wide = ListQuery::new();
        wide.units = units.iter().map(|unit| unit.repository.clone()).collect();
        (wide.since, wide.until) = (query.since, query.until);
        if units.len() == 1 {
            wide.limit = Some(NonZeroU32::MAX);
        } else {
            wide.states = CHANGED.to_vec();
            wide.limit = Some(CHANGED_KEPT);
        }
        let mut document = history::list(reader, &wide)?;
        let kept = JudgedUnits {
            units: units.to_vec(),
            since: query.since,
            until: query.until,
            settings,
            // One never looked at was looked at to answer this.
            looked: looked
                .into_iter()
                .zip(&document.units)
                .map(|(looked, listed)| looked.or(listed.refreshed_at))
                .collect(),
            at: Instant::now(),
            rows: std::mem::take(&mut document.rows),
            document,
        };
        let answer = kept.pick(query);
        *slot(self.slot_of(units)) = Some(Arc::new(kept));
        Ok(answer)
    }

    /// After a look at `unit` that ended at `now`: the rows it is among are let go of when it
    /// found newer results, or when another program had looked since they were judged, as
    /// `before` tells; else they stand, looked at `now`.
    pub(crate) fn looked(
        &self,
        unit: &Unit,
        found_newer: bool,
        before: Option<DateTime<Utc>>,
        now: Option<DateTime<Utc>>,
    ) {
        let holds = |held: &Unit| held.repository == unit.repository;
        for of in [&self.one, &self.several] {
            let mut slot = slot(of);
            let Some(kept) = slot.take_if(|kept| kept.units.iter().any(holds)) else {
                continue;
            };
            // Held by a question answering just now: judged again rather than waited for.
            let Ok(mut kept) = Arc::try_unwrap(kept) else {
                continue;
            };
            let mut stands = !found_newer;
            for ((held, looked), listed) in kept
                .units
                .iter()
                .zip(&mut kept.looked)
                .zip(&mut kept.document.units)
            {
                if holds(held) {
                    stands &= *looked == before;
                    *looked = now;
                    listed.refreshed_at = now;
                }
            }
            if stands {
                *slot = Some(Arc::new(kept));
            }
        }
    }
}

impl JudgedUnits {
    /// `query`'s page of these rows; `None` for one that reaches past the rows kept, and for a
    /// cursor past the ones it matches, which onebudgetspec refuses.
    fn pick(&self, query: &ListQuery) -> Option<HistoryList> {
        let start = match query.cursor {
            None => 0,
            Some(cursor) => cursor.to_string().parse::<usize>().ok()?,
        };
        let limit = usize::try_from(query.limit.unwrap_or(PAGE_ROWS).get()).unwrap_or(usize::MAX);
        let mut rows: Vec<&BudgetRow> = self.rows.iter().collect();
        let mut answer = self.document.clone();
        if query.filter != Filter::new() {
            // Asked of one unit alone, whose every row is kept.
            rows.retain(|row| query.filter.keeps(row));
            let mut totals = Totals::default();
            for row in &rows {
                add(&mut totals, &history::totals(std::slice::from_ref(*row)));
            }
            answer.totals = totals;
            for listed in &mut answer.units {
                listed.totals = totals;
            }
        }
        let mut matched = answer.totals.budgets;
        if !query.states.is_empty() {
            rows.retain(|row| query.states.contains(&row.state));
            matched = in_states(&answer.totals, &query.states)?;
        }
        if query.sort == Sort::Name {
            // `Sort::Name`'s order, which onebudgetspec offers no comparison of.
            rows.sort_by_cached_key(|row| (row.id.to_lowercase(), &row.id, &row.file));
        }
        let matched = usize::try_from(matched).unwrap_or(usize::MAX);
        let end = start.saturating_add(limit).min(matched);
        answer.rows = rows
            .get(start..end)?
            .iter()
            .map(|row| (*row).clone())
            .collect();
        answer.next_cursor = (end < matched).then(|| end.to_string());
        answer.observed_at = Utc::now();
        Some(answer)
    }
}

/// When each of `units` was last looked at.
fn looked(store: &Store, units: &[Unit]) -> Result<Vec<Option<DateTime<Utc>>>, HistoryError> {
    units
        .iter()
        .map(|unit| history::refreshed_at(store, unit))
        .collect()
}

/// Every setting a unit is judged by but those its own saved results state, which change only as
/// its history does: resolved as a unit's are, so that none hides behind the project file, which
/// no unit is judged by.
fn settings(sources: &Sources) -> Result<Configuration, ConfigError> {
    config::resolve_for_unit(sources, None, "no saved result")
}

/// Whether kept rows can answer `query`: of units whose looks are all that changes them, which a
/// folder's files are not, and in an order known here; of several, for changed budgets alone,
/// biggest change first and none filtered out.
fn answerable(units: &[Unit], query: &ListQuery) -> bool {
    let kept = match units {
        [] => false,
        [_] => matches!(query.sort, Sort::Change | Sort::Name),
        _ => {
            query.sort == Sort::Change
                && query.filter == Filter::new()
                && !query.states.is_empty()
                && query.states.iter().all(|state| CHANGED.contains(state))
        }
    };
    kept && !query.refresh
        && units
            .iter()
            .all(|unit| matches!(unit.measurements, Measurements::Ci { .. }))
}

/// How many of the budgets `totals` counts are in one of `states`; `None` for one it does not say.
fn in_states(totals: &Totals, states: &[BudgetState]) -> Option<u32> {
    let count = |state: &BudgetState| match state {
        BudgetState::Worse => Some(totals.worse),
        BudgetState::Fixed => Some(totals.fixed),
        BudgetState::Accepted => Some(totals.accepted),
        BudgetState::Better => Some(totals.better),
        BudgetState::Normal => Some(totals.normal),
        BudgetState::Learning => Some(totals.learning),
        BudgetState::Unmeasured => Some(totals.unmeasured),
        // One a later onebudgetspec adds is its own to count.
        _ => None,
    };
    let distinct = |at: usize| !states[..at].contains(&states[at]);
    states
        .iter()
        .enumerate()
        .filter(|(at, _)| distinct(*at))
        .map(|(_, state)| count(state))
        .sum()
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
