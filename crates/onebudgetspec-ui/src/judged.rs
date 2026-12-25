//! The rows onebudgetspec last judged, kept so that one window's lists judge each budget once.
//!
//! A list judges every budget of the repositories it names whatever it filters, so a page's
//! top changes, its folder, its search and its counts would each judge them all again. Here the
//! whole list is asked for once and the narrower ones are picked from it with onebudgetspec's
//! own filter, order and totals. What is kept answers only while it is what onebudgetspec would
//! read again: the same settings, the same units, no newer look at any of them.

use std::collections::HashMap;
use std::num::NonZeroU32;
use std::panic::resume_unwind;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use onebudgetspec_core::config::{self, ConfigError, Configuration, Sources};
use onebudgetspec_core::history::query::PAGE_ROWS;
use onebudgetspec_core::history::{
    self, BudgetRow, Filter, HistoryList, ListQuery, ListedUnit, Measurements, QueryError, Reader,
    Sort, Store, Totals, Unit,
};

/// How long a window asked for with no end keeps the end it was judged at: as long as the app
/// waits before it looks again.
const KEPT: Duration = Duration::from_mins(10);

/// How many units are judged at once, as onebudgetspec's own list of several does.
const UNITS_AT_ONCE: usize = 4;

/// A window as a question names it, either end left to onebudgetspec's default.
type Asked = (Option<DateTime<Utc>>, Option<DateTime<Utc>>);

/// The one window judged last: another replaces it, so no more than one is ever held.
#[derive(Default)]
pub(crate) struct Judged(Mutex<Option<Window>>);

struct Window {
    asked: Asked,
    configuration: Arc<Configuration>,
    units: HashMap<String, Arc<JudgedUnit>>,
}

/// Every row of one unit over the window.
struct JudgedUnit {
    source: Unit,
    /// When the unit was last looked at, as the cache said before it was judged.
    looked: Option<DateTime<Utc>>,
    judged: Instant,
    /// Its whole list with its rows taken out: the window, the unit and its notes.
    document: HistoryList,
    listed: ListedUnit,
    rows: Vec<BudgetRow>,
}

impl Judged {
    fn window(&self) -> MutexGuard<'_, Option<Window>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Let go of every row, for a question that needs the room.
    pub(crate) fn let_go(&self) {
        *self.window() = None;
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
        let (kept, configuration) = {
            let window = self.window();
            let window = window
                .as_ref()
                .filter(|window| window.asked == (query.since, query.until))?;
            let kept = units
                .iter()
                .map(|unit| window.units.get(&unit.repository).cloned())
                .collect::<Option<Vec<_>>>()?;
            (kept, Arc::clone(&window.configuration))
        };
        let current = kept.iter().zip(units).all(|(kept, unit)| {
            kept.source == *unit
                && (query.until.is_some() || kept.judged.elapsed() < KEPT)
                && history::refreshed_at(store, unit).is_ok_and(|looked| looked == kept.looked)
        });
        // Units judged at different times are of windows that end at different times.
        let together = kept
            .windows(2)
            .all(|pair| pair[0].document.window == pair[1].document.window);
        if !current || !together || settings(sources).ok()? != *configuration {
            return None;
        }
        pick(&kept, query)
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
        let configuration = Arc::new(settings(sources)?);
        let asked = (query.since, query.until);
        {
            // What this replaces is let go of first, so that two are never held together.
            let mut window = self.window();
            match window.as_mut() {
                Some(held) if held.asked == asked && held.configuration == configuration => {
                    held.units
                        .retain(|name, _| units.iter().all(|unit| unit.repository != *name));
                }
                _ => *window = None,
            }
        }
        // One end for every unit, so that their rows stand in one window.
        let until = query.until.unwrap_or_else(Utc::now);
        let kept = side_by_side(units, |unit| {
            // Read before the unit is, so that a look meanwhile leaves the rows behind it.
            let looked = history::refreshed_at(store, unit)?;
            let mut whole = ListQuery::new();
            whole.units = vec![unit.repository.clone()];
            whole.since = query.since;
            whole.until = Some(until);
            whole.limit = Some(NonZeroU32::MAX);
            let mut document = history::list(reader, &whole)?;
            let rows = std::mem::take(&mut document.rows);
            let listed = document.units.pop().ok_or_else(|| {
                QueryError::Invalid(format!("{} was not answered for", unit.repository))
            })?;
            Ok(Arc::new(JudgedUnit {
                source: unit.clone(),
                // One never looked at was looked at to answer this.
                looked: looked.or(listed.refreshed_at),
                judged: Instant::now(),
                document,
                listed,
                rows,
            }))
        })?;
        let answer = pick(&kept, query);
        let mut window = self.window();
        let window = window.get_or_insert_with(|| Window {
            asked,
            configuration,
            units: HashMap::new(),
        });
        for unit in kept {
            window.units.insert(unit.source.repository.clone(), unit);
        }
        Ok(answer)
    }

