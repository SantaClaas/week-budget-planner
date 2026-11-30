//! The minutes the week counts in (see src/plan/time.ts).

/// Minutes per slot. Every start, length and budget is on one.
pub(crate) const SLOT: u16 = 15;
/// Minutes in a day.
pub(crate) const DAY: u16 = 1440;
/// Minutes in the week.
pub(crate) const WEEK: u16 = 7 * DAY;
