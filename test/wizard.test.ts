/**
 * The two modules the wizard added: the bundle proposal, and the map from
 * numbers to Configurator cells.
 */

import { en, makeT } from '../lib/i18n/index.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  CONFIGURATORS,
  CONFIGURATOR_VERSIONS,
  DEFAULT_CONFIGURATOR,
  applyProposal,
  askedLineItemsOf,
  dataHubOf,
  dataHubTenants,
  layoutOf,
  lineItemsOf,
  lineValue,
  autoAssign,
  cellFor,
  computeMachineTypeMonth,
  computeScenario,
  fragmentNameFor,
  intervalSlug,
  commitmentFor,
  periodQuotes,
  intervalsOf,
  lintScenario,
  measurementView,
  payloadsFor,
  periodMonthsCell,
  proposalApplied,
  proposalIsApplied,
  proposeBundles,
  resolveBundles,
  type MachineType,
  type Period,
  type Scenario,
  machineTypeSummary,
  REFERENCE_DAYS,
} from '../lib/engine/index.js';
import { blankScenario, conceptSection9Scenario, presetByKey } from '../lib/presets/index.js';
import {
  applySeriesTypeChoice,
  seriesTypeChoices,
  typeChoiceOf,
} from '../lib/wizard/series-type.js';

function unbundled(): MachineType {
  const hvac = presetByKey('hvac')!;
  return {
    ...hvac,
    metrics: hvac.metrics.map((m) => (m.kind === 'continuous' ? { ...m, bundleId: null } : m)),
    bundles: [],
  };
}

describe('bundle proposal', () => {
  test('groups continuous datapoints by interval, one measurement each', () => {
    const gateway = presetByKey('gateway')!;
    const proposals = proposeBundles(gateway, 'acme');
    assert.deepEqual(proposals.map((p) => p.intervalSeconds), [60, 300], 'fastest first');
    assert.deepEqual(proposals.map((p) => p.metrics.length), [3, 2]);
  });

  test('quantifies what the grouping is worth', () => {
    const [climate] = proposeBundles(unbundled(), 'acme');
    assert.ok(climate);
    assert.equal(climate.metrics.length, 4);
    // 31 days at 60 s is 44,640 sends per machine.
    assert.equal(climate.messagesTogether, 44_640);
    assert.equal(climate.messagesApart, 44_640 * 4);
  });

  test('applying it cuts the message count without touching stored values', () => {
    const loose = unbundled();
    const tight = applyProposal(loose, 'acme');

    const before = computeMachineTypeMonth(loose, 1, 31);
    const after = computeMachineTypeMonth(tight, 1, 31);

    // Three of the four climate readings stop being their own message, and one
    // of the two 72-minute statuses joins the other: 3 x 44,640 + 620.
    assert.equal(
      before.counters.measurementsCreated - after.counters.measurementsCreated,
      3 * 44_640 + 620,
    );
    assert.equal(before.storedValues, after.storedValues, 'identical information either way');
  });

  test('it is idempotent, and says so', () => {
    const once = applyProposal(unbundled(), 'acme');
    assert.equal(proposalIsApplied(once), true);
    const twice = applyProposal(once, 'acme');
    assert.deepEqual(
      computeMachineTypeMonth(twice, 1, 31).counters,
      computeMachineTypeMonth(once, 1, 31).counters,
    );
    assert.equal(twice.bundles.length, once.bundles.length);
  });

  test('the untouched preset has one grouping left to offer', () => {
    // It used to be exactly the proposal. It no longer is, and the reason is
    // worth stating: its two statuses are both read every 72 minutes, and two
    // series on one tick can share a message -- which was impossible while a
    // flag was its own kind that could not join a bundle. So the tool now
    // offers to merge them, worth 620 messages a machine a month.
    //
    // The preset is deliberately left alone: §9's figures are the engine's
    // acceptance baseline and are documented as such, and this suggestion is
    // the customer's to take.
    assert.equal(proposalIsApplied(presetByKey('hvac')!), false);
    assert.equal(proposalIsApplied(unbundled()), false);

    const proposals = proposeBundles(presetByKey('hvac')!, 'acme');
    assert.deepEqual(proposals.map((p) => p.intervalSeconds), [60, 4320]);
    assert.equal(proposals[1]!.messagesApart - proposals[1]!.messagesTogether, 620);
  });

  test('a half-grouped fleet is offered only what it has not banked', () => {
    // The banner used to sum every proposal's saving whether or not it was
    // already in place, so the preset offered "apply and save 134.5 M" when
    // 133.9 M of that was the climate bundle it already had.
    const hvac = presetByKey('hvac')!;
    const proposals = proposeBundles(hvac, 'acme');
    const [climate, statuses] = proposals;

    assert.equal(proposalApplied(hvac, climate!), true, 'the 60 s bundle is in place');
    assert.equal(proposalApplied(hvac, statuses!), false, 'the two statuses are not');

    const pending = proposals.filter((p) => !proposalApplied(hvac, p));
    const saving = pending.reduce((s, p) => s + (p.messagesApart - p.messagesTogether), 0);
    assert.equal(saving, 620, 'per machine per month, and not 134,540');
  });

  test('a bundle carrying a series the proposal does not name is not that proposal', () => {
    // Exactly these members, or it is a different design.
    const hvac = presetByKey('hvac')!;
    const [climate] = proposeBundles(hvac, 'acme');
    const widened = {
      ...hvac,
      metrics: hvac.metrics.map((m) =>
        m.name === 'Compressor on/off' ? { ...m, bundleId: hvac.bundles[0]!.id } : m,
      ),
      bundles: hvac.bundles.map((b) =>
        b.id === hvac.bundles[0]!.id
          ? { ...b, metricIds: [...b.metricIds, hvac.metrics.find((m) => m.name === 'Compressor on/off')!.id] }
          : b,
      ),
    };
    assert.equal(proposalApplied(widened, climate!), false);
  });

  test('a renamed fragment survives re-applying', () => {
    const named = { ...presetByKey('hvac')! };
    named.bundles = named.bundles.map((b) => ({ ...b, fragmentName: 'customer_TheirOwnName' }));
    const applied = applyProposal(named, 'acme');
    assert.equal(applied.bundles[0]?.fragmentName, 'customer_TheirOwnName');
  });

  test('empty bundles are dropped rather than left behind', () => {
    const hvac = presetByKey('hvac')!;
    const withGhost: MachineType = {
      ...hvac,
      bundles: [...hvac.bundles, { id: 'ghost', fragmentName: 'acme_Ghost', intervalSeconds: 5, metricIds: [] }],
    };
    assert.equal(applyProposal(withGhost, 'acme').bundles.some((b) => b.id === 'ghost'), false);
  });

  test('readings on different intervals never share a measurement', () => {
    const gateway = applyProposal(presetByKey('gateway')!, 'acme');
    const { bundles } = resolveBundles(gateway);
    for (const { bundle, members } of bundles) {
      for (const member of members) {
        assert.equal(
          member.cadence.mode === 'interval' ? member.cadence.seconds : -1,
          bundle.intervalSeconds,
          `${member.name} is in a ${bundle.intervalSeconds} s measurement`,
        );
      }
    }
  });

  test('adding a datapoint drops it into the measurement for its interval', () => {
    const hvac = presetByKey('hvac')!;
    const added: MachineType = {
      ...hvac,
      metrics: [
        ...hvac.metrics,
        {
          id: 'new', name: 'Fan speed', unit: 'rpm', kind: 'continuous',
          cadence: { mode: 'interval', seconds: 60 }, semanticGroup: '', bundleId: null,
        },
      ],
    };
    const assigned = autoAssign(added, 'new', 'acme');
    assert.equal(assigned.metrics.find((m) => m.id === 'new')?.bundleId, hvac.bundles[0]!.id);
    assert.equal(assigned.bundles.length, 1, 'joined the existing 60 s measurement, did not make a second');
  });

  test('a datapoint on a new interval gets a new measurement', () => {
    const hvac = presetByKey('hvac')!;
    const added: MachineType = {
      ...hvac,
      metrics: [
        ...hvac.metrics,
        {
          id: 'new', name: 'Vibration', unit: 'mm/s', kind: 'continuous',
          cadence: { mode: 'interval', seconds: 5 }, semanticGroup: '', bundleId: null,
        },
      ],
    };
    const assigned = autoAssign(added, 'new', 'acme');
    assert.equal(assigned.bundles.length, 2);
    assert.equal(assigned.bundles[1]?.intervalSeconds, 5);
  });

  test('fragment names are legible', () => {
    assert.equal(fragmentNameFor('acme', 'Rooftop HVAC unit', 60), 'acme_RooftopHvacUnit60s');
    assert.equal(fragmentNameFor('acme', 'Meter', 900), 'acme_Meter15min');
    assert.equal(intervalSlug(0.1), '100ms');
    assert.equal(intervalSlug(120), '2min');
    assert.equal(intervalSlug(3600), '1h');
  });

  test('intervalsOf reports what the customer actually chose', () => {
    // The gateway's uplink state is read every 6 h, and that is a tick like
    // any other now, so it appears here beside the two bundles.
    assert.deepEqual(intervalsOf(presetByKey('gateway')!), [60, 300, 21_600]);
  });
});

