/**
 * The Sales Configurator's line items, and where each one lives.
 *
 * The Configurator repeats an identical block for each of its five periods, a
 * fixed number of rows apart -- 30 in the edition used until December 2026, 34
 * in the December 2026 one. Knowing that, the tool can hand back an exact cell
 * reference for every number it produces, which is the difference between
 * "here are some figures" and "type these into these cells".
 *
 * This module carries line item names and cell addresses only. It holds no
 * price, no rate and no currency, and it never reads one out of the workbook --
 * see CONCEPT.md section 1.
 */

import type { Key } from '../i18n/index.js';
import type { ConfiguratorVersion, Hyperscaler, Period, Scenario } from './types.js';

export const MAX_PERIODS = 5;

export type LineItemGroup = 'Deployment' | 'Core Metrics' | 'Add-Ons' | 'Support';

/** What the tool can say about a line item. */
export type LineItemSource =
  | 'calculated' // the tool derives it from the fleet
  | 'estimated' // the tool derives it, on assumptions worth overriding
  | 'asked' // the customer states it; the tool cannot derive it
  | 'choice' // a yes/no the customer makes, per period
  | 'dataHub'; // derived from the period's DataHub 2.0 answer, never asked

export interface LineItem {
  key: string;
  group: LineItemGroup;
  /** As the Configurator labels it, less any figure that is a price. */
  label: string;
  /** The Configurator's own unit column, in the same way. */
  unit: string;
  /** Row in period 1's block. */
  baseRow: number;
  source: LineItemSource;
  /** Shown in the wizard so the customer knows what they are answering. */
  helpKey?: Key;
  /**
   * Not a quantity anybody pays for: it raises the message rate instead. The
   * workbook prints it and leaves it out of every total.
   */
  appliedToMessages?: boolean;
  /**
   * The `choice` line this one only means anything under. Where that period
   * says no, the line counts as zero whatever is typed in it, and the wizard
   * greys it out -- the value is kept, so switching back restores it.
   */
  requires?: string;
  /** Highest value the line takes, where the Configurator has one. */
  max?: number;
  /** The steps it moves in, where the Configurator counts in them. */
  step?: number;
}

/**
 * One edition of the Sales Configurator.
 *
 * Editions are kept side by side rather than replaced, because a quote that is
 * already out was laid out on the edition it was made for, and the salesperson
 * re-opening it has to paste into the same rows. The tool's quantities do not
 * change between editions; where the rows are, what they are called and which
 * add-ons exist does.
 */
export interface ConfiguratorLayout {
  version: ConfiguratorVersion;
  /** How the edition is named in the wizard. */
  nameKey: Key;
  /** Rows between one period's block and the next. */
  periodRowStride: number;
  items: LineItem[];
}

/** Rows 23 to 37 are the same in both editions: deployments, messages, storage. */
const MESSAGES: LineItem = {
  key: 'messages', group: 'Core Metrics', label: 'Messages',
  unit: 'per 100K per month', baseRow: 27, source: 'calculated',
  helpKey: 'item.messages.help',
};
const ODS: LineItem = {
  key: 'ods', group: 'Core Metrics', label: 'Operational Data Store',
  unit: 'per GiB', baseRow: 37, source: 'estimated',
  helpKey: 'item.ods.help',
};

/**
 * The edition in use until December 2026: DataHub Standard as a yes/no per
 * period, a block every 30 rows.
 */
