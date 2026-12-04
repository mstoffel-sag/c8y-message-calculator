/**
 * The downloadable workbook.
 *
 * Two things are worth testing hard here. The bytes have to be a valid archive
 * -- a corrupt .xlsx is a support ticket, not a bug report. And the content has
 * to carry no prices, because the whole reason this file can be mailed to a
 * customer unchecked is that there is nothing confidential in it.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CONFIGURATORS,
  computeScenario,
  periodQuotes,
  workbookFileName,
  workbookSheets,
  type Scenario,
} from '../lib/engine/index.js';
import { normalise, setHyperscaler } from '../lib/scenario/edits.js';
import { buildXlsx, colName, type Sheet } from '../lib/xlsx/writer.js';
import { crc32, makeZip, utf8 } from '../lib/xlsx/zip.js';
import { blankScenario, conceptSection9Scenario, presetByKey } from '../lib/presets/index.js';

/**
 * The concept scenario on the Configurator edition used before December 2026.
 * The cell addresses pinned below were read off that edition's sheet, and it
 * stays exactly as it was; December 2026 has its own tests further down.
 */
function oldEdition(): Scenario {
  const base = conceptSection9Scenario();
  return { ...base, settings: { ...base.settings, configurator: 'pre-2026-12' } };
}

function sheetsFor(scenario = conceptSection9Scenario()) {
  return workbookSheets(scenario, computeScenario(scenario));
}

/** By name, not position -- adding a sheet should not break every test. */
function sheet(name: string, scenario = conceptSection9Scenario()) {
  const found = sheetsFor(scenario).find((s) => s.name === name);
  if (!found) throw new Error(`no sheet named ${name}`);
  return found;
}

/** Every string and number in the workbook, flattened. */
function allValues(scenario = conceptSection9Scenario()): Array<string | number> {
  return sheetsFor(scenario)
    .flatMap((sheet) => sheet.rows)
    .flatMap((row) => row.cells)
    .map((cell) => cell.value)
    .filter((v): v is string | number => v !== null && v !== '');
}

describe('the zip layer', () => {
  test('crc32 matches the known check value', () => {
    // The standard CRC-32 of "123456789" is 0xCBF43926.
    assert.equal(crc32(utf8('123456789')), 0xcbf43926);
    assert.equal(crc32(new Uint8Array(0)), 0);
  });

  test('an archive is byte-identical for identical input', () => {
    const a = makeZip([{ path: 'a.txt', data: utf8('hello') }]);
    const b = makeZip([{ path: 'a.txt', data: utf8('hello') }]);
    assert.deepEqual(a, b, 'a fixed timestamp is what makes this testable');
  });

  test('the default timestamp is a date that exists', () => {
    // The DOS date field is yyyyyyym mmmddddd, year from 1980. The default is
    // 1 Jan 1980, and it is easy to write byte-swapped -- 0x2100 rather than
    // 0x0021 -- which decodes to day 0 of month 8. Excel and unzip tolerate
    // that; a stricter reader does not have to, and the same archive format is
    // what gets uploaded to a tenant.
    const zip = makeZip([{ path: 'a.txt', data: utf8('hello') }]);
    // Local header: signature(4) version(2) flags(2) method(2) time(2) date(2).
    const date = zip[12]! | (zip[13]! << 8);
    assert.equal(1980 + (date >> 9), 1980, 'year');
    assert.equal((date >> 5) & 0x0f, 1, 'month');
    assert.equal(date & 0x1f, 1, 'day of month');
  });

  test('it carries the end-of-central-directory signature and entry count', () => {
    const zip = makeZip([
      { path: 'a.txt', data: utf8('one') },
      { path: 'b/c.txt', data: utf8('two') },
    ]);
    // Signature 0x06054b50, little-endian, 22 bytes from the end.
    const eocd = zip.length - 22;
    assert.deepEqual([...zip.slice(eocd, eocd + 4)], [0x50, 0x4b, 0x05, 0x06]);
    assert.equal(zip[eocd + 8]! | (zip[eocd + 9]! << 8), 2, 'entry count');
  });
});

