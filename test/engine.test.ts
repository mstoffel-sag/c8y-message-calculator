/**
 * The engine's acceptance test. CONCEPT.md section 9.
 *
 * If these numbers move, either the concept changed or the engine is wrong --
 * and the point of writing them down is that nobody has to guess which.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BYTES_PER_GIB,
  SPREAD_HIGH,
  SPREAD_LOW,
  COUNTER_KEYS,
  DATAHUB_SHARE_HIGH,
  DATAHUB_SHARE_LOW,
  computeScenario,
  computeMachineTypeMonth,
  daysInMonth,
  applyProposal,
  expandMonths,
  fragmentNameFor,
  lintScenario,
  machineTypeSummary,
  measurementView,
  proposalApplied,
  proposeBundles,
  onboardingByPeriod,
  payloadsFor,
  resolveBundles,
  seriesNameOf,
  storageGiBPerMonthForPeriod,
  totalOf,
  type MachineType,
  type Scenario,
} from '../lib/engine/index.js';
import { en } from '../lib/i18n/index.js';
import {
  blankMachineType,
  blankScenario,
  conceptSection9Scenario,
  presetByKey,
} from '../lib/presets/index.js';
import {
  addDatapoint,
  addMachineType,
  patchBundle,
  patchMachineType,
} from '../lib/scenario/edits.js';

/** Narrows and fails with a useful message, which assert.ok does not do here. */
function must<T>(value: T | undefined | null, message: string): T {
  if (value === undefined || value === null) throw new Error(message);
  return value;
}

function monthOf(result: ReturnType<typeof computeScenario>, month: number) {
  return must(
    result.months.find((m) => m.month === month),
    `no month ${month} in result`,
  );
}

describe('calendar', () => {
  test('real month lengths, including leap years', () => {
    assert.equal(daysInMonth(2027, 1), 31);
    assert.equal(daysInMonth(2027, 2), 28);
    assert.equal(daysInMonth(2028, 2), 29);
    assert.equal(daysInMonth(2027, 4), 30);
    assert.equal(daysInMonth(2027, 12), 31);
  });

  test('periods expand into consecutive calendar months and roll the year', () => {
    const months = expandMonths([{ index: 1, months: 3 }, { index: 2, months: 2 }], 2027, 11);
    assert.deepEqual(
      months.map((m) => `${m.year}-${m.month}:p${m.periodIndex}`),
      ['2027-11:p1', '2027-12:p1', '2028-1:p1', '2028-2:p2', '2028-3:p2'],
    );
    assert.equal(months[3]!.days, 29, 'February 2028 is a leap February');
    assert.equal(months[3]!.monthOfPeriod, 1);
  });
});

describe('CONCEPT.md section 9 - 1,000 rooftop HVAC units', () => {
  const result = computeScenario(conceptSection9Scenario());

  test('the 31-day month matches the concept line by line', () => {
    const january = monthOf(result, 1);
    assert.equal(january.days, 31);
    assert.equal(january.counters.measurementsCreated, 44_640_000 + 1_240_000);
    assert.equal(january.counters.eventsCreated, 31_000);
    assert.equal(january.counters.eventsUpdated, 0);
    assert.equal(january.counters.alarmsCreated, 15_500);
    assert.equal(january.counters.alarmsUpdated, 15_500);
    assert.equal(january.counters.inventoriesUpdated, 31_000);
    assert.equal(january.counters.operationsCreated, 1_000);
    assert.equal(january.counters.operationsUpdated, 3_000);
  });

  test('total messages in the 31-day month: 45,977,000', () => {
    // January is period 1 month 1, so it also carries the one-off onboarding.
    const january = monthOf(result, 1);
    assert.equal(january.onboardingCreates, 1_000);
    assert.equal(january.counters.inventoriesCreated, 1_000);
    assert.equal(january.total - january.onboardingCreates, 45_977_000);
  });

  test('total messages in February: 41,528,000', () => {
    const february = monthOf(result, 2);
    assert.equal(february.days, 28);
    assert.equal(february.counters.measurementsCreated, 40_320_000 + 1_120_000);
    assert.equal(february.counters.eventsCreated, 28_000);
    assert.equal(february.counters.alarmsCreated, 14_000);
    assert.equal(february.counters.alarmsUpdated, 14_000);
    assert.equal(february.counters.inventoriesUpdated, 28_000);
    assert.equal(february.counters.operationsCreated, 1_000);
    assert.equal(february.counters.operationsUpdated, 3_000);
    assert.equal(february.onboardingCreates, 0, 'onboarding is a one-off, not a monthly rate');
    assert.equal(february.total, 41_528_000);
  });

  test('the naive baseline is 179,897,000 in the 31-day month', () => {
    // It was 267,937,000 while the baseline had two clauses: every series in
    // its own measurement, AND every flag interval-sampled at the fleet's
    // fastest tick. The second went with the on-change rhythm -- there are no
    // flags to re-sample, only series read at the rate they were given -- so
    // the counterfactual is smaller and the argument is the bundling alone.
    const january = monthOf(result, 1);
    assert.equal(january.naiveTotal - january.onboardingCreates, 179_897_000);
  });

  test('the delta is 133,920,000 -- 3.9x, 74 %', () => {
    const january = monthOf(result, 1);
    const designed = january.total - january.onboardingCreates;
    const naive = january.naiveTotal - january.onboardingCreates;
    // Exactly the four climate readings: 3 x 44,640 x 1,000 saved by putting
    // them in one measurement instead of four.
    assert.equal(naive - designed, 133_920_000);
    assert.equal(naive - designed, 3 * 44_640 * 1000);
    assert.equal(Number((naive / designed).toFixed(1)), 3.9);
    assert.equal(Math.round((1 - designed / naive) * 100), 74);
  });

  test('the same fleet spans an 11 % range on month length alone', () => {
    // The peak month carries onboarding, so compare steady-state months.
    const steady = result.months.filter((m) => m.onboardingCreates === 0);
    const peak = Math.max(...steady.map((m) => m.total));
    const lean = Math.min(...steady.map((m) => m.total));
    assert.equal(peak, 45_977_000);
    assert.equal(lean, 41_528_000);
    assert.equal(Math.round((peak / lean - 1) * 100), 11);
  });

  test('stored values count series, not messages', () => {
    const january = monthOf(result, 1);
    // 44.64 M bundle sends x 4 series, plus 1.24 M single-series state sends.
    assert.equal(january.storedValues, 44_640_000 * 4 + 1_240_000);
    assert.ok(
      january.storedValues > january.counters.measurementsCreated,
      'bundling stores more values than it sends messages -- that is the whole idea',
    );
  });

  test('throughput sanity check', () => {
    const january = monthOf(result, 1);
    assert.equal(Math.round(january.avgMessagesPerSec), 17);
  });

  test('the per-type rates add up to the month, less onboarding', () => {
    for (const month of result.months) {
      const byType = month.byMachineType.reduce((sum, r) => sum + r.avgMessagesPerSec, 0);
      const onboarding = month.onboardingCreates / (month.days * 86_400);
      assert.ok(Math.abs(byType + onboarding - month.avgMessagesPerSec) < 1e-9);
    }
  });

  test('a clean model produces no errors or warnings', () => {
    const blocking = result.findings.filter((f) => f.severity !== 'suggestion');
    assert.deepEqual(blocking, [], JSON.stringify(blocking, null, 2));
  });
});

describe('the counting rules', () => {
  test('a bundle costs one message however many series it carries', () => {
    const base = presetByKey('hvac')!;
    const one = computeMachineTypeMonth(base, 1, 31);

    // Move every climate reading into its own measurement.
    const split: MachineType = {
      ...base,
      metrics: base.metrics.map((m) => (m.kind === 'continuous' ? { ...m, bundleId: null } : m)),
      bundles: base.bundles.map((b) => ({ ...b, metricIds: [] })),
    };
    const four = computeMachineTypeMonth(split, 1, 31);

    assert.equal(four.counters.measurementsCreated - three(one), 3 * 44_640);
    assert.equal(one.storedValues, four.storedValues, 'identical information either way');

    function three(r: typeof one) {
      return r.counters.measurementsCreated;
    }
  });

  test('a condition costs two messages: the raise creates, the clear updates', () => {
    const mt: MachineType = {
      id: 'mt', name: 'x', machineCount: 10, onlinePct: 100, bundles: [],
      metrics: [{
        id: 'm', name: 'Fault', unit: '', kind: 'condition',
        cadence: { mode: 'onChange', perDay: 2 }, semanticGroup: 'fault', bundleId: null,
      }],
    };
    const r = computeMachineTypeMonth(mt, 10, 30);
    assert.equal(r.counters.alarmsCreated, 600);
    assert.equal(r.counters.alarmsUpdated, 600);
    assert.equal(r.total, 1_200);
  });

  test('a command costs one create plus one update per transition', () => {
    const mt: MachineType = {
      id: 'mt', name: 'x', machineCount: 100, onlinePct: 100, bundles: [],
      metrics: [{
        id: 'm', name: 'Firmware update', unit: '', kind: 'command',
        cadence: { mode: 'command', perMonth: 1, transitions: 3 }, semanticGroup: 'control', bundleId: null,
      }],
    };
    const r = computeMachineTypeMonth(mt, 100, 31);
    assert.equal(r.counters.operationsCreated, 100);
    assert.equal(r.counters.operationsUpdated, 300);
    assert.equal(r.total, 400, 'one command is four messages, not one');
  });

  test('online percentage scales traffic but not registration', () => {
    const scenario: Scenario = {
      ...blankScenario(),
      settings: { startYear: 2027, startMonth: 1, fragmentPrefix: 'acme' },
      machineTypes: [{ ...presetByKey('hvac')!, machineCount: 1000, onlinePct: 50 }],
    };
    const january = monthOf(computeScenario(scenario), 1);
    assert.equal(january.counters.measurementsCreated, (44_640_000 + 1_240_000) / 2);
    assert.equal(january.counters.inventoriesCreated, 1_000, 'all 1,000 still had to be registered');
  });

  test('every counter is summed independently', () => {
    const january = monthOf(computeScenario(conceptSection9Scenario()), 1);
    assert.equal(totalOf(january.counters), january.total);
    assert.equal(COUNTER_KEYS.length, 9);
  });
});