const PRE_2026_12: ConfiguratorLayout = {
  version: 'pre-2026-12',
  nameKey: 'configurator.pre-2026-12',
  periodRowStride: 30,
  items: [
    {
      key: 'sharedCloud', group: 'Deployment', label: 'Public/Shared Cloud',
      unit: 'per Deployment', baseRow: 23, source: 'asked',
      helpKey: 'item.sharedCloud.help',
    },
    {
      key: 'dedicatedProd', group: 'Deployment', label: 'Dedicated - Production',
      unit: 'per Deployment', baseRow: 24, source: 'asked',
      helpKey: 'item.dedicatedProd.help',
    },
    {
      key: 'dedicatedDev', group: 'Deployment', label: 'Dedicated - Development',
      unit: 'per Deployment', baseRow: 25, source: 'asked',
    },
    {
      key: 'dedicatedTest', group: 'Deployment', label: 'Dedicated - Testing',
      unit: 'per Deployment', baseRow: 26, source: 'asked',
    },
    MESSAGES,
    ODS,
    {
      key: 'streamingAnalytics', group: 'Add-Ons', label: 'Streaming Analytics - Per-Tenant',
      unit: 'per Tenant', baseRow: 38, source: 'asked',
      helpKey: 'item.streamingAnalytics.help',
    },
    {
      key: 'dataHubStandard', group: 'Add-Ons', label: 'DataHub - Standard Deployment',
      unit: 'uplift on Messages', baseRow: 39, source: 'choice',
      helpKey: 'item.dataHubStandard.help', appliedToMessages: true,
    },
    {
      key: 'dataHubQueriedGiB', group: 'Add-Ons', label: 'DataHub - Standard: data queried',
      unit: 'per GiB of Data Queried', baseRow: 40, source: 'asked',
    },
    {
      key: 'dataHubDedicated', group: 'Add-Ons', label: 'DataHub - Dedicated Deployment',
      unit: 'per 16 GiB Memory', baseRow: 41, source: 'asked',
    },
    {
      key: 'microserviceCcu', group: 'Add-Ons', label: 'Microservice Hosting',
      unit: 'per CCU (1c-4g)', baseRow: 42, source: 'asked',
      helpKey: 'item.microserviceCcu.help',
    },
    {
      key: 'enterpriseFunctions', group: 'Add-Ons', label: 'Enterprise Functions',
      unit: 'per Account', baseRow: 43, source: 'asked',
      helpKey: 'item.enterpriseFunctions.help',
    },
    {
      key: 'tenants', group: 'Add-Ons', label: 'Tenants',
      unit: 'per Tenant', baseRow: 44, source: 'asked',
      helpKey: 'item.tenants.help',
    },
    {
      key: 'dataBroker', group: 'Add-Ons', label: 'Data Broker',
      unit: 'per Tenant', baseRow: 45, source: 'asked',
    },
    {
      key: 'vpn', group: 'Add-Ons', label: 'VPN Services',
      unit: 'per Virtual Private Connection', baseRow: 46, source: 'asked',
    },
    {
      key: 'goldSupport', group: 'Support', label: 'Gold (Public Cloud Upgrade)',
      unit: 'per Public Cloud Deployment', baseRow: 47, source: 'asked',
    },
  ],
};

/**
 * The December 2026 edition: DataHub 2.0 per tenant, public cloud counted in
 * tenants rather than deployments, a block every 34 rows.
 *
 * It still carries the two DataHub 1.0 rows (Queried Data, deprecated, and
 * Dedicated). The tool leaves them out on purpose: DataHub 2.0 is the offer it
 * quotes, and a row nobody should fill in is a row somebody will.
 *
 * Public cloud keeps the key `sharedCloud` across the two editions. One public
 * cloud deployment was one tenant, so a scenario switched from the old edition
 * to this one keeps its count and means the same thing by it.
 */