    /// After a look at `unit` that ended at `now`: its rows are let go of when it found newer
    /// results, or when the cache was looked at by another program since they were judged, as
    /// `before` tells; else they stand, looked at `now`.
    pub(crate) fn looked(
        &self,
        unit: &Unit,
        found_newer: bool,
        before: Option<DateTime<Utc>>,
        now: Option<DateTime<Utc>>,
    ) {
        let mut window = self.window();
        let Some(window) = window.as_mut() else {
            return;
        };
        let Some(kept) = window.units.remove(&unit.repository) else {
            return;
        };
        if found_newer || kept.looked != before {
            return;
        }
        // Held by a question answering just now: it is judged again rather than waited for.
        if let Ok(mut kept) = Arc::try_unwrap(kept) {
            kept.looked = now;
            kept.listed.refreshed_at = now;
            window.units.insert(unit.repository.clone(), Arc::new(kept));
        }
    }
}

/// Every setting a unit is judged by but those its own saved results state, which change only as
/// its history does: resolved as a unit's are, so that none hides behind the project file, which
/// no unit is judged by.
fn settings(sources: &Sources) -> Result<Configuration, ConfigError> {
    config::resolve_for_unit(sources, None, "no saved result")
}

/// Whether kept rows can answer `query`: in an order known here, over distinct units whose looks
/// are all that changes them, which a folder's files are not.
fn answerable(units: &[Unit], query: &ListQuery) -> bool {
    matches!(query.sort, Sort::Change | Sort::Name)
        && !query.refresh
        && !units.is_empty()
        && units.iter().enumerate().all(|(index, unit)| {
            matches!(unit.measurements, Measurements::Ci { .. })
                && units[..index]
                    .iter()
                    .all(|earlier| earlier.repository != unit.repository)
        })
}

/// `work` of each of `units`, in their order, on at most [`UNITS_AT_ONCE`] threads, each taking
/// the next unit as it finishes the last; the first unit's error where any fails.
fn side_by_side<T: Send>(
    units: &[Unit],
    work: impl Fn(&Unit) -> Result<T, QueryError> + Sync,
) -> Result<Vec<T>, QueryError> {
    let next = AtomicUsize::new(0);
    let drain = || {
        let mut done = Vec::new();
        while let Some((index, unit)) = {
            let index = next.fetch_add(1, Ordering::Relaxed);
            units.get(index).map(|unit| (index, unit))
        } {
            done.push((index, work(unit)));
        }
        done
    };
    let mut done = std::thread::scope(|scope| {
        let others: Vec<_> = (1..UNITS_AT_ONCE.min(units.len()))
            .map(|_| scope.spawn(drain))
            .collect();
        let mut done = drain();
        for other in others {
            done.extend(other.join().unwrap_or_else(|panic| resume_unwind(panic)));
        }
        done
    });
    done.sort_by_key(|(index, _)| *index);
    done.into_iter().map(|(_, answer)| answer).collect()
}

/// `query`'s page of the rows `kept`; `None` for a cursor past them, which onebudgetspec refuses.
fn pick(kept: &[Arc<JudgedUnit>], query: &ListQuery) -> Option<HistoryList> {
    let mut answer = kept.first()?.document.clone();
    answer.observed_at = Utc::now();
    answer.notes.clear();
    answer.totals = Totals::default();
    let everything = query.filter == Filter::new();
    let mut rows: Vec<&BudgetRow> = Vec::new();
    for unit in kept {
        let mut listed = unit.listed.clone();
        if !everything {
            listed.totals = Totals::default();
        }
        for row in &unit.rows {
            if !everything {
                if !query.filter.keeps(row) {
                    continue;
                }
                add(
                    &mut listed.totals,
                    &history::totals(std::slice::from_ref(row)),
                );
            }
            if query.states.is_empty() || query.states.contains(&row.state) {
                rows.push(row);
            }
        }
        add(&mut answer.totals, &listed.totals);
        answer.units.push(listed);
        answer.notes.extend(unit.document.notes.iter().cloned());
    }
    if query.sort == Sort::Name {
        // `Sort::Name`'s order, which onebudgetspec offers no comparison of.
        rows.sort_by_cached_key(|row| (row.id.to_lowercase(), &row.id, &row.file, &row.unit));
    } else {
        rows.sort_by(|left, right| history::compare_rows(left, right));
    }
    let start = match query.cursor {
        None => 0,
        Some(cursor) => cursor.to_string().parse::<usize>().ok()?,
    };
    if start > rows.len() {
        return None;
    }
    let limit = usize::try_from(query.limit.unwrap_or(PAGE_ROWS).get()).unwrap_or(usize::MAX);
    let end = start.saturating_add(limit).min(rows.len());
    answer.next_cursor = (end < rows.len()).then(|| end.to_string());
    answer.rows = rows[start..end].iter().map(|row| (*row).clone()).collect();
    Some(answer)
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
