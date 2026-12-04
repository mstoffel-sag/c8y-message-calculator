/**
 * The downloadable workbook.
 *
 * Laid out to mirror the Sales Configurator's own row structure: each period
 * occupies the same rows the Configurator uses for it, with the label in column
 * C and the value in column D. That makes the transfer a column copy rather
 * than a retyping exercise -- select D21:D47 here, paste at D21 there.
 *
 * The price columns are deliberately absent. This workbook carries quantities
 * and nothing else, so it can be mailed to a customer without anyone checking
 * first (CONCEPT.md section 1).
 */

import {
  DATAHUB_MONTH_STEP,
  HYPERSCALER_LABEL,
  layoutOf,
  lineValue,
} from './configurator.js';
import { COUNTER_KEYS, COUNTER_LABELS } from './types.js';
import { formatRatePeriod } from './cadence.js';
import { formatDuration } from './duration.js';
import { formatMonth } from './calendar.js';
import { measurementView } from './diagram.js';
import { machineCountIn } from './compute.js';
import { DEFAULT_RETENTION_DAYS, storageForPeriod } from './storage.js';
import { en, translate } from '../i18n/index.js';
import type { MetricKind, Period, PeriodStorage, Scenario, ScenarioResult } from './types.js';
import { colName } from '../xlsx/writer.js';
import type { Cell, Row, Sheet } from '../xlsx/writer.js';
import { MESSAGE_BILLING_UNIT, commitmentFor, periodQuotes } from './commitment.js';

const COL = { category: 2, label: 3, value: 4, unit: 6, note: 7 } as const;

/**
 * The retention windows behind a period's figure, in words.
 *
 * A tenant that keeps every measurement type for the same time gets one number;
 * one that keeps them for different times gets the span, because a single
 * number would be a claim the scenario does not make.
 */
function retentionSpan(storage: PeriodStorage): string {
  const longest = storage.peak?.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const shortest = storage.peak?.retentionDaysShortest ?? longest;
  return shortest === longest ? `${longest} days` : `${shortest} to ${longest} days`;
}

/** Which Cumulocity element each kind writes to, for the Design sheet. */
const ELEMENT_OF: Partial<Record<MetricKind, string>> = {
  occurrence: 'an event',
  condition: 'an alarm (raise + clear)',
  inventory: 'the managed object',
  command: 'an operation (+ status updates)',
};

function row(r: number, cells: Cell[]): Row {
  return { row: r, cells };
}

function text(col: number, value: string, style?: Cell['style']): Cell {
  return { col, value, style };
}

function num(col: number, value: number, style: Cell['style'] = 'number'): Cell {
  return { col, value, style };
}