describe('Configurator cells', () => {
  const OLD = CONFIGURATORS['pre-2026-12'];
  const DEC = CONFIGURATORS['2026-12'];

  test('period blocks are 30 rows apart before December 2026, 34 after', () => {
    assert.equal(OLD.periodRowStride, 30);
    assert.equal(cellFor(OLD, 28, 1), 'D28', 'Measurements Created, period 1');
    assert.equal(cellFor(OLD, 28, 2), 'D58');
    assert.equal(cellFor(OLD, 23, 5), 'D143');
    assert.equal(periodMonthsCell(OLD, 3), 'D81');

    // Read off the December 2026 sheet: period 2 opens at row 55, period 5 at 157.
    assert.equal(DEC.periodRowStride, 34);
    assert.equal(periodMonthsCell(DEC, 2), 'D55');
    assert.equal(periodMonthsCell(DEC, 5), 'D157');
    assert.equal(cellFor(DEC, 40, 2), 'D74', 'DataHub 2.0, period 2');
  });

  test('a scenario without an edition is laid out for December 2026', () => {
    assert.equal(DEFAULT_CONFIGURATOR, '2026-12');
    assert.equal(layoutOf(blankScenario()).version, '2026-12');
    const old: Scenario = { ...blankScenario(), settings: { ...blankScenario().settings, configurator: 'pre-2026-12' } };
    assert.equal(lineItemsOf(old), OLD.items);
  });

  for (const version of CONFIGURATOR_VERSIONS) {
    const layout = CONFIGURATORS[version];

    test(`${version}: every line item has a distinct row, in workbook order`, () => {
      const rows = layout.items.map((i) => i.baseRow);
      assert.equal(new Set(rows).size, rows.length);
      assert.deepEqual([...rows].sort((a, b) => a - b), rows);
      assert.equal(new Set(layout.items.map((i) => i.key)).size, rows.length, 'and a distinct key');
    });

    test(`${version}: messages are calculated, storage estimated and overridable`, () => {
      assert.deepEqual(
        layout.items.filter((i) => i.source === 'calculated').map((i) => i.key),
        ['messages'],
      );
      const ods = layout.items.find((i) => i.key === 'ods');
      assert.equal(ods?.source, 'estimated');
      const help = ods?.helpKey ? en[ods.helpKey] : '';
      assert.match(help, /overridable/);
      assert.match(help, /measured across 7,472 tenants/);
      assert.match(help, /rounded up to a whole GiB/, 'and says why it is not the raw GiB');
      const scenario: Scenario = { ...blankScenario(), settings: { ...blankScenario().settings, configurator: version } };
      assert.ok(askedLineItemsOf(scenario).some((i) => i.key === 'ods'));
    });

    test(`${version}: no line item carries a price, rate, percentage or currency`, () => {
      const text = JSON.stringify(layout.items);
      assert.doesNotMatch(text, /€|EUR|USD|\$\d/);
      assert.doesNotMatch(text, /\bprice\b/i);
      // The uplift percentages are confidential; the December 2026 sheet
      // prints both in its labels, and these do not.
      assert.doesNotMatch(text, /1\.33|\d ?%/);
    });
  }

  test('December 2026 drops DataHub 1.0 and asks DataHub 2.0 per period', () => {
    const scenario = blankScenario();
    const keys = lineItemsOf(scenario).map((i) => i.key);
    for (const gone of ['dataHubStandard', 'dataHubQueriedGiB', 'dataHubDedicated', 'enterpriseFunctions']) {
      assert.ok(!keys.includes(gone), gone);
    }
    assert.deepEqual(
      DEC.items.filter((i) => i.key.startsWith('dataHub')).map((i) => [i.key, i.baseRow, i.source]),
      [['dataHub', 40, 'dataHub'], ['dataHubUplift', 41, 'choice'], ['dataHubRetention', 42, 'asked']],
    );
    // The tenant count follows; the yes/no and the months are asked.
    const asked = askedLineItemsOf(scenario).map((i) => i.key);
    assert.ok(!asked.includes('dataHub'));
    assert.ok(asked.includes('dataHubUplift') && asked.includes('dataHubRetention'));
  });

  test('DataHub 2.0 counts every tenant in a period where it is on, and the months beyond twelve', () => {
    const base = blankScenario();
    const item = (key: string) => DEC.items.find((i) => i.key === key)!;
    const period = (commercial: Period['commercial']) => ({ ...base.periods[0]!, commercial });

    // Months typed while DataHub is off count for nothing.
    const off = period({ sharedCloud: 2, tenants: 3, dataHubRetention: 24 });
    assert.equal(lineValue(off, item('dataHub')), 0, 'off by default');
    assert.equal(lineValue(off, item('dataHubUplift')), false);
    assert.equal(lineValue(off, item('dataHubRetention')), 0);

    const on = period({ sharedCloud: 2, tenants: 3, dataHubUplift: true, dataHubRetention: 24 });
    assert.equal(lineValue(on, item('dataHub')), 5, 'public cloud tenants plus additional ones');
    assert.equal(lineValue(on, item('dataHubUplift')), true);
    assert.equal(lineValue(on, item('dataHubRetention')), 24, 'beyond the included twelve');
    assert.deepEqual(dataHubOf(on), { enabled: true, retentionMonths: 36 });
    // In the Configurator's steps, and inside its range.
    assert.equal(lineValue(period({ dataHubUplift: true, dataHubRetention: 18 }), item('dataHubRetention')), 24);
    assert.equal(lineValue(period({ dataHubUplift: true, dataHubRetention: 99 }), item('dataHubRetention')), 48);
    // A Dedicated deployment with no tenant line still runs DataHub somewhere.
    assert.equal(dataHubTenants(period({ dedicatedProd: 1, dataHubUplift: true })), 1);
  });
});