describe('the sheet writer', () => {
  test('column names go past Z correctly', () => {
    assert.equal(colName(1), 'A');
    assert.equal(colName(4), 'D');
    assert.equal(colName(26), 'Z');
    assert.equal(colName(27), 'AA');
    assert.equal(colName(52), 'AZ');
    assert.equal(colName(53), 'BA');
  });

  test('it refuses to build a workbook with no sheets', () => {
    assert.throws(() => buildXlsx([]), /at least one sheet/);
  });

  test('a non-finite number becomes an empty cell, not a broken file', () => {
    const bytes = buildXlsx([
      { name: 'S', rows: [{ row: 1, cells: [{ col: 1, value: Number.NaN }, { col: 2, value: 5 }] }] },
    ]);
    const xml = new TextDecoder().decode(bytes);
    assert.doesNotMatch(xml, /NaN|Infinity/);
    assert.match(xml, /<v>5<\/v>/);
  });

  test('text is XML-escaped', () => {
    const bytes = buildXlsx([
      { name: 'S', rows: [{ row: 1, cells: [{ col: 1, value: 'a & b < c > "d"' }] }] },
    ]);
    const xml = new TextDecoder().decode(bytes);
    assert.match(xml, /a &amp; b &lt; c &gt; &quot;d&quot;/);
  });

  test('every row carries a cell in column A', () => {
    // A row whose cells all start at column B or later does not render at all
    // in macOS QuickLook -- the grid appears and the content does not. These
    // sheets keep column A as a spacer so B/C/D line up with the Configurator,
    // so the fix is an empty anchor cell rather than shifting everything left.
    const bytes = buildXlsx([
      {
        name: 'S',
        rows: [
          { row: 1, cells: [{ col: 2, value: 'B one' }] },
          { row: 21, cells: [{ col: 3, value: 'C twenty-one' }, { col: 4, value: 7 }] },
        ],
      },
    ]);
    const xml = new TextDecoder().decode(bytes);
    assert.match(xml, /<row r="1"><c r="A1"\/>/, 'row 1 is not anchored');
    assert.match(xml, /<row r="21"><c r="A21"\/>/, 'row 21 is not anchored');
    // And the dimension starts at A1 for the same reason.
    assert.match(xml, /<dimension ref="A1:/);
  });

  test('a row that already uses column A is left alone', () => {
    const bytes = buildXlsx([
      { name: 'S', rows: [{ row: 1, cells: [{ col: 1, value: 'A one' }, { col: 2, value: 2 }] }] },
    ]);
    const xml = new TextDecoder().decode(bytes);
    // One A1 cell, not two.
    assert.equal((xml.match(/r="A1"/g) ?? []).length, 1);
  });

  test('every real sheet is anchored, on every row', () => {
    const bytes = buildXlsx(sheetsFor());
    const xml = new TextDecoder().decode(bytes);
    for (const [, rowNum, firstRef] of xml.matchAll(/<row r="(\d+)"><c r="([A-Z]+)\d+"/g)) {
      assert.equal(firstRef, 'A', `row ${rowNum} starts at ${firstRef}, not A`);
    }
  });

  test('sheet names are made legal', () => {
    const bytes = buildXlsx([{ name: 'a/b:c[d]'.repeat(8), rows: [] }]);
    const xml = new TextDecoder().decode(bytes);
    const name = /<sheet name="([^"]*)"/.exec(xml)?.[1] ?? '';
    assert.ok(name.length <= 31, `name is ${name.length} characters`);
    for (const ch of [':', '/', '[', ']', '\\', '?', '*']) {
      assert.ok(!name.includes(ch), `${ch} survived`);
    }
  });
});