/** Sheet 2: the design the numbers came from. */
function designSheet(scenario: Scenario): Sheet {
  const rows: Row[] = [
    row(1, [text(1, 'What each machine sends', 'title')]),
    row(2, [
      text(
        1,
        'One row per reading. Readings sharing a measurement share one message; anything on its own costs a message of its own.',
        'note',
      ),
    ]),
    row(4, [
      text(1, 'Machine type', 'heading'),
      text(2, 'Machines', 'heading'),
      // Descriptive: no counter reads it. It is here because the first question
      // anyone asks of a finished estimate is how the data gets in.
      text(3, 'Talks', 'heading'),
      text(4, 'Reading', 'heading'),
      // How many series the row stands for: 1 for a named reading, 450 for a
      // row that says "PLC tags". The device team reads this sheet to build
      // the payload, and the count is what tells them how wide it is.
      text(5, 'Series', 'heading'),
      text(6, 'Unit', 'heading'),
      text(7, 'Kind', 'heading'),
      text(8, 'How often', 'heading'),
      text(9, 'Travels in', 'heading'),
      text(10, 'Shared', 'heading'),
      text(11, 'Msg / machine / month', 'heading'),
    ]),
  ];

  let r = 5;
  for (const mt of scenario.machineTypes) {
    const view = measurementView(mt, scenario.settings.fragmentPrefix, {
      maxMembersPerGroup: 1000,
      maxRows: 100_000,
    });

    for (const group of view.groups) {
      group.members.forEach((m, k) => {
        const metric = mt.metrics.find((x) => x.id === m.metricId);
        rows.push(
          row(r++, [
            text(1, k === 0 ? mt.name || 'Unnamed' : ''),
            k === 0 ? num(2, mt.machineCount) : text(2, ''),
            text(3, k === 0 ? mt.protocol?.trim() || '' : ''),
            text(4, m.name),
            num(5, m.seriesCount),
            text(6, m.unit),
            text(7, metric?.kind ?? ''),
            text(8, group.intervalSeconds === undefined
              ? 'on change'
              : `every ${formatDuration(group.intervalSeconds)}`),
            // Where more series were asked for than fit the platform's
            // recommendation, the name is the family rather than one type: the
            // design sends the number in brackets, and the device team needs
            // to see that before they build one.
            text(9, group.types > 1
              ? `${group.fragmentName} (x${group.types})`
              : group.fragmentName),
            text(10, group.shared ? 'shared' : 'alone'),
            // The message cost belongs to the measurement, not to each reading
            // in it -- so it is stated once, against the first row.
            k === 0 ? num(11, group.messagesPerMonth) : text(11, ''),
          ]),
        );
      });
    }

    // Everything that is not a measurement: one message each, nothing to group.
    for (const metric of mt.metrics) {
      if (metric.kind === 'continuous') continue;
      rows.push(
        row(r++, [
          text(1, ''),
          text(2, ''),
          text(3, ''),
          text(4, metric.name),
          num(5, 1),
          text(6, metric.unit),
          text(7, metric.kind),
          text(8, formatRatePeriod(metric.cadence)),
          text(9, ELEMENT_OF[metric.kind] ?? ''),
          text(10, 'alone'),
          text(11, ''),
        ]),
      );
    }
    r += 1;
  }

  rows.push(
    row(r + 1, [
      text(
        1,
        'Readings stored does not change with grouping -- only the number of messages does.',
        'note',
      ),
    ]),
  );

  return {
    name: 'Machine Data',
    columnWidths: [22, 10, 22, 26, 8, 8, 12, 18, 26, 9, 21],
    freezeRows: 4,
    rows,
  };
}

/** Sheet 3: every calendar month, so the range is evidence rather than a claim. */
function monthsSheet(result: ScenarioResult, scenario: Scenario): Sheet {
  const rows: Row[] = [
    row(1, [text(1, 'Month by month', 'title')]),
    row(2, [
      text(
        1,
        'Billing runs on calendar months, so a 28-day February and a 31-day January differ by 11 % on identical behaviour. The peak month of each period is what the Configurator sheet quotes.',
        'note',
      ),
    ]),
    row(4, [
      text(1, 'Month', 'heading'),
      text(2, 'Days', 'heading'),
      text(3, 'Period', 'heading'),
      ...COUNTER_KEYS.map((key, i) => text(4 + i, COUNTER_LABELS[key], 'heading')),
      text(13, 'Total messages', 'heading'),
      text(14, 'Machines online', 'heading'),
      text(15, 'Avg msg / second', 'heading'),
    ]),
  ];

  result.months.forEach((month, i) => {
    const isPeak = result.periods.some(
      (p) => p.peak.year === month.year && p.peak.month === month.month,
    );
    rows.push(
      row(5 + i, [
        text(1, formatMonth(month.year, month.month), isPeak ? 'label' : 'default'),
        num(2, month.days),
        num(3, month.periodIndex),
        ...COUNTER_KEYS.map((key, c) => num(4 + c, month.counters[key])),
        num(13, month.total, isPeak ? 'numberBold' : 'number'),
        num(14, month.machinesOnline),
        { col: 15, value: Number(month.avgMessagesPerSec.toFixed(2)) },
      ]),
    );
  });

  const after = 6 + result.months.length;
  rows.push(
    row(after, [
      text(
        1,
        `Fleet: ${scenario.machineTypes
          .map((mt) => `${machineCountIn(mt, scenario.periods[0])} x ${mt.name || 'unnamed'}`)
          .join(', ')}.`,
        'note',
      ),
    ]),
  );

  return {
    name: 'Months',
    columnWidths: [16, 6, 7, 14, 12, 12, 12, 12, 14, 14, 13, 13, 16, 14, 14],
    freezeRows: 4,
    rows,
  };
}