const EDITION_2026_12: ConfiguratorLayout = {
  version: '2026-12',
  nameKey: 'configurator.2026-12',
  periodRowStride: 34,
  items: [
    {
      key: 'standardDedicated', group: 'Deployment', label: 'Standard Dedicated Environment',
      unit: 'per Deployment', baseRow: 23, source: 'asked',
    },
    {
      key: 'dedicatedProd', group: 'Deployment', label: 'Advanced Dedicated - Production',
      unit: 'per Deployment', baseRow: 24, source: 'asked',
      helpKey: 'item.dedicatedProd.help',
    },
    {
      key: 'dedicatedDev', group: 'Deployment', label: 'Advanced Dedicated - Development and Testing',
      unit: 'per Deployment', baseRow: 25, source: 'asked',
    },
    {
      key: 'dedicatedTest', group: 'Deployment', label: 'Advanced Dedicated - Testing',
      unit: 'per Deployment', baseRow: 26, source: 'asked',
    },
    MESSAGES,
    ODS,
    {
      key: 'sharedCloud', group: 'Add-Ons', label: 'Tenant on Public Shared Cloud',
      unit: 'per Tenant', baseRow: 38, source: 'asked',
      helpKey: 'item.sharedCloud.help',
    },
    {
      key: 'streamingAnalytics', group: 'Add-Ons', label: 'Streaming Analytics',
      unit: 'per Tenant', baseRow: 39, source: 'asked',
      helpKey: 'item.streamingAnalytics.help',
    },
    {
      key: 'dataHub', group: 'Add-Ons', label: 'DataHub 2.0 (12 months Data Retention included)',
      unit: 'per Tenant', baseRow: 40, source: 'dataHub',
    },
    {
      // The Configurator's label carries the percentage; this one does not.
      // This yes/no is DataHub 2.0 being on in the period: it is what the
      // Configurator asks, and the tenant row above follows from it.
      key: 'dataHubUplift', group: 'Add-Ons', label: 'DataHub 2.0 - Message Uplift',
      unit: 'uplift on Messages', baseRow: 41, source: 'choice', appliedToMessages: true,
      helpKey: 'item.dataHubUplift.help',
    },
    {
      key: 'dataHubRetention', group: 'Add-Ons', label: 'DataHub 2.0 - Extended Data Retention (Months)',
      unit: 'months beyond the included 12', baseRow: 42, source: 'asked',
      appliedToMessages: true, helpKey: 'item.dataHubRetention.help',
      requires: 'dataHubUplift', step: 12, max: 48,
    },
    {
      key: 'microserviceCcu', group: 'Add-Ons', label: 'Microservice Hosting',
      unit: 'per CCU (1c-4g)', baseRow: 45, source: 'asked',
      helpKey: 'item.microserviceCcu.help',
    },
    {
      key: 'tenants', group: 'Add-Ons', label: 'Tenants',
      unit: 'per Tenant', baseRow: 46, source: 'asked',
      helpKey: 'item.tenants.help',
    },
    {
      key: 'dataBroker', group: 'Add-Ons', label: 'Data Broker',
      unit: 'per Tenant', baseRow: 47, source: 'asked',
    },
    {
      key: 'vpn', group: 'Add-Ons', label: 'VPN Services',
      unit: 'per Virtual Private Connection', baseRow: 48, source: 'asked',
    },
    {
      key: 'protocolGateway', group: 'Add-Ons', label: 'Protocol Gateway',
      unit: 'per License', baseRow: 49, source: 'asked',
    },
    {
      key: 'endUserAnalytics', group: 'Add-Ons', label: 'End User Analytics',
      unit: 'per Customer', baseRow: 50, source: 'asked',
    },
    {
      key: 'premiumSupport', group: 'Support', label: 'Premium (Standard Dedicated Environment Upgrade)',
      unit: 'per Standard Dedicated Environment', baseRow: 51, source: 'asked',
    },
  ],
};

export const CONFIGURATORS: Record<ConfiguratorVersion, ConfiguratorLayout> = {
  '2026-12': EDITION_2026_12,
  'pre-2026-12': PRE_2026_12,
};

/** The edition a new scenario, or one saved before editions existed, is laid out for. */
export const DEFAULT_CONFIGURATOR: ConfiguratorVersion = '2026-12';

export function layoutOf(scenario: Scenario): ConfiguratorLayout {
  return CONFIGURATORS[scenario.settings.configurator ?? DEFAULT_CONFIGURATOR] ?? CONFIGURATORS[DEFAULT_CONFIGURATOR];
}

/** Every line item of the scenario's edition, in Configurator order. */
export function lineItemsOf(scenario: Scenario): LineItem[] {
  return layoutOf(scenario).items;
}

/**
 * The lines the Deployment table asks for, one value per period. Messages are
 * the fleet's, and the DataHub 2.0 tenant count follows from the period's
 * DataHub answer and its tenants.
 */
export function askedLineItemsOf(scenario: Scenario): LineItem[] {
  return lineItemsOf(scenario).filter((i) => i.source !== 'calculated' && i.source !== 'dataHub');
}

/* ------------------------------------------------------------- DataHub 2.0 */

/** Months of DataHub 2.0 retention the base fee includes. */
export const DATAHUB_INCLUDED_MONTHS = 12;
/** The longest retention the wizard offers. */
export const DATAHUB_MAX_MONTHS = 60;
/**
 * The Configurator raises the uplift per twelve months beyond the included
 * ones, so the wizard moves in the same steps.
 */
export const DATAHUB_MONTH_STEP = 12;

/**
 * DataHub 2.0 as a period states it: on or off, and the months it keeps, the
 * included twelve counted in. Asked per period, as the Configurator asks it,
 * so a customer adding DataHub in the second year is quoted without it in the
 * first.
 */
export function dataHubOf(period: Period | undefined): { enabled: boolean; retentionMonths: number } {
  const enabled = period?.commercial['dataHubUplift'] === true;
  return {
    enabled,
    retentionMonths: DATAHUB_INCLUDED_MONTHS + (enabled ? extendedMonths(period?.commercial['dataHubRetention']) : 0),
  };
}