describe('the workbook content', () => {
  test('five sheets, named for what they hold', () => {
    // The Configurator sheet is gone. It restated the Quote sheet's quantities
    // at the Sales Configurator's own row numbers so a column could be pasted
    // cell for cell; the hand-off table in the app still offers that as a copy,
    // and one sheet quoting another was the part nobody opened.
    assert.deepEqual(
      sheetsFor().map((s) => s.name),
      ['Quote', 'Machine Data', 'Months', 'Storage', 'Guidance'],
    );
  });

  test('the Quote sheet states the message quantity rather than referencing it', () => {
    const quote = sheet('Quote');
    const result = computeScenario(conceptSection9Scenario());
    const peak = result.periods[0]!.peak;

    // It used to read `SUM(Configurator!D28:D36)` off a sheet that no longer
    // exists -- which would be #REF!, not a number. The nine counters that make
    // it up are itemised on Months.
    const row = quote.rows.find((r) => r.cells.some((c) => c.value === 'Messages'))!;
    const cell = row.cells.find((c) => typeof c.value === 'number' && c.value === peak.total);
    assert.ok(cell, 'the peak total is stated as a value');
    assert.equal(cell!.formula, undefined, 'and not as a cross-sheet reference');

    // Nothing anywhere still points at the removed sheet.
    for (const s0 of sheetsFor()) {
      for (const r of s0.rows) {
        for (const c of r.cells) {
          assert.doesNotMatch(String(c.formula ?? ''), /Configurator!/, `${s0.name} r${r.row}`);
        }
      }
    }
  });

  test('the storage line is one month, and the term multiplies it once', () => {
    const result = computeScenario(conceptSection9Scenario());
    const period = result.storageByPeriod[0]!;

    // D37 holds one month, the period's fullest, in whole GiB: the term column
    // multiplies it by the months like every other line. It used to hold the
    // period's sum, and the term column multiplied that by twelve again.
    const ods = sheet('Quote').rows.find((row) =>
      row.cells.some((c) => c.value === 'Operational Data Store'),
    )!;
    const d37 = ods.cells.find((c) => typeof c.value === 'number')?.value;
    assert.equal(d37, period.unitsPerMonth);
    assert.equal(d37, 5, '4.02 GiB at the fullest month-end, rounded up');
    const term = ods.cells.find((c) => c.formula !== undefined && c.style === 'number');
    assert.equal(term?.cached, 5 * 12);

    // And the sheet behind it carries one row per month plus the total, so the
    // sum can be checked rather than taken on trust.
    const storage = sheet('Storage');
    const cells = storage.rows.flatMap((row) => row.cells);
    const labels = cells.filter((c) => c.col === 1).map((c) => String(c.value));
    assert.ok(
      labels.some((l) => l === 'Period 1 total (12 months) - GiB-months'),
      `no period total row: ${labels.join(' | ')}`,
    );
    assert.ok(labels.filter((l) => /^\w+ 2027$/.test(l.replace(' (fullest)', ''))).length >= 12);
    // The total row's GiB columns are the sums of the month rows above it.
    const totalRow = storage.rows.find((row) =>
      row.cells.some((c) => c.col === 1 && String(c.value).startsWith('Period 1 total')),
    )!;
    assert.equal(
      totalRow.cells.find((c) => c.col === 7)?.value,
      Number(period.highGiBMonths.toFixed(2)),
    );
    // The two streams are shown apart: the byte figure was measured on
    // datapoints, so a reviewer has to be able to see how much of the estimate
    // is documents before trusting it.
    const monthRow = storage.rows.find((row) =>
      row.cells.some((c) => c.col === 1 && String(c.value).startsWith('January 2027')),
    )!;
    const at = (col: number) => monthRow.cells.find((c) => c.col === col)?.value as number;
    assert.equal(at(3), Math.round(result.storage[0]!.retainedMeasurements));
    assert.equal(at(4), Math.round(result.storage[0]!.retainedOther));
    assert.ok(at(3) > at(4) * 1000, 'measurements dominate this fleet, and it is visible');
    // GiB-months has to be said somewhere, or a reader divides by twelve.
    assert.ok(
      allValues().some((v) => typeof v === 'string' && v.includes('GiB-months')),
      'the unit is named',
    );
  });

  test('the Months sheet is the evidence for the range', () => {
    const months = sheet('Months');
    // Header rows plus twelve months plus a footnote.
    const totals = months.rows
      .filter((r) => r.row >= 5 && r.row < 17)
      .map((r) => r.cells.find((c) => c.col === 13)?.value)
      .filter((v): v is number => typeof v === 'number');

    assert.equal(totals.length, 12);
    assert.equal(Math.max(...totals), 45_978_000, 'January, including registration');
    assert.equal(Math.min(...totals), 41_528_000, 'February');
  });

  test('the Machine Data sheet carries how each machine talks', () => {
    const design = sheet('Machine Data');
    assert.ok(
      design.rows.some((r) => r.cells.some((c) => c.col === 3 && c.value === 'Talks')),
      'the heading',
    );
    // It follows the machine name exactly: repeated at the head of each
    // measurement block, blank on the rows inside one.
    const cells = design.rows.flatMap((r) => r.cells);
    const named = cells.filter((c) => c.col === 1 && c.value === 'Rooftop HVAC unit').length;
    const talks = cells.filter((c) => c.col === 3 && c.value === 'BACnet/IP').length;
    assert.ok(named > 0);
    assert.equal(talks, named, `named ${named} times, protocol ${talks}`);
  });

  test('the Machine Data sheet says which readings share a measurement', () => {
    const design = sheet('Machine Data');
    const shared = design.rows.filter((r) =>
      r.cells.some((c) => c.value === 'shared'),
    );
    const alone = design.rows.filter((r) => r.cells.some((c) => c.value === 'alone'));
    assert.equal(shared.length, 4, 'the four climate readings');
    assert.ok(alone.length >= 6, 'two flags plus the event, alarm, fact and command');

    // The message cost belongs to the measurement, so it is stated once.
    const costs = design.rows
      .map((r) => r.cells.find((c) => c.col === 11)?.value)
      .filter((v): v is number => typeof v === 'number');
    assert.equal(costs.filter((c) => c === 44_640).length, 1, 'the bundle is counted once, not four times');
  });

  test('rate prose reads naturally', () => {
    const values = allValues().filter((v): v is string => typeof v === 'string');
    assert.ok(values.includes('every 2 days'), 'not "every 2 day"');
    assert.ok(values.includes('every 1 month'));
    assert.ok(values.some((v) => v === 'an alarm (raise + clear)'), 'elements are named, not kinds');
  });

  test('an empty scenario still produces a valid workbook', () => {
    const scenario = blankScenario();
    const sheets = workbookSheets(scenario, computeScenario(scenario));
    assert.equal(sheets.length, 5);
    assert.doesNotThrow(() => buildXlsx(sheets));
  });

  test('the file name is safe on every platform', () => {
    assert.equal(
      workbookFileName({ ...blankScenario(), name: 'ACME GmbH / Q3 "big" plan' }),
      'acme-gmbh-q3-big-plan-messages.xlsx',
    );
    assert.equal(workbookFileName({ ...blankScenario(), name: '' }), 'message-estimate-messages.xlsx');
    assert.equal(workbookFileName({ ...blankScenario(), name: '///' }), 'message-estimate-messages.xlsx');
  });
});

describe('no prices, anywhere', () => {
  for (const configurator of ['2026-12', 'pre-2026-12'] as const)
  test(`not a currency symbol, rate or price word in the whole workbook (${configurator})`, () => {
    const base = conceptSection9Scenario();
    const scenario: Scenario = {
      ...base,
      settings: { ...base.settings, configurator },
    };
    scenario.machineTypes = [presetByKey('hvac')!, presetByKey('gateway')!];
    scenario.periods = scenario.periods.map((p) => ({
      ...p,
      commercial: {
        sharedCloud: 1, dedicatedProd: 2, tenants: 5, dataHubStandard: true, ods: 40,
        dataHubUplift: true, dataHubRetention: 24,
      },
    }));

    const text = allValues(scenario)
      .filter((v): v is string => typeof v === 'string')
      .join(' | ');

    assert.doesNotMatch(text, /€|EUR|USD|\$\d/);
    assert.doesNotMatch(text, /\bmargin\b/i);
    // "Unit Price" and "Catalog discount" are column headings the salesperson
    // fills in -- the ban is on price and discount *values*, not on the words.
    assert.match(text, /Unit Price/);
    for (const cell of sheetsFor(scenario)
      .flatMap((sheet) => sheet.rows)
      .flatMap((row) => row.cells)) {
      if (cell.style === 'priceInput' || cell.style === 'percentInput') {
        assert.equal(cell.value, null, 'a price or discount shipped with the file');
        assert.equal(cell.formula, undefined, 'a price cell must be typed, not computed');
      }
    }
    // The DataHub uplift percentages are commercial information.
    assert.doesNotMatch(text, /1\.33|33 ?%|\+ ?5 ?%/);
    // Nor the Configurator's minimum-commitment thresholds.
    assert.doesNotMatch(text, /160,?000|60,?000/);

    // The workbook now does size a commitment -- the whole point of a
    // commit-to-consume contract -- but only as a formula over an empty price
    // column. So no commitment *value* may ship, on any sheet.
    for (const cell of sheetsFor(scenario)
      .flatMap((sheet) => sheet.rows)
      .flatMap((row) => row.cells)) {
      if (cell.style === 'money' || cell.style === 'moneyBold') {
        assert.ok(cell.formula, 'a money cell must be computed, never written');
        assert.equal(cell.value, null, 'a money value shipped with the file');
        assert.equal(cell.cached, 0, 'a money cell cached a non-zero total');
      }
    }
    // Not asserted: that prose near the word "commitment" carries no digits. It
    // was, and it failed on "paste from row 21 down" -- a heuristic that forbids
    // honest sentences gets weakened until it means nothing. The invariant that
    // matters is the one above: every money cell is a formula over an empty
    // price, so no commitment figure can ship whatever the prose says.
    assert.ok((text.match(/commitment/gi) ?? []).length > 0, 'and it is named, not hidden');
  });

  test('it says what it is, so nobody mistakes it for a quote', () => {
    const text = allValues()
      .filter((v): v is string => typeof v === 'string')
      .join(' | ');
    assert.match(text, /volume estimate, not a quote/);
  });
});

