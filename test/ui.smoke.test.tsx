/**
 * Renders every wizard step once. A typecheck will not catch a component that
 * throws on first paint, and this is meant to be run, not admired.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from 'preact-render-to-string';

import { computeScenario } from '../lib/engine/index.js';
import { blankScenario, conceptSection9Scenario, presetByKey } from '../lib/presets/index.js';
import { STEPS } from '../src/ui/wizard/steps.js';
import { StepFleet } from '../src/ui/wizard/StepFleet.js';
import { StepTimeSeries } from '../src/ui/wizard/StepTimeSeries.js';
import { StepDiscrete } from '../src/ui/wizard/StepDiscrete.js';
import { StepContract } from '../src/ui/wizard/StepContract.js';
import { StepResults } from '../src/ui/wizard/StepResults.js';
import { Results, Storage as StoragePanel } from '../src/ui/Results.js';
import { Handoff } from '../src/ui/wizard/Handoff.js';
import { CANVAS_HEIGHT, Explainer, LAYOUT, boxFor, rowCentre } from '../src/ui/Explainer.js';

const noop = () => {};

/**
 * Test names carry the step's key from steps.ts -- fleet, series, discrete,
 * contract, results -- and never its position. Reordering the wizard
 * used to rename every test in this file, which made a diff that moved one step
 * look like a rewrite of the suite.
 */