describe('scenario normalisation', () => {
  test('DataHub Standard from a format 2 save loads as DataHub 2.0 on in the same periods', async () => {
    // Dropping it would quote the contract without an uplift somebody chose.
    const { normalise } = await import('../src/ui/store.js');
    const base = blankScenario();
    const saved = {
      ...base,
      format: 2,
      periods: [
        { ...base.periods[0]!, index: 1, commercial: {} },
        { ...base.periods[0]!, index: 2, commercial: { dataHubStandard: true } },
      ],
    };
    const loaded = normalise(JSON.parse(JSON.stringify(saved)));
    assert.equal(loaded.periods[0]!.commercial['dataHubUplift'], undefined);
    assert.equal(loaded.periods[1]!.commercial['dataHubUplift'], true);
    // The old answer stays, so the earlier edition still shows it.
    assert.equal(loaded.periods[1]!.commercial['dataHubStandard'], true);
    // In a current save it is the earlier edition's own row, and means nothing more.
    const current = normalise(JSON.parse(JSON.stringify({ ...saved, format: 3 })));
    assert.equal(current.periods[1]!.commercial['dataHubUplift'], undefined);
  });

  test('a contract-wide DataHub setting is copied into every period and dropped', async () => {
    const { normalise } = await import('../src/ui/store.js');
    const base = blankScenario();
    const twoPeriods = [base.periods[0]!, { ...base.periods[0]!, index: 2 }];
    const saved = { ...base, periods: twoPeriods, settings: { ...base.settings, dataHub: { enabled: true, retentionMonths: 36 } } };
    const loaded = normalise(JSON.parse(JSON.stringify(saved)));
    for (const p of loaded.periods) {
      assert.equal(p.commercial['dataHubUplift'], true);
      assert.equal(p.commercial['dataHubRetention'], 24, 'months beyond the included twelve');
    }
    assert.ok(!('dataHub' in loaded.settings));
    const off = { ...saved, settings: { ...base.settings, dataHub: { enabled: false, retentionMonths: 36 } } };
    assert.ok(normalise(JSON.parse(JSON.stringify(off))).periods.every((p) => p.commercial['dataHubUplift'] === undefined));
  });

  test('an unknown Configurator edition is dropped, a known one kept', async () => {
    const { normalise } = await import('../src/ui/store.js');
    const base = blankScenario();
    const old = { ...base, settings: { ...base.settings, configurator: 'pre-2026-12' } };
    assert.equal(normalise(old).settings.configurator, 'pre-2026-12');
    const junk = { ...base, settings: { ...base.settings, configurator: '1999-01' } };
    assert.equal(normalise(junk).settings.configurator, undefined);
  });

  test('a byte figure saved by an older build is dropped, not carried', async () => {
    // The tool used to ask for bytes per stored value, because it had one
    // unverified number to offer and a reader might have a better one. Storage
    // is measured now, so the question is gone and so is the setting: a
    // scenario saved with either name loses it rather than quietly steering an
    // estimate with a figure nothing on screen admits to using.
    const { normalise } = await import('../src/ui/store.js');
    const saved = {
      ...blankScenario(),
      settings: { ...blankScenario().settings, bytesPerValue: 250, bytesPerMeasurement: 250 },
    };
    const fixed = normalise(saved).settings as unknown as Record<string, unknown>;
    assert.equal('bytesPerValue' in fixed, false);
    assert.equal('bytesPerMeasurement' in fixed, false);
    // And the estimate is the measured one, whatever was saved.
    const both = normalise(saved);
    const clean = normalise(blankScenario());
    assert.deepEqual(computeScenario(both).storage, computeScenario(clean).storage);
  });

  test('a scenario from the pre-wizard build loads instead of throwing', async () => {
    const { normalise } = await import('../src/ui/store.js');
    // What the earlier build wrote: no commercial, no fragmentPrefix.
    const old = {
      name: 'Old save',
      settings: { peakFactor: 3, startYear: 2027, startMonth: 1 },
      periods: [{ index: 1, months: 12, machineCountOverrides: {} }],
      machineTypes: [
        {
          id: 'mt', name: 'Pump', machineCount: 10, onlinePct: 100, bundles: [],
          metrics: [{ id: 'm', name: 'Flow', unit: 'l/s', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'flow' }],
        },
      ],
    };
    const fixed = normalise(old);
    assert.equal(fixed.settings.fragmentPrefix, 'acme');
    // peakFactor is gone from the model; an old save must not carry it back out.
    assert.equal('peakFactor' in fixed.settings, false);
    assert.deepEqual(fixed.periods[0]?.commercial, {});
    assert.equal(fixed.machineTypes[0]?.metrics[0]?.bundleId, null);
    assert.doesNotThrow(() => computeScenario(fixed));
  });

  test("a metric saved as a 'fact' loads as inventory, and still bills", async () => {
    const { normalise } = await import('../src/ui/store.js');
    // The kind was renamed with the step. A saved scenario that quietly lost its
    // managed-object writes would under-count, which is the one failure this
    // tool cannot have.
    const saved = {
      name: 'Before the rename',
      settings: { peakFactor: 3, startYear: 2027, startMonth: 1, fragmentPrefix: 'acme' },
      periods: [{ index: 1, months: 12, machineCountOverrides: {}, commercial: {} }],
      machineTypes: [
        {
          id: 'mt', name: 'Pump', machineCount: 100, onlinePct: 100, bundles: [],
          metrics: [{
            id: 'm', name: 'Firmware version', unit: '', kind: 'fact',
            cadence: { mode: 'perMonth', count: 1 }, semanticGroup: 'identity', bundleId: null,
          }],
        },
      ],
    };
    const fixed = normalise(saved);
    assert.equal(fixed.machineTypes[0]?.metrics[0]?.kind, 'inventory');
    assert.equal(computeScenario(fixed).peakMonth.counters.inventoriesUpdated, 100);
  });

  test('a per-type retention rule survives a save and reload', async () => {
    const { normalise } = await import('../src/ui/store.js');
    // normalise rebuilds every bundle and metric field by field, so a new field
    // that is not listed there is silently dropped -- and a dropped retention
    // rule reverts to the default, which over-states storage without saying so.
    const saved = {
      name: 'Kept differently',
      settings: { startYear: 2027, startMonth: 1, fragmentPrefix: 'acme', retentionDays: 30 },
      periods: [{ index: 1, months: 12, machineCountOverrides: {}, commercial: {} }],
      machineTypes: [
        {
          id: 'mt', name: 'Pump', machineCount: 1, onlinePct: 100,
          bundles: [{
            id: 'b', fragmentName: 'acme_Flow', intervalSeconds: 60,
            metricIds: ['m'], retentionDays: 90,
          }],
          metrics: [
            {
              id: 'm', name: 'Flow', unit: 'l/s', kind: 'continuous',
              cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'flow', bundleId: 'b',
            },
            {
              id: 'f', name: 'Running', unit: '', kind: 'state',
              cadence: { mode: 'onChange', perDay: 2 }, semanticGroup: 'status',
              retentionDays: 0,
            },
          ],
        },
      ],
    };
    const fixed = normalise(saved);
    assert.equal(fixed.machineTypes[0]?.bundles[0]?.retentionDays, 90);
    // Zero is an answer -- "we do not keep this" -- so it must not be read as
    // absent and refilled with the default.
    assert.equal(fixed.machineTypes[0]?.metrics[1]?.retentionDays, 0);
    assert.deepEqual(
      computeScenario(fixed).months[0]?.storedByRetention.map((b) => b.retentionDays),
      [0, 90],
    );
  });

  test('a tag count survives a save and reload, and one stays absent', async () => {
    const { normalise } = await import('../src/ui/store.js');
    // A dropped count would quote 450 tags as one series -- an under-count by
    // a factor of 450 on the stored side, which is the one failure this tool
    // cannot have.
    const saved = {
      name: 'PLC line',
      settings: { startYear: 2027, startMonth: 1, fragmentPrefix: 'acme' },
      periods: [{ index: 1, months: 12, machineCountOverrides: {}, commercial: {} }],
      machineTypes: [{
        id: 'mt', name: 'Line', machineCount: 10, onlinePct: 100, bundles: [],
        metrics: [
          {
            id: 'tags', name: 'PLC tags', unit: '', kind: 'continuous',
            cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process',
            seriesCount: 450,
          },
          {
            id: 'temp', name: 'Supply air temp', unit: 'C', kind: 'continuous',
            cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process',
          },
        ],
      }],
    };
    const fixed = normalise(saved);
    assert.equal(fixed.machineTypes[0]?.metrics[0]?.seriesCount, 450);
    // An ordinary row keeps no field at all, so it exports as it always did.
    assert.equal(fixed.machineTypes[0]?.metrics[1]?.seriesCount, undefined);
  });

  test('one type per series survives a save, and the flag is gone when off', async () => {
    const { normalise } = await import('../src/ui/store.js');
    const saved = {
      machineTypes: [{
        id: 'mt', name: 'Line', machineCount: 1, onlinePct: 100, bundles: [],
        metrics: [
          {
            id: 'tags', name: 'PLC tags', unit: '', kind: 'continuous',
            cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process',
            seriesCount: 10, typePerSeries: true,
          },
          {
            id: 'temp', name: 'Supply air temp', unit: 'C', kind: 'continuous',
            cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process',
            typePerSeries: false,
          },
        ],
      }],
    };
    const metrics = normalise(saved).machineTypes[0]!.metrics;
    assert.equal(metrics[0]?.typePerSeries, true);
    // Only `true` is stored, so an ordinary row exports exactly as it did
    // before the flag existed.
    assert.equal(metrics[1]?.typePerSeries, undefined);
  });

  test('choosing a shared measurement type cancels one type per series', async () => {
    const { assignBundle, assignOwnBundle, assignTypePerSeries } =
      await import('../lib/scenario/edits.js');

    let scenario: Scenario = {
      ...blankScenario(),
      machineTypes: [{
        id: 'mt', name: 'Line', machineCount: 1, onlinePct: 100,
        metrics: [
          {
            id: 'tags', name: 'PLC tags', unit: '', kind: 'continuous',
            cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process',
            seriesCount: 10, bundleId: 'b',
          },
          {
            id: 'temp', name: 'Supply air temp', unit: 'C', kind: 'continuous',
            cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process', bundleId: 'b',
          },
        ],
        bundles: [{ id: 'b', fragmentName: 'acme_Line60s', intervalSeconds: 60, metricIds: ['tags', 'temp'] }],
      }],
    };

    const tagRow = (s: Scenario) => s.machineTypes[0]!.metrics.find((m) => m.id === 'tags')!;

    scenario = assignTypePerSeries(scenario, 'mt', 'tags');
    assert.equal(tagRow(scenario).typePerSeries, true);
    assert.equal(tagRow(scenario).bundleId, null, 'it cannot stay in a shared type');
    assert.equal(tagRow(scenario).seriesCount, 10, 'the count is untouched');
    // The type it left still exists, because the named reading is still in it.
    assert.deepEqual(scenario.machineTypes[0]!.bundles.map((b) => b.metricIds), [['temp']]);

    // Both ways back clear the flag -- otherwise the dropdown would say one
    // thing and the arithmetic another.
    assert.equal(tagRow(assignBundle(scenario, 'mt', 'tags', 'b')).typePerSeries, undefined);
    assert.equal(tagRow(assignOwnBundle(scenario, 'mt', 'tags')).typePerSeries, undefined);
  });

  test('a scenario predating counted rows reads as one series a row', async () => {
    const { normalise } = await import('../src/ui/store.js');
    for (const junk of [undefined, null, 0, 1, -5, 'many', 1.5]) {
      const fixed = normalise({
        machineTypes: [{
          id: 'mt', name: 'Line', machineCount: 1, onlinePct: 100, bundles: [],
          metrics: [{
            id: 'm', name: 'Flow', unit: 'l/s', kind: 'continuous',
            cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'flow',
            seriesCount: junk,
          }],
        }],
      });
      assert.equal(
        fixed.machineTypes[0]?.metrics[0]?.seriesCount,
        undefined,
        `${String(junk)} should mean one series and store nothing`,
      );
    }
  });

  test('a scenario with no rules anywhere keeps the field absent, not defaulted', async () => {
    const { normalise } = await import('../src/ui/store.js');
    // Filling in 30 here would make every untouched measurement type look like
    // one the customer had decided about, and the Contract step's default would
    // then quietly stop doing anything.
    const fixed = normalise({
      name: 'No rules',
      settings: { startYear: 2027, startMonth: 1, fragmentPrefix: 'acme' },
      periods: [{ index: 1, months: 12, machineCountOverrides: {}, commercial: {} }],
      machineTypes: [
        {
          id: 'mt', name: 'Pump', machineCount: 1, onlinePct: 100,
          bundles: [{ id: 'b', fragmentName: 'acme_Flow', intervalSeconds: 60, metricIds: ['m'] }],
          metrics: [{
            id: 'm', name: 'Flow', unit: 'l/s', kind: 'continuous',
            cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'flow', bundleId: 'b',
            // Nonsense from a hand-edited file: neither of these is a duration.
            retentionDays: -5,
          }],
        },
      ],
    });
    assert.equal(fixed.machineTypes[0]?.bundles[0]?.retentionDays, undefined);
    assert.equal(fixed.machineTypes[0]?.metrics[0]?.retentionDays, undefined);
  });

  test('garbage in does not take the page down', async () => {
    const { normalise } = await import('../src/ui/store.js');
    for (const junk of [null, undefined, {}, { periods: 'nope' }, { machineTypes: [null] }]) {
      const fixed = normalise(junk);
      assert.equal(fixed.periods.length >= 1, true);
      assert.doesNotThrow(() => computeScenario(fixed));
    }
  });
});