describe('registration is a one-off, not a rate', () => {
  test('a ramp registers only the machines each period adds', () => {
    const hvac = presetByKey('hvac')!;
    const scenario: Scenario = {
      ...blankScenario(),
      settings: { startYear: 2027, startMonth: 1, fragmentPrefix: 'acme' },
      periods: [
        { index: 1, months: 12, machineCountOverrides: { [hvac.id]: 1_000 }, commercial: {} },
        { index: 2, months: 12, machineCountOverrides: { [hvac.id]: 4_000 }, commercial: {} },
        { index: 3, months: 12, machineCountOverrides: { [hvac.id]: 4_000 }, commercial: {} },
      ],
      machineTypes: [hvac],
    };
    const onboarding = onboardingByPeriod(scenario);
    assert.equal(onboarding.get(1), 1_000);
    assert.equal(onboarding.get(2), 3_000, 'the 3,000 added, not the 4,000 present');
    assert.equal(onboarding.get(3), 0, 'a flat period registers nobody');

    const result = computeScenario(scenario);
    const withCreates = result.months.filter((m) => m.onboardingCreates > 0);
    assert.equal(withCreates.length, 2, 'two spikes, in the first month of periods 1 and 2');
  });

  test('a shrinking fleet does not register negative machines', () => {
    const hvac = presetByKey('hvac')!;
    const onboarding = onboardingByPeriod({
      ...blankScenario(),
      periods: [
        { index: 1, months: 6, machineCountOverrides: { [hvac.id]: 900 }, commercial: {} },
        { index: 2, months: 6, machineCountOverrides: { [hvac.id]: 100 }, commercial: {} },
      ],
      machineTypes: [hvac],
    });
    assert.equal(onboarding.get(2), 0);
  });
});

describe('lint rules', () => {
  function withMetrics(metrics: MachineType['metrics'], bundles: MachineType['bundles'] = []): Scenario {
    return {
      ...blankScenario(),
      machineTypes: [{ id: 'mt', name: 'Type A', machineCount: 100, onlinePct: 100, metrics, bundles }],
    };
  }

  test('L1 spots siblings that share an interval and semantics but not a measurement', () => {
    const findings = lintScenario(
      withMetrics([
        { id: 'a', name: 'Temp', unit: 'C', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: null },
        { id: 'b', name: 'Humidity', unit: '%', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: null },
      ]),
    );
    const l1 = must(findings.find((f) => f.rule === 'L1'), 'expected L1');
    assert.equal(l1.severity, 'suggestion');
    assert.equal(l1.messageDelta, -44_640 * 100, 'the saving is one send per interval per machine');
  });

  test('L1 stays quiet once they are bundled', () => {
    const findings = lintScenario(
      withMetrics(
        [
          { id: 'a', name: 'Temp', unit: 'C', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: 'bun' },
          { id: 'b', name: 'Humidity', unit: '%', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: 'bun' },
        ],
        [{ id: 'bun', fragmentName: 'acme_Climate', intervalSeconds: 60, metricIds: ['a', 'b'] }],
      ),
    );
    assert.equal(findings.filter((f) => f.rule === 'L1').length, 0);
  });

  test('L3 is an error: only a measurement belongs in a measurement type', () => {
    // Unreachable through the UI, which offers bundling for series only --
    // an imported scenario is the way in.
    const findings = lintScenario(
      withMetrics(
        [
          { id: 'a', name: 'Temp', unit: 'C', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: 'bun' },
          { id: 'e', name: 'Door opened', unit: '', kind: 'occurrence', cadence: { mode: 'onChange', perDay: 20 }, semanticGroup: 'access', bundleId: 'bun' },
        ],
        [{ id: 'bun', fragmentName: 'acme_Climate', intervalSeconds: 60, metricIds: ['a', 'e'] }],
      ),
    );
    const l3 = must(findings.find((f) => f.rule === 'L3'), 'expected L3');
    assert.equal(l3.severity, 'error');
    assert.equal(findings[0]!.rule, 'L3', 'errors sort first');
  });

  test('L2 catches a status being polled, which is the mistake one rhythm invites', () => {
    // With the on-change rhythm gone, a flag can only be expressed as an
    // interval -- so the way to get it wrong is to leave it on the fleet's
    // tick, and this is the only place left that says so.
    const findings = lintScenario(
      withMetrics(
        [
          { id: 'a', name: 'Temp', unit: 'C', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: 'bun' },
          { id: 'f', name: 'Compressor on/off', unit: '', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'status', bundleId: 'bun' },
        ],
        [{ id: 'bun', fragmentName: 'acme_Climate', intervalSeconds: 60, metricIds: ['a', 'f'] }],
      ),
    );
    const l2 = must(findings.find((f) => f.rule === 'L2'), 'expected L2');
    assert.equal(l2.severity, 'warning');
    assert.deepEqual(l2.metricIds, ['f'], 'the status, not the temperature beside it');

    // It reads the name and the missing unit, so a real reading on the same
    // tick is left alone however fast it is.
    const quiet = lintScenario(
      withMetrics(
        [{ id: 'a', name: 'Temp', unit: 'C', kind: 'continuous', cadence: { mode: 'interval', seconds: 1 }, semanticGroup: 'climate', bundleId: 'bun' }],
        [{ id: 'bun', fragmentName: 'acme_Fast', intervalSeconds: 1, metricIds: ['a'] }],
      ),
    );
    assert.equal(quiet.filter((f) => f.rule === 'L2').length, 0);

    // And a status on a believable interval is not nagged about: the preset's
    // flags sit at 72 minutes, which is what the rule is asking for.
    assert.equal(
      lintScenario(conceptSection9Scenario()).filter((f) => f.rule === 'L2').length,
      0,
      'the §9 fleet models its flags properly and should stay clean',
    );
  });

  test('L4 fires below one second', () => {
    const findings = lintScenario(
      withMetrics(
        [{ id: 'a', name: 'Vibration', unit: 'mm/s', kind: 'continuous', cadence: { mode: 'interval', seconds: 0.1 }, semanticGroup: 'process', bundleId: 'bun' }],
        [{ id: 'bun', fragmentName: 'acme_Fast', intervalSeconds: 0.1, metricIds: ['a'] }],
      ),
    );
    assert.ok(findings.some((f) => f.rule === 'L4'));
  });

  test('L6 fires past 100 series', () => {
    const metrics = Array.from({ length: 101 }, (_, i) => ({
      id: `m${i}`, name: `Reading ${i}`, unit: 'C', kind: 'continuous' as const,
      cadence: { mode: 'interval' as const, seconds: 60 }, semanticGroup: 'process', bundleId: 'bun',
    }));
    const findings = lintScenario(
      withMetrics(metrics, [{ id: 'bun', fragmentName: 'acme_Wide', intervalSeconds: 60, metricIds: metrics.map((m) => m.id) }]),
    );
    must(
      findings.find((f) => f.rule === 'L6' && f.titleParams?.count === 101),
      'the platform recommendation is 100',
    );
  });

  test('L6 ignores mixed units but flags mixed semantics', () => {
    const quiet = lintScenario(
      withMetrics(
        [
          { id: 'a', name: 'Temp', unit: 'C', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: 'bun' },
          { id: 'b', name: 'CO2', unit: 'ppm', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: 'bun' },
        ],
        [{ id: 'bun', fragmentName: 'acme_Climate', intervalSeconds: 60, metricIds: ['a', 'b'] }],
      ),
    );
    assert.equal(quiet.filter((f) => f.rule === 'L6').length, 0, 'four units off one sensor board is fine');

    const noisy = lintScenario(
      withMetrics(
        [
          { id: 'a', name: 'Temp', unit: 'C', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: 'bun' },
          { id: 'b', name: 'CPU load', unit: '%', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'gateway health', bundleId: 'bun' },
        ],
        [{ id: 'bun', fragmentName: 'acme_Mixed', intervalSeconds: 60, metricIds: ['a', 'b'] }],
      ),
    );
    assert.equal(noisy.filter((f) => f.rule === 'L6').length, 1);
  });

  test('L7 is an error when one fragment name means two series sets', () => {
    const base = blankScenario();
    const findings = lintScenario({
      ...base,
      machineTypes: [
        {
          id: 'a', name: 'Type A', machineCount: 10, onlinePct: 100,
          metrics: [{ id: 'a1', name: 'Temp', unit: 'C', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: 'ba' }],
          bundles: [{ id: 'ba', fragmentName: 'acme_Climate', intervalSeconds: 60, metricIds: ['a1'] }],
        },
        {
          id: 'b', name: 'Type B', machineCount: 10, onlinePct: 100,
          metrics: [
            { id: 'b1', name: 'Temp', unit: 'C', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: 'bb' },
            { id: 'b2', name: 'CO2', unit: 'ppm', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'climate', bundleId: 'bb' },
          ],
          bundles: [{ id: 'bb', fragmentName: 'acme_Climate', intervalSeconds: 60, metricIds: ['b1', 'b2'] }],
        },
      ],
    });
    const l7 = must(findings.find((f) => f.rule === 'L7'), 'expected L7');
    assert.equal(l7.severity, 'error');
  });

  test('L5 and L10 catch inventory misuse', () => {
    const findings = lintScenario(
      withMetrics([
        { id: 'a', name: 'Runtime hours', unit: 'h', kind: 'inventory', cadence: { mode: 'onChange', perDay: 2000 }, semanticGroup: 'identity', bundleId: null },
        { id: 'b', name: 'Config block', unit: '', kind: 'inventory', cadence: { mode: 'onChange', perDay: 1 }, semanticGroup: 'identity', bundleId: null, resentOnTimer: true },
      ]),
    );
    assert.ok(findings.some((f) => f.rule === 'L5'), '2,000 a day is more than one a minute');
    const l10 = must(findings.find((f) => f.rule === 'L10'), 'expected L10');
    assert.equal(l10.messageDelta, -(100 * 31));
  });

  test('L8 spots an alarm being used as an event', () => {
    const findings = lintScenario(
      withMetrics([
        { id: 'a', name: 'Threshold exceeded', unit: '', kind: 'condition', cadence: { mode: 'onChange', perDay: 96 }, semanticGroup: 'fault', bundleId: null },
      ]),
    );
    assert.ok(findings.some((f) => f.rule === 'L8'));
  });

  test('L9 catches unmodelled and excessive transitions', () => {
    const findings = lintScenario(
      withMetrics([
        { id: 'a', name: 'Reboot', unit: '', kind: 'command', cadence: { mode: 'command', perMonth: 4, transitions: 0 }, semanticGroup: 'control', bundleId: null },
        { id: 'b', name: 'Progress polling', unit: '', kind: 'command', cadence: { mode: 'command', perMonth: 4, transitions: 20 }, semanticGroup: 'control', bundleId: null },
      ]),
    );
    const l9 = findings.filter((f) => f.rule === 'L9');
    assert.equal(l9.length, 2);
    assert.equal(
      must(l9.find((f) => f.titleKey === 'lint.L9.none.title'), 'expected the unmodelled case')
        .messageDelta,
      100 * 4 * 3,
    );
  });
});