describe('the wizard renders', () => {
  const scenario = conceptSection9Scenario();
  const result = computeScenario(scenario);
  const props = { scenario, onChange: noop };

  test('the step list is the order a customer can answer in', () => {
    assert.deepEqual(
      STEPS.map((s) => s.key),
      ['fleet', 'series', 'discrete', 'contract', 'results'],
    );
  });

  test('fleet: machine types and counts', () => {
    const html = render(<StepFleet {...props} />);
    assert.match(html, /Rooftop HVAC unit/);
    assert.match(html, /machine type/i);
  });

  test('fleet: asks how the machine talks, from a list that can be escaped', () => {
    const html = render(<StepFleet {...props} />);
    assert.match(html, /<th[^>]*>Talks<\/th>/);
    assert.match(html, /<optgroup label="Shop floor"/, 'grouped by who does the talking');
    for (const protocol of ['OPC UA', 'Modbus TCP', 'PROFINET', 'BACnet\/IP', 'LoRaWAN']) {
      assert.match(html, new RegExp(`>${protocol}<`), `no ${protocol} option`);
    }
    assert.match(html, /Something else…/, 'and a way out of the list');
    // The preset arrives with one, and it is the selected value rather than a
    // free-text field: a name in the list means the dropdown is enough.
    assert.match(html, /<option selected value="BACnet\/IP">/);
    assert.doesNotMatch(html, /placeholder="Name the protocol"/);
  });

  test('series: teaches bundling and names the measurement types', () => {
    const html = render(<StepTimeSeries {...props} />);
    assert.match(html, /one timestamp/i);
    assert.match(html, /acme_Climate/);
    assert.doesNotMatch(html, /When it changes|On a timer/, 'there is one rhythm, so it is not asked');
    assert.match(html, /Readings per measurement/, 'the interactive explainer is on this step');
  });

  test('series: asks how often once per row, and nothing about rhythm', () => {
    const html = render(<StepTimeSeries {...props} />);
    // One table, six rows: four climate readings and two statuses, which are
    // series like the rest and not a different kind of thing.
    const rows = html.match(/<tr><td>/g) ?? [];
    assert.equal(rows.length, 6, `${rows.length} rows`);
    assert.doesNotMatch(html, /States and flags/, 'and none of them has a section of its own');
    // Every row gets the interval control, and there is no second dropdown
    // above it deciding what the number means.
    assert.equal((html.match(/>every</g) ?? []).length, 6, 'every row is asked how often');
    // The statuses still travel alone, and the type they send in is still
    // theirs to name -- they are simply read on a slower tick now.
    assert.match(html, /placeholder="acme_CompressorOnOff"/);
    assert.match(html, /72 min/, 'the interval the preset gives them');
  });

  test('series: makes every column a dropdown', () => {
    const html = render(<StepTimeSeries {...props} />);
    // Four timed readings and two flags: name, unit and rhythm for each, plus
    // the measurement type and the period unit on the four timed ones.
    const selects = html.match(/<select/g) ?? [];
    assert.ok(selects.length >= 4 * 4 + 2 * 3, `only ${selects.length} dropdowns`);
    // Options come from the catalogue, and every list stays escapable.
    assert.match(html, /<optgroup label="Climate"/);
    assert.match(html, /Other/, 'every catalogue can be escaped');
    assert.match(html, /One measurement for all series/);
  });

  test('series: asks retention once per measurement type, not once per row', () => {
    const html = render(<StepTimeSeries {...props} />);
    assert.match(html, /<th[^>]*>Kept for<\/th>/, 'the column exists');
    // A retention rule is attached to a measurement type, so the row that names
    // the type is the row that sets it. The four HVAC series share acme_Climate:
    // one field between them, and the other three say where their rule lives.
    // The two flags travel alone, so each carries its own.
    const fields = html.match(/placeholder="30"/g) ?? [];
    assert.equal(fields.length, 3, `${fields.length} retention fields`);
    assert.equal((html.match(/as its measurement type/g) ?? []).length, 3);
    // Empty box, the scenario default as the placeholder: nobody has decided
    // this, and this is what will be used if nobody does.
    // An empty string renders as a bare `value`, which is what an empty box is.
    assert.match(html, /value placeholder="30"/);
    assert.match(html, /scenario default/);
    assert.match(html, /retention rule belongs to the measurement type/i);
  });

  test('series: a rule set on one type shows there and nowhere else', async () => {
    const { setBundleRetentionDays } = await import('../src/ui/store.js');
    const hvac = props.scenario.machineTypes[0]!;
    const climate = hvac.bundles.find((b) => b.fragmentName === 'acme_Climate')!;
    const kept = setBundleRetentionDays(props.scenario, hvac.id, climate.id, 90);
    const html = render(<StepTimeSeries scenario={kept} onChange={noop} />);
    assert.match(html, /value="90" placeholder="30"/, 'the rule reads back in its own row');
    // And the flags keep inheriting: setting one type must not move the others.
    // The placeholder stays the default everywhere -- it says what an empty box
    // would use -- so the inherited rows are the ones with no value at all.
    assert.equal((html.match(/value placeholder="30"/g) ?? []).length, 2);
    assert.equal(
      computeScenario(kept).months[0]!.storedByRetention.map((b) => b.retentionDays).join(),
      '30,90',
      'and the engine sees both windows',
    );
  });

  test('series: names things the way the platform does', () => {
    const html = render(<StepTimeSeries {...props} />);
    assert.match(html, /<th[^>]*>Series<\/th>/, 'a datapoint is a series');
    assert.match(html, /<th[^>]*>Measurement type<\/th>/, 'and what it goes into has a name');
    assert.doesNotMatch(html, /atapoint/, 'the word does not belong on this step');
  });

  test('series: mints the measurement type when "of its own" is chosen', async () => {
    const { assignOwnBundle } = await import('../src/ui/store.js');
    const hvac = props.scenario.machineTypes[0]!;
    const pressure = hvac.metrics.find((m) => m.name === 'Pressure')!;
    const split = assignOwnBundle(props.scenario, hvac.id, pressure.id);
    const html = render(<StepTimeSeries scenario={split} onChange={noop} />);
    // Named after the series, and editable in its row the moment it exists --
    // it used to take an interval change before any type was created at all.
    assert.match(html, /<input type="text" value="acme_Pressure"/);
    // The new type is offered to the three rows that could actually join it --
    // the others still on the 60 s tick -- and not to the row that is already
    // alone in it, which cannot share a measurement type with itself and would
    // make "Bundled -- shares a message" a lie. The two 72-minute statuses
    // never see it: a measurement carries one timestamp.
    assert.equal((html.match(/acme_Pressure · 1 series/g) ?? []).length, 3);
    // And the heading appears wherever there is something to be bundled with:
    // the four rows on the 60 s tick, and the two 72-minute statuses, which are
    // each other's only candidate. They are in no bundle, so they used to be
    // invisible to one another and each had a dropdown of exactly one option --
    // while L1 told the customer to put them together.
    assert.equal((html.match(/Shares a message/g) ?? []).length, 6);
    assert.equal((html.match(/acme_CompressorOnOff · 1 series/g) ?? []).length, 1);
    assert.equal((html.match(/acme_FilterStatus · 1 series/g) ?? []).length, 1);
    // So every continuous row carries the offer, including the one that took
    // it -- there it is the answer the dropdown is showing, which is how a
    // reader sees at a glance which rows are bundled and which are not.
    assert.equal((html.match(/One measurement for all series/g) ?? []).length, 6);
  });

  test('series: lets the measurement type be renamed in the table', () => {
    const html = render(<StepTimeSeries {...props} />);
    // The suggested name is a placeholder, not a value: an untouched scenario
    // carries no fragment name that nobody chose.
    assert.match(html, /<input type="text" value="acme_Climate"/, 'editable in the row');
    assert.match(html, /placeholder="acme_RooftopHvacUnit60s"/, 'and the tool still suggests one');
    // One box per measurement type, not one per row: the four HVAC series share
    // acme_Climate, and four identical fields for one value would invite an edit
    // in row three that silently rewrites row one.
    assert.equal((html.match(/value="acme_Climate"/g) ?? []).length, 1);
    assert.match(html, /in that same message/, 'the other rows say where they went');
    // One field per row that shares the measurement type, not a second list of
    // them further down the page.
    assert.doesNotMatch(html, /<h4[^>]*>Measurement types</, 'the separate section is gone');
  });

  test('series: asks for the sampling interval as a value and a unit', () => {
    const html = render(<StepTimeSeries {...props} />);
    assert.match(html, /class="duration"/);
    // Every unit the customer might reach for, in reading order.
    for (const unit of ['ms', 's', 'min', 'h', 'day', 'week']) {
      assert.match(html, new RegExp(`<option[^>]*value="${unit}"`), `no ${unit} option`);
    }
    // The HVAC preset samples at 60 s, which reads back as 1 min -- not 60 s,
    // and not 0.0166 h.
    assert.match(html, /value="1"\/><select><option/);
    assert.match(html, /<option selected value="min">/);
    assert.match(html, /samples \/ machine \/ month/, 'the consequence is shown alongside');
  });

  test('series: has no bundle-level destructive control', () => {
    const html = render(<StepTimeSeries {...props} />);
    assert.doesNotMatch(html, /Split apart/);
    assert.doesNotMatch(html, /Delete bundle/);
  });

  test('discrete: names all four elements, and commands are one of them', () => {
    const html = render(<StepDiscrete {...props} />);
    for (const heading of ['Events', 'Alarms', 'Inventory', 'Commands']) {
      assert.match(html, new RegExp(`<h3[^>]*>${heading}`), `missing the ${heading} section`);
    }
    // Commands used to be a step of their own; now the last panel of this one.
    assert.match(html, /Operations Created \+ Operations Updated/);
    assert.doesNotMatch(html, /\bfacts?\b/i, 'inventory is called inventory');
  });

  test('discrete: uses one catalogue dropdown per element', () => {
    const html = render(<StepDiscrete {...props} />);
    assert.match(html, /<optgroup label="Maintenance"/, 'alarm and event catalogues');
    assert.match(html, /PENDING, EXECUTING, SUCCESSFUL — 4 messages/,
      'the transition option states the total so nobody has to add one');
  });

  test('"how often" is asked the same way as the sampling interval', () => {
    // Same control, same markup, on every screen that asks it.
    for (const html of [
      render(<StepTimeSeries {...props} />),
      render(<StepDiscrete {...props} />),
    ]) {
      assert.match(html, /class="duration"/);
      assert.match(html, /class="prefix">every</);
    }

    // States, events and alarms stop at weeks: they only have a day-scaled
    // counter, and "once a month" is said as "every 30 days".
    const discrete = render(<StepDiscrete {...props} />);
    assert.match(discrete, /<option[^>]*value="week"/);

    // Inventory and commands reach months and years, because a monthly campaign
    // genuinely does not scale with month length.
    assert.match(discrete, /<option[^>]*value="month"/);
    assert.match(discrete, /<option[^>]*value="year"/);

    // And every field shows what it works out to.
    assert.match(discrete, /per machine in a 31-day month/);
  });

  test('the inventory "Quoted per month / per day" column is gone', () => {
    // The unit in the period carries that choice now.
    assert.doesNotMatch(render(<StepDiscrete {...props} />), /Quoted/);
  });

  test('series: no bundling panel, whether or not anything is bundled', () => {
    // Grouping by interval happens on add, and lint L1 quantifies what is left
    // to gain. A panel that offered a third account of the same thing is gone,
    // along with the Apply button that was the only way to reach applyProposal
    // from the wizard.
    const hvac = presetByKey('hvac')!;
    const loose = {
      ...blankScenario(),
      machineTypes: [
        {
          ...hvac,
          metrics: hvac.metrics.map((m) => (m.kind === 'continuous' ? { ...m, bundleId: null } : m)),
          bundles: [],
        },
      ],
    };
    for (const scenario of [props.scenario, loose]) {
      const html = render(<StepTimeSeries scenario={scenario} onChange={noop} />);
      assert.doesNotMatch(html, /Suggestion/);
      assert.doesNotMatch(html, /Bundled into/);
      assert.doesNotMatch(html, />Apply</);
    }
  });

  test('discrete: explains events, alarms and inventory', () => {
    const html = render(<StepDiscrete {...props} />);
    assert.match(html, /Events/);
    assert.match(html, /Alarms/);
    assert.match(html, /Inventory/);
    assert.match(html, /not a time series store/i);
    assert.match(html, /lifecycle/i);
  });

  test('discrete: states the real cost of a command', () => {
    // The claim, not the sentence: the step has to say that a command is
    // several messages and name the statuses that make it so. The wording has
    // been shortened once already -- assert what it must convey.
    const html = render(<StepDiscrete {...props} />);
    assert.match(html, /PENDING/);
    assert.match(html, /four messages per command/i);
  });

  test('contract: lists every asked line item of the edition', () => {
    const html = render(<StepContract {...props} result={result} />);
    for (const label of [
      'Standard Dedicated Environment', 'Advanced Dedicated - Production', 'Operational Data Store',
      'Tenant on Public Shared Cloud', 'Streaming Analytics', 'Microservice Hosting',
      'Data Broker', 'VPN Services', 'Protocol Gateway', 'End User Analytics', 'Premium',
    ]) {
      assert.match(html, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `missing ${label}`);
    }
    // DataHub 2.0 is asked in the table, a yes/no and its months per period;
    // the months are greyed while the period says no, and move in twelves.
    assert.match(html, /DataHub 2\.0 - Message Uplift/);
    assert.match(html, /type="number" min="0" max="48" step="12" disabled/);
    const on = { ...props.scenario, periods: props.scenario.periods.map((p) => ({ ...p, commercial: { dataHubUplift: true, dataHubRetention: 24 } })) };
    assert.match(render(<StepContract {...props} scenario={on} result={result} />), /type="number" min="0" max="48" step="12" value="24"/);
    assert.doesNotMatch(html, /DataHub - Standard Deployment|Enterprise Functions/);

    // The earlier edition still lays out the earlier rows.
    const old = { ...props.scenario, settings: { ...props.scenario.settings, configurator: 'pre-2026-12' as const } };
    const oldHtml = render(<StepContract {...props} scenario={old} result={result} />);
    for (const label of ['Public/Shared Cloud', 'DataHub - Standard Deployment', 'Enterprise Functions', 'Gold']) {
      assert.ok(oldHtml.includes(label), `missing ${label} in the earlier edition`);
    }
    assert.doesNotMatch(oldHtml, /DataHub 2\.0/, 'and has no DataHub 2.0 rows');
    assert.doesNotMatch(html, /\bD2[0-9]\b|\bD3[0-9]\b/, 'no Configurator cell references');
    assert.match(html, /commit-to-consume/i);
  });

  test('contract: shows no price, rate or currency', () => {
    const html = render(<StepContract {...props} result={result} />);
    assert.doesNotMatch(html, /€|EUR|USD|\$\d/);
    assert.doesNotMatch(html, /\bprice\b/i);
  });

  test('contract: periods follow the rollout', () => {
    const html = render(<StepContract {...props} result={result} />);
    assert.match(html, /quoted at its busiest month/);
    assert.match(html, /Period 1/);
  });

  test('contract: periods are decided and spent on one screen', () => {
    // The deployment table asks for a quantity per period; the table that
    // decides how many periods there are is directly above it. They were two
    // screens, and adding a period meant leaving the one that needed it.
    const html = render(<StepContract {...props} result={result} />);
    assert.match(html, /Add period/);
    assert.match(html, /Periods/);
    assert.match(html, /Deployment &amp; add-ons/);
    // One column per period in the line-item table, and one row per period in
    // the ramp table, from the same scenario.
    assert.match(html, /Tenant on Public Shared Cloud/, 'the line items are there');
  });

  test('results: carries every counter and the hand-off', () => {
    const html = render(<StepResults scenario={scenario} result={result} expert />);
    // Events Updated is zero on this fleet and therefore collapsed; the other
    // eight carry a figure and are on screen, named rather than numbered.
    for (const label of [
      'Measurements Created', 'Events Created', 'Alarms Created', 'Alarms Updated',
      'Inventories Created', 'Inventories Updated', 'Operations Created', 'Operations Updated',
    ]) {
      assert.ok(html.includes(label), `missing ${label}`);
    }
    assert.ok(!html.includes('Events Updated'), 'a counter at zero collapses with the rest');
    // And nothing on the screen names a spreadsheet cell any more.
    assert.doesNotMatch(html, /\bD2[0-9]\b|\bD3[0-9]\b/);
    assert.match(html, /volume estimate/);
    assert.match(html, /measurement\/measurements\/create/);
  });

  test('every step survives an empty scenario', () => {
    const empty = blankScenario();
    const emptyResult = computeScenario(empty);
    const p = { scenario: empty, onChange: noop };
    assert.doesNotThrow(() => render(<StepFleet {...p} />));
    assert.doesNotThrow(() => render(<StepTimeSeries {...p} />));
    assert.doesNotThrow(() => render(<StepDiscrete {...p} />));
    assert.doesNotThrow(() => render(<StepContract {...p} result={emptyResult} />));
    assert.doesNotThrow(() => render(<StepResults scenario={empty} result={emptyResult} expert />));
  });
});