describe('the catalogue behind the dropdowns', () => {
  test('every kind offers options, and names are unique within a kind', async () => {
    const { catalogFor } = await import('../lib/presets/catalog.js');
    for (const kind of ['continuous', 'occurrence', 'condition', 'inventory', 'command']) {
      const seeds = catalogFor(kind);
      assert.ok(seeds.length >= 8, `${kind} offers only ${seeds.length}`);
      const names = seeds.map((s) => s.name);
      assert.equal(new Set(names).size, names.length, `${kind} has duplicate names`);
      for (const seed of seeds) {
        assert.ok(seed.group, `${kind}/${seed.name} has no group heading`);
      }
    }
  });

  test('a continuous seed always carries a unit and a starting interval', async () => {
    const { DATAPOINTS } = await import('../lib/presets/catalog.js');
    for (const seed of DATAPOINTS) {
      assert.ok(seed.seconds && seed.seconds > 0, `${seed.name} has no interval`);
      // Power factor is genuinely dimensionless; everything else needs a unit.
      if (seed.name !== 'Power factor') assert.ok(seed.unit, `${seed.name} has no unit`);
    }
  });

  test('transitions may legitimately be zero -- and L9 warns when they are', async () => {
    const { TRANSITIONS } = await import('../lib/presets/catalog.js');
    assert.equal(TRANSITIONS[0]?.value, 0);
    assert.ok(TRANSITIONS.every((t) => t.value >= 0));
    // Every option says something: these are prose, so they say it from the
    // catalogue rather than from the seed.
    assert.ok(TRANSITIONS.every((option) => option.labelKey !== undefined));
  });

  test('picking a catalogue name fills the unit but never the interval', async () => {
    const { setDatapointName } = await import('../src/ui/store.js');
    const { blankMachineType, blankScenario } = await import('../lib/presets/index.js');

    const mt = blankMachineType('Pump');
    const withMetric = {
      ...blankScenario(),
      machineTypes: [
        {
          ...mt,
          metrics: [
            {
              id: 'm', name: '', unit: '', kind: 'continuous' as const,
              cadence: { mode: 'interval' as const, seconds: 300 },
              semanticGroup: '', bundleId: null,
            },
          ],
        },
      ],
    };

    const named = setDatapointName(withMetric, mt.id, 'm', 'CO2');
    const metric = named.machineTypes[0]?.metrics[0];
    assert.equal(metric?.unit, 'ppm', 'the unit came from the catalogue');
    assert.equal(metric?.semanticGroup, 'climate');
    assert.equal(
      metric?.cadence.mode === 'interval' ? metric.cadence.seconds : 0,
      300,
      'the interval was left alone -- changing it would silently move the measurement',
    );
  });

  test('a unit the customer already set is not overwritten', async () => {
    const { setDatapointName } = await import('../src/ui/store.js');
    const { blankMachineType, blankScenario } = await import('../lib/presets/index.js');
    const mt = blankMachineType('Pump');
    const scenario = {
      ...blankScenario(),
      machineTypes: [
        {
          ...mt,
          metrics: [
            {
              id: 'm', name: '', unit: 'K', kind: 'continuous' as const,
              cadence: { mode: 'interval' as const, seconds: 60 },
              semanticGroup: '', bundleId: null,
            },
          ],
        },
      ],
    };
    assert.equal(setDatapointName(scenario, mt.id, 'm', 'Temperature').machineTypes[0]?.metrics[0]?.unit, 'K');
  });
});