describe('payloads', () => {
  test('a bundle renders one measurement carrying every series', () => {
    const hvac = presetByKey('hvac')!;
    const bundle = must(
      payloadsFor(hvac, 'acme').find((p) => p.name === 'acme_Climate'),
      'expected an acme_Climate payload',
    );
    assert.equal(bundle.seriesCount, 4);
    const body = JSON.parse(bundle.restBody);
    assert.deepEqual(Object.keys(body.acme_Climate), ['supplyAirTemp', 'humidity', 'co2', 'pressure']);
    assert.equal(body.type, 'acme_Climate');
    assert.ok(body.time, 'one timestamp for all four series');
    assert.equal(bundle.mqttTopic, 'measurement/measurements/create');
  });

  test('every metric that is not a bundled reading gets its own example', () => {
    const examples = payloadsFor(presetByKey('hvac')!, 'acme');
    assert.ok(examples.some((p) => p.restPath.startsWith('POST /event/events')));
    assert.ok(examples.some((p) => p.restPath.startsWith('POST /alarm/alarms')));
    assert.ok(examples.some((p) => p.restPath.startsWith('PUT /inventory/managedObjects')));
  });

  test('series names come out as sane identifiers', () => {
    assert.equal(seriesNameOf('Supply air temp'), 'supplyAirTemp');
    assert.equal(seriesNameOf('CO2'), 'co2');
    assert.equal(seriesNameOf('Active energy import'), 'activeEnergyImport');
    assert.equal(seriesNameOf('  '), 'value');
  });
});

describe('bundle membership', () => {
  test('metric.bundleId wins when the two fields disagree', () => {
    const mt: MachineType = {
      id: 'mt', name: 'x', machineCount: 1, onlinePct: 100,
      bundles: [{ id: 'bun', fragmentName: 'acme_X', intervalSeconds: 60, metricIds: ['a', 'ghost'] }],
      metrics: [
        { id: 'a', name: 'A', unit: '', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'g', bundleId: 'bun' },
        { id: 'b', name: 'B', unit: '', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'g', bundleId: 'bun' },
        { id: 'c', name: 'C', unit: '', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'g', bundleId: null },
      ],
    };
    const { bundles, loneContinuous } = resolveBundles(mt);
    assert.deepEqual(bundles[0]!.members.map((m) => m.id), ['a', 'b'], 'ghost dropped, b picked up');
    assert.deepEqual(loneContinuous.map((m) => m.id), ['c']);
  });

  test('a metric pointing at a bundle that does not exist keeps its own measurement', () => {
    const r = computeMachineTypeMonth(
      {
        id: 'mt', name: 'x', machineCount: 1, onlinePct: 100, bundles: [],
        metrics: [{ id: 'a', name: 'A', unit: '', kind: 'continuous', cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'g', bundleId: 'missing' }],
      },
      1,
      31,
    );
    assert.equal(r.counters.measurementsCreated, 44_640);
  });
});