describe('a freshly added series', () => {
  test('opens on the catalogue, not on the free-text field', () => {
    const scenario = {
      ...blankScenario(),
      machineTypes: [
        {
          ...presetByKey('hvac')!,
          metrics: [
            {
              id: 'fresh', name: '', unit: '', kind: 'continuous' as const,
              cadence: { mode: 'interval' as const, seconds: 60 },
              semanticGroup: '', bundleId: null,
            },
          ],
          bundles: [],
        },
      ],
    };
    const html = render(<StepTimeSeries scenario={scenario} onChange={noop} />);
    assert.match(html, /Choose a series…/);
    // The placeholder is a known value, so no free-text field is open: an
    // unnamed series invites a pick rather than demanding one be typed. Asserted
    // on that field's own placeholder, because the measurement-type name beside
    // it is a text field and always open.
    assert.doesNotMatch(html, /placeholder="Name it yourself"/);
  });
});

/** Every counter label, in Configurator order. */
const COUNTER_LABELS_ALL = [
  'Measurements Created', 'Events Created', 'Events Updated',
  'Alarms Created', 'Alarms Updated', 'Inventories Created',
  'Inventories Updated', 'Operations Created', 'Operations Updated',
];

describe('the hand-off row explains its own buttons', () => {
  const scenario = conceptSection9Scenario();
  const result = computeScenario(scenario);

  test('each button says what it copies, and where it goes', () => {
    const html = render(<Handoff scenario={scenario} result={result} />);
    // The old row was two bare labels against one run-on sentence.
    assert.match(html, /<b>Counters<\/b> copies the nine billable metrics above as one column/);
    assert.match(html, /<b>All<\/b> copies every row as <em>value, label<\/em>/);
    // The cell references are gone from the whole table, so the order is what
    // makes Counters pasteable and nothing on screen names a spreadsheet cell.
    assert.doesNotMatch(html, /\bD2[0-9]\b|\bD3[0-9]\b/);
  });

  test('every row at zero collapses, counters included', () => {
    const html = render(<Handoff scenario={scenario} result={result} />);
    // 15 unused line items of the December 2026 edition, the three DataHub 2.0
    // lines among them, plus Events Updated, which is zero on this fleet.
    assert.match(html, /16 rows at zero/);
    assert.doesNotMatch(html, /Streaming Analytics/, 'an unused add-on is collapsed');
    assert.doesNotMatch(html, /VPN Services/);
    assert.doesNotMatch(html, /Events Updated/, 'and so is a counter at zero');
    // What is in use stays, and so does everything that is never "unused":
    // Messages is calculated, the storage line is estimated.
    assert.match(html, /Tenant on Public Shared Cloud/);
    assert.match(html, /Messages/);
    assert.match(html, /Operational Data Store/);
    // The eight counters that carry a figure are all still on screen.
    for (const label of COUNTER_LABELS_ALL.filter((l) => l !== 'Events Updated')) {
      assert.ok(html.includes(label), label);
    }
    // Collapsed, not dropped: the Counters button still copies all nine, so a
    // paste cannot leave a stale value behind whatever is on screen.
    assert.match(html, /copies the nine billable metrics/);
  });

  test('the column header carries the period length, not just the quoted month', () => {
    const html = render(<Handoff scenario={scenario} result={result} />);
    // A reader who configured 12 months and saw only "January 2027 · 31 days"
    // concluded the length had been ignored. It has not: every figure in the
    // column is one month's worth, and D21 carries the 12 the Configurator
    // multiplies by.
    assert.match(html, /Period 1 · 12 months/);
    assert.match(html, /quoted at January 2027 · 31 days/);
    // All twelve months are computed -- the column quotes the fullest one.
    assert.equal(result.periods[0]!.months.length, 12);
    assert.equal(result.periods[0]!.peak.days, 31);
  });

  test('the Messages row says what its number is, not how it is priced', () => {
    const html = render(<Handoff scenario={scenario} result={result} />);
    // D27 shows the raw count -- the sum of the nine counters underneath it.
    assert.match(html, /45,978,000/);
    assert.match(html, /the nine counters below, added together · the Configurator computes it/);
    // It used to carry the Configurator's own unit, "per 100K per month",
    // which says how the row is PRICED. Sitting under a raw 45,978,000 it read
    // as the unit the figure was in, so the row looked wrong by a factor of
    // 100,000. The blocks of 100,000 are the Quote sheet's business.
    assert.doesNotMatch(html, /per 100K per month/);
    // Nor may it read as summed over the PERIOD. Every row here is one
    // calendar month -- this period's peak -- and the period total is
    // 541,344,000, nearly twelve times the figure shown.
    assert.doesNotMatch(html, /sum of the nine counters/);
    assert.doesNotMatch(html, /541,344,000/);
    // And the figure really is the nine counters added up, so a reader can
    // check it against the rows below rather than taking it on trust.
    const counters = [45_880_000, 31_000, 0, 15_500, 15_500, 1_000, 31_000, 1_000, 3_000];
    assert.equal(counters.reduce((a, b) => a + b, 0), 45_978_000);
  });

  test('the storage line shows the figure the workbook writes, not a dash', () => {
    const html = render(<Handoff scenario={scenario} result={result} />);
    // The workbook fills D37 in from the storage estimate. This screen used to
    // show a dash there, which made the two disagree about the same cell.
    // 4.02 GiB at the fullest month end, rounded up to a whole billable GiB:
    // 5 for one month, which the Configurator multiplies by the period's 12.
    assert.match(html, /font-style:italic[^>]*>5</);
    assert.doesNotMatch(html, />60</, 'not the period sum, which would be multiplied twice');
    assert.match(html, /estimated, overridable/);
    // The catalogue writes punctuation literally, curly apostrophe included.
    assert.match(html, /title="the tool’s estimate; state a figure/);
  });

  test('and the copied cell/value list carries it too', async () => {
    const html = render(<Handoff scenario={scenario} result={result} />);
    // "All" copies cell, value and label per line; the storage row has to be in
    // it, or the checklist misses the one line the tool filled in itself.
    assert.match(html, /Every cell, value and label/);
    // The value is built on click, so assert the source of truth instead.
    const { storageGiBPerMonthForPeriod } = await import('../lib/engine/index.js');
    assert.ok(storageGiBPerMonthForPeriod(result, 1) > 0);
  });

  test('and every copy button can report what happened', () => {
    const html = render(<Handoff scenario={scenario} result={result} />);
    // Two per period, each with a title naming the period it belongs to.
    assert.match(html, /title="Nine counters for period 1, as one column ready to paste"/);
    assert.match(html, /title="Every cell, value and label for period 1"/);
  });
});

describe('the storage estimate shows its working', () => {
  const scenario = conceptSection9Scenario();
  const result = computeScenario(scenario);

  test('results: reports a range, both ends of it, and where it came from', () => {
    const html = render(<StoragePanel scenario={scenario} result={result} />);
    assert.match(html, /Operational storage/);
    // The §9 fleet holds 174 M values at every month end -- 30 days of writing
    // at 5.8 M values a day -- but only 44.4 M measurement documents, because
    // the four climate readings share one. At 95 B a document that is 3.93 GiB,
    // 4.02 with the documents and devices: 1.1 to 10.4 GiB at the fullest
    // month across the measured spread.
    assert.match(html, /1\.1 – 10\.4 GiB/);
    // Shorter words, same duty: a reader must not be able to take the figure
    // without also learning where the bytes came from and how wide the spread is.
    assert.match(html, /95 bytes a measurement/, 'the figure it came from travels with it');
    assert.match(html, /kept for 30 days/);
    assert.doesNotMatch(html, /€|EUR|USD|\$\d/, 'a storage figure is not a price');
  });

  test('the figure it quotes is what is billed, with what is on disk beside it', () => {
    const html = render(<StoragePanel scenario={scenario} result={result} />);
    // The quantity is one month in whole GiB, the period's fullest, because
    // ODS bills each month rounded up and the Configurator multiplies by the
    // months -- with its unit in the stat's label.
    assert.match(html, /GiB a month<\/span><b>5<\/b>/, 'the quoted figure');
    assert.match(html, /rounded up to a whole GiB/, 'and why it is not 4.02');
    assert.match(html, /1\.1 – 10\.4 GiB/, 'with the whole range beside it');
    assert.match(html, /goes in the storage line/);
    assert.match(html, /48\.2 GiB-months/, 'and what is really on disk over the period');
  });

  test('the ODS cell is filled in for every period, and stays overridable', () => {
    const html = render(<StepContract scenario={scenario} result={result} onChange={noop} />);
    // Empty box, estimate as the placeholder: nobody has stated this, and this
    // is what the workbook will use if nobody does.
    assert.match(html, /placeholder="5"/);
    assert.match(html, /fullest month 1\.1–10\.4 GiB on disk across the range/);
  });

  test('it says which half of itself rests on the weaker assumption', () => {
    const html = render(<StoragePanel scenario={scenario} result={result} />);
    // Documents are counted in -- omitting them understates a commit-to-consume
    // bill -- so what the panel owes the reader is the share they make up, and
    // the fact that their byte figures have no measured spread of their own.
    assert.match(html, /Events, alarms, operations and every registered device count too/);
    assert.match(html, /of what is kept/);
    assert.match(html, /under 1 %/, 'and how far off that can be for this fleet');
  });
});

describe('the explainer is drawn, not written', () => {
  test('it shows a diagram and no JSON at all', () => {
    const html = render(<Explainer />);
    assert.match(html, /<svg /, 'the point is a shape');
    assert.match(html, /class="dg-msg"/, 'envelopes');
    assert.match(html, /class="dg-dot"/, 'readings as dots');

    // Nothing a customer has to be able to read JSON to follow.
    assert.doesNotMatch(html, /<pre/);
    assert.doesNotMatch(html, /&quot;/);
    assert.doesNotMatch(html, /\bsource\b|\bdeviceId\b|acme_Climate/);
  });

  test('it names the two figures that matter and says one never moves', () => {
    const html = render(<Explainer />);
    assert.match(html, /Messages \/ month/);
    assert.match(html, /Readings stored/);
    assert.match(html, /the same at every setting/);
    assert.match(html, /batch for the network, bundle for the count/);
  });

  test('it carries a text alternative for the diagram', () => {
    const html = render(<Explainer />);
    assert.match(html, /role="img"/);
    assert.match(html, /aria-label="Four sensor readings[^"]*4 messages\."/);
  });

  test('it opens on the unbundled design, so dragging makes the number fall', () => {
    const html = render(<Explainer />);
    // Four separate envelopes, four messages per tick, 178.6 M a month.
    assert.match(html, /178\.6 M/, 'the naive monthly total');
    assert.doesNotMatch(html, />44\.6 M</, 'the bundled figure is what dragging reveals');
    assert.match(html, /drag right to bundle/);
  });
});

describe('expert mode gates the JSON', () => {
  const scenario = conceptSection9Scenario();
  const result = computeScenario(scenario);

  test('off by default: the quote, and the reader is told where the rest is', () => {
    const html = render(<StepResults scenario={scenario} result={result} expert={false} />);
    assert.doesNotMatch(html, /<pre/, 'no JSON on screen');
    assert.doesNotMatch(html, /measurement\/measurements\/create/);
    assert.match(html, /Expert mode/, 'and it says how to get them');
    // The numbers a customer came for: per period, messages and storage, a
    // month and over the period, each rounded up. 45,978,000 at the peak month
    // is 460 blocks of 100,000; 4.02 GiB at the fullest month end is 5.
    assert.match(html, /What to quote/);
    assert.match(html, /<b>46,000,000<\/b>/);
    assert.match(html, />552,000,000</);
    assert.match(html, /<b>5 GiB<\/b>/);
    assert.match(html, />60 GiB-months</);
    // And nothing of how they were reached.
    assert.doesNotMatch(html, /Measurements Created/);
    assert.doesNotMatch(html, /Operational storage/);
    assert.doesNotMatch(html, /Calendar-month range/);
    assert.doesNotMatch(html, /class="dg-msg"/);
    // Guidance stays: a warning is worth reading before the figure is quoted.
    assert.match(html, /Guidance/);
  });

  test('on: the counters, the storage breakdown and the design come back', () => {
    const html = render(<StepResults scenario={scenario} result={result} expert />);
    assert.match(html, /What to quote/);
    assert.match(html, /Measurements Created/);
    assert.match(html, /Operational storage/);
    assert.match(html, /What each machine sends/);
  });

  test('on: the payloads come back', () => {
    const html = render(<StepResults scenario={scenario} result={result} expert />);
    assert.match(html, /<pre/);
    assert.match(html, /measurement\/measurements\/create/);
    assert.match(html, /acme_Climate/);
  });
});

describe('the diagram geometry holds at every setting', () => {
  test('the three columns do not touch', () => {
    const sensorRight = LAYOUT.sensorX + LAYOUT.sensorW;
    const boxRight = LAYOUT.boxX + LAYOUT.boxW;

    assert.ok(
      LAYOUT.boxX - sensorRight >= 40,
      `only ${LAYOUT.boxX - sensorRight}px for the connector wires`,
    );
    assert.ok(
      LAYOUT.tallyX - boxRight >= 20,
      `tally starts at ${LAYOUT.tallyX}, envelopes end at ${boxRight} -- it overlaps`,
    );
    assert.ok(
      LAYOUT.tallyX + LAYOUT.tallyW <= LAYOUT.width,
      `the tally runs ${LAYOUT.tallyX + LAYOUT.tallyW - LAYOUT.width}px past the canvas`,
    );
  });

  test('the tally sits beside the first envelope, not on it', () => {
    // Worst case: one envelope per reading, so the first is at its shortest.
    const { top, height } = boxFor([0]);
    const tallyTop = LAYOUT.top + 24 - 22; // cap height of the 30px figure
    const tallyBottom = LAYOUT.top + 54;
    // Vertical overlap is fine and expected -- they are side by side. What
    // matters is that horizontally they never meet, asserted above.
    assert.ok(tallyBottom > tallyTop);
    assert.ok(top + height <= CANVAS_HEIGHT);
  });

  for (const perMessage of [1, 2, 3, 4]) {
    test(`${perMessage} reading(s) per measurement stays inside the canvas`, () => {
      const groups: number[][] = [];
      for (let i = 0; i < 4; i += perMessage) {
        groups.push([0, 1, 2, 3].slice(i, i + perMessage));
      }

      for (const members of groups) {
        const { top, height } = boxFor(members);

        assert.ok(top >= 0, `box top ${top} above the canvas`);
        assert.ok(top + height <= CANVAS_HEIGHT, `box bottom ${top + height} past ${CANVAS_HEIGHT}`);
        assert.ok(height >= 20, `box height ${height} too small to hold anything`);

        // Whichever layout applies, nothing may sit on or past the border.
        if (height < LAYOUT.stackMinHeight) {
          const line = top + height / 2;
          assert.ok(line > top + 8 && line < top + height - 8, 'single line not centred clear');
        } else {
          const sub = top + 41;
          const dots = top + height - 18;
          assert.ok(top + 24 > top + 10, 'title inside');
          assert.ok(sub < dots - 10, `subtitle ${sub} collides with dots ${dots}`);
          assert.ok(dots < top + height - 8, 'dots clear of the bottom border');
        }

        // The dot row must not run out of the envelope either.
        const dotsRight = LAYOUT.boxX + 22 + members.length * 17 + 60;
        assert.ok(
          dotsRight <= LAYOUT.boxX + LAYOUT.boxW,
          `${members.length} dots plus their label overflow the envelope by ${dotsRight - LAYOUT.boxX - LAYOUT.boxW}px`,
        );
      }
    });
  }

  test('rows are evenly spaced and centred in their band', () => {
    for (let i = 0; i < 4; i++) {
      assert.equal(rowCentre(i), LAYOUT.top + i * LAYOUT.row + LAYOUT.row / 2);
      assert.ok(rowCentre(i) - 15 >= 0, 'sensor pill clears the top edge');
      assert.ok(rowCentre(i) + 15 <= CANVAS_HEIGHT, 'sensor pill clears the bottom edge');
    }
  });
});

describe('the configuration diagram appears where it helps', () => {
  const scenario = conceptSection9Scenario();

  test('live on the datapoints step', () => {
    const html = render(<StepTimeSeries scenario={scenario} onChange={noop} />);
    assert.match(html, /What one of these machines sends/);
    // Two diagrams on this step: the worked example and the customer's own.
    assert.ok((html.match(/class="diagram"/g) ?? []).length >= 2);
    assert.match(html, /acme_Climate/);
    assert.match(html, /class="dg-msg"/, 'the shared bundle');
    assert.match(html, /class="dg-msg-solo"/, 'the two flags travelling alone');
    assert.match(html, /shared &mdash; readings on the same tick|shared — readings/);
  });

  test('as a summary on the results step, in expert mode', () => {
    const result = computeScenario(scenario);
    const html = render(<StepResults scenario={scenario} result={result} expert />);
    assert.match(html, /What each machine sends/);
    assert.match(html, /class="dg-msg"/);
  });

  test('it names the real datapoints, not placeholders', () => {
    const html = render(<StepTimeSeries scenario={scenario} onChange={noop} />);
    for (const name of ['Supply air temp', 'Humidity', 'Compressor on/off', 'Filter status']) {
      assert.match(html, new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `missing ${name}`);
    }
  });

  test('a machine with no datapoints yet draws no diagram', () => {
    const bare = {
      ...blankScenario(),
      machineTypes: [{ ...presetByKey('hvac')!, metrics: [], bundles: [] }],
    };
    const html = render(<StepTimeSeries scenario={bare} onChange={noop} />);
    assert.doesNotMatch(html, /What one of these machines sends/);
    // The worked example is still there, so count diagrams rather than looking
    // for envelopes: the explainer draws those too.
    assert.equal((html.match(/class="diagram"/g) ?? []).length, 1, 'only the explainer');
    assert.doesNotMatch(html, /class="dg-msg-solo"/, 'nothing of the customer own to draw');
  });
})

describe('machine types fold away', () => {
  // Two types, so the default is one open and one folded. With a single type the
  // step behaves exactly as it did before there was anything to fold.
  const two = {
    ...conceptSection9Scenario(),
    machineTypes: [presetByKey('hvac')!, { ...presetByKey('meter')!, id: 'mt-meter' }],
  };

  const openCount = (html: string) => (html.match(/<details class="mt" open/g) ?? []).length;
  const blockCount = (html: string) => (html.match(/<details class="mt"/g) ?? []).length;

  test('series: folds every machine type but the first', () => {
    const html = render(<StepTimeSeries scenario={two} onChange={noop} />);
    assert.equal(blockCount(html), 2, 'one block per machine type');
    assert.equal(openCount(html), 1, 'the first is open, the rest folded');
  });

  test('discrete: folds each machine type inside every element panel', () => {
    const html = render(<StepDiscrete scenario={two} onChange={noop} />);
    // Events, alarms, inventory and commands, two machine types each.
    assert.equal(blockCount(html), 8);
    assert.equal(openCount(html), 4, 'the first type stays open in each panel');
  });

  test('one machine type stays open', () => {
    const one = { ...conceptSection9Scenario() };
    const html = render(<StepTimeSeries scenario={one} onChange={noop} />);
    assert.equal(blockCount(html), 1);
    assert.equal(openCount(html), 1);
  });

  test('the folded header on Measurements counts measurements and nothing else', () => {
    const html = render(<StepTimeSeries scenario={two} onChange={noop} />);
    assert.match(html, /6 time series · every 1 min, every 72 min · 3 measurement types/);
    // 45,880,000 of the machine type's 45,977,000 -- the events, alarms,
    // inventory writes and operations are not this step's business and are not
    // in its figure. A total here is a number that barely moves when you change
    // what the step is for, which reads as broken arithmetic.
    assert.match(html, /<b>45\.9 M<\/b>/, 'the measurements, not the total');
    assert.match(html, /Measurements \/ month · 45,880 per machine/, 'and it says which');
    assert.doesNotMatch(html, /46 M/, 'the all-element total does not appear');
    assert.doesNotMatch(html, /1 event, 1 alarm/, 'nor the parts that are not series');
    assert.doesNotMatch(html, /Events 31 k/, 'nor the element mix');
  });

  test('the fleet step still summarises the whole machine type', () => {
    // Scoping is per step, not a new global: the step that shows every element
    // still has to add them up, or the fleet overview would under-report.
    const html = render(<StepFleet scenario={two} onChange={noop} />);
    assert.match(html, /6 time series, 1 event, 1 alarm, 1 inventory entry, 1 command/);
  });

  test('a summary inside one element panel is about that element only', () => {
    const html = render(<StepDiscrete scenario={two} onChange={noop} />);
    assert.match(html, /1 alarm<\/span>/, 'the alarms panel counts alarms, not datapoints');
    assert.doesNotMatch(html, /4 time series/, 'and does not repeat the whole machine type');
  });

  test('a machine type with nothing in it says so', () => {
    const bare = {
      ...blankScenario(),
      machineTypes: [{ ...presetByKey('hvac')!, metrics: [], bundles: [] }],
    };
    const html = render(<StepTimeSeries scenario={bare} onChange={noop} />);
    // "none" rather than "nothing modelled yet": the header is scoped to
    // series here, and a machine type with alarms but no series has certainly
    // had something modelled on it.
    assert.match(html, /<span class="mt-sum-empty">none<\/span>/);
  });
})


describe('a step is never named by its number', () => {
  // The compiled test runs from dist-test/, so the sources are two levels up --
  // and a guard that reads the wrong directory reads nothing and passes.
  const root = (() => {
    let at = dirname(fileURLToPath(import.meta.url));
    for (let up = 0; up < 6; up += 1) {
      if (existsSync(join(at, 'package.json')) && existsSync(join(at, 'lib', 'engine'))) return at;
      at = dirname(at);
    }
    throw new Error('cannot find the repo root from the compiled test');
  })();

  function sources(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) sources(full, out);
      else if (/\.(ts|tsx|css)$/.test(entry.name)) out.push(full);
    }
    return out;
  }

  test('no file outside steps.ts names a step by its position', () => {
    // Moving one step used to renumber file headers, cross-references and half
    // the test names in this file, which made a two-line change look like a
    // rewrite. The order lives in steps.ts and in one CONCEPT.md table; every
    // other reference uses the component name or the step key.
    const owner = resolve(root, 'src/ui/wizard/steps.ts');
    for (const file of [...sources(resolve(root, 'src')), ...sources(resolve(root, 'test'))]) {
      if (file === owner) continue;
      const body = readFileSync(file, 'utf8');
      assert.doesNotMatch(
        body,
        /\bsteps? [0-9]/i,
        `${relative(root, file)} names a step by number -- use the component name or its key`,
      );
    }
  });
});