/**
 * Sheet 5: operational storage, as a range with its assumptions attached.
 *
 * Two columns for one quantity, because the source figure spans 4x and says
 * "to be verified" twice. Whoever fills in the ODS line picks a number from
 * this; the file will not pick one for them.
 *
 * One row per month and a total row per period, because the quantity is a sum:
 * the platform captures what the database holds at the end of each calendar
 * month, and the period's figure is those captures added up. A reader who only
 * sees the total cannot tell a fleet that filled up in month two from one that
 * filled up in month eleven, and those are different conversations.
 */
function storageSheet(result: ScenarioResult, scenario: Scenario): Sheet {
  const peak = result.peakStorage;
  const fallback = scenario.settings.retentionDays ?? DEFAULT_RETENTION_DAYS;

  const rows: Row[] = [
    row(1, [text(1, 'Operational storage', 'title')]),
    row(2, [text(1, en['engine.storageSourceNote'], 'note')]),
    row(3, [
      text(
        1,
        'Storage is billed on what the database holds at the end of each calendar month, ' +
          'each rounded up to a whole GiB. The ODS line on the Quote sheet holds the period\'s ' +
          'fullest month, rounded up, and is multiplied by the period\'s months -- the safe side, ' +
          'never below the month-end figures added up. The period totals below are those sums. ' +
          'Retention is a rule per type -- measurement type, event type, alarm type, one per ' +
          `operation -- and the scenario default for a type without one is ${fallback} days. ` +
          'An inventory write is the exception: it overwrites the managed object in place, so ' +
          'nothing accumulates, and the object itself is not retention-governed -- every device ' +
          'registered stays counted. The byte figure was measured on datapoints, so the ' +
          '"other" column is the part of the estimate resting on the weaker assumption; it is ' +
          'counted in because leaving it out understates the bill.',
        'note',
      ),
    ]),
    row(5, [
      text(1, 'Month', 'heading'),
      text(2, 'Values written', 'heading'),
      text(3, 'Values at month end', 'heading'),
      text(4, 'Other at month end', 'heading'),
      text(5, 'Days of history', 'heading'),
      text(6, 'GiB at 100 B', 'heading'),
      text(7, 'GiB at 400 B', 'heading'),
      text(8, 'DataHub GiB, low', 'heading'),
      text(9, 'DataHub GiB, high', 'heading'),
    ]),
  ];

  // Months, with each period's sum immediately under its last month: the sum is
  // the quantity, so it belongs beside the figures it was added up from.
  let r = 6;
  let previous: number | undefined;
  const closePeriod = (index: number | undefined): void => {
    if (index === undefined) return;
    const period = result.storageByPeriod.find((p) => p.periodIndex === index);
    if (!period) return;
    rows.push(
      row(r, [
        // The month rows are GiB; their sum is GiB-months, and saying so in
        // the row label is cheaper than a second pair of columns.
        text(1, `Period ${index} total (${period.monthsCounted} months) - GiB-months`, 'heading'),
        text(2, ''),
        text(3, ''),
        text(4, ''),
        text(5, `${retentionSpan(period)} retained`),
        { col: 6, value: Number(period.lowGiBMonths.toFixed(2)), style: 'numberBold' },
        { col: 7, value: Number(period.highGiBMonths.toFixed(2)), style: 'numberBold' },
        { col: 8, value: Number(period.dataHubLowGiBMonths.toFixed(2)) },
        { col: 9, value: Number(period.dataHubHighGiBMonths.toFixed(2)) },
      ]),
    );
    r += 2;
  };

  for (const month of result.storage) {
    if (previous !== undefined && month.periodIndex !== previous) closePeriod(previous);
    const isPeak = peak !== undefined && month.year === peak.year && month.month === peak.month;
    rows.push(
      row(r, [
        text(1, `${formatMonth(month.year, month.month)}${isPeak ? ' (fullest)' : ''}`),
        num(2, Math.round(month.written)),
        num(3, Math.round(month.retainedMeasurements), isPeak ? 'numberBold' : 'number'),
        num(4, Math.round(month.retainedOther)),
        num(5, Math.round(month.daysCovered)),
        { col: 6, value: Number(month.lowGiB.toFixed(2)) },
        { col: 7, value: Number(month.highGiB.toFixed(2)) },
        { col: 8, value: Number(month.dataHubLowGiB.toFixed(2)) },
        { col: 9, value: Number(month.dataHubHighGiB.toFixed(2)) },
      ]),
    );
    previous = month.periodIndex;
    r += 1;
  }
  closePeriod(previous);

  const after = r;
  if (peak !== undefined) {
    rows.push(
      row(after, [
        text(
          1,
          `Fullest month ${formatMonth(peak.year, peak.month)}: ` +
            `${peak.lowGiB.toFixed(1)} to ${peak.highGiB.toFixed(1)} GiB. ` +
            `Each measurement carried ${peak.valuesPerMeasurement.toFixed(1)} values on average, ` +
            'and the envelope is paid once per measurement rather than once per value -- so a ' +
            'bundled fleet sits nearer the bottom of the range than the top.',
          'note',
        ),
      ]),
    );
  }

  return {
    name: 'Storage',
    columnWidths: [26, 16, 18, 17, 15, 14, 14, 17, 18],
    freezeRows: 5,
    rows,
  };
}