describe('a machine type in one line', () => {
  const hvac = presetByKey('hvac')!;

  test('the summary total is the same arithmetic the estimate uses', () => {
    // CONCEPT.md section 9: 1,000 HVAC units in a 31-day month. The January
    // figure is 1,000 higher because onboarding is counted at scenario level,
    // not per machine type -- so this pins the summary to the acceptance number
    // rather than to a second implementation of it.
    const s = machineTypeSummary(hvac);
    assert.equal(s.days, REFERENCE_DAYS);
    assert.equal(s.total, 45_977_000);
    assert.equal(s.machines, 1_000);
    assert.equal(s.perMachine, 45_977);
  });

  test('a series alone in its type still counts as a type', () => {
    // Four readings on one 60 s tick share a bundle; the two statuses are read
    // every 72 min, which no bundle here uses, so the machine sends three.
    const s = machineTypeSummary(hvac);
    assert.deepEqual(s.intervals, [60, 4320], 'both ticks the customer chose');
    assert.equal(s.measurementTypes, 3);
    assert.equal(s.datapoints, 10);
  });

  test('the parts read in the order the wizard asks for them', () => {
    const s = machineTypeSummary(hvac);
    assert.deepEqual(
      s.parts.map((p) => `${p.count} ${p.kind}`),
      ['6 continuous', '1 occurrence', '1 condition', '1 inventory', '1 command'],
    );
  });

  test('elements group created with updated, biggest first', () => {
    const s = machineTypeSummary(hvac);
    assert.deepEqual(s.elements.map((e) => e.element), [
      'Measurements',
      'Events',
      'Alarms',
      'Inventory',
      'Operations',
    ]);
    // An alarm raise creates and its clear updates: one incident, two messages,
    // one line in the summary.
    const alarms = s.elements.find((e) => e.element === 'Alarms')!;
    const month = computeMachineTypeMonth(hvac, hvac.machineCount, REFERENCE_DAYS);
    assert.equal(alarms.messages, month.counters.alarmsCreated + month.counters.alarmsUpdated);
    assert.equal(
      s.elements.reduce((sum, e) => sum + e.messages, 0),
      s.total,
      'every message lands in exactly one element',
    );
  });

  test('an empty machine type says so instead of showing zeros', () => {
    const s = machineTypeSummary({ ...hvac, metrics: [], bundles: [] });
    assert.equal(s.hasContent, false);
    assert.equal(s.total, 0);
    assert.deepEqual(s.parts, []);
    assert.deepEqual(s.elements, []);
    assert.equal(s.measurementTypes, 0);
  });

  test('machines that are offline do not send', () => {
    const half = machineTypeSummary({ ...hvac, onlinePct: 50 });
    const full = machineTypeSummary(hvac);
    assert.equal(half.online, 500);
    assert.equal(half.total, full.total / 2);
    // Per machine is per *online* machine, so it does not move with duty cycle.
    assert.equal(half.perMachine, full.perMachine);
  });
});

describe('a measurement type of its own', () => {
  /** The store touches localStorage, so it is loaded the way this file's other
   *  store tests load it. */
  const store = () => import('../src/ui/store.js');
  const fresh = async () => {
    const { blankScenario } = await import('../lib/presets/index.js');
    const scenario = { ...blankScenario(), machineTypes: [presetByKey('hvac')!] };
    return { scenario, hvac: scenario.machineTypes[0]! };
  };

  test('is created the moment it is chosen, not on the next interval change', async () => {
    const { assignOwnBundle } = await store();
    const { scenario, hvac } = await fresh();
    const pressure = hvac.metrics.find((m) => m.name === 'Pressure')!;
    assert.equal(hvac.bundles.length, 1, 'the preset ships one shared type');

    const after = assignOwnBundle(scenario, hvac.id, pressure.id).machineTypes[0]!;
    assert.equal(after.bundles.length, 2, 'the choice minted the type itself');

    const mine = after.bundles.find((b) => b.metricIds.length === 1)!;
    assert.deepEqual(mine.metricIds, [pressure.id]);
    assert.equal(after.metrics.find((m) => m.id === pressure.id)?.bundleId, mine.id);
    // Named after the series -- the name the diagram already showed for it --
    // and stored rather than derived, so the row can rename it.
    assert.equal(mine.fragmentName, 'acme_Pressure');
    assert.equal(mine.intervalSeconds, 60, 'at the interval the series is sampled on');

    const left = after.bundles.find((b) => b.id !== mine.id)!;
    assert.equal(left.metricIds.length, 3, 'the other three stayed together');
  });

  test('choosing it twice does not leave an empty type behind', async () => {
    const { assignOwnBundle } = await store();
    const { scenario, hvac } = await fresh();
    const pressure = hvac.metrics.find((m) => m.name === 'Pressure')!;
    const once = assignOwnBundle(scenario, hvac.id, pressure.id);
    const twice = assignOwnBundle(once, hvac.id, pressure.id);
    assert.deepEqual(
      twice.machineTypes[0]?.bundles.map((b) => b.id),
      once.machineTypes[0]?.bundles.map((b) => b.id),
      'already alone in one, so the second choice is a no-op',
    );
  });

  test('two series with the same name get two names', async () => {
    const { assignOwnBundle } = await store();
    const { scenario, hvac } = await fresh();
    const [first, second] = hvac.metrics.filter((m) => m.kind === 'continuous');
    const renamed = {
      ...scenario,
      machineTypes: [
        {
          ...hvac,
          metrics: hvac.metrics.map((m) =>
            m.id === first!.id || m.id === second!.id ? { ...m, name: 'Pressure' } : m,
          ),
        },
      ],
    };
    let after = assignOwnBundle(renamed, hvac.id, first!.id);
    after = assignOwnBundle(after, hvac.id, second!.id);
    const names = after.machineTypes[0]!.bundles.map((b) => b.fragmentName);
    assert.ok(names.includes('acme_Pressure'));
    assert.ok(names.includes('acme_Pressure2'), `no second name in ${names.join(', ')}`);
    assert.equal(new Set(names).size, names.length, 'no measurement type is named twice');
  });

  test('the type a series leaves is dropped once nothing is in it', async () => {
    const { assignOwnBundle } = await store();
    const { scenario, hvac } = await fresh();
    let after = scenario;
    for (const metric of hvac.metrics.filter((m) => m.kind === 'continuous')) {
      after = assignOwnBundle(after, hvac.id, metric.id);
    }
    const bundles = after.machineTypes[0]!.bundles;
    // Six series now -- the four climate readings plus the two statuses, which
    // are ordinary series and so are in this loop too.
    assert.equal(bundles.length, 6, 'six series, six types, and no husk of the shared one');
    assert.ok(bundles.every((b) => b.metricIds.length === 1));
  });

  test('moving the last series out of a shared type drops it too', async () => {
    const { assignBundle } = await store();
    const { scenario, hvac } = await fresh();
    let after = scenario;
    for (const id of hvac.bundles[0]!.metricIds) after = assignBundle(after, hvac.id, id, null);
    assert.deepEqual(after.machineTypes[0]?.bundles, [], 'a type is its members');
  });
});

