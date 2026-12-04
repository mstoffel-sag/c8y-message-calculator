/**
 * Deployment and add-ons: the second section of StepContract.
 *
 * These are the Configurator line items the fleet cannot imply. The tool
 * collects quantities and hands them back with their cell references so nobody
 * retypes the quote from memory. It does not price them, rank them or
 * recommend one -- CONCEPT.md section 1.
 *
 * Every column here is a contract period, which is why this is a section and not
 * a screen: the periods it is asking about are defined immediately above it.
 * Asked on its own page, it wanted a number per period while the periods
 * themselves were still one screen further on.
 */

import {
  DEFAULT_RETENTION_DAYS,
  HYPERSCALERS,
  HYPERSCALER_KEY,
  askedLineItemsOf,
  dataHubOf,
  layoutOf,
  retentionDaysFromMonths,
  retentionMonthsFromDays,
  storageForPeriod,
  type Hyperscaler,
  type LineItem,
  type Scenario,
  type ScenarioResult,
} from '../../../lib/engine/index.js';
import {
  commercialBool,
  commercialNumber,
  copyCommercialAcross,
  setCommercial,
  setHyperscaler,
} from '../store.js';
import { Num, Teach } from '../parts.js';
import { Prose, useT } from '../i18n.js';

interface Props {
  scenario: Scenario;
  onChange: (next: Scenario) => void;
}

/** The estimated line items need the numbers the fleet produced. */
type RowProps = Props & { item: LineItem; result: ScenarioResult };

const GROUPS = ['Deployment', 'Core Metrics', 'Add-Ons', 'Support'] as const;

