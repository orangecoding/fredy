/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { useEffect, useId, useState } from 'react';
import { InputNumber, Select } from '@douyinfe/semi-ui-19';

import {
  TRAVEL_MODES,
  commuteDestinationOf,
  commuteFilterValue,
  defaultCommuteMinutes,
  parseCommuteFilter,
  withCurrentDestination,
} from './travelTimeFormat.js';
import { toCommuteLimit } from '../../services/jobs/commuteFilter.js';
import { useTranslation } from '../../services/i18n/i18n.jsx';
import './transit.less';

/**
 * The longest ceiling the field takes, the same as a job's commute limit.
 * @type {number}
 */
const MAX_MINUTES = 240;

/**
 * What was typed into the minutes field, as a ceiling the filter can use.
 *
 * @param {unknown} value - As Semi's InputNumber hands it over, `''` when cleared.
 * @returns {number|null}
 */
const toMinutes = (value) => {
  const minutes = toCommuteLimit(value);
  return minutes == null ? null : Math.min(minutes, MAX_MINUTES);
};

/**
 * What the two fields show for a URL value.
 *
 * @param {string|null} value - The `commute` URL value.
 * @param {string|null} onlyKey - The key of the user's only address, preselected while no filter is
 *   set. `null` with several.
 * @returns {{key: string|null, minutes: number|null}}
 */
const draftOf = (value, onlyKey) => ({
  key: commuteDestinationOf(value)?.key ?? onlyKey,
  minutes: parseCommuteFilter(value)?.maxMinutes ?? null,
});

/**
 * The "reachable within" filter: one of the user's addresses, and the most minutes they would travel
 * to it.
 *
 * Two fields where there used to be one select of fixed steps (15, 30, 45...), because somebody who
 * can live with 20 minutes had to pick between too strict and too loose. The URL value stays one
 * string, `mode:minutes:label`, so links and the API did not change with it.
 *
 * The mode is not chosen here. It comes with the address, which the sweep measures in that one mode
 * only (see `commuteDestinations`).
 *
 * The minutes reach the URL on blur or Enter, not on every keystroke, because every change of the
 * URL is a request. Picking an address with no minutes typed yet starts at a default for its mode
 * rather than waiting for the second field. Clearing either field clears the filter. With a single
 * address there is nothing to pick, so it is preselected and typing the minutes is enough.
 *
 * @param {Object} props
 * @param {import('./travelTimeFormat.js').CommuteDestination[]} props.destinations - As
 *   `commuteDestinations` builds them from the user's addresses.
 * @param {string|null} props.value - The `commute` URL value.
 * @param {(value: string|null) => void} props.onChange
 * @param {'small'|'default'} [props.size]
 * @param {boolean} [props.disabled]
 * @returns {React.ReactElement}
 */
export default function TravelTimeFilter({ destinations, value, onChange, size = 'default', disabled = false }) {
  const t = useTranslation();
  // Names the address select. Semi's Select drops an aria-label and only passes aria-labelledby on,
  // and a hidden element still names what points at it.
  const labelId = useId();
  const options = withCurrentDestination(destinations, value);
  const onlyKey = destinations.length === 1 ? destinations[0].key : null;

  // What the two fields show. Held here because they are filled one after the other and the URL
  // only ever takes both at once.
  const [draft, setDraft] = useState(() => draftOf(value, onlyKey));

  useEffect(() => {
    setDraft(draftOf(value, onlyKey));
  }, [value, onlyKey]);

  const selected = options.find((destination) => destination.key === draft.key) ?? null;
  const modeName = t(`travelTime.byMode.${selected?.mode ?? 'transit'}`);

  /**
   * Sends what the fields hold, if it differs from what the URL holds.
   *
   * @param {import('./travelTimeFormat.js').CommuteDestination|null} destination
   * @param {number|null} minutes
   * @returns {void}
   */
  const emit = (destination, minutes) => {
    const next = destination == null || minutes == null ? null : commuteFilterValue(destination, minutes);
    if (next !== (value ?? null)) {
      onChange(next);
    }
  };

  const pickDestination = (key) => {
    const destination = options.find((entry) => entry.key === key) ?? null;
    const minutes = destination == null ? null : (draft.minutes ?? defaultCommuteMinutes(destination.mode));
    setDraft({ key: destination?.key ?? null, minutes });
    emit(destination, minutes);
  };

  // Minutes typed before an address is picked wait for it rather than being thrown away.
  const commitMinutes = () => {
    if (selected != null || draft.minutes == null) {
      emit(selected, draft.minutes);
    }
  };

  return (
    <div className="travelTimeFilter">
      <span id={labelId} hidden>
        {t('listings.filterCommuteDestinationAria')}
      </span>
      <Select
        className="travelTimeFilter__destination"
        size={size}
        disabled={disabled}
        showClear
        placeholder={t('listings.filterCommuteDestination')}
        aria-labelledby={labelId}
        dropdownMatchSelectWidth={false}
        value={draft.key ?? undefined}
        onChange={(key) => pickDestination(key ?? null)}
      >
        {options.map((destination) => (
          <Select.Option key={destination.key} value={destination.key}>
            <span aria-hidden="true" className="travelTimeFilter__icon">
              {TRAVEL_MODES.find((mode) => mode.key === destination.mode)?.icon}
            </span>
            {destination.label ?? t('listings.filterCommuteAnyAddress')}
          </Select.Option>
        ))}
      </Select>
      <InputNumber
        className="travelTimeFilter__minutes"
        size={size}
        disabled={disabled}
        min={1}
        max={MAX_MINUTES}
        precision={0}
        hideButtons
        value={draft.minutes ?? ''}
        placeholder={t('listings.filterRangeMax')}
        suffix={t('listings.filterCommuteUnit')}
        aria-label={t('listings.filterCommuteMinutesAria', { mode: modeName })}
        onChange={(minutes) => setDraft((previous) => ({ ...previous, minutes: toMinutes(minutes) }))}
        onBlur={commitMinutes}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commitMinutes();
        }}
      />
    </div>
  );
}

TravelTimeFilter.displayName = 'TravelTimeFilter';