describe('the bytes are a real archive', () => {
  const unzip = (() => {
    try {
      execFileSync('unzip', ['-v'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  test('unzip -t reports no errors', { skip: unzip ? false : 'unzip not available' }, () => {
    const scenario = conceptSection9Scenario();
    const bytes = buildXlsx(workbookSheets(scenario, computeScenario(scenario)));
    const dir = mkdtempSync(join(tmpdir(), 'xlsx-'));
    const file = join(dir, 'out.xlsx');
    writeFileSync(file, bytes);

    const out = execFileSync('unzip', ['-t', file], { encoding: 'utf8' });
    assert.match(out, /No errors detected/);
    // Every part Excel needs must be present.
    for (const part of [
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet4.xml',
    ]) {
      assert.match(out, new RegExp(part.replace(/[.[\]/]/g, (c) => `\\${c}`)), `missing ${part}`);
    }
  });

  test('every sheet part is well-formed XML', { skip: unzip ? false : 'unzip not available' }, () => {
    const scenario = conceptSection9Scenario();
    const bytes = buildXlsx(workbookSheets(scenario, computeScenario(scenario)));
    const dir = mkdtempSync(join(tmpdir(), 'xlsx-'));
    const file = join(dir, 'out.xlsx');
    writeFileSync(file, bytes);

    for (const part of ['xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/styles.xml']) {
      const xml = execFileSync('unzip', ['-p', file, part], { encoding: 'utf8' });
      // Cheap well-formedness check: tags balance and nothing is left open.
      const opens = (xml.match(/<[a-zA-Z]/g) ?? []).length;
      const closes = (xml.match(/<\/[a-zA-Z]/g) ?? []).length;
      const selfClosing = (xml.match(/\/>/g) ?? []).length;
      assert.equal(opens - selfClosing, closes, `${part} has unbalanced tags`);
      assert.ok(xml.startsWith('<?xml'), `${part} has no declaration`);
    }
  });
});

describe('the Quote sheet', () => {
  const quote = () => sheet('Quote', oldEdition());
  const cell = (r: number, c: number) =>
    quote().rows.find((row) => row.row === r)?.cells.find((x) => x.col === c);

  test('it is the first sheet: the file opens on the thing that gets priced', () => {
    assert.deepEqual(
      sheetsFor().map((s) => s.name),
      ['Quote', 'Machine Data', 'Months', 'Storage', 'Guidance'],
    );
  });

  test('every price cell ships empty', () => {
    const prices = quote()
      .rows.flatMap((row) => row.cells)
      .filter((c) => c.style === 'priceInput');

    assert.ok(prices.length >= 10, `only ${prices.length} price cells`);
    for (const price of prices) {
      assert.equal(price.value, null, 'a price shipped with the file');
      assert.equal(price.formula, undefined, 'a price cell must not be computed');
      assert.equal(price.col, 7, 'prices belong in column G, as in the Configurator');
    }
  });

  test('quantities are stated here, since there is no second sheet to read them from', () => {
    // They used to be `Configurator!D23` and friends -- one sheet quoting
    // another. That sheet is gone, so the quantity is the value, and a
    // dangling reference is the failure this guards against.
    assert.equal(cell(14, 4)?.value, 1, 'Public/Shared Cloud');
    assert.equal(cell(14, 4)?.formula, undefined);
    const dangling = quote()
      .rows.flatMap((r) => r.cells)
      .filter((c) => typeof c.formula === 'string' && c.formula.includes('Configurator!'));
    assert.deepEqual(dangling, [], 'nothing still points at the removed sheet');
  });

  test('messages are billed per 100,000, rounded up per month then over the term', () => {
    // One period of 12 months, so the messages row sits at 18.
    const quantity = cell(18, 4);
    const term = cell(18, 6);
    // Stated, not read off a second sheet -- that sheet is gone.
    assert.equal(quantity?.formula, undefined);
    assert.equal(typeof quantity?.value, 'number');
    // `cached` belonged to the formula; a stated quantity is just the value.
    assert.equal(quantity?.value, 45_978_000);
    // Rounded up per month and then multiplied by the months -- the order the
    // Configurator bills in, at each period's peak: the safe side.
    assert.equal(term?.formula, 'ROUNDUP(D18/100000,0)*D$12');
    assert.equal(term?.cached, 460 * 12, '460 blocks a month for 12 months');
  });

  test('the catalog discount applies to everything except messages', () => {
    // Messages carry their own negotiated rate, raised by the DataHub uplift in
    // D7 where row 21 (DataHub - Standard Deployment) says Yes, and no discount.
    assert.equal(cell(18, 8)?.formula, '(ROUNDUP(D18/100000,0)*(1+IF(D21="Yes",$D$7,0))*D$12)*G18');
    // Everything else takes the discount in D6.
    assert.equal(cell(14, 8)?.formula, 'F14*G14*(1-$D$6)');
    assert.equal(cell(19, 8)?.formula, 'F19*G19*(1-$D$6)', 'Operational Data Store');
    // And the discount cell itself is an empty input.
    assert.equal(cell(6, 4)?.style, 'percentInput');
    assert.equal(cell(6, 4)?.value, null);
  });

  test('the commitment is the term column times the price column, summed', () => {
    // Every line: billable units over the term (F) x unit price (G) -> total (H).
    // The commitment is the sum of that column, and the headline at row 8 points
    // at it rather than summing a second time.
    assert.equal(cell(34, 8)?.formula, 'SUM(H14:H29)');
    assert.equal(cell(9, 8)?.formula, 'H34');
    assert.equal(cell(34, 7)?.value, 'CTC commitment, whole term');
    // Nothing is cached: the file ships with no price, so every total is zero
    // until Excel recalculates on open.
    assert.equal(cell(34, 8)?.cached, 0);
  });

  test('the quantity side of the commitment is computed, not left to Excel', () => {
    // Prices are Excel's job. Quantities are the tool's, so they arrive filled
    // in: 460 blocks a month for 12 months.
    assert.equal(cell(18, 6)?.cached, 5520);
  });

  test('five periods widen the sheet instead of lengthening it', () => {
    const base = oldEdition();
    const scenario = {
      ...base,
      periods: [1, 2, 3, 4, 5].map((i) => ({
        index: i,
        months: i * 6,
        machineCountOverrides: {},
        commercial: {},
      })),
    };
    const sheet = workbookSheets(scenario, computeScenario(scenario))[0]!;
    const at = (r: number, c: number) =>
      sheet.rows.find((row) => row.row === r)?.cells.find((x) => x.col === c);

    // Months in D..H, and the term is their sum: 6+12+18+24+30.
    for (const [i, col] of [4, 5, 6, 7, 8].entries()) {
      assert.equal(at(12, col)?.value, (i + 1) * 6, `period ${i + 1} months`);
    }
    assert.equal(at(12, 10)?.value, 90, 'term months');

    // Five periods push the term, price and total columns right; the line items
    // stay on the same rows, which is the point of laying them out this way.
    assert.equal(at(13, 10)?.value, 'Billable units, whole term');
    assert.equal(at(13, 12)?.value, 'Total, whole term');

    // The term column multiplies each period by its own length and adds them up.
    assert.equal(
      at(18, 10)?.formula,
      'ROUNDUP(D18/100000,0)*D$12+ROUNDUP(E18/100000,0)*E$12+ROUNDUP(F18/100000,0)*F$12' +
        '+ROUNDUP(G18/100000,0)*G$12+ROUNDUP(H18/100000,0)*H$12',
    );
    // And the commitment still sums one column.
    assert.equal(at(34, 12)?.formula, 'SUM(L14:L29)');
  });

  test('every cached value is zero wherever a price is missing', () => {
    // A cached number that disagreed with its formula would be worse than a
    // blank, so the only non-zero caches are figures the tool already computed.
    for (const row of quote().rows) {
      for (const c of row.cells) {
        if (!c.formula || c.cached === undefined) continue;
        if (c.col === 8) {
          assert.equal(c.cached, 0, `total at row ${row.row} cached non-zero with no prices`);
        }
      }
    }
  });

  test('it says it is a working total, not an approved quote', () => {
    const notes = quote()
      .rows.flatMap((r) => r.cells)
      .map((c) => c.value)
      .filter((v): v is string => typeof v === 'string');
    assert.ok(notes.some((n) => /working total, not an approved quote/.test(n)));
    assert.ok(notes.some((n) => /ships with no prices in it/.test(n)));
    assert.ok(
      notes.some((n) => /approval thresholds.*stay in the Sales Configurator/.test(n)),
      'approval gates are internal and must stay where they are',
    );
  });

  test('the workbook still carries no price, rate or currency of its own', () => {
    const text = allValues()
      .filter((v): v is string => typeof v === 'string')
      .join(' | ');
    assert.doesNotMatch(text, /€|EUR|USD|\$\d/);
    assert.doesNotMatch(text, /\bprice list\b/i);
    // "Unit Price" is a column heading, which is the whole point.
    assert.match(text, /Unit Price/);
  });

  test('every sheet opens zoomed in, and the Quote sheet keeps its frozen header', () => {
    const xml = new TextDecoder().decode(buildXlsx(sheetsFor()));
    const views = xml.match(/<sheetView [^>]*>/g) ?? [];
    assert.equal(views.length, sheetsFor().length, 'one view per sheet');
    for (const view of views) assert.match(view, /zoomScale="140" zoomScaleNormal="140"/);
    // Row 14 in December 2026, where DataHub 2.0's second uplift input sits above it.
    assert.match(xml, /zoomScaleNormal="140"><pane ySplit="14"/);
  });

  test('formulas recalculate on open, since no total is cached non-zero', () => {
    const xml = new TextDecoder().decode(buildXlsx(sheetsFor()));
    assert.match(xml, /<calcPr calcId="0" fullCalcOnLoad="1"\/>/);
    // calcPr must follow sheets, per the schema.
    assert.ok(xml.indexOf('<sheets>') < xml.indexOf('<calcPr'));
  });
  test('the scenario description travels into the workbook', () => {
    // It is the one thing on the Quote sheet that cannot be reconstructed from
    // the numbers: whose fleet, whose figures, what was assumed. The file is
    // what gets emailed, so it has to carry it.
    const described = {
      ...conceptSection9Scenario(),
      notes: 'Rooftop HVAC across 12 sites. Counts from the 2026 audit.',
    };
    const quote = workbookSheets(described, computeScenario(described)).find((s0) => s0.name === 'Quote')!;
    const text = quote.rows.flatMap((r) => r.cells).map((c) => String(c.value ?? ''));
    assert.ok(text.some((v) => v === 'About this estimate'), 'the row is labelled');
    assert.ok(text.some((v) => v.includes('Counts from the 2026 audit')), 'and carries the words');

    // And no empty labelled row when nobody wrote one.
    const blank = { ...described, notes: '   ' };
    const quiet = workbookSheets(blank, computeScenario(blank)).find((s0) => s0.name === 'Quote')!;
    assert.ok(
      !quiet.rows.flatMap((r) => r.cells).some((c) => c.value === 'About this estimate'),
      'an empty description writes no row at all',
    );
  });

});

/* ------------------------------------------- priced, it adds up like the CTC */

/**
 * Prices the Quote sheet and works it out the way Excel will: every formula,
 * cell by cell, with a test price typed into each shaded cell.
 *
 * Covers the shapes the sheet writes -- `+ - * /`, parentheses, `ROUNDUP(x,0)`,
 * `IF(a="Yes",b,c)` and `SUM(range)` -- and throws on anything else, so a new
 * shape fails loudly rather than evaluating to something plausible.
 */
function priced(sheet: Sheet, inputs: Record<string, number>) {
  const cells = new Map<string, Sheet['rows'][number]['cells'][number]>();
  for (const row of sheet.rows) for (const c of row.cells) cells.set(`${colName(c.col)}${row.row}`, c);
  const memo = new Map<string, number | string>();

  const value = (ref: string): number | string => {
    const key = ref.replace(/\$/g, '');
    if (key in inputs) return inputs[key]!;
    if (memo.has(key)) return memo.get(key)!;
    const cell = cells.get(key);
    let out: number | string;
    if (cell?.formula) out = evaluate(cell.formula);
    else if (typeof cell?.value === 'string') out = cell.value;
    else out = typeof cell?.value === 'number' ? cell.value : 0;
    memo.set(key, out);
    return out;
  };

  const evaluate = (formula: string): number => {
    let js = formula.replace(/SUM\(([A-Z]+)(\d+):([A-Z]+)(\d+)\)/g, (_, c, a, c2, b) => {
      assert.equal(c, c2, 'SUM over one column');
      // As Excel's SUM: text in the range (the DataHub line's note) counts as nothing.
      let sum = 0;
      for (let r = Number(a); r <= Number(b); r++) {
        const v = value(`${c}${r}`);
        if (typeof v === 'number') sum += v;
      }
      return String(sum);
    });
    js = js.replace(/ROUNDUP\(([^,()]+),0\)/g, 'Math.ceil($1)');
    js = js.replace(/IF\(([^,()]+)="([^"]*)",([^,()]+),([^,()]+)\)/g, '(($1)==="$2"?($3):($4))');
    js = js.replace(/\$?[A-Z]+\$?\d+/g, (ref) => JSON.stringify(value(ref)));
    assert.match(js, /^[\d\s.+\-*/()?:="a-zA-Z]*$/, `unexpected formula shape: ${formula}`);
    // Only digits, operators, Math.ceil and quoted cell strings remain.
    const out = Number(new Function(`return (${js});`)());
    assert.ok(Number.isFinite(out), `${formula} evaluated to ${out}`);
    return out;
  };

  return value;
}

describe('the Quote sheet, priced', () => {
  // Test prices, made up. The sheet ships with none, and no real one belongs here.
  const MESSAGE_PRICE = 2;
  const DISCOUNT = 0.1;
  const UPLIFT = 0.5;
  const ITEMS = CONFIGURATORS['pre-2026-12'].items;
  const unitPrice = (key: string) => 10 + ITEMS.findIndex((i) => i.key === key);

  function threePeriods(): Scenario {
    const base = oldEdition();
    const id = base.machineTypes[0]!.id;
    return {
      ...base,
      periods: [
        { index: 1, months: 6, machineCountOverrides: { [id]: 400 },
          commercial: { sharedCloud: 1, streamingAnalytics: 1, microserviceCcu: 2, tenants: 3, goldSupport: 1 } },
        { index: 2, months: 12, machineCountOverrides: { [id]: 1000 },
          commercial: { sharedCloud: 1, dataHubStandard: true, dataHubQueriedGiB: 50, vpn: 1, ods: 7 } },
        { index: 3, months: 9, machineCountOverrides: { [id]: 2500 },
          commercial: { dedicatedProd: 1, dedicatedDev: 1, dataHubDedicated: 2, tenants: 10, vpn: 2 } },
      ],
    };
  }

  /** Every price, discount and uplift the shaded cells take, by address. */
  function inputsFor(sheet: Sheet): Record<string, number> {
    const inputs: Record<string, number> = { D6: DISCOUNT, D7: UPLIFT };
    for (const row of sheet.rows) {
      const label = row.cells.find((c) => c.col === 3)?.value;
      const priceCell = row.cells.find((c) => c.style === 'priceInput');
      if (!priceCell) continue;
      const item = ITEMS.find((i) => i.label === label)!;
      inputs[`${colName(priceCell.col)}${row.row}`] = item.key === 'messages' ? MESSAGE_PRICE : unitPrice(item.key);
    }
    return inputs;
  }

  const rowLabelled = (sheet: Sheet, label: string) =>
    sheet.rows.find((r) => r.cells.some((c) => c.col === 3 && c.value === label))!;

  test('one period, worked by hand', () => {
    // 460 blocks of messages at 2, raised by half for DataHub: 1,380 a month.
    // Shared cloud 1 and storage 5 GiB at their prices, less 10 %. Times 12.
    const scenario = oldEdition();
    scenario.periods[0]!.commercial = { sharedCloud: 1, dataHubStandard: true };
    const sheet = workbookSheets(scenario, computeScenario(scenario))[0]!;
    const value = priced(sheet, inputsFor(sheet));
    const monthly = 460 * 2 * 1.5 + (1 * unitPrice('sharedCloud') + 5 * unitPrice('ods')) * 0.9;

    assert.equal(value(`D${rowLabelled(sheet, 'Total per month').row}`), monthly);
    assert.equal(value(`D${rowLabelled(sheet, 'Total per period').row}`), monthly * 12);
    assert.equal(value('H9'), monthly * 12, 'the commitment');
  });

  test('every period agrees with the Configurator\'s arithmetic, and they add up to the commitment', () => {
    const scenario = threePeriods();
    const result = computeScenario(scenario);
    const sheet = workbookSheets(scenario, result)[0]!;
    const value = priced(sheet, inputsFor(sheet));
    const quotes = periodQuotes(scenario, result);

    // The Configurator, restated: per period, every line's quantity at its
    // discounted price (G23..G47 carry the discount), messages at their own rate
    // times 1 + uplift where D39 says Yes (G27), all times the months (H49).
    const configurator = scenario.periods.map((period, i) => {
      const quote = quotes[i]!;
      const rate = MESSAGE_PRICE * (period.commercial.dataHubStandard === true ? 1 + UPLIFT : 1);
      const lines = ITEMS.filter((item) => item.source === 'asked' || item.source === 'estimated')
        .reduce((sum, item) => {
          const quantity = item.key === 'ods'
            ? quote.storageGiBPerMonth
            : Number(period.commercial[item.key] ?? 0);
          return sum + quantity * unitPrice(item.key) * (1 - DISCOUNT);
        }, 0);
      return (quote.messageUnitsPerMonth * rate + lines) * period.months;
    });

    const periodRow = rowLabelled(sheet, 'Total per period').row;
    const sheetTotals = scenario.periods.map((p) => Number(value(`${colName(3 + p.index)}${periodRow}`)));
    for (const [i, expected] of configurator.entries()) {
      assert.ok(Math.abs(sheetTotals[i]! - expected) < 1e-6, `period ${i + 1}: ${sheetTotals[i]} vs ${expected}`);
    }

    const commitment = Number(value('J9'));
    const sum = sheetTotals.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(commitment - sum) < 1e-6, `commitment ${commitment} vs periods ${sum}`);
    // Not a vacuous agreement: the uplift is in there, once.
    assert.ok(configurator[1]! > 0 && quotes[1]!.messageUnitsPerMonth > 0);
  });

  test('without DataHub the uplift cell changes nothing', () => {
    const scenario = oldEdition();
    const sheet = workbookSheets(scenario, computeScenario(scenario))[0]!;
    const inputs = inputsFor(sheet);
    const withUplift = priced(sheet, inputs)('H9');
    const without = priced(sheet, { ...inputs, D7: 0 })('H9');
    assert.equal(withUplift, without);
  });

  test('the uplift and subtotal cells ship empty, like every price', () => {
    const sheet = workbookSheets(threePeriods(), computeScenario(threePeriods()))[0]!;
    const uplift = sheet.rows.find((r) => r.row === 7)!.cells.find((c) => c.col === 4)!;
    assert.equal(uplift.style, 'percentInput');
    assert.equal(uplift.value, null);
    for (const label of ['Total per month', 'Total per period']) {
      const cells = rowLabelled(sheet, label).cells.filter((c) => c.formula);
      assert.equal(cells.length, 3, `${label}: one per period`);
      for (const c of cells) assert.equal(c.cached, 0, `${label} cached non-zero with no prices`);
    }
  });
});

describe('the hyperscaler', () => {
  // Row 8 in the earlier edition; DataHub 2.0's second uplift input moves it to 9.
  const hyperscalerCell = (scenario: Scenario) =>
    workbookSheets(scenario, computeScenario(scenario))[0]!
      .rows.find((r) => r.row === (scenario.settings.configurator === 'pre-2026-12' ? 8 : 9))!
      .cells.find((c) => c.col === 4)?.value;

  test('the Quote sheet names it in the Configurator\'s words', () => {
    assert.equal(hyperscalerCell(conceptSection9Scenario()), 'Cumulocity Chosen', 'December 2026');
    const scenario = oldEdition();
    assert.equal(hyperscalerCell(scenario), 'Cumulocity Chosen', 'the Configurator\'s default');
    assert.equal(hyperscalerCell(setHyperscaler(scenario, 'azure')), 'Azure');
    assert.equal(hyperscalerCell(setHyperscaler(scenario, 'aws')), 'AWS');
  });

  test('a saved one survives a reload, and a bad one is dropped', () => {
    const azure = setHyperscaler(conceptSection9Scenario(), 'azure');
    assert.equal(normalise(JSON.parse(JSON.stringify(azure))).settings.hyperscaler, 'azure');
    const junk = { ...azure, settings: { ...azure.settings, hyperscaler: 'gcp' } };
    assert.equal(normalise(junk).settings.hyperscaler, undefined);
  });
});

/* ------------------------------------------------ December 2026, DataHub 2.0 */

describe('the Quote sheet, December 2026', () => {
  // Test prices, made up, as above. None of them is a real one.
  const MESSAGE_PRICE = 2;
  const DISCOUNT = 0.1;
  const UPLIFT = 0.5;
  const PER_YEAR = 0.1;
  const ITEMS = CONFIGURATORS['2026-12'].items;
  const unitPrice = (key: string) => 10 + ITEMS.findIndex((i) => i.key === key);

  function withDataHub(retentionMonths: number, enabled = true): Scenario {
    const base = conceptSection9Scenario();
    return {
      ...base,
      periods: [{
        ...base.periods[0]!,
        commercial: { sharedCloud: 2, tenants: 1, dataHubUplift: enabled, dataHubRetention: retentionMonths - 12 },
      }],
    };
  }

  function inputsFor(sheet: Sheet): Record<string, number> {
    const inputs: Record<string, number> = { D6: DISCOUNT, D7: UPLIFT, D8: PER_YEAR };
    for (const row of sheet.rows) {
      const label = row.cells.find((c) => c.col === 3)?.value;
      const priceCell = row.cells.find((c) => c.style === 'priceInput');
      if (!priceCell) continue;
      const item = ITEMS.find((i) => i.label === label)!;
      inputs[`${colName(priceCell.col)}${row.row}`] = item.key === 'messages' ? MESSAGE_PRICE : unitPrice(item.key);
    }
    return inputs;
  }

  const rowLabelled = (sheet: Sheet, label: string) =>
    sheet.rows.find((r) => r.cells.some((c) => c.col === 3 && c.value === label))!;
  const periodValue = (sheet: Sheet, label: string) =>
    rowLabelled(sheet, label).cells.find((c) => c.col === 4)?.value;

  test('the three DataHub 2.0 rows follow the period\'s answer', () => {
    const sheet = workbookSheets(withDataHub(36), computeScenario(withDataHub(36)))[0]!;
    assert.equal(periodValue(sheet, 'DataHub 2.0 (12 months Data Retention included)'), 3, 'every tenant');
    assert.equal(periodValue(sheet, 'DataHub 2.0 - Message Uplift'), 'Yes');
    assert.equal(periodValue(sheet, 'DataHub 2.0 - Extended Data Retention (Months)'), 24);

    const off = withDataHub(36, false);
    const quiet = workbookSheets(off, computeScenario(off))[0]!;
    assert.equal(periodValue(quiet, 'DataHub 2.0 (12 months Data Retention included)'), 0);
    assert.equal(periodValue(quiet, 'DataHub 2.0 - Message Uplift'), 'No');
    assert.equal(periodValue(quiet, 'DataHub 2.0 - Extended Data Retention (Months)'), 0);
  });

  test('both uplift cells ship empty, and DataHub 1.0 is not on the sheet', () => {
    const sheet = workbookSheets(withDataHub(24), computeScenario(withDataHub(24)))[0]!;
    for (const r of [7, 8]) {
      const input = sheet.rows.find((row) => row.row === r)!.cells.find((c) => c.col === 4)!;
      assert.equal(input.style, 'percentInput');
      assert.equal(input.value, null);
    }
    const labels = sheet.rows.flatMap((r) => r.cells).map((c) => String(c.value ?? ''));
    assert.ok(!labels.some((l) => l.startsWith('DataHub - ')), 'no DataHub Standard, Queried Data or Dedicated');
  });

  test('worked by hand: the extra-year uplift adds to the base one, and the base fee is per tenant', () => {
    const scenario = withDataHub(36);
    const sheet = workbookSheets(scenario, computeScenario(scenario))[0]!;
    const value = priced(sheet, inputsFor(sheet));
    // 460 blocks at 2, raised by 0.5 + two further years at 0.1 each -- added,
    // not compounded. Then public cloud 2, tenants 1, DataHub 2.0 for all 3,
    // storage 5 GiB, each at its price less 10 %.
    const rate = MESSAGE_PRICE * (1 + UPLIFT + 2 * PER_YEAR);
    const lines = (2 * unitPrice('sharedCloud') + 1 * unitPrice('tenants') + 3 * unitPrice('dataHub') + 5 * unitPrice('ods')) * 0.9;
    const monthly = 460 * rate + lines;

    assert.ok(Math.abs(Number(value(`D${rowLabelled(sheet, 'Total per month').row}`)) - monthly) < 1e-9);
    assert.ok(Math.abs(Number(value('H10')) - monthly * 12) < 1e-9, 'the commitment, one row lower than before');
  });

  test('with DataHub off neither uplift cell changes the commitment', () => {
    const scenario = withDataHub(60, false);
    const sheet = workbookSheets(scenario, computeScenario(scenario))[0]!;
    const inputs = inputsFor(sheet);
    assert.equal(priced(sheet, inputs)('H10'), priced(sheet, { ...inputs, D7: 0, D8: 0 })('H10'));
  });
});