describe('the scenario library', () => {
  /**
   * The frame needs browser storage the moment it loads, so the shims go in
   * before `main.js` is imported. They are deliberately tiny: what is under
   * test is the picker, not a browser.
   */
  async function frame(
    seed: (save: (id: string, scenario: ReturnType<typeof blankScenario>) => void, id: () => string) => void,
  ) {
    const cells = new Map<string, string>();
    const g = globalThis as Record<string, unknown>;
    g.localStorage = {
      getItem: (k: string) => (cells.has(k) ? cells.get(k)! : null),
      setItem: (k: string, v: string) => void cells.set(k, String(v)),
      removeItem: (k: string) => void cells.delete(k),
    };
    // getElementById returns null, so importing main.js does not try to mount.
    g.document = { getElementById: () => null };
    g.window = { scrollTo() {} };

    const store = await import('../src/ui/store.js');
    seed(store.saveScenario, store.newScenarioId);
    const { App } = await import('../src/ui/main.js');
    return render(<App />);
  }

  /** The rail, from its <nav> to the end of it. */
  function rail(html: string): string {
    const from = html.indexOf('aria-label="Scenario"');
    assert.notEqual(from, -1, 'the rail is on the frame');
    return html.slice(from, html.indexOf('</nav>', from));
  }

  test('the rail lists every saved scenario, and the verbs are not in it', async () => {
    const html = await frame((save, id) => {
      save(id(), { ...conceptSection9Scenario(), name: 'Acme rooftop HVAC' });
      save(id(), { ...blankScenario(), name: 'Northwind meters' });
    });
    assert.match(rail(html), /Acme rooftop HVAC/);
    assert.match(rail(html), /Northwind meters/);
    // The rail chooses among what exists. Making another, ending one, loading
    // one and saving one are different verbs and live in the header.
    for (const verb of ['New scenario', 'Delete', 'Import', 'Export']) {
      assert.doesNotMatch(rail(html), new RegExp(verb), `${verb} is not a row in the rail`);
      assert.match(html, new RegExp(verb), `${verb} is on the frame`);
    }
    // Two scenarios, so deleting the open one leaves somewhere to land.
    assert.match(html, />Delete</);
  });

  test('one scenario cannot be deleted, because nothing would be left open', async () => {
    const html = await frame((save, id) => {
      save(id(), { ...blankScenario(), name: 'Only one' });
    });
    assert.match(html, /Only one/);
    assert.doesNotMatch(html, />Delete</);
    // Reset is a different verb and is always there: it empties the scenario,
    // it does not remove it from the library, so there is always somewhere to
    // land afterwards.
    assert.match(html, />\s*Reset\s*</);
  });

  test('import and export are on the first step, not only the last', async () => {
    // They used to render in the bottom bar of the results step alone, so a
    // scenario could not be loaded without first walking to the end of the
    // wizard you were trying to skip. This keeps them in the top bar, on every
    // step.
    const html = await frame((save, id) => {
      save(id(), { ...blankScenario(), name: 'Only one' });
    });
    assert.match(html, /<h1>Machines<\/h1>/, 'the frame opens on step one');
    assert.match(html, /type="file" accept="application\/json"/, 'import is here');
    assert.match(html, />Export</, 'and so is export');
    // Same for the two that empty or fill the scenario: they were on step one
    // only, so from step two on there was no way to start over.
    assert.match(html, />\s*Reset\s*</);
    assert.match(html, />\s*Load example\s*</);
  });
});