/** Months beyond the included twelve, in the Configurator's steps and inside its range. */
function extendedMonths(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const stepped = Math.round(raw / DATAHUB_MONTH_STEP) * DATAHUB_MONTH_STEP;
  return Math.min(Math.max(stepped, 0), DATAHUB_MAX_MONTHS - DATAHUB_INCLUDED_MONTHS);
}

/**
 * Tenants paying the DataHub 2.0 base fee in a period: every tenant there is,
 * public cloud and additional alike, while DataHub is on in it.
 *
 * At least one: a period with DataHub on and no tenant stated still runs
 * DataHub somewhere, and a Dedicated environment brings its own tenant. A
 * quote with some tenants on it and others off would count those tenants here
 * instead.
 */
export function dataHubTenants(period: Period | undefined): number {
  if (!dataHubOf(period).enabled) return 0;
  const count = (key: string) => {
    const value = period?.commercial[key];
    return typeof value === 'number' && value > 0 ? value : 0;
  };
  return Math.max(1, count('sharedCloud') + count('tenants'));
}

/**
 * What a period says for a line item: a quantity, or a yes/no.
 *
 * The one place that knows a line can be derived (the DataHub tenant count),
 * can depend on another line, or moves in steps, so the workbook, the results
 * page and the hand-off read the same answer as the table shows.
 */
export function lineValue(period: Period | undefined, item: LineItem): number | boolean {
  if (item.source === 'dataHub') return dataHubTenants(period);
  if (item.key === 'dataHubRetention') return dataHubOf(period).retentionMonths - DATAHUB_INCLUDED_MONTHS;
  if (item.requires && period?.commercial[item.requires] !== true) return 0;
  const value = period?.commercial[item.key];
  if (item.source === 'choice') return value === true;
  return typeof value === 'number' ? value : 0;
}

/** The Configurator's own words for its hyperscaler choice, cell E6. */
export const HYPERSCALER_LABEL: Record<Hyperscaler, string> = {
  cumulocity: 'Cumulocity Chosen',
  aws: 'AWS',
  azure: 'Azure',
};

/** The same three, in the reader's language. */
export const HYPERSCALER_KEY: Record<Hyperscaler, Key> = {
  cumulocity: 'deployment.hyperscaler.cumulocity',
  aws: 'deployment.hyperscaler.aws',
  azure: 'deployment.hyperscaler.azure',
};

/** Column D cell for a line item in a given period, e.g. period 2 -> "D61" in the 2026-12 edition. */
export function cellFor(layout: ConfiguratorLayout, baseRow: number, periodIndex: number): string {
  return `D${baseRow + (periodIndex - 1) * layout.periodRowStride}`;
}

/** The period's own header cell, where its length in months goes. */
export function periodMonthsCell(layout: ConfiguratorLayout, periodIndex: number): string {
  return `D${21 + (periodIndex - 1) * layout.periodRowStride}`;
}

/** Base row of each of the nine counters, in Configurator order. */
export const COUNTER_BASE_ROWS = [28, 29, 30, 31, 32, 33, 34, 35, 36] as const;

/** One deployment or add-on line, with what each period states for it. */
export interface StatedLine {
  item: LineItem;
  /** A quantity, or a yes/no for a `choice` line, keyed by period index. */
  values: { index: number; value: number | boolean }[];
}

/**
 * The deployment, add-on and support lines somebody actually stated, for the
 * results page to show beside the quote.
 *
 * Messages and storage are left out -- the quote above carries both, rounded
 * the way they are billed -- and so is every line at zero or "no" in every
 * period: on a typical estimate most of them are, and listing them buries
 * the one or two that are not. Each value is what the Contract step holds --
 * the derived DataHub 2.0 tenant count included -- and also what the workbook
 * writes.
 */
export function statedLines(scenario: Scenario): StatedLine[] {
  const periods = [...scenario.periods].sort((a, b) => a.index - b.index);
  return lineItemsOf(scenario)
    .filter((item) => item.source === 'asked' || item.source === 'choice' || item.source === 'dataHub')
    .map((item) => ({
      item,
      values: periods.map((p) => ({ index: p.index, value: lineValue(p, item) })),
    }))
    .filter((line) => line.values.some(({ value }) => value === true || (typeof value === 'number' && value > 0)));
}