/** Sheet 4: the guidance, so a reviewer sees what the tool flagged. */
function guidanceSheet(result: ScenarioResult): Sheet {
  const rows: Row[] = [
    row(1, [text(1, 'Guidance', 'title')]),
    row(3, [
      text(1, 'Rule', 'heading'),
      text(2, 'Severity', 'heading'),
      text(3, 'Finding', 'heading'),
      text(4, 'Detail', 'heading'),
      text(5, 'Msg / month', 'heading'),
    ]),
  ];

  if (result.findings.length === 0) {
    rows.push(row(4, [text(1, 'Nothing to flag.', 'note')]));
  } else {
    result.findings.forEach((finding, i) => {
      rows.push(
        row(4 + i, [
          text(1, finding.rule),
          text(2, finding.severity),
          text(3, translate('en', finding.titleKey, finding.titleParams)),
          text(4, translate('en', finding.detailKey, finding.detailParams)),
          finding.messageDelta === undefined
            ? text(5, '')
            : num(5, Math.round(finding.messageDelta)),
        ]),
      );
    });
  }

  return {
    name: 'Guidance',
    columnWidths: [7, 12, 62, 96, 14],
    freezeRows: 3,
    rows,
  };
}


/* ----------------------------------------------------------------- the quote */

const QUOTE_COL = {
  category: 2,
  label: 3,
  quantity: 4,
  billable: 5,
  unit: 6,
  price: 7,
  total: 8,
} as const;

/** Where the catalog discount is typed, referenced absolutely by every line. */
const DISCOUNT_CELL = '$D$6';
/**
 * Where the DataHub uplift is typed -- DataHub Standard in the edition before
 * December 2026, DataHub 2.0 in that one. The Configurator raises the message
 * rate by it in every period that answers Yes; the percentage itself is
 * internal, so the cell ships empty like every price (CONCEPT.md section 1).
 */
