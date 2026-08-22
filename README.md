# other-state-tax-credit

Apportions income and prorates equity compensation to enable calculating **Other-State Tax Credits**.

## Background

When you work in multiple US states, each state may independently claim the
right to tax your equity compensation. Filing requires knowing, for each
state, how much income it can tax and in what capacity — resident (worldwide
income) or nonresident (sourced income only). Part-year residents must split
income between the portion of the year they were resident and the portion they
were not. Where two states tax the same dollar, the overlap is resolved
through other-state tax credits (OSTCs), which require the dollar amount of
income sourced to each nonresident state.

Due to state statutes and regulations, Box 16 ("State wages, tips, etc.") of
Form W-2 often contains an **overestimate** of state tax liability. This
program intends to compute corrected figures. It takes your RSU vesting
schedules, ESPP purchase/sale records, work-location history, and domicile
timeline, then produces per-state income split by filing status (resident vs.
nonresident) along with the cross-state amounts needed for OSTC worksheets.

Salary and other non-equity W-2 compensation is prorated by working-day
fraction over each calendar year. RSU income is allocated over the grant-to-vest
window, and ESPP ordinary income over the offering period (offering start
through purchase date), per
[20 NYCRR Section 132.18(a)](https://www.law.cornell.edu/regulations/new-york/20-NYCRR-132.18),
[TSB-M07(7)I](https://www.tax.ny.gov/pdf/memos/income/m07_7i.pdf), and
[Instructions for Form IT-203-F](https://www.tax.ny.gov/pdf/current_forms/it/it203fi.pdf).

### Multi-state claiming

Each working day's income is claimed by the **union** of your **domicile
state** on that date, any **statutory residence** states for that year, and any
applicable **nonresident sourcing states** — minus states that are suppressed.
State taxable income may therefore sum to more than 100% of federal
amount when multiple states independently claim the same income.

### Resident vs. nonresident classification

For each claiming state, the program classifies the income as either
**resident** (the taxpayer was domiciled there or had statutory residence at
the income recognition date) or **nonresident** (the state's claim arises
from its own legal sourcing rule, often involving physical presence). A single
state can appear in both categories within the same tax year if residency
changes mid-year — for example, an RSU vesting while domiciled in NY produces
resident NY income, while a later vest after moving to CA produces nonresident
NY source income.

The OSTC section cross-references every (resident state, nonresident state)
pair and reports the income amounts: "while resident of CA, $X of RSU income
was sourced to NY." These are the figures that go on the resident state's
OSTC worksheet.

### Suppression rules

A nonresident sourcing state is suppressed (excluded from the claiming states) when:

1. **No-income-tax state** — The state does not levy a personal income tax on
   earned income (AK, FL, NV, NH, SD, TN, TX, WA, WY). Always suppressed;
   you cannot file there regardless.

2. **De minimis exception** — Fewer than 10 work days in the state for the
   year AND no **new** reporting event (W-2/1099) was filed for that state.
   Suppressed only when **one or fewer** residence states claim the income.
   When multiple residence states claim it, the de minimis state is kept so
   the taxpayer can file there and obtain credits to offset the otherwise
   unrelieved double taxation between residence states.

## Limitations

- `work-location.csv` records physical presence. You must encode any additional
  legal source-state claims in `tax-sourcing.csv`. In particular, remote work
  outside New York may also be New York-sourced under its
  [convenience-of-the-employer rule](https://www.tax.ny.gov/pit/file/nonresident-faqs.htm).
- Weekend work (for example, Sunday travel or Saturday meetings) is not yet modeled; weekends are always excluded.
- Schwab import: the CSV export is missing data; use API JSON instead.
- The optional AU-262.55 worksite report assumes full-year employment with one employer.

### Physical location versus tax sourcing

The physical state in `work-location.csv` is a source state by default.
`tax-sourcing.csv` adds states whose independent legal rules source the same
work days. Multiple states may therefore source one day. For example, New York
may treat an out-of-state telecommuting day as a New York work day, while a
physical-presence state may independently source services performed there. See
New York's [telecommuting FAQ](https://www.tax.ny.gov/pit/file/nonresident-faqs.htm)
and California's [nonresident guidance](https://www.ftb.ca.gov/file/personal/residency-status/part-year-and-nonresident.html).

No-income-tax and de minimis suppression happens after these candidate source
states are assembled.

## Optional AU-262.55 worksite report

Tax allocation requires no address data. If `work-site.csv` is present, the CLI
also prints the calendar-day and physical-worksite information used to answer
New York's
[AU-262.55 Income Allocation Questionnaire](https://www.tax.ny.gov/pdf/questionnaires/au-262.55.pdf).
The report is omitted entirely when `work-site.csv` is absent.

For each working date, an entry in `work-on-site.csv` selects an explicit site.
Otherwise the physical state from `work-location.csv` selects the unique site
whose `default-interval` covers the date. Site state and physical state must
agree. Missing defaults remain visibly unclassified rather than being guessed.

## Usage

1. Create and enter a data directory, e.g. `my-data/`
1. Sign in to Schwab
1. Navigate to Accounts > Equity Awards > [View Equity Details](https://client.schwab.com/app/accounts/equityawards/#/equityTodayView)
1. Download Awards.json from https://ausgateway.schwab.com/api/is.EacDashboardWeb/v1/Awards?Type=All&EsppData=True&AllowFullDetails=true&IsHistoricalAwards=true&PendingTransactions=true
1. Navigate to Accounts > [Transaction History](https://client.schwab.com/app/accounts/history/#/) > Equity Award Center > Last 4 years > Export > JSON and save
1. Populate `work-location.csv` with physical work-state intervals:

   ```csv
   interval,location
   2024-08-01/2024-08-15,US-TX
   2024-08-16/2024-08-31,US-NY
   ```

   - `interval` is an [ISO 8601 Time Interval](https://en.wikipedia.org/wiki/ISO_8601#Time_intervals) (closed interval)
   - `location` is the state where the work was physically performed, as an
     [ISO 3166-2](https://en.wikipedia.org/wiki/ISO_3166-2:US) subdivision
   - Overlapping physical-location intervals are errors

1. Optionally populate `tax-sourcing.csv` when another state also treats work
   as state-sourced:

   ```csv
   interval,state
   2024-01-01/2024-12-31,US-NY
   ```

   - Each row adds a source-state claim; it does not replace the physical state
   - Different states may have overlapping intervals and will each receive the day
   - Overlapping intervals for the same state are rejected as redundant
   - Omit this file when sourcing follows physical presence alone

1. Populate `domicile.csv` with your state of domicile over time:

   ```csv
   interval,state
   2024-01-01/2024-06-30,US-NY
   2024-07-01/2024-12-31,US-CA
   ```

   - `interval` is a closed date interval (or a single date)
   - `state` is an ISO 3166-2 subdivision
   - Everyone is domiciled somewhere; this file is required

1. Optionally populate `statutory-residence.csv` if you triggered statutory
   residence in a state (e.g. 183-day + permanent place of abode rule):

   ```csv
   year,state
   2025,US-NY
   ```

1. Optionally populate `reporting-events.csv` to record which states had
   income reported on a W-2 or 1099 each year. This prevents the de minimis
   exception from suppressing those states:

   ```csv
   year,state
   2024,US-NY
   2024,US-CA
   ```

1. Optionally populate `holidays.csv` to exclude non-working weekdays from both the numerator and denominator:

   ```csv
   interval,category
   2025-01-01,holiday
   2025-02-14,vacation
   2025-07-03/2025-07-04,holiday
   ```

   - `interval` may be either a single date (for one day off) or a closed date interval
   - `category` is a free-form label such as `holiday`, `vacation`, `sick`, or `leave`
   - Weekends are always excluded automatically; `holidays.csv` is for non-working weekdays

1. Optionally populate `work-site.csv` to enable physical-worksite reporting:

   ```csv
   site-id,address,state,default-interval
   austin-home,"100 Main St, Austin, TX 78701",US-TX,2024-01-01/2025-12-31
   ny-home,"100 Broadway, New York, NY 10001",US-NY,2024-01-01/2025-12-31
   austin-office,"200 Congress Ave, Austin, TX 78701",US-TX,
   ny-office,"1 Madison Ave, New York, NY 10010",US-NY,
   ```

   - `site-id` is a unique name used by `work-on-site.csv`
   - Addresses containing commas must be quoted as ordinary CSV fields
   - A populated `default-interval` makes that site the default for its state
     during the closed interval; a blank value makes it available only by ID
   - Default intervals may overlap across states but not within one state

1. Optionally populate `work-on-site.csv` with exceptions to the default site:

   ```csv
   date,site-id
   2024-08-06,austin-office
   2024-08-20,ny-office
   ```

   - Each date must be a modeled working day covered by `work-location.csv`
   - Rows before the earliest modeled calendar year or after the latest date in
     `work-location.csv` are ignored
   - The selected site's state must match that date's physical state
   - `work-on-site.csv` requires `work-site.csv`

1. Any working weekday not covered by `work-location.csv` is physically
   unclassified. It still counts in the denominator and may still be attributed
   to states explicitly covering it in `tax-sourcing.csv`.

1. `npm run dev -- /path/to/data/`