describe('a row can stand for many series', () => {
  /** One machine type, one row, `count` tags on a 60 s scan. */
  function tags(count: number, extra: MachineType['metrics'] = []): MachineType {
    return {
      id: 'mt', name: 'PLC line', machineCount: 1_000, onlinePct: 100,
      metrics: [
        {
          id: 'tags', name: 'PLC tags', unit: '', kind: 'continuous',
          cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process',
          seriesCount: count, bundleId: 'b',
        },
        ...extra,
      ],
      bundles: [{
        id: 'b', fragmentName: 'acme_Plc60s', intervalSeconds: 60,
        metricIds: ['tags', ...extra.map((m) => m.id)],
      }],
    };
  }

  /** The same row, sending each of its series in a measurement of its own. */
  function perSeriesTags(count: number): MachineType {
    const mt = tags(count);
    return {
      ...mt,
      metrics: mt.metrics.map((m) =>
        m.id === 'tags' ? { ...m, typePerSeries: true, bundleId: null } : m,
      ),
      bundles: [],
    };
  }

  // 1,000 machines x 2,678,400 s / 60 s. The tick rate, before anything is
  // asked about how many requests a tick takes.
  const TICKS = 44_640_000;

  test('the tags decide what is stored; the measurement type decides the messages', () => {
    const month = computeMachineTypeMonth(tags(450), 1_000, 31);
    // One measurement type, however many series the customer put in it. The
    // platform's 100-series recommendation is advice (L6), not arithmetic: it
    // accepts a wide measurement and bills it as one message, and the tool
    // quotes the design it was given rather than one it would have preferred.
    assert.equal(month.counters.measurementsCreated, TICKS);
    // Every tag is still read once a tick, whatever it travels in.
    assert.equal(month.storedValues, TICKS * 450);
  });

  test('the naive baseline is every tag in a message of its own', () => {
    const month = computeMachineTypeMonth(tags(450), 1_000, 31);
    assert.equal(month.naiveTotal, TICKS * 450);
    // Which is the whole argument for the row: 450 tags in one measurement are
    // one message a tick, and 450 if nobody bundles them.
    assert.equal(month.naiveTotal / month.total, 450);
  });

  test('a count of one is the ordinary row, unchanged', () => {
    const month = computeMachineTypeMonth(tags(1), 1_000, 31);
    assert.equal(month.counters.measurementsCreated, TICKS);
    assert.equal(month.storedValues, TICKS);
  });

  test('a counted row and named rows share a measurement type', () => {
    // The point of putting the count on the row rather than in a section of
    // its own: 450 unnamed tags and two named readings on the same tick are
    // one design, and the split is decided on the total.
    const month = computeMachineTypeMonth(
      tags(450, [
        {
          id: 'temp', name: 'Supply air temp', unit: 'C', kind: 'continuous',
          cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process', bundleId: 'b',
        },
        {
          id: 'press', name: 'Header pressure', unit: 'bar', kind: 'continuous',
          cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process', bundleId: 'b',
        },
      ]),
      1_000,
      31,
    );
    assert.equal(month.storedValues, TICKS * 452);
    // One type for all 452, so the two named readings ride along free.
    assert.equal(month.counters.measurementsCreated, TICKS);
  });

  test('L6 warns about a wide measurement and prices following the advice', () => {
    const findings = lintScenario({ ...blankScenario(), machineTypes: [tags(450)] });
    const l6 = must(findings.find((f) => f.rule === 'L6'), 'expected L6');
    assert.equal(l6.severity, 'warning', 'advice, not an error -- the platform accepts it');
    assert.equal(l6.titleParams?.count, 450);
    assert.equal(l6.titleParams?.max, 100);
    // Splitting into five is what the recommendation asks for, and it costs
    // four extra messages a tick. Positive: complying adds volume.
    assert.equal(l6.detailParams?.types, 5);
    assert.equal(l6.messageDelta, TICKS * 4);
  });

  test('the payload example shows the shape and says how many are not in it', () => {
    const [example] = payloadsFor(tags(450), 'acme');
    const shown = must(example, 'no payload example');
    assert.equal(shown.seriesCount, 450);
    assert.equal(shown.types, 1, 'one measurement, as described');
    // Valid JSON a developer can paste: the tail is in the note, never an
    // ellipsis inside the object.
    const body = JSON.parse(shown.restBody);
    assert.deepEqual(Object.keys(body.acme_Plc60s), ['plcTags1', 'plcTags2', 'plcTags3']);
    assert.ok(shown.noteKeys.includes('payload.note.overRecommended'));
    assert.equal(shown.noteParams?.max, 100);
  });

  test('the diagram draws one row and says what it stands for', () => {
    const view = measurementView(tags(450), 'acme');
    const group = must(view.groups[0], 'no group');
    assert.equal(group.members.length, 1, 'one row, not 450');
    assert.equal(group.members[0]?.seriesCount, 450);
    assert.equal(group.seriesCount, 450);
    assert.equal(group.types, 1);
    // One envelope a tick, carrying 450 readings.
    assert.equal(group.messagesPerMonth, group.ticksPerMonth);
    assert.equal(view.storedPerMonth, group.ticksPerMonth * 450);
  });

  test('the summary counts series and the types they really travel in', () => {
    const summary = machineTypeSummary(tags(450));
    assert.equal(summary.parts.find((p) => p.kind === 'continuous')?.count, 450);
    assert.equal(summary.measurementTypes, 1);
  });
  test('each series can be given a message of its own', () => {
    // A count says how many series there are; it does not say they share a
    // message. Ten tags posted one per request is ten messages a tick.
    const month = computeMachineTypeMonth(perSeriesTags(10), 1_000, 31);
    assert.equal(month.counters.measurementsCreated, TICKS * 10);
    // What is read has not changed -- only how many requests carry it.
    assert.equal(month.storedValues, TICKS * 10);
    // Which makes the row its own naive baseline, and that is the honest
    // answer: there is no bundling saving left to claim.
    assert.equal(month.naiveTotal, month.total);
  });

  test('sharing a type and one-per-series add up rather than override', () => {
    // Reachable by import, not by the wizard -- the dropdown makes the two
    // mutually exclusive. The engine still has to answer: this row's ten
    // series each get a type, and the two named readings pool into one.
    const base = tags(10, [
      {
        id: 'temp', name: 'Supply air temp', unit: 'C', kind: 'continuous',
        cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process', bundleId: 'b',
      },
      {
        id: 'press', name: 'Header pressure', unit: 'bar', kind: 'continuous',
        cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process', bundleId: 'b',
      },
    ]);
    const mt = {
      ...base,
      metrics: base.metrics.map((m) => (m.id === 'tags' ? { ...m, typePerSeries: true } : m)),
    };

    const month = computeMachineTypeMonth(mt, 1_000, 31);
    assert.equal(month.counters.measurementsCreated, TICKS * 11, '10 of their own, plus 1 shared');
    assert.equal(month.storedValues, TICKS * 12);
  });

  test('one type per series is the same answer as its own type, for one series', () => {
    assert.equal(
      computeMachineTypeMonth(perSeriesTags(1), 1_000, 31).counters.measurementsCreated,
      TICKS,
      'the wizard hides the option here, and the engine agrees it changes nothing',
    );
  });

  test('L1 names the series, not the row, when one row is the whole finding', () => {
    const findings = lintScenario({ ...blankScenario(), machineTypes: [perSeriesTags(450)] });
    const l1 = must(findings.find((f) => f.rule === 'L1'), 'expected L1');
    // The sentence's subject is the series. It used to be the row names, which
    // was right only while L1 needed two rows to fire -- one row sending a
    // measurement type per series trips it too, and a single name rendered as
    // "PLC tags are read on the same tick".
    assert.equal(l1.detailParams?.count, 450, 'the series, not the one row');
    assert.equal(l1.detailParams?.names, 'PLC tags');
    assert.doesNotMatch(en[l1.detailKey], /are read on the same tick/);
    // This row has a semantic group, so the title may quote it.
    assert.equal(l1.titleKey, 'lint.L1.title');

    // Strip the group and there is none to quote: the title must not report
    // one called "(none)", which is the key they were grouped under and not a
    // group anybody named.
    const ungrouped = perSeriesTags(450);
    const bare = {
      ...ungrouped,
      metrics: ungrouped.metrics.map((m) => ({ ...m, semanticGroup: '' })),
    };
    const l1bare = must(
      lintScenario({ ...blankScenario(), machineTypes: [bare] }).find((f) => f.rule === 'L1'),
      'expected L1 without a group too',
    );
    assert.equal(l1bare.titleKey, 'lint.L1.titleNoGroup');
    assert.doesNotMatch(en[l1bare.titleKey], /\{semantic\}/);
  });

  test('L1 quantifies the bundling a per-series row is giving up', () => {
    const l1 = must(
      lintScenario({ ...blankScenario(), machineTypes: [perSeriesTags(450)] }).find((f) => f.rule === 'L1'),
      'expected L1',
    );
    // 450 types now, one if they shared a timestamp. Nothing caps a pool any
    // more, so the floor is one measurement however wide it is -- L6 is where
    // the width gets argued about.
    assert.equal(l1.titleParams?.containers, 450);
    assert.equal(l1.detailKey, 'lint.L1.detail');
    assert.equal(l1.messageDelta, -449 * TICKS);
  });

  test('the payload example for a per-series row is one series in one message', () => {
    const base = perSeriesTags(10);
    const mt = {
      ...base,
      metrics: base.metrics.map((m) => (m.id === 'tags' ? { ...m, fragmentName: 'acme_PlcTag' } : m)),
    };

    const example = must(payloadsFor(mt, 'acme')[0], 'no payload example');
    assert.equal(example.types, 10);
    assert.equal(example.name, 'acme_PlcTag1', 'one of the ten, not the stem');
    const body = JSON.parse(example.restBody);
    assert.equal(body.type, 'acme_PlcTag1');
    assert.deepEqual(Object.keys(body.acme_PlcTag1), ['plcTags1'], 'one series in the message');
    assert.ok(example.noteKeys.includes('payload.note.perSeries'));
  });

  test('the diagram draws one envelope per series, and calls none of them shared', () => {
    const group = must(measurementView(perSeriesTags(10), 'acme').groups[0], 'no group');
    assert.equal(group.types, 10);
    assert.equal(group.seriesCount, 10);
    assert.equal(group.shared, false, 'nothing shares an envelope with anything');
    assert.equal(group.messagesPerMonth, group.ticksPerMonth * 10);
  });

  test('the summary counts the types a per-series row really sends', () => {
    assert.equal(machineTypeSummary(perSeriesTags(10)).measurementTypes, 10);
  });
});

describe('an empty scenario does not throw', () => {
  test('no machine types', () => {
    const result = computeScenario(blankScenario());
    assert.equal(result.months.length, 12);
    assert.equal(result.peakMonth.total, 0);
    assert.deepEqual(result.findings, []);
  });
});