const UPLIFT_CELL = '$D$7';
/**
 * DataHub 2.0 only: the further uplift per twelve months kept beyond the
 * included ones, added to the one above rather than compounded on it. Empty
 * for the same reason.
 */
const RETENTION_UPLIFT_CELL = '$D$8';

/**
 * Sheet 2: the quote, and the commit-to-consume commitment.
 *
 * Ships with **price columns and no prices**. The customer fills in the wizard
 * and sends the file on; the salesperson opens this sheet, types their own unit
 * prices into the shaded column, and every total computes itself -- including
 * the commitment, which is the number a CTC contract is actually signed on.
 *
 * That is what lets the constraint hold (CONCEPT.md §1). The tool supplies every
 * factor except the rate, so the commitment exists in the file without a price
 * ever existing in the tool.
 *
 * Periods run left to right, one column each, and the arithmetic reads across a
 * row: quantity per month per period, billable units over the whole term, unit
 * price, total. The Configurator computes a period as monthly total x months and
 * sums the periods at E18; this is the same expression rearranged so a reader
 * can see every period at once.
 */
function quoteSheet(scenario: Scenario, result: ScenarioResult): Sheet {
  const periods = result.periods;
  const commitment = commitmentFor(scenario, result);
  const quotes = periodQuotes(scenario, result);

  const CAT = 2;
  const LABEL = 3;
  const periodCol = (index: number) => 3 + index;
  const UNIT = 4 + periods.length;
  const TERM = UNIT + 1;
  const PRICE = TERM + 1;
  const TOTAL = PRICE + 1;

  const layout = layoutOf(scenario);
  const items = layout.items;
  const has = (key: string) => items.some((item) => item.key === key);
  // DataHub 2.0 needs one more input than DataHub Standard did -- the uplift
  // per further twelve months -- so in that edition everything from the
  // hyperscaler down sits one row lower. The earlier edition's sheet stays
  // exactly as it was: quotes already sent were made on it.
  const shift = has('dataHubRetention') ? 1 : 0;
  const HYPERSCALER_ROW = 8 + shift;
  const COMMITMENT_ROW = 9 + shift;
  const COMMITMENT_NOTE_ROW = 10 + shift;
  const NOTES_ROW = 11 + shift;
  const MONTHS_ROW = 12 + shift;
  const HEAD_ROW = 13 + shift;
  const FIRST_ITEM = 14 + shift;

  /** "D13*D$11+E13*E$11": a quantity per month, over the term. */
  const overTerm = (r: number, wrap: (cell: string) => string) =>
    periods
      .map((p) => `${wrap(`${colName(periodCol(p.index))}${r}`)}*${colName(periodCol(p.index))}$${MONTHS_ROW}`)
      .join('+');

  const itemRows = items.map((item, i) => ({ item, r: FIRST_ITEM + i }));
  const lastItemRow = FIRST_ITEM + items.length - 1;
  const rowOf = (key: string) => itemRows.find(({ item }) => item.key === key)!.r;
  const messagesRow = rowOf('messages');
  const dataHubRow = rowOf(has('dataHubUplift') ? 'dataHubUplift' : 'dataHubStandard');
  const retentionRow = has('dataHubRetention') ? rowOf('dataHubRetention') : undefined;
  const periodOf = (index: number) => scenario.periods.find((p) => p.index === index);
  const monthlyRow = lastItemRow + 2;
  const periodRow = monthlyRow + 1;
  const totalRow = periodRow + 2;
  const price = (r: number) => `$${colName(PRICE)}$${r}`;

  /**
   * One period's messages at the rate it pays: the Configurator's G27, which is
   * the message price raised by the uplift where DataHub says Yes -- and, for
   * DataHub 2.0, raised again per twelve months kept beyond the included ones,
   * the two uplifts added together. An empty uplift cell adds nothing, so the
   * sheet is right before it is filled.
   */
  const uplift = (col: string) =>
    retentionRow === undefined
      ? UPLIFT_CELL
      : `${UPLIFT_CELL}+${col}${retentionRow}/${DATAHUB_MONTH_STEP}*${RETENTION_UPLIFT_CELL}`;
  const messagesAtRate = (col: string) =>
    `ROUNDUP(${col}${messagesRow}/${MESSAGE_BILLING_UNIT},0)*(1+IF(${col}${dataHubRow}="Yes",${uplift(col)},0))`;

  const rows: Row[] = [
    row(1, [text(CAT, 'Quote', 'title')]),
    row(2, [text(CAT, scenario.name || 'Untitled scenario', 'label')]),
    row(3, [
      text(
        CAT,
        'Quantities come from the estimate. Type your own unit prices into the shaded column and every total follows, including the commitment. This file ships with no prices in it.',
        'note',
      ),
    ]),
    row(4, [
      text(
        CAT,
        `Messages are sold per ${MESSAGE_BILLING_UNIT.toLocaleString('en-GB')} per month, so the term column rounds each period's monthly count up before multiplying by its length.`,
        'note',
      ),
    ]),
    // This line used to open the Configurator sheet. That sheet is gone and the
    // statement is not optional: a file of quantities with a price column must
    // say, on the sheet somebody prices it, that it is not itself a quote.
    row(5, [
      text(
        CAT,
        'Quantities only. This is a volume estimate, not a quote -- no prices, no billable units, no commitment sizing.',
        'note',
      ),
    ]),
    row(6, [
      text(LABEL, 'Catalog discount', 'label'),
      { col: 4, value: null, style: 'percentInput' },
      text(UNIT, 'applies to every line except Messages, as the Configurator does', 'note'),
    ]),
    retentionRow === undefined
      ? row(7, [
          text(LABEL, 'DataHub Standard uplift', 'label'),
          { col: 4, value: null, style: 'percentInput' },
          text(UNIT, 'raises the message rate in every period with DataHub - Standard Deployment at Yes, as the Configurator does', 'note'),
        ])
      : row(7, [
          text(LABEL, 'DataHub 2.0 message uplift', 'label'),
          { col: 4, value: null, style: 'percentInput' },
          text(UNIT, 'raises the message rate in every period with DataHub 2.0 - Message Uplift at Yes, as the Configurator does', 'note'),
        ]),
    ...(retentionRow === undefined
      ? []
      : [
          row(8, [
            text(LABEL, 'DataHub 2.0 uplift per further 12 months', 'label'),
            { col: 4, value: null, style: 'percentInput' as const },
            text(UNIT, 'added to the uplift above for every 12 months of Extended Data Retention, as the Configurator does', 'note'),
          ]),
        ]),
    row(HYPERSCALER_ROW, [
      text(LABEL, 'Hyperscaler', 'label'),
      text(4, HYPERSCALER_LABEL[scenario.settings.hyperscaler ?? 'cumulocity'], 'label'),
      text(UNIT, 'decides which VPN Services price applies, as in the Configurator', 'note'),
    ]),
    row(COMMITMENT_ROW, [
      text(LABEL, 'CTC commitment, whole term', 'label'),
      {
        col: TOTAL,
        value: null,
        style: 'moneyBold',
        // The table's own total, referenced rather than summed twice.
        formula: `${colName(TOTAL)}${totalRow}`,
        cached: 0,
      },
      text(
        UNIT,
        `${commitment.termMonths} months across ${periods.length} period${periods.length === 1 ? '' : 's'}`,
        'note',
      ),
    ]),
    row(COMMITMENT_NOTE_ROW, [
      text(
        LABEL,
        'A commit-to-consume contract is signed on that one number. Discounts, approval thresholds, minimum commitments and currency conversion stay in the Sales Configurator -- this sheet is a working total, not an approved quote.',
        'note',
      ),
    ]),
    // Row 11, the last free one before the period table, so the scenario's own
    // description reads as a caption for the numbers rather than as another
    // note about the file. Omitted entirely when nobody wrote one -- an empty
    // labelled row is worse than no row.
    ...(scenario.notes.trim()
      ? [row(NOTES_ROW, [text(LABEL, 'About this estimate', 'label'), text(UNIT, scenario.notes.trim(), 'note')])]
      : []),
    row(MONTHS_ROW, [
      text(LABEL, 'Months in period', 'label'),
      ...periods.map((p, i) =>
        num(periodCol(p.index), commitment.months[i] ?? 0, 'numberBold'),
      ),
      text(UNIT, 'months', 'note'),
      num(TERM, commitment.termMonths, 'numberBold'),
      text(TOTAL, 'term', 'note'),
    ]),
    row(HEAD_ROW, [
      text(CAT, 'Category', 'heading'),
      text(LABEL, 'Product Name', 'heading'),
      ...periods.map((p) => text(periodCol(p.index), `Period ${p.index} / month`, 'heading')),
      text(UNIT, 'Unit', 'heading'),
      text(TERM, 'Billable units, whole term', 'heading'),
      text(PRICE, 'Unit Price', 'heading'),
      text(TOTAL, 'Total, whole term', 'heading'),
    ]),
  ];

  let lastCategory = '';
  for (const { item, r } of itemRows) {
    const cells: Cell[] = [];
    if (item.group !== lastCategory) {
      cells.push(text(CAT, item.group, 'label'));
      lastCategory = item.group;
    }
    cells.push(text(LABEL, item.label, item.key === 'messages' ? 'label' : 'default'));
    cells.push(text(UNIT, item.unit, 'note'));

    if (item.key === 'messages') {
      // Stated, not referenced. These used to read
      // `SUM(Configurator!D28:D36)` off a second sheet; that sheet is gone, so
      // the quantity lives here. Nothing is lost -- it was one sheet quoting
      // another, and the nine counters that made it up are on Machine Data.
      for (const period of periods) {
        cells.push({
          col: periodCol(period.index),
          value: period.peak.total,
          style: 'numberBold',
        });
      }
      cells.push({
        col: TERM,
        value: null,
        style: 'numberBold',
        // Rounded up per month, then multiplied by the months -- the order the
        // Configurator bills in, and not the same as rounding up at the end.
        // Each period at its peak month: the safe side of the commitment.
        formula: overTerm(r, (cell) => `ROUNDUP(${cell}/${MESSAGE_BILLING_UNIT},0)`),
        cached: commitment.termUnitsQuoted,
      });
      cells.push({ col: PRICE, value: null, style: 'priceInput' });
      // Messages carry their own negotiated rate, so no catalog discount -- but
      // the DataHub uplift, period by period. Not the term column times the
      // price: that would bill an uplift nobody chose, or miss one somebody did.
      cells.push({
        col: TOTAL,
        value: null,
        style: 'money',
        formula: `(${periods
          .map((p) => {
            const c = colName(periodCol(p.index));
            return `${messagesAtRate(c)}*${c}$${MONTHS_ROW}`;
          })
          .join('+')})*${colName(PRICE)}${r}`,
        cached: 0,
      });
    } else {
      const quantities = periods.map((period) => {
        if (item.key === 'ods') {
          // One month in whole GiB, stated or the fullest month's: the term
          // column multiplies it by the months like every other line.
          return quotes.find((q) => q.index === period.index)?.storageGiBPerMonth ?? 0;
        }
        return lineValue(periodOf(period.index), item);
      });
      for (const [i, period] of periods.entries()) {
        // A yes/no reads as a word, the way the Configurator prints it.
        const value = quantities[i];
        cells.push({
          col: periodCol(period.index),
          value: typeof value === 'boolean' ? (value ? 'Yes' : 'No') : (value ?? 0),
          style: typeof value === 'boolean' ? 'default' : 'number',
        });
      }

      if (item.appliedToMessages) {
        // Not a quantity anybody pays for. The Configurator applies it to the
        // message rate instead, so there is nothing to multiply -- and
        // multiplying "Yes" by a month count would put #VALUE! in the total.
        const through = item.key === 'dataHubRetention'
          ? RETENTION_UPLIFT_CELL
          : UPLIFT_CELL;
        cells.push(text(TOTAL, `applied to the message rate through the uplift in ${through.replace(/\$/g, '')}`, 'note'));
      } else {
        const numbers = quantities.map((q) => (typeof q === 'number' ? q : 0));
        cells.push({
          col: TERM,
          value: null,
          style: 'number',
          formula: overTerm(r, (cell) => cell),
          cached: Number(
            numbers
              .reduce((sum, q, i) => sum + q * (commitment.months[i] ?? 0), 0)
              .toFixed(2),
          ),
        });
        cells.push({ col: PRICE, value: null, style: 'priceInput' });
        cells.push({
          col: TOTAL,
          value: null,
          style: 'money',
          formula: `${colName(TERM)}${r}*${colName(PRICE)}${r}*(1-${DISCOUNT_CELL})`,
          cached: 0,
        });
      }
    }

    rows.push(row(r, cells));
  }

  // The Configurator's Total (Monthly) and Total (Period), H48 and H49, one
  // column per period. They are the same lines as the total column cut the
  // other way, so they add up to the commitment below; a test holds them to it.
  const summed = itemRows.filter(({ item }) => item.key !== 'messages' && !item.appliedToMessages);
  rows.push(
    row(monthlyRow, [
      text(LABEL, 'Total per month', 'label'),
      ...periods.map((p) => {
        const c = colName(periodCol(p.index));
        return {
          col: periodCol(p.index),
          value: null,
          style: 'money' as const,
          formula:
            `${messagesAtRate(c)}*${price(messagesRow)}` +
            `+(${summed.map(({ r }) => `${c}${r}*${price(r)}`).join('+')})*(1-${DISCOUNT_CELL})`,
          cached: 0,
        };
      }),
      text(UNIT, 'as the Configurator\'s Total (Monthly)', 'note'),
    ]),
    row(periodRow, [
      text(LABEL, 'Total per period', 'label'),
      ...periods.map((p) => {
        const c = colName(periodCol(p.index));
        return {
          col: periodCol(p.index),
          value: null,
          style: 'moneyBold' as const,
          formula: `${c}${monthlyRow}*${c}$${MONTHS_ROW}`,
          cached: 0,
        };
      }),
      text(UNIT, 'as the Configurator\'s Total (Period)', 'note'),
    ]),
  );

  rows.push(
    row(totalRow, [
      text(PRICE, 'CTC commitment, whole term', 'label'),
      {
        col: TOTAL,
        value: null,
        style: 'moneyBold',
        formula: `SUM(${colName(TOTAL)}${FIRST_ITEM}:${colName(TOTAL)}${lastItemRow})`,
        cached: 0,
      },
    ]),
  );

  return {
    name: 'Quote',
    columnWidths: [3, 16, 40, ...periods.map(() => 17), 22, 24, 14, 18],
    freezeRows: HEAD_ROW,
    rows,
  };
}

export function workbookSheets(scenario: Scenario, result: ScenarioResult): Sheet[] {
  return [
    quoteSheet(scenario, result),
    designSheet(scenario),
    monthsSheet(result, scenario),
    storageSheet(result, scenario),
    guidanceSheet(result),
  ];
}

export function workbookFileName(scenario: Scenario): string {
  const stem = (scenario.name || 'message-estimate')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${stem || 'message-estimate'}-messages.xlsx`;
}