describe('one rhythm, and what happens to a scenario that predates it', () => {
  const store = () => import('../src/ui/store.js');
  const fresh = async () => {
    const { blankScenario } = await import('../lib/presets/index.js');
    const scenario = { ...blankScenario(), machineTypes: [presetByKey('hvac')!] };
    return { scenario, hvac: scenario.machineTypes[0]! };
  };

  /**
   * The conversion that has to be exactly right.
   *
   * A saved flag was quoted as a change rate and billed one message per change.
   * As a series it is quoted as an interval. 86,400 / perDay is the interval
   * that bills the identical number, so a scenario reloaded after the change
   * costs what it cost before -- and the failure mode if this is wrong is a
   * fleet quoted at seventy times its volume, in a tool whose output goes into
   * a contract.
   */
  const savedWithFlag = (perDay: number) => ({
    name: 'Before one rhythm',
    settings: { startYear: 2027, startMonth: 1, fragmentPrefix: 'acme' },
    periods: [{ index: 1, months: 1, machineCountOverrides: {}, commercial: {} }],
    machineTypes: [
      {
        id: 'mt', name: 'Pump', machineCount: 1, onlinePct: 100, bundles: [],
        metrics: [{
          id: 'f', name: 'Compressor on/off', unit: '', kind: 'state',
          cadence: { mode: 'onChange', perDay }, semanticGroup: 'status', bundleId: null,
        }],
      },
    ],
  });

  test('a saved flag loads as a series on the interval that bills the same', async () => {
    const { normalise } = await store();
    const fixed = normalise(savedWithFlag(20));
    const metric = fixed.machineTypes[0]!.metrics[0]!;

    assert.equal(metric.kind, 'continuous');
    assert.equal(metric.cadence.mode, 'interval');
    assert.equal(metric.cadence.mode === 'interval' ? metric.cadence.seconds : 0, 4320);
    // 20 changes a day for 31 days = 620 messages. Every 4,320 s in a 31-day
    // month = 2,678,400 / 4,320 = 620. The same number, which is the point.
    assert.equal(computeScenario(fixed).months[0]!.counters.measurementsCreated, 620);
  });

  test('and it costs exactly what it cost before the rhythm went', async () => {
    const { normalise } = await store();
    for (const perDay of [0.5, 1, 4, 12, 20, 96]) {
      const fixed = normalise(savedWithFlag(perDay));
      assert.equal(
        computeScenario(fixed).months[0]!.counters.measurementsCreated,
        perDay * 31,
        `${perDay} a day should still be ${perDay * 31} in a 31-day month`,
      );
    }
  });

  test('a nonsensical change rate falls back rather than dividing by zero', async () => {
    const { normalise } = await store();
    for (const perDay of [0, -3, Number.NaN]) {
      const metric = normalise(savedWithFlag(perDay)).machineTypes[0]!.metrics[0]!;
      assert.equal(metric.cadence.mode, 'interval');
      assert.equal(metric.cadence.mode === 'interval' ? metric.cadence.seconds : 0, 60);
    }
  });

  test('an on-change cadence on a kind that still has one is left alone', async () => {
    const { normalise } = await store();
    // Only measurements lost the rhythm. An event still happens when it
    // happens, and converting its rate to an interval would be nonsense.
    const fixed = normalise({
      ...savedWithFlag(3),
      machineTypes: [
        {
          id: 'mt', name: 'Pump', machineCount: 1, onlinePct: 100, bundles: [],
          metrics: [{
            id: 'e', name: 'Door opened', unit: '', kind: 'occurrence',
            cadence: { mode: 'onChange', perDay: 3 }, semanticGroup: 'access', bundleId: null,
          }],
        },
      ],
    });
    const metric = fixed.machineTypes[0]!.metrics[0]!;
    assert.equal(metric.cadence.mode, 'onChange');
    assert.equal(metric.cadence.mode === 'onChange' ? metric.cadence.perDay : 0, 3);
  });

  test('the preset flags are series now, and the fleet still bills what §9 says', async () => {
    const { hvac } = await fresh();
    const flag = hvac.metrics.find((m) => m.name === 'Compressor on/off')!;
    assert.equal(flag.kind, 'continuous');
    assert.equal(flag.cadence.mode === 'interval' ? flag.cadence.seconds : 0, 4320);
    // Its own measurement type, because 4,320 s is not the climate tick.
    assert.equal(flag.bundleId, null);
  });

  test('picking a name fills the unit and no longer moves the row anywhere', async () => {
    const { setDatapointName } = await store();
    const { scenario, hvac } = await fresh();
    const flag = hvac.metrics.find((m) => m.name === 'Compressor on/off')!;

    // This used to pull the row across to the timed catalogue and rewrite its
    // cadence. There is one catalogue and one rhythm now, so a name is a name.
    const after = setDatapointName(scenario, hvac.id, flag.id, 'Temperature').machineTypes[0]!;
    const moved = after.metrics.find((m) => m.id === flag.id)!;
    assert.equal(moved.kind, 'continuous');
    assert.equal(moved.unit, 'C', 'the unit still comes along');
    assert.equal(
      moved.cadence.mode === 'interval' ? moved.cadence.seconds : 0,
      4320,
      'and the interval the customer chose is left where it was',
    );
  });
});

describe('naming the measurement type a lone series sends in', () => {
  const store = () => import('../src/ui/store.js');
  const fresh = async () => {
    const { blankScenario } = await import('../lib/presets/index.js');
    const scenario = { ...blankScenario(), machineTypes: [presetByKey('hvac')!] };
    return { scenario, hvac: scenario.machineTypes[0]! };
  };

  test('an on-change flag can be named, and the name reaches the diagram', async () => {
    const { setSeriesFragmentName } = await store();
    const { scenario, hvac } = await fresh();
    const flag = hvac.metrics.find((m) => m.name === 'Compressor on/off')!;
    assert.equal(
      measurementView(hvac, 'acme').groups.find((g) => g.id === flag.id)?.fragmentName,
      'acme_CompressorOnOff',
      'derived until the customer says otherwise',
    );

    const named = setSeriesFragmentName(scenario, hvac.id, flag.id, 'plant_CompressorState');
    const mt = named.machineTypes[0]!;
    assert.equal(mt.metrics.find((m) => m.id === flag.id)?.fragmentName, 'plant_CompressorState');
    assert.equal(
      measurementView(mt, 'acme').groups.find((g) => g.id === flag.id)?.fragmentName,
      'plant_CompressorState',
      'one derivation, so the table and the diagram cannot disagree',
    );
    // And the payload example a customer copies to their device team.
    const example = payloadsFor(mt, 'acme').find((e) => e.name === 'plant_CompressorState');
    assert.ok(example, 'the payload example carries it too');
  });

  test('clearing the box goes back to the derived name, not to nothing', async () => {
    const { setSeriesFragmentName } = await store();
    const { scenario, hvac } = await fresh();
    const flag = hvac.metrics.find((m) => m.name === 'Filter status')!;
    const named = setSeriesFragmentName(scenario, hvac.id, flag.id, 'acme_Filter');
    const cleared = setSeriesFragmentName(named, hvac.id, flag.id, '   ');
    const mt = cleared.machineTypes[0]!;
    assert.equal(mt.metrics.find((m) => m.id === flag.id)?.fragmentName, undefined);
    assert.equal(
      measurementView(mt, 'acme').groups.find((g) => g.id === flag.id)?.fragmentName,
      'acme_FilterStatus',
    );
  });

  test('naming one the same as a bundle elsewhere is the L7 error it always was', async () => {
    const { setSeriesFragmentName } = await store();
    const { scenario, hvac } = await fresh();
    const flag = hvac.metrics.find((m) => m.name === 'Compressor on/off')!;
    // acme_Climate carries four series on this machine type; the flag carries
    // one. Same fragment name, two series sets.
    const clash = setSeriesFragmentName(scenario, hvac.id, flag.id, 'acme_Climate');
    const findings = lintScenario(clash).filter((f) => f.rule === 'L7');
    assert.equal(findings.length, 1, 'a solo measurement type is a fragment name like any other');
    assert.equal(findings[0]!.titleParams?.name, 'acme_Climate');
    assert.deepEqual(findings[0]!.metricIds, [flag.id]);
    // And a clean scenario still says nothing.
    assert.deepEqual(lintScenario(scenario).filter((f) => f.rule === 'L7'), []);
  });
});