describe('fragment and type names', () => {
  test('nothing is emitted into the reserved c8y_ namespace', () => {
    for (const key of ['hvac', 'meter', 'tracker', 'gateway', 'machine']) {
      for (const example of payloadsFor(presetByKey(key)!, 'acme')) {
        assert.doesNotMatch(
          example.name,
          /^c8y_/,
          `${key}: ${example.name} writes into Cumulocity's own namespace`,
        );
        assert.doesNotMatch(example.restBody, /"c8y_/, `${key}: ${example.name} body`);
      }
    }
  });

  test('generated names use the scenario prefix and PascalCase after it', () => {
    const hvac = presetByKey('hvac')!;
    const named = new Set(hvac.bundles.map((b) => b.fragmentName));
    for (const example of payloadsFor(hvac, 'customer')) {
      if (named.has(example.name)) continue; // a name the customer typed
      assert.match(example.name, /^customer_[A-Z]/, example.name);
    }
  });

  test('a fragment name the customer typed is never rewritten', () => {
    // Changing the prefix must not rename a bundle somebody already named --
    // that name is in their firmware.
    const hvac = presetByKey('hvac')!;
    const names = payloadsFor(hvac, 'somethingElse').map((e) => e.name);
    assert.ok(names.includes('acme_Climate'), names.join(', '));
  });

  test('the six HVAC names span four namespaces, not six fragments', () => {
    const examples = payloadsFor(presetByKey('hvac')!, 'acme');
    const byNamespace = new Map<string, number>();
    for (const e of examples) byNamespace.set(e.namespace, (byNamespace.get(e.namespace) ?? 0) + 1);

    assert.equal(byNamespace.get('measurement fragment'), 3, 'one bundle plus two states');
    assert.equal(byNamespace.get('event type'), 1);
    assert.equal(byNamespace.get('alarm type'), 1);
    assert.equal(byNamespace.get('inventory fragment'), 1);
  });

  test('a bundle is the only name that carries more than one series', () => {
    const examples = payloadsFor(presetByKey('hvac')!, 'acme');
    const wide = examples.filter((e) => e.seriesCount > 1);
    assert.equal(wide.length, 1);
    assert.equal(wide[0]?.name, 'acme_Climate');
  });
});

describe('a measurement type is named, and the name it is given is the real one', () => {
  // Reported from a tenant: the bundling panel went on offering
  // acme_RooftopHvacUnit60s after the series had been put into acme_Climate,
  // and kept saying it in the "already bundled" state, where it is the only
  // name on screen. proposeBundles was deriving a name instead of reading the
  // measurement type applyProposal would actually reuse.
  const withOneFreshSeries = () => {
    let scenario = addMachineType(conceptSection9Scenario(), blankMachineType());
    const id = scenario.machineTypes[scenario.machineTypes.length - 1]!.id;
    scenario = patchMachineType(scenario, id, { name: 'Rooftop HVAC unit' });
    return { scenario: addDatapoint(scenario, id, 'continuous'), id };
  };

  test('adding a series names the type it lands in, there and then', () => {
    const { scenario, id } = withOneFreshSeries();
    const machineType = scenario.machineTypes.find((mt) => mt.id === id)!;
    assert.equal(machineType.bundles.length, 1);
    assert.equal(machineType.bundles[0]!.fragmentName, 'acme_RooftopHvacUnit60s');
  });

  test('every reader names it the same thing', () => {
    const { scenario, id } = withOneFreshSeries();
    const machineType = scenario.machineTypes.find((mt) => mt.id === id)!;
    const prefix = scenario.settings.fragmentPrefix;
    const derived = fragmentNameFor(prefix, machineType.name, 60);

    assert.equal(measurementView(machineType, prefix).groups[0]!.fragmentName, derived);
    // This one used to read acme_Readings60s -- the same type under two names.
    assert.equal(payloadsFor(machineType, prefix)[0]!.name, derived);
  });

  test('a typed name wins everywhere, and is what gets stored', () => {
    const { scenario, id } = withOneFreshSeries();
    const bundleId = scenario.machineTypes.find((mt) => mt.id === id)!.bundles[0]!.id;
    const named = patchBundle(scenario, id, bundleId, { fragmentName: 'acme_Climate' });
    const machineType = named.machineTypes.find((mt) => mt.id === id)!;
    const prefix = named.settings.fragmentPrefix;

    assert.equal(machineType.bundles[0]!.fragmentName, 'acme_Climate');
    assert.equal(measurementView(machineType, prefix).groups[0]!.fragmentName, 'acme_Climate');
    assert.equal(payloadsFor(machineType, prefix)[0]!.name, 'acme_Climate');
  });

  test('the proposal quotes the measurement type that exists, not one it would mint', () => {
    // The §9 HVAC unit: four climate readings already bundled as acme_Climate.
    const machineType = presetByKey('hvac')!;
    const bundled = proposeBundles(machineType, 'acme').find((p) => p.intervalSeconds === 60)!;
    assert.equal(bundled.fragmentName, 'acme_Climate');
    assert.equal(proposalApplied(machineType, bundled), true);
  });

  test('with nothing bundled yet it quotes the name it will create', () => {
    const hvac = presetByKey('hvac')!;
    const loose: MachineType = {
      ...hvac,
      bundles: [],
      metrics: hvac.metrics.map((m) => ({ ...m, bundleId: null })),
    };
    const proposal = proposeBundles(loose, 'acme').find((p) => p.intervalSeconds === 60)!;
    assert.equal(proposal.fragmentName, 'acme_RooftopHvacUnit60s');

    // And applying it stores exactly that name, rather than leaving the type
    // to be named on read.
    const applied = applyProposal(loose, 'acme');
    assert.equal(applied.bundles.find((b) => b.intervalSeconds === 60)!.fragmentName,
      'acme_RooftopHvacUnit60s');
  });
})

describe('lib/ imports nothing but itself', () => {
  // CONCEPT.md section 8 rests on this: the engine moved into an Angular +
  // @c8y/ngx-components app once unchanged, and should be able to again.
  // That is only true for as long as nothing framework-shaped leaks in, which is
  // a one-line mistake to make and invisible until the port. So it is checked.
  // The suite runs compiled, out of dist-test/, so the repo root is found by
  // walking up rather than assumed to be one level above this file.
  const root = (() => {
    let at = dirname(fileURLToPath(import.meta.url));
    for (let up = 0; up < 6; up += 1) {
      if (existsSync(join(at, 'package.json')) && existsSync(join(at, 'lib', 'engine'))) return at;
      at = dirname(at);
    }
    throw new Error('cannot find the repository root from ' + import.meta.url);
  })();
  const dir = join(root, 'lib');

  const sources = (function walk(at: string): string[] {
    return readdirSync(at, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? walk(join(at, entry.name))
        : entry.name.endsWith('.ts')
          ? [join(at, entry.name)]
          : [],
    );
  })(dir);

  test('there is something to check', () => {
    assert.ok(sources.length >= 10, `found ${sources.length} sources under lib/`);
  });

  test('every import is a relative path inside lib/', () => {
    for (const file of sources) {
      const body = readFileSync(file, 'utf8');
      // Both `import ... from 'x'` and bare `import 'x'`, plus dynamic import('x').
      const specifiers = [...body.matchAll(/(?:^|\n)\s*import\s[^;]*?from\s*'([^']+)'/g)]
        .concat([...body.matchAll(/(?:^|\n)\s*import\s*'([^']+)'/g)])
        .concat([...body.matchAll(/\bimport\(\s*'([^']+)'/g)])
        .map((m) => m[1]!);
      for (const specifier of specifiers) {
        assert.ok(
          specifier.startsWith('./') || specifier.startsWith('../'),
          `${relative(root, file)} imports "${specifier}" -- lib/ may only import itself`,
        );
        const target = resolve(dirname(file), specifier);
        assert.ok(
          target.startsWith(dir),
          `${relative(root, file)} imports "${specifier}", which is outside lib/`,
        );
      }
    }
  });

  test('nothing reaches for a DOM, a framework or a runtime', () => {
    // The engine has to run in Node for the tests and in a preact app today, and
    // in whatever a port brings tomorrow, so it can assume none of them.
    const banned: Array<[RegExp, string]> = [
      // The dot has to touch a property name. "the retention window. So ..." in
      // a comment is prose, and a guard that flags English gets worked around
      // rather than obeyed; a property access never has a space before its name.
      [/\bdocument\.[A-Za-z_$]/, 'document'],
      [/\bwindow\.[A-Za-z_$]/, 'window'],
      [/\blocalStorage\b/, 'localStorage'],
      [/\bnavigator\.[A-Za-z_$]/, 'navigator'],
      [/\bfetch\s*\(/, 'fetch'],
      [/\bBlob\s*\(/, 'Blob'],
      [/\bprocess\.[A-Za-z_$]/, 'process'],
      [/@angular\//, '@angular'],
      [/@c8y\//, '@c8y'],
      [/\bpreact\b/, 'preact'],
    ];
    for (const file of sources) {
      const body = readFileSync(file, 'utf8');
      for (const [pattern, name] of banned) {
        assert.doesNotMatch(body, pattern, `${relative(root, file)} references ${name}`);
      }
    }
  });
})

describe('operational storage', () => {
  const flat = (): Scenario => {
    const s = conceptSection9Scenario();
    // One period, so every month writes the same amount and the arithmetic is
    // checkable by hand.
    return { ...s, periods: [{ ...s.periods[0]!, months: 6 }] };
  };

  test('the quantity is what is on disk, not what the month wrote', () => {
    const result = computeScenario(flat());
    const first = result.storage[0]!;
    const month = result.months[0]!;
    // 30 days kept out of a 31-day month: a month's worth of writes, less a day.
    assert.equal(first.retentionDays, 30);
    assert.equal(first.daysCovered, 30);
    assert.ok(
      Math.abs(first.retainedMeasurements - (month.storedValues / month.days) * 30) < 1,
      `${first.retainedMeasurements} vs ${month.storedValues}`,
    );
    assert.ok(
      first.retainedMeasurements < first.written,
      'less than the month wrote, because a day fell out',
    );
    // And the total is that plus the documents, which age on their own windows.
    assert.equal(first.retained, first.retainedMeasurements + first.retainedOther);
  });

  test('GiB follows the documents on disk, priced by what each one is', () => {
    const peak = computeScenario(flat()).peakStorage!;
    // The spread is the measured quartiles either side of the central figure,
    // and it is the same multiplier whatever the mix of kinds, so the ratio
    // survives the addition.
    assert.ok(
      Math.abs(peak.highGiB / peak.lowGiB - SPREAD_HIGH / SPREAD_LOW) < 1e-9,
      'the measured spread, carried through',
    );
    assert.ok(peak.quotedGiB > peak.lowGiB && peak.quotedGiB < peak.highGiB);
    // DataHub extracts are a fifth to a quarter of it.
    assert.equal(peak.dataHubLowGiB, peak.lowGiB * DATAHUB_SHARE_LOW);
    assert.equal(peak.dataHubHighGiB, peak.highGiB * DATAHUB_SHARE_HIGH);
  });

  test('bundling shows up in the bytes, because bytes follow the document', () => {
    // The old model multiplied stored *values*, so ten series in one message
    // cost exactly what ten messages cost -- the tool arguing for bundling
    // everywhere except in its own storage figure.
    const fleet = (mt: MachineType): Scenario => ({
      ...blankScenario(),
      settings: { ...blankScenario().settings, retentionDays: 30 },
      periods: [{ index: 1, months: 1, machineCountOverrides: {}, commercial: {} }],
      machineTypes: [mt],
    });
    const row = (perSeries: boolean): MachineType => ({
      id: 'mt', name: 'PLC line', machineCount: 1_000, onlinePct: 100,
      metrics: [{
        id: 'tags', name: 'PLC tags', unit: '', kind: 'continuous',
        cadence: { mode: 'interval', seconds: 60 }, semanticGroup: 'process',
        seriesCount: 10,
        ...(perSeries ? { typePerSeries: true, bundleId: null } : { bundleId: 'b' }),
      }],
      bundles: perSeries
        ? []
        : [{ id: 'b', fragmentName: 'acme_Plc60s', intervalSeconds: 60, metricIds: ['tags'] }],
    });
    const shared = computeScenario(fleet(row(false))).storage[0]!;
    const apiece = computeScenario(fleet(row(true))).storage[0]!;

    // Same information on disk either way: ten readings a tick is ten readings.
    assert.ok(
      Math.abs(shared.retainedMeasurements - apiece.retainedMeasurements) < 1,
      'the values are the same',
    );
    // But ten documents instead of one, and the bytes say so.
    const ratio = apiece.quotedGiB / shared.quotedGiB;
    assert.ok(ratio > 9 && ratio <= 10, `ten times the documents, ${ratio.toFixed(2)}x the bytes`);
  });

  test('retention scales it, and the message count does not move', () => {
    const base = flat();
    const long = { ...base, settings: { ...base.settings, retentionDays: 90 } };
    const short = computeScenario(base);
    const kept = computeScenario(long);

    assert.equal(kept.peakMonth.total, short.peakMonth.total, 'retention is not traffic');
    assert.ok(
      Math.abs(kept.peakStorage!.retained / short.peakStorage!.retained - 3) < 0.02,
      'three times the days, three times the disk',
    );
  });

  test('a fleet that has only just started has less history than its retention allows', () => {
    const s = flat();
    const long = { ...s, settings: { ...s.settings, retentionDays: 90 } };
    const storage = computeScenario(long).storage;
    assert.ok(storage[0]!.daysCovered < 90, 'one month in, there is one month of data');
    assert.equal(storage[0]!.daysCovered, computeScenario(long).months[0]!.days);
    assert.equal(storage[3]!.daysCovered, 90, 'and by month four the period is full');
    assert.ok(storage[3]!.retained > storage[0]!.retained * 2.5);
  });

  test('storage keeps climbing after the messages have levelled off', () => {
    const s = conceptSection9Scenario();
    const growing: Scenario = {
      ...s,
      // Four times the fleet from month 4, and a period kept long enough that
      // the old, smaller months are still on disk when the new rate starts.
      settings: { ...s.settings, retentionDays: 90 },
      periods: [
        { ...s.periods[0]!, months: 3 },
        {
          ...s.periods[0]!,
          index: 2,
          months: 4,
          machineCountOverrides: Object.fromEntries(
            s.machineTypes.map((mt) => [mt.id, mt.machineCount * 4]),
          ),
        },
      ],
    };
    const result = computeScenario(growing);

    // Messages step once and then hold: month 4 already sends what month 6 does,
    // give or take the registrations that land in the first month of a period.
    const settled = result.months[5]!.total / result.months[3]!.total;
    assert.ok(Math.abs(settled - 1) < 0.01, `messages moved by ${(settled - 1) * 100} %`);
    // Storage does not, because month 4 still had two thin months behind it.
    // This is the whole reason the retention period is walked back rather than
    // multiplied out, and getting it wrong over-states period 1 by 4x here.
    assert.ok(
      result.storage[5]!.retained > result.storage[3]!.retained * 1.5,
      `${result.storage[3]!.retained} -> ${result.storage[5]!.retained}`,
    );
    // By the last two months the measurement stream has stopped growing: the
    // 90-day window is full at the 4x rate either way.
    const last = result.storage[result.storage.length - 1]!;
    const before = result.storage[result.storage.length - 2]!;
    assert.equal(before.retainedMeasurements, last.retainedMeasurements, 'levelled off');
    // Which of the two is fractionally fullest is decided by documents, not by
    // measurements, and by an artefact rather than by anything real: a monthly
    // command campaign does not scale with month length, so a 30-day month
    // packs the same commands into fewer days and a window ending there catches
    // marginally more of them. It is 0.006 % and it is not worth modelling
    // away -- but do not turn this back into "the fullest month is the last
    // one", because that is only true while nothing but measurements counts.
    assert.ok(
      Math.abs(before.retained / last.retained - 1) < 0.0001,
      `${before.retained} vs ${last.retained}`,
    );
    assert.ok(result.peakStorage!.retained >= last.retained);
  });

  test('bundling is visible in the storage figure, not just the message count', () => {
    const result = computeScenario(flat());
    const peak = result.peakStorage!;
    // The four climate readings travel together, so a measurement carries about
    // four values -- the ratio that decides where in the range the truth sits.
    assert.ok(peak.valuesPerMeasurement > 3.5, `${peak.valuesPerMeasurement}`);
    assert.ok(peak.valuesPerMeasurement < 4, 'the two flags travel alone and pull it under four');
    // And measurements are almost all of what this fleet keeps -- which is what
    // the panel says, rather than what it assumes: the documents and the
    // registered devices are in the total, at 0.03 % of it.
    assert.ok(peak.retainedOther / peak.retained < 0.01, `${peak.retainedOther}`);
    assert.ok(peak.retainedOther > 0, 'but they are counted, not dropped');
  });

  test('the fullest month is the month it filled up, not the last one that tied', () => {
    // A flat fleet plateaus in month one and every month after is level with
    // it. A strict maximum picked February, because a monthly command campaign
    // packs the same commands into 28 days and a window ending there catches
    // 97 more documents out of 174 million -- true, and useless as a label.
    const result = computeScenario(conceptSection9Scenario());
    const peak = result.peakStorage!;
    assert.equal(peak.month, 1, 'January, where it reached its level');
    // The tie really is a tie, and really is broken by documents.
    const feb = result.storage[1]!;
    assert.equal(feb.retainedMeasurements, peak.retainedMeasurements);
    assert.ok(feb.retainedOther > peak.retainedOther, 'February holds a few more documents');
    assert.ok(feb.retained > peak.retained, 'so it is fractionally fuller, and still not the label');
    // And the quantity is untouched by the ranking: it is a sum over months.
    assert.ok(Math.abs(result.storageByPeriod[0]!.giBMonths - 48.21) < 0.01);
  });

  test('nothing to store, nothing to report', () => {
    const empty = blankScenario();
    const result = computeScenario(empty);
    assert.equal(result.storage.length, result.months.length);
    for (const month of result.storage) {
      assert.equal(month.retained, 0);
      assert.equal(month.lowGiB, 0);
      assert.equal(month.valuesPerMeasurement, 0);
    }
  });
});

/**
 * What the Configurator's storage line is actually filled in from.
 *
 * The platform captures what the database holds at the end of each calendar
 * month and the period's quantity is those captures added up -- GiB-months. It
 * is worth a describe of its own because two plausible readings of "storage per
 * period" are both wrong: the fullest month over-states a period that spent
 * itself filling up, and the last month under-states one whose fleet shrank.
 */
describe('storage is the month ends, added up', () => {
  test('the §9 fleet: 4.0 GiB standing at every month end, billed as five', () => {
    const result = computeScenario(conceptSection9Scenario());
    const period = must(result.storageByPeriod[0], 'no period storage');

    // A constant fleet at 30 days' retention holds 30 days of writing whenever
    // the month happens to close: 5.8 M values a day, so 174 M values -- in
    // 44.4 M measurement documents, because the four climate readings share one.
    // At 95 B a document that is 3.93 GiB, and the events, alarms, operations
    // and registered devices take it to 4.02.
    //
    // The old model said 64.8 GiB: 400 B against every *value*. Both halves of
    // that were wrong, and reality settles it -- a real customer holding 44.1
    // GiB writes 430 M messages a month, which scaled to this fleet's 45.9 M is
    // about 4.7 GiB, not 65.
    assert.equal(period.monthsCounted, 12);
    for (const month of result.storage) {
      assert.ok(Math.abs(month.retainedMeasurements - 174_000_000) < 500_000, `${month.retained}`);
    }
    assert.ok(Math.abs(period.giBMonths - 48.21) < 0.01, `${period.giBMonths}`);
    assert.ok(Math.abs(period.averageGiB - 4.02) < 0.01, `${period.averageGiB}`);
    // And what is billed is not that: every month rounds up to a whole GiB, so
    // twelve months of 4.02 is sixty units, not 48.21.
    assert.equal(period.unitMonths, 60);
    assert.equal(result.storage[0]!.unitsGiB, 5);
    assert.equal(
      Number(period.giBMonths.toFixed(6)),
      Number(result.storage.reduce((sum, m) => sum + m.quotedGiB, 0).toFixed(6)),
      'the sum of the column, and nothing cleverer',
    );
  });

  test('and it is a sum, not the fullest month, wherever the fleet is still filling up', () => {
    const s = conceptSection9Scenario();
    const ramp: Scenario = {
      ...s,
      // 90 days retained over six months: storage climbs for the first three
      // and then holds, so the months differ from each other and the difference
      // between a sum and a peak stops being invisible.
      settings: { ...s.settings, retentionDays: 90 },
      periods: [{ ...s.periods[0]!, months: 6 }],
    };
    const result = computeScenario(ramp);
    const period = must(result.storageByPeriod[0], 'no period storage');
    const peak = must(period.peak, 'no peak month');

    assert.ok(
      period.giBMonths < peak.quotedGiB * period.monthsCounted * 0.95,
      `a period that filled up cannot be quoted at its peak: ${period.giBMonths} ` +
        `vs ${peak.quotedGiB * period.monthsCounted}`,
    );
    assert.ok(
      period.giBMonths > peak.quotedGiB,
      'and it cannot be quoted at one month either',
    );
  });

  test('every column is summed the same way, so the range survives the addition', () => {
    const result = computeScenario(conceptSection9Scenario());
    const period = must(result.storageByPeriod[0], 'no period storage');
    const sum = (pick: (m: (typeof result.storage)[number]) => number) =>
      result.storage.reduce((total, m) => total + pick(m), 0);

    assert.ok(Math.abs(period.lowGiBMonths - sum((m) => m.lowGiB)) < 1e-9);
    assert.ok(Math.abs(period.highGiBMonths - sum((m) => m.highGiB)) < 1e-9);
    assert.ok(Math.abs(period.dataHubLowGiBMonths - sum((m) => m.dataHubLowGiB)) < 1e-9);
    assert.ok(
      Math.abs(period.highGiBMonths / period.lowGiBMonths - SPREAD_HIGH / SPREAD_LOW) < 1e-9,
      'the measured spread, intact',
    );
    // The quoted sum is the central figure now, not an end of the range. The
    // old model quoted the top on the grounds that under-stating a
    // commit-to-consume contract is the expensive direction; measured against
    // real tenants the top was about the 85th percentile, so quoting it was
    // over-stating by three or four times rather than being careful.
    assert.ok(period.giBMonths > period.lowGiBMonths && period.giBMonths < period.highGiBMonths);
  });

  test('each period is added up on its own, because the Configurator asks per period', () => {
    const s = conceptSection9Scenario();
    const two: Scenario = {
      ...s,
      periods: [
        { ...s.periods[0]!, months: 3 },
        {
          ...s.periods[0]!,
          index: 2,
          months: 3,
          machineCountOverrides: Object.fromEntries(
            s.machineTypes.map((mt) => [mt.id, mt.machineCount * 2]),
          ),
        },
      ],
    };
    const result = computeScenario(two);
    assert.deepEqual(
      result.storageByPeriod.map((p) => p.periodIndex),
      [1, 2],
    );
    assert.equal(result.storageByPeriod[0]!.monthsCounted, 3);
    // Twice the fleet, so twice on disk -- and the period sums say so without
    // either one borrowing a month from the other.
    const ratio = result.storageByPeriod[1]!.giBMonths / result.storageByPeriod[0]!.giBMonths;
    assert.ok(Math.abs(ratio - 2) < 0.05, `${ratio}`);
    // What the line item takes is one month in whole GiB, the period's
    // fullest: the Configurator multiplies the cell by the months.
    const second = result.storageByPeriod[1]!;
    assert.equal(storageGiBPerMonthForPeriod(result, 2), second.unitsPerMonth);
    assert.equal(
      second.unitsPerMonth,
      Math.ceil(Math.max(...result.storage.filter((m) => m.periodIndex === 2).map((m) => m.quotedGiB))),
    );
    assert.ok(
      second.unitsPerMonth * second.monthsCounted >= second.unitMonths,
      'the fullest month times the months never quotes less than month by month',
    );
    assert.ok(second.unitMonths >= second.giBMonths, 'rounding up never quotes less than is on disk');
    assert.equal(storageGiBPerMonthForPeriod(result, 9), 0, 'a period that does not exist');
  });
});

/**
 * Retention, per measurement type.
 *
 * A retention rule in Cumulocity is attached to a measurement type, so two
 * types on one machine can age out at different rates -- and the whole point of
 * bucketing by window is that a scenario-wide number cannot express that. These
 * are hand-checkable on purpose: one machine, one value a day, round numbers.
 */
describe('retention is a rule per measurement type', () => {
  /**
   * One machine writing exactly one value a day into each of two measurement
   * types. A 31-day month then makes the arithmetic trivial: a type kept `d`
   * days holds `min(d, days elapsed)` values.
   */
  const twoTypes = (kept: [number | undefined, number | undefined]): Scenario => {
    const daily = { mode: 'interval' as const, seconds: 86_400 };
    return {
      format: 2,
      name: 'two types',
      notes: '',
      settings: { startYear: 2027, startMonth: 1, fragmentPrefix: 'acme', retentionDays: 30 },
      periods: [{ index: 1, months: 3, machineCountOverrides: {}, commercial: {} }],
      machineTypes: [
        {
          id: 'mt',
          name: 'Machine',
          machineCount: 1,
          onlinePct: 100,
          metrics: [
            {
              id: 'a', name: 'A', unit: '', kind: 'continuous', cadence: daily,
              semanticGroup: '', bundleId: 'ba',
            },
            {
              id: 'b', name: 'B', unit: '', kind: 'continuous', cadence: daily,
              semanticGroup: '', bundleId: 'bb',
            },
          ],
          bundles: [
            {
              id: 'ba', fragmentName: 'acme_A', intervalSeconds: 86_400,
              metricIds: ['a'], retentionDays: kept[0],
            },
            {
              id: 'bb', fragmentName: 'acme_B', intervalSeconds: 86_400,
              metricIds: ['b'], retentionDays: kept[1],
            },
          ],
        },
      ],
    };
  };

  test('the engine hands storage one bucket per window, summing to the total', () => {
    const month = computeScenario(twoTypes([90, 7])).months[0]!;
    assert.deepEqual(
      month.storedByRetention.map((b) => b.retentionDays),
      [7, 90],
      'shortest first, and one entry per distinct window',
    );
    assert.equal(
      month.storedByRetention.reduce((sum, b) => sum + b.values, 0),
      month.storedValues,
      'the buckets are a partition of the month, not an extra',
    );
  });

  test('two types kept for the same time share one bucket', () => {
    const month = computeScenario(twoTypes([45, 45])).months[0]!;
    assert.equal(month.storedByRetention.length, 1);
    assert.equal(month.storedByRetention[0]!.retentionDays, 45);
  });

  test('each window is walked back through its own history', () => {
    // Month 3 of a 31/28/31 run: 90 days elapsed, so the 90-day type holds
    // everything it ever wrote (90 values) and the 7-day type holds 7.
    const result = computeScenario(twoTypes([90, 7]));
    const third = result.storage[2]!;
    assert.ok(Math.abs(third.retainedMeasurements - 97) < 0.01, `${third.retainedMeasurements}`);
    // The one machine is also one managed object, registered once and never
    // aged out -- so the total is the values plus it.
    assert.equal(third.retainedOther, 1);
    assert.ok(Math.abs(third.retained - 98) < 0.01, `${third.retained}`);
    // And the same fleet on one window holds what that window says, so the
    // mixed figure is genuinely the two of them and not an average.
    const meas = (kept: [number, number]) =>
      computeScenario(twoTypes(kept)).storage[2]!.retainedMeasurements;
    assert.ok(Math.abs(meas([90, 90]) - 180) < 0.01);
    assert.ok(Math.abs(meas([7, 7]) - 14) < 0.01);
  });

  test('the shortest and longest windows are both reported, so a mixed tenant reads as mixed', () => {
    const mixed = computeScenario(twoTypes([90, 7])).storage[2]!;
    assert.equal(mixed.retentionDays, 90, 'the longest decides how long storage climbs');
    assert.equal(mixed.retentionDaysShortest, 7);
    assert.equal(mixed.daysCovered, 90, 'and by month three the long window is full');

    const uniform = computeScenario(twoTypes([45, 45])).storage[2]!;
    assert.equal(uniform.retentionDays, uniform.retentionDaysShortest, 'one number when they agree');
  });

  test('a type with no rule of its own falls back to the scenario default', () => {
    const inherited = computeScenario(twoTypes([undefined, undefined]));
    assert.deepEqual(
      inherited.months[0]!.storedByRetention.map((b) => b.retentionDays),
      [30],
      'the scenario default, not a per-type value invented here',
    );
    // Set one and only that one moves.
    const one = computeScenario(twoTypes([90, undefined]));
    assert.deepEqual(
      one.months[0]!.storedByRetention.map((b) => b.retentionDays),
      [30, 90],
    );
  });

  test('a type kept for nothing stores nothing, and does not silently inherit 30 days', () => {
    // Zero is an answer, and the one place a fallback would be a real bug: a
    // customer who says "we do not keep this" must not be quoted for a month
    // of it. So zero has to survive all the way through.
    const result = computeScenario(twoTypes([0, 90]));
    assert.deepEqual(
      result.months[0]!.storedByRetention.map((b) => b.retentionDays),
      [0, 90],
    );
    // Month three: the 90-day type has 90 values, the other has none.
    assert.ok(
      Math.abs(result.storage[2]!.retainedMeasurements - 90) < 0.01,
      `${result.storage[2]!.retainedMeasurements}`,
    );
  });

  test('retention moves no counter, whichever type carries it', () => {
    const short = computeScenario(twoTypes([1, 1]));
    const long = computeScenario(twoTypes([900, 900]));
    assert.equal(long.peakMonth.total, short.peakMonth.total);
    assert.equal(long.months[0]!.storedValues, short.months[0]!.storedValues);
    assert.ok(long.storage[2]!.retainedMeasurements > short.storage[2]!.retainedMeasurements * 50);
  });

  /**
   * One machine, one of each discrete kind, one a day. A 31-day month then
   * makes every figure countable: 31 events, 31 alarms, 31 commands, 31
   * inventory writes -- and one managed object, from registration.
   */
  const discreteFleet = (kept: {
    event?: number; alarm?: number; command?: number; inventory?: number;
  }): Scenario => ({
    format: 2,
    name: 'one of each',
    notes: '',
    settings: { startYear: 2027, startMonth: 1, fragmentPrefix: 'acme', retentionDays: 30 },
    periods: [{ index: 1, months: 3, machineCountOverrides: {}, commercial: {} }],
    machineTypes: [
      {
        id: 'mt',
        name: 'Machine',
        machineCount: 1,
        onlinePct: 100,
        bundles: [],
        metrics: [
          {
            id: 'e', name: 'Door opened', unit: '', kind: 'occurrence',
            cadence: { mode: 'onChange', perDay: 1 }, semanticGroup: '',
            retentionDays: kept.event,
          },
          {
            id: 'a', name: 'Overheat', unit: '', kind: 'condition',
            cadence: { mode: 'onChange', perDay: 1 }, semanticGroup: '',
            retentionDays: kept.alarm,
          },
          {
            id: 'c', name: 'Restart', unit: '', kind: 'command',
            cadence: { mode: 'command', perDay: 1, transitions: 2 }, semanticGroup: '',
            retentionDays: kept.command,
          },
          {
            id: 'i', name: 'Firmware version', unit: '', kind: 'inventory',
            cadence: { mode: 'onChange', perDay: 1 }, semanticGroup: '',
            retentionDays: kept.inventory,
          },
        ],
      },
    ],
  });

  test('events, alarms and operations each carry their own rule', () => {
    const month = computeScenario(discreteFleet({ event: 7, alarm: 365, command: 90 })).months[0]!;
    assert.deepEqual(
      month.documentsByRetention,
      [
        { kind: 'event', retentionDays: 7, values: 31 },
        { kind: 'operation', retentionDays: 90, values: 31 },
        { kind: 'alarm', retentionDays: 365, values: 31 },
      ],
      'one document a day into each of three windows, and each says what it is',
    );
  });

  test('a create stores one document; the updates that follow modify it', () => {
    const month = computeScenario(discreteFleet({ alarm: 30 })).months[0]!;
    // The alarm bills twice -- raise and clear -- and stores once. Same for the
    // command: one operation plus two status transitions is three messages and
    // one stored operation. Counting updates as documents would have doubled
    // the alarms and tripled the operations.
    assert.equal(month.counters.alarmsCreated, 31);
    assert.equal(month.counters.alarmsUpdated, 31);
    assert.equal(month.counters.operationsCreated, 31);
    assert.equal(month.counters.operationsUpdated, 62);
    const stored = month.documentsByRetention.reduce((sum, b) => sum + b.values, 0);
    assert.equal(stored, 93, '31 events + 31 alarms + 31 operations');
  });

  test('an inventory write stores nothing, so its retention has nothing to act on', () => {
    // A PUT overwrites the managed object in place: 31 billable messages, no
    // accumulation. Giving it a 900-day rule must change no figure at all.
    const brief = computeScenario(discreteFleet({ inventory: 1 }));
    const forever = computeScenario(discreteFleet({ inventory: 900 }));
    assert.equal(brief.months[0]!.counters.inventoriesUpdated, 31);
    assert.deepEqual(
      forever.months[0]!.documentsByRetention,
      brief.months[0]!.documentsByRetention,
    );
    assert.equal(forever.storage[2]!.retained, brief.storage[2]!.retained);
    // And no window of 900 days leaks into the reported span from a field that
    // does nothing.
    assert.equal(forever.storage[2]!.retentionDays, 30);
  });

  test('managed objects accumulate, because no retention rule removes one', () => {
    const s = discreteFleet({});
    // Ten machines in period 1, forty in period 2: fifty registrations, none of
    // which ever age out.
    const growing: Scenario = {
      ...s,
      machineTypes: [{ ...s.machineTypes[0]!, machineCount: 10 }],
      periods: [
        { index: 1, months: 2, machineCountOverrides: {}, commercial: {} },
        { index: 2, months: 2, machineCountOverrides: { mt: 40 }, commercial: {} },
      ],
    };
    const r = computeScenario(growing);
    assert.deepEqual(r.months.map((m) => m.permanentDocuments), [10, 0, 30, 0]);
    // Month 4 still holds all forty, though the last registration was two
    // months ago and everything else in the scenario is kept for 30 days.
    assert.ok(r.storage[3]!.retainedOther > 40, `${r.storage[3]!.retainedOther}`);
    // A device that stops sending is still stored: drop the fleet to nothing
    // and only the objects are left, which is the whole claim.
    const quiet = computeScenario({
      ...growing,
      periods: [
        growing.periods[0]!,
        { index: 2, months: 2, machineCountOverrides: { mt: 0 }, commercial: {} },
      ],
    });
    assert.equal(quiet.months[3]!.total, 0, 'nothing sent in the last month');
    assert.equal(quiet.storage[3]!.retainedOther, 10, 'and the ten devices are still there');
  });

  test('a tenant that keeps alarms far longer than measurements is dominated by alarms', () => {
    // The case a single scenario-wide retention number cannot express, and the
    // reason non-measurement documents had to be counted at all: on this fleet
    // the "measurements outnumber everything by three orders of magnitude"
    // simplification inverts.
    const s = discreteFleet({ alarm: 3650 });
    const withSeries: Scenario = {
      ...s,
      machineTypes: [
        {
          ...s.machineTypes[0]!,
          machineCount: 1,
          // One reading a minute, kept a week.
          bundles: [{
            id: 'b', fragmentName: 'acme_Fast', intervalSeconds: 60,
            metricIds: ['m'], retentionDays: 7,
          }],
          metrics: [
            ...s.machineTypes[0]!.metrics,
            {
              id: 'm', name: 'Temperature', unit: 'C', kind: 'continuous',
              cadence: { mode: 'interval', seconds: 60 }, semanticGroup: '', bundleId: 'b',
            },
          ],
        },
      ],
      // Ten years, so the alarm window actually fills.
      periods: [{ index: 1, months: 120, machineCountOverrides: {}, commercial: {} }],
    };
    const last = computeScenario(withSeries).storage.at(-1)!;
    // A week of minute readings is ~10,080 values. Ten years of daily alarms is
    // ~3,650 documents plus the events and operations on 30-day windows.
    assert.ok(
      Math.abs(last.retainedMeasurements - 10_080) < 200,
      `${last.retainedMeasurements}`,
    );
    assert.ok(last.retainedOther > 3_500, `${last.retainedOther}`);
    assert.ok(
      last.retainedOther / last.retained > 0.25,
      `documents are ${(last.retainedOther / last.retained) * 100} % of the total`,
    );
    // Both ends of the span are reported, so the panel can say "7 to 3,650".
    assert.equal(last.retentionDaysShortest, 7);
    assert.equal(last.retentionDays, 3650);
  });

  test('a lone series carries its own rule, because it is its own measurement type', () => {
    const s = twoTypes([30, 30]);
    // A flag sent on change travels alone: no bundle can hold it, so the rule
    // lives on the metric (CONCEPT.md section 4.4).
    const withFlag: Scenario = {
      ...s,
      machineTypes: [
        {
          ...s.machineTypes[0]!,
          metrics: [
            ...s.machineTypes[0]!.metrics,
            {
              id: 'flag', name: 'Running', unit: '', kind: 'continuous',
              // One reading a day, in a measurement type of its own.
              cadence: { mode: 'interval', seconds: 86_400 },
              semanticGroup: '', retentionDays: 365,
            },
          ],
        },
      ],
    };
    const month = computeScenario(withFlag).months[0]!;
    assert.deepEqual(
      month.storedByRetention.map((b) => b.retentionDays),
      [30, 365],
    );
    assert.equal(
      month.storedByRetention.find((b) => b.retentionDays === 365)!.values,
      31,
      'one transition a day for 31 days, kept for a year',
    );
  });
});

describe('hot storage in months, and DataHub 2.0 over its own window', () => {
  test('a month is a twelfth of a year, and the default 30 days reads as one', async () => {
    const { retentionDaysFromMonths, retentionMonthsFromDays } = await import('../lib/engine/index.js');
    assert.equal(retentionDaysFromMonths(12), 365);
    assert.equal(retentionDaysFromMonths(1), 30);
    assert.equal(retentionMonthsFromDays(30), 1);
    assert.equal(retentionMonthsFromDays(365), 12);
    assert.equal(retentionMonthsFromDays(3), 1, 'never shown as zero');
  });

  test('DataHub keeps everything for its months, whatever hot storage keeps', async () => {
    const { computeScenario } = await import('../lib/engine/index.js');
    const { conceptSection9Scenario } = await import('../lib/presets/index.js');
    const base = conceptSection9Scenario();
    const twoYears = { ...base, periods: [{ ...base.periods[0]!, months: 24 }] };
    const off = computeScenario(twoYears).storage;
    const on = (months: number) =>
      computeScenario({
        ...twoYears,
        periods: [{ ...twoYears.periods[0]!, commercial: { dataHubUplift: true, dataHubRetention: months - 12 } }],
      }).storage;

    const last = off.length - 1;
    // Hot storage does not move: DataHub is a copy, not a replacement.
    assert.equal(on(12)[last]!.quotedGiB, off[last]!.quotedGiB);
    // Twelve months of everything is far more than a month of hot data...
    assert.ok(on(12)[last]!.dataHubHighGiB > 5 * off[last]!.dataHubHighGiB);
    // ...and twenty-four is more again, once the fleet has run that long.
    assert.ok(on(24)[last]!.dataHubHighGiB > on(12)[last]!.dataHubHighGiB);
    // In the first month there is only one month to keep, whatever the window.
    assert.ok(Math.abs(on(12)[0]!.dataHubLowGiB - on(24)[0]!.dataHubLowGiB) < 1e-9);
  });

  test('DataHub switched on in a later period counts only from that period', async () => {
    const { computeScenario } = await import('../lib/engine/index.js');
    const { conceptSection9Scenario } = await import('../lib/presets/index.js');
    const base = conceptSection9Scenario();
    const p1 = { ...base.periods[0]!, index: 1, months: 12, commercial: {} };
    const p2 = { ...base.periods[0]!, index: 2, months: 12, commercial: { dataHubUplift: true } };
    const later = computeScenario({ ...base, periods: [p1, p2] }).storage;
    const never = computeScenario({ ...base, periods: [p1, { ...p2, commercial: {} }] }).storage;
    // Period 1 reads as before; period 2 keeps a year of everything.
    assert.equal(later[11]!.dataHubHighGiB, never[11]!.dataHubHighGiB);
    assert.ok(later[23]!.dataHubHighGiB > 5 * never[23]!.dataHubHighGiB);
  });
});
