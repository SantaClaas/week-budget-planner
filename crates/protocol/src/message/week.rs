//! The minutes the week counts in (see src/plan/time.ts).

/// Minutes in a slot. Every start, length and budget is on one.
pub(crate) const MINUTES_PER_SLOT: u16 = 15;
/// Minutes in a day.
pub(crate) const MINUTES_PER_DAY: u16 = 1440;
/// Minutes in the week.
pub(crate) const MINUTES_PER_WEEK: u16 = 7 * MINUTES_PER_DAY;