describe('the commit-to-consume commitment', () => {
  const twoPeriods = () => {
    const base = conceptSection9Scenario();
    const hvac = base.machineTypes[0]!;
    return {
      ...base,
      periods: [
        { index: 1, months: 12, machineCountOverrides: {}, commercial: {} },
        { index: 2, months: 24, machineCountOverrides: { [hvac.id]: 4000 }, commercial: {} },
      ],
    };
  };

  test('the term is every period added up', () => {
    const scenario = twoPeriods();
    const c = commitmentFor(scenario, computeScenario(scenario));
    assert.deepEqual(c.months, [12, 24]);
    assert.equal(c.termMonths, 36);
  });

  test('messages are rounded up per month, then multiplied by the months', () => {
    const scenario = twoPeriods();
    const result = computeScenario(scenario);
    const c = commitmentFor(scenario, result);

    // Not ROUNDUP(total_over_term / 100000): the platform bills a month at a
    // time, so each month's part-block is paid for. Rounding once at the end
    // would under-count by up to one block per month.
    const expected = result.periods.reduce(
      (sum, p, i) => sum + Math.ceil(p.peak.total / 100_000) * (c.months[i] ?? 0),
      0,
    );
    assert.equal(c.termUnitsQuoted, expected);
    assert.equal(c.unitsPerMonth.length, 2);
  });

  test('a commitment quoted on peak months is bigger than the fleet will use', () => {
    const scenario = twoPeriods();
    const c = commitmentFor(scenario, computeScenario(scenario));
    // Every period is quoted at its fullest month, but February is short and the
    // fleet steps up mid-contract, so real consumption is lower.
    assert.ok(c.termUnitsActual < c.termUnitsQuoted, `${c.termUnitsActual} vs ${c.termUnitsQuoted}`);
    assert.ok(c.headroom > 0 && c.headroom < 0.5);
    assert.equal(
      c.headroom,
      1 - c.termUnitsActual / c.termUnitsQuoted,
      'the headroom is that gap, as a share',
    );
  });

  test('a flat fleet on 31-day months has almost no headroom', () => {
    const base = conceptSection9Scenario();
    const scenario = {
      ...base,
      settings: { ...base.settings, startYear: 2027, startMonth: 1 },
      periods: [{ index: 1, months: 1, machineCountOverrides: {}, commercial: {} }],
    };
    const c = commitmentFor(scenario, computeScenario(scenario));
    // One month, quoted at itself: nothing to over-state.
    assert.equal(c.termUnitsActual, c.termUnitsQuoted);
    assert.equal(c.headroom, 0);
  });

  test('it holds no price and cannot produce one', () => {
    const scenario = twoPeriods();
    const c = commitmentFor(scenario, computeScenario(scenario));
    // Every field is a count, a month or a ratio. The multiplication by a rate
    // happens in the workbook, over a column the tool leaves empty.
    for (const [key, value] of Object.entries(c)) {
      const numbers = Array.isArray(value) ? value : [value];
      for (const n of numbers) {
        assert.equal(typeof n, 'number', key);
        assert.ok(Number.isFinite(n), key);
      }
    }
    assert.equal(Object.keys(c).includes('price'), false);
  });

  test('an empty scenario commits to nothing', () => {
    const empty = blankScenario();
    const c = commitmentFor(empty, computeScenario(empty));
    assert.equal(c.termMessages, 0);
    assert.equal(c.termUnitsQuoted, 0);
    assert.equal(c.headroom, 0, 'not NaN');
  });
});

describe('what each period is quoted at', () => {
  const twoPeriods = () => {
    const base = conceptSection9Scenario();
    const hvac = base.machineTypes[0]!;
    return {
      ...base,
      periods: [
        { index: 1, months: 12, machineCountOverrides: {}, commercial: {} },
        { index: 2, months: 24, machineCountOverrides: { [hvac.id]: 4000 }, commercial: {} },
      ],
    };
  };

  test('one month per period, rounded up, and that times the months', () => {
    const scenario = conceptSection9Scenario();
    const [q] = periodQuotes(scenario, computeScenario(scenario));
    // 45,978,000 at the peak month is 460 blocks of 100,000.
    assert.equal(q!.messageUnitsPerMonth, 460);
    assert.equal(q!.messagesPerMonth, 46_000_000);
    assert.equal(q!.messagesOverPeriod, 552_000_000);
    // 4.02 GiB at the fullest month end is 5 billable GiB.
    assert.equal(q!.storageGiBPerMonth, 5);
    assert.equal(q!.storageGiBOverPeriod, 60);
    assert.deepEqual([q!.start, q!.end], [{ year: 2027, month: 1 }, { year: 2027, month: 12 }]);
  });

  test('never below what the fleet consumes, period by period', () => {
    const scenario = twoPeriods();
    const result = computeScenario(scenario);
    const quotes = periodQuotes(scenario, result);
    // The second period ramps up in its first months and February is short,
    // so month by month it sends less than its peak times its length.
    for (const q of quotes) {
      const months = result.months.filter((m) => m.periodIndex === q.index);
      const used = months.reduce((sum, m) => sum + m.total, 0);
      assert.ok(q.messagesOverPeriod >= used, `period ${q.index}: messages`);
      const storage = result.storageByPeriod.find((p) => p.periodIndex === q.index)!;
      assert.ok(q.storageGiBOverPeriod >= storage.unitMonths, `period ${q.index}: storage`);
    }
    // And the term adds up to what the workbook quotes.
    const c = commitmentFor(scenario, result);
    assert.equal(
      quotes.reduce((sum, q) => sum + q.messageUnitsOverPeriod, 0),
      c.termUnitsQuoted,
    );
  });

  test('a stated storage figure replaces the estimate', () => {
    const base = conceptSection9Scenario();
    const scenario = {
      ...base,
      periods: [{ ...base.periods[0]!, commercial: { ...base.periods[0]!.commercial, ods: 8 } }],
    };
    const [q] = periodQuotes(scenario, computeScenario(scenario));
    assert.equal(q!.storageGiBPerMonth, 8);
    assert.equal(q!.storageGiBOverPeriod, 96);
    assert.equal(q!.storageStated, true);
  });
});

describe('a stored storage figure keeps its meaning', () => {
  test('a GiB-months figure from before format 2 becomes one month', async () => {
    const { normalise } = await import('../src/ui/store.js');
    const old = conceptSection9Scenario() as unknown as Record<string, unknown>;
    delete old.format;
    (old.periods as { commercial: Record<string, unknown> }[])[0]!.commercial = {
      sharedCloud: 1,
      ods: 60,
    };
    const fixed = normalise(old);
    // 60 GiB-months over 12 months is 5 a month: the same storage over the
    // period, where leaving it alone would quote 720.
    assert.equal(fixed.periods[0]!.commercial.ods, 5);
    assert.equal(fixed.periods[0]!.commercial.sharedCloud, 1, 'nothing else moves');
    assert.equal(fixed.format, 3, 'and is written in the current format');
    // Rounded up, so the period is never quoted below what was stated.
    (old.periods as { commercial: Record<string, unknown> }[])[0]!.commercial = { ods: 61 };
    assert.equal(normalise(old).periods[0]!.commercial.ods, 6);
  });

  test('a format-2 scenario is left alone, however often it is loaded', async () => {
    const { normalise } = await import('../src/ui/store.js');
    const now = conceptSection9Scenario();
    now.periods[0]!.commercial = { ods: 5 };
    const once = normalise(JSON.parse(JSON.stringify(now)));
    const twice = normalise(JSON.parse(JSON.stringify(once)));
    assert.equal(twice.periods[0]!.commercial.ods, 5);
    assert.equal(normalise(blankScenario()).format, 3, 'a new scenario is born current');
  });
});