export function Deployment({ scenario, onChange, result }: Props & { result: ScenarioResult }) {
  const t = useT();
  const layout = layoutOf(scenario);
  const asked = askedLineItemsOf(scenario);
  return (
    <section class="panel sub">
      <header>
        <h3>{t('deployment.heading')}</h3>
        <span class="sub">{t('deployment.sub')}</span>
      </header>
      <div class="body">
        <Teach title={t('deployment.teach.title')}>
          <Prose k="deployment.teach.body" />
        </Teach>

        {/* One answer for the whole quote, as in the Configurator's E6. It moves
            no quantity; it is asked because the VPN line cannot be priced
            without it, and this is the step where the VPN line is. */}
        <div class="row" style="margin-bottom:14px">
          <label class="field" style="width:220px">
            <span>{t('deployment.hyperscaler')}</span>
            <select
              value={scenario.settings.hyperscaler ?? 'cumulocity'}
              onChange={(e) =>
                onChange(setHyperscaler(scenario, (e.target as HTMLSelectElement).value as Hyperscaler))
              }
            >
              {HYPERSCALERS.map((h) => (
                <option key={h} value={h}>{t(HYPERSCALER_KEY[h])}</option>
              ))}
            </select>
          </label>
          <span class="hint" style="margin:0 0 8px">{t('deployment.hyperscaler.hint')}</span>
        </div>

        <Retention scenario={scenario} onChange={onChange} />

        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th style="min-width:280px">{t('deployment.col.item')}</th>
                <th>{t('deployment.col.unit')}</th>
                {scenario.periods.map((p) => (
                  <th class="num" key={p.index} style="min-width:110px">
                    {t('contract.periodN', { index: p.index })}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {GROUPS.map((group) => {
                const items = asked.filter((i) => i.group === group);
                if (items.length === 0) return null;
                return (
                  <>
                    <tr key={group}>
                      <td colSpan={2 + scenario.periods.length} class="group-row">
                        {group}
                      </td>
                    </tr>
                    {items.map((item) => (
                      <Row
                        key={item.key}
                        item={item}
                        scenario={scenario}
                        onChange={onChange}
                        result={result}
                      />
                    ))}
                  </>
                );
              })}
            </tbody>
          </table>
        </div>

        {scenario.periods.length > 1 && (
          <div class="row" style="margin-top:14px">
            <button onClick={() => onChange(copyCommercialAcross(scenario, 1))}>
              {t('deployment.copyAcross')}
            </button>
            <span class="hint" style="margin:0">{t('deployment.copyAcross.hint')}</span>
          </div>
        )}

      </div>
    </section>
  );
}

/**
 * The earlier period, if any, that kept DataHub data longer than this one does.
 *
 * Allowed -- it is a quote, and a customer may mean it -- but cutting retention
 * mid-contract drops the data older than the new window, which is rarely what
 * was meant, so the cell says so.
 */
function shorterThanBefore(scenario: Scenario, period: number): number | undefined {
  const here = dataHubOf(scenario.periods.find((p) => p.index === period));
  if (!here.enabled) return undefined;
  return scenario.periods
    .filter((p) => p.index < period)
    .find((p) => {
      const before = dataHubOf(p);
      return before.enabled && before.retentionMonths > here.retentionMonths;
    })?.index;
}

/**
 * Hot storage: how long the operational database keeps every measurement type
 * without a rule of its own. A setting of the tenant rather than a line of the
 * quote, so it sits above the table; its effect reaches the quote through the
 * Operational Data Store row. Asked in months and stored as days, which is what
 * a retention rule is and what the storage walk reads, so a scenario with 45
 * days from before keeps its 45 until somebody changes the field.
 */
function Retention({ scenario, onChange }: Props) {
  const t = useT();
  const hot = retentionMonthsFromDays(scenario.settings.retentionDays ?? DEFAULT_RETENTION_DAYS);
  return (
    <div class="row" style="margin-bottom:14px">
      <Num
        label={t('contract.retention')}
        title={t('contract.retention.title')}
        width="190px"
        min={1}
        value={hot}
        suffix={t.plural('unit.month', hot)}
        onChange={(months) =>
          onChange({ ...scenario, settings: { ...scenario.settings, retentionDays: retentionDaysFromMonths(months) } })
        }
      />
    </div>
  );
}

function Row({ item, scenario, onChange, result }: RowProps) {
  const t = useT();
  return (
    <tr>
      <td>
        <div style="font-weight:500">{item.label}</div>
        {item.helpKey && (
          <div class="hint" style="margin:3px 0 0;max-width:60ch">{t(item.helpKey)}</div>
        )}
      </td>
      <td class="hint" style="white-space:nowrap">{item.unit}</td>
      {scenario.periods.map((p) => (
        <td class="num" key={p.index}>
          {item.source === 'choice' ? (
            <label class="check" style="justify-content:flex-end">
              <input
                type="checkbox"
                checked={commercialBool(p, item.key)}
                onChange={(e) =>
                  onChange(setCommercial(scenario, p.index, item.key, (e.target as HTMLInputElement).checked))
                }
              />
              {commercialBool(p, item.key) ? t('deployment.yes') : t('deployment.no')}
            </label>
          ) : (
            <Quantity item={item} scenario={scenario} onChange={onChange} result={result} period={p.index} />
          )}
        </td>
      ))}
    </tr>
  );
}

/**
 * A quantity, with the tool's own figure in it where the tool has one.
 *
 * The estimated lines -- storage, today -- carry the estimate as a placeholder
 * rather than as a value. An empty box that shows what will be used says two
 * things a pre-filled box cannot: that nobody has stated this, and what happens
 * if nobody does. Typing over it wins, because a customer who has measured
 * their own storage knows more than a rule of thumb does.
 */
function Quantity({
  item, scenario, onChange, result, period,
}: RowProps & { period: number }) {
  const t = useT();
  const here = scenario.periods.find((p) => p.index === period)!;
  const stated = commercialNumber(here, item.key);
  // A line under a yes/no that says no in this period counts as nothing; the
  // value stays, greyed, so switching back on restores it.
  const off = item.requires !== undefined && here.commercial[item.requires] !== true;
  const shorter = item.key === 'dataHubRetention' && !off ? shorterThanBefore(scenario, period) : undefined;
  // GiB a month: the period's fullest month-end, rounded up, which the
  // Configurator multiplies by the months (storage.ts).
  const storage = item.source === 'estimated' ? storageForPeriod(result.storage, period) : undefined;
  const estimate = storage === undefined ? undefined : storage.unitsPerMonth;

  return (
    <>
      <input
        type="number"
        min={0}
        max={item.max}
        step={item.step ?? 'any'}
        disabled={off}
        value={estimate !== undefined && stated === 0 ? '' : stated}
        placeholder={estimate !== undefined ? String(estimate) : undefined}
        onInput={(e) =>
          onChange(
            setCommercial(
              scenario,
              period,
              item.key,
              Math.min(item.max ?? Infinity, Math.max(0, Number((e.target as HTMLInputElement).value) || 0)),
            ),
          )
        }
      />
      {shorter !== undefined && (
        <div class="hint" style="margin:3px 0 0;text-align:right;color:var(--warn)" title={t('deployment.dataHub.shorter.title')}>
          {t('deployment.dataHub.shorter', { index: shorter })}
        </div>
      )}
      {estimate !== undefined && storage !== undefined && (
        <div class="hint" style="margin:3px 0 0;text-align:right">
          {stated > 0
            ? t('deployment.estimate', { value: estimate })
            : t('deployment.estimatedAt', {
                low: (storage.peak?.lowGiB ?? 0).toFixed(1),
                high: (storage.peak?.highGiB ?? 0).toFixed(1),
              })}
        </div>
      )}
    </>
  );
}