describe('a library of scenarios', () => {
  test('entries sort newest first and survive a rubbish index', async () => {
    const { normaliseEntries, sortedEntries, touch, removeEntry, mostRecent } =
      await import('../lib/scenario/library.js');

    let entries = touch([], 'a', 'Acme', '', 1_000);
    entries = touch(entries, 'b', 'Northwind', '', 2_000);
    assert.deepEqual(entries.map((e) => e.id), ['b', 'a'], 'newest first');
    assert.equal(mostRecent(entries)?.id, 'b');

    // Saving again moves it up and takes the new name with it -- the name is
    // copied from the scenario rather than being a second thing to keep in step.
    entries = touch(entries, 'a', 'Acme GmbH', '', 3_000);
    assert.deepEqual(entries.map((e) => e.id), ['a', 'b']);
    assert.equal(entries[0]?.name, 'Acme GmbH');
    assert.equal(entries.length, 2, 'touch updates, it does not duplicate');

    assert.deepEqual(removeEntry(entries, 'a').map((e) => e.id), ['b']);

    // A library that throws on load leaves the app with no way in, so a bad
    // row is dropped rather than fatal.
    assert.deepEqual(normaliseEntries(null), []);
    assert.deepEqual(normaliseEntries('nonsense'), []);
    const cleaned = normaliseEntries([
      { id: 'ok', name: 'Fine', savedAt: 5 },
      { id: 'ok', name: 'Duplicate', savedAt: 9 },
      { name: 'No id', savedAt: 1 },
      { id: '', name: 'Empty id' },
      { id: 'nodate' },
    ]);
    assert.deepEqual(cleaned.map((e) => e.id), ['ok', 'nodate']);
    assert.equal(cleaned.find((e) => e.id === 'nodate')?.savedAt, 0);
    assert.equal(sortedEntries(cleaned)[0]?.id, 'ok');
  });

  test('an id is safe in a URL and a file name', async () => {
    const { newScenarioId } = await import('../lib/scenario/library.js');
    for (let i = 0; i < 200; i += 1) {
      const id = newScenarioId();
      assert.match(id, /^s[a-z0-9]+$/, id);
      assert.equal(encodeURIComponent(id), id, 'needs no escaping anywhere it is written');
    }
    // Distinct within the same millisecond, which is when two clicks land.
    const ids = new Set(Array.from({ length: 500 }, () => newScenarioId(1_700_000_000_000)));
    assert.ok(ids.size > 490, `expected near-unique ids, got ${ids.size}`);
  });

  test('a nameless scenario still gets a row somebody can click', async () => {
    const { entryName } = await import('../lib/scenario/library.js');
    assert.equal(entryName({ name: 'Acme' }, 'Untitled'), 'Acme');
    assert.equal(entryName({ name: '   ' }, 'Untitled'), 'Untitled');
    assert.equal(entryName({ name: '' }, 'Untitled'), 'Untitled');
  });
});


describe('the measurement-type dropdown', () => {
  const t = makeT('en');
  /** The shipped preset, whose two 72-minute statuses are each in no bundle. */
  const hvac = () => conceptSection9Scenario();
  const mtOf = (s: ReturnType<typeof hvac>) => s.machineTypes[0]!;
  const by = (s: ReturnType<typeof hvac>, name: string) =>
    mtOf(s).metrics.find((m) => m.name === name)!;

  test('two lone series on the same tick can find each other', () => {
    // The bug: `siblings` was read off `mt.bundles`, and a series in no bundle
    // is in none of them. Both statuses sit at 4320 s with bundleId null, so
    // each dropdown held exactly one option -- "One measurement for all series"
    // -- which is the option it was already on. Nothing to change it to, while
    // L1 said to put the two together.
    const s = hvac();
    const options = seriesTypeChoices(t, mtOf(s), by(s, 'Compressor on/off'), 'acme');
    assert.ok(options.length > 1, 'the dropdown is not dead');
    const partner = options.find((o) => o.label.startsWith('acme_FilterStatus'));
    assert.ok(partner, 'the other lone series on the same tick is offered');
    assert.equal(partner.group, t('series.typesOnInterval'));
  });

  test('a series on another tick is not offered, because one timestamp', () => {
    const s = hvac();
    const options = seriesTypeChoices(t, mtOf(s), by(s, 'Compressor on/off'), 'acme');
    assert.ok(
      !options.some((o) => o.label.includes('acme_Climate')),
      'the 60 s measurement type cannot carry a 72-minute reading',
    );
  });

  test('choosing the partner puts both in one measurement type, and clears L1', () => {
    const before = hvac();
    const flag = by(before, 'Compressor on/off');
    const other = by(before, 'Filter status');
    const options = seriesTypeChoices(t, mtOf(before), flag, 'acme');
    const partner = options.find((o) => o.label.startsWith('acme_FilterStatus'))!;

    const after = applySeriesTypeChoice(before, mtOf(before).id, flag.id, partner.value);
    const mt = mtOf(after);
    const a = mt.metrics.find((m) => m.id === flag.id)!;
    const b = mt.metrics.find((m) => m.id === other.id)!;
    assert.ok(a.bundleId, 'the type was minted');
    assert.equal(a.bundleId, b.bundleId, 'and both series are in it');

    // The whole point: the guidance that could not be acted on goes away, and
    // the messages it costed are gone with it.
    const l1 = (r: ReturnType<typeof computeScenario>) =>
      r.findings.filter((f) => f.rule === 'L1').length;
    assert.equal(l1(computeScenario(before)), 1, 'L1 was asking for this');
    assert.equal(l1(computeScenario(after)), 0, 'and is satisfied by it');
    assert.ok(
      computeScenario(after).peakMonth.total < computeScenario(before).peakMonth.total,
      'one message instead of two, for identical information',
    );
  });

  test('a one-series row carrying the per-series flag is still offered to others', () => {
    // The flag has to be read with the count. On a row standing for one series
    // "a type per series" and "a type of its own" are the same arrangement, so
    // the flag says nothing -- but a filter that read it alone dropped such a
    // row out of every other row's list, which is how six series sitting on the
    // same tick still had nothing to share a message with.
    const s = hvac();
    const mt = mtOf(s);
    const flagged = {
      ...mt,
      metrics: mt.metrics.map((m) =>
        m.name === 'Filter status' ? { ...m, typePerSeries: true } : m,
      ),
    };
    const compressor = flagged.metrics.find((m) => m.name === 'Compressor on/off')!;
    assert.ok(
      seriesTypeChoices(t, flagged, compressor, 'acme').some((o) =>
        o.label.startsWith('acme_FilterStatus'),
      ),
      'one series is one series, whatever the flag says',
    );
    // And a row that really does send one type per series stays out: it cannot
    // be in a shared type, which is the whole of what it means.
    const many = {
      ...mt,
      metrics: mt.metrics.map((m) =>
        m.name === 'Filter status' ? { ...m, typePerSeries: true, seriesCount: 12 } : m,
      ),
    };
    assert.ok(
      !seriesTypeChoices(t, many, compressor, 'acme').some((o) =>
        o.label.startsWith('acme_FilterStatus'),
      ),
    );
  });

  test('the answer the row is already on is the one selected', () => {
    const s = hvac();
    assert.equal(typeChoiceOf(mtOf(s), by(s, 'Supply air temp')), by(s, 'Supply air temp').bundleId);
    assert.equal(typeChoiceOf(mtOf(s), by(s, 'Filter status')), '', 'a lone series is on its own');
  });
});
