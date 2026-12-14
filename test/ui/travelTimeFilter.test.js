/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * Same trick as `mapFilterPanel.test.js`: stubbed hooks give the component's real logic without a
 * DOM renderer in a `node` test environment. The component is called as the plain function it is,
 * and the handlers on the elements it returns are called the way Semi would call them.
 *
 * `useEffect` runs its callback during the call whenever its dependencies changed since the last
 * one, and the component is then called once more, the way React renders again after an effect
 * sets state. Semi is stubbed because its CommonJS build requires
 * stylesheets, which Node cannot load; only the elements created for it are inspected.
 */
const hookState = vi.hoisted(() => ({ cells: [], deps: [], cursor: 0, effectRan: false }));

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal()),
  useState: (initialValue) => {
    const index = hookState.cursor++;
    if (!(index in hookState.cells)) hookState.cells[index] = initialValue;
    return [
      hookState.cells[index],
      (next) => {
        hookState.cells[index] = typeof next === 'function' ? next(hookState.cells[index]) : next;
      },
    ];
  },
  useId: () => 'travel-time-label',
  useEffect: (effect, deps) => {
    const index = hookState.cursor++;
    const previous = hookState.deps[index];
    if (previous == null || deps.some((dep, at) => !Object.is(dep, previous[at]))) {
      hookState.deps[index] = deps;
      hookState.effectRan = true;
      effect();
    }
  },
}));
vi.mock('@douyinfe/semi-ui-19', () => {
  const Select = function Select() {};
  Select.Option = function Option() {};
  return { Select, InputNumber: function InputNumber() {} };
});
vi.mock('../../ui/src/services/i18n/i18n.jsx', () => ({
  useTranslation: () => (key, vars) => (vars == null ? key : `${key}:${JSON.stringify(vars)}`),
}));

const { default: TravelTimeFilter } = await import('../../ui/src/components/transit/TravelTimeFilter.jsx');
const { commuteDestinations } = await import('../../ui/src/components/transit/travelTimeFormat.js');

/**
 * Every element in the tree the predicate accepts, depth first.
 *
 * @param {*} node
 * @param {(element: Object) => boolean} predicate
 * @returns {Object[]}
 */
function findAll(node, predicate) {
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, predicate));
  if (node == null || typeof node !== 'object') return [];
  return [...(predicate(node) ? [node] : []), ...findAll(node.props?.children, predicate)];
}

const named = (name) => (element) => element.type?.name === name;

/**
 * Renders the filter the way the overview does: every change goes into the URL value, which the
 * next render is handed back.
 *
 * @param {Object} props
 * @param {string|null} [props.value]
 * @param {Array<Object>} props.addresses - Saved addresses, turned into destinations as the views do.
 */
function mount({ value = null, addresses }) {
  const sent = [];
  const destinations = commuteDestinations(addresses);
  let current = value;
  const view = () => {
    let tree;
    do {
      hookState.cursor = 0;
      hookState.effectRan = false;
      tree = TravelTimeFilter({
        destinations,
        value: current,
        onChange: (next) => {
          sent.push(next);
          current = next;
        },
      });
    } while (hookState.effectRan);
    const [select] = findAll(tree, named('Select'));
    const [minutes] = findAll(tree, named('InputNumber'));
    return {
      select,
      minutes,
      options: findAll(tree, named('Option')).map((option) => option.props.value),
      optionText: (key) =>
        findAll(tree, named('Option'))
          .find((option) => option.props.value === key)
          .props.children.at(-1),
    };
  };
  return { view, sent };
}

const WORK_AND_NURSERY = [
  { label: 'Work', mode: 'transit' },
  { label: 'Nursery', mode: 'bike' },
];

describe('TravelTimeFilter', () => {
  beforeEach(() => {
    hookState.cells = [];
    hookState.deps = [];
    hookState.cursor = 0;
  });

  it('offers each address once, with no minutes in the list', () => {
    const { view } = mount({ addresses: WORK_AND_NURSERY });
    expect(view().options).toEqual(['transit:Work', 'bike:Nursery']);
  });

  it('shows the address and the minutes a link carries', () => {
    const { view } = mount({ value: 'transit:25:Work', addresses: WORK_AND_NURSERY });
    const { select, minutes } = view();
    expect(select.props.value).toBe('transit:Work');
    expect(minutes.props.value).toBe(25);
  });

  it('filters as soon as an address is picked, starting at the default for its mode', () => {
    const { view, sent } = mount({ addresses: WORK_AND_NURSERY });
    view().select.props.onChange('bike:Nursery');
    expect(sent).toEqual(['bike:15:Nursery']);
    expect(view().minutes.props.value).toBe(15);
  });

  it('sends typed minutes on blur, not on every keystroke', () => {
    const { view, sent } = mount({ value: 'transit:30:Work', addresses: WORK_AND_NURSERY });
    view().minutes.props.onChange(2);
    view().minutes.props.onChange(25);
    expect(sent).toEqual([]);

    view().minutes.props.onBlur();
    expect(sent).toEqual(['transit:25:Work']);
  });

  it('sends typed minutes on Enter too', () => {
    const { view, sent } = mount({ value: 'transit:30:Work', addresses: WORK_AND_NURSERY });
    view().minutes.props.onChange(20);
    view().minutes.props.onKeyDown({ key: 'Enter' });
    expect(sent).toEqual(['transit:20:Work']);
  });

  it('does not send a value the URL already holds', () => {
    const { view, sent } = mount({ value: 'transit:30:Work', addresses: WORK_AND_NURSERY });
    view().minutes.props.onBlur();
    expect(sent).toEqual([]);
  });

  it('keeps minutes typed before an address is picked, and uses them once it is', () => {
    const { view, sent } = mount({ addresses: WORK_AND_NURSERY });
    view().minutes.props.onChange(20);
    view().minutes.props.onBlur();
    expect(sent).toEqual([]);

    view().select.props.onChange('transit:Work');
    expect(sent).toEqual(['transit:20:Work']);
  });

  it('keeps the minutes when the address changes', () => {
    const { view, sent } = mount({ value: 'transit:25:Work', addresses: WORK_AND_NURSERY });
    view().select.props.onChange('bike:Nursery');
    expect(sent).toEqual(['bike:25:Nursery']);
  });

  it('clears the filter when the minutes are cleared', () => {
    const { view, sent } = mount({ value: 'transit:25:Work', addresses: WORK_AND_NURSERY });
    view().minutes.props.onChange('');
    view().minutes.props.onBlur();
    expect(sent).toEqual([null]);
  });

  it('clears the filter when the address is cleared', () => {
    const { view, sent } = mount({ value: 'transit:25:Work', addresses: WORK_AND_NURSERY });
    view().select.props.onChange(undefined);
    expect(sent).toEqual([null]);
    expect(view().minutes.props.value).toBe('');
  });

  it('caps the minutes at what a job limit takes', () => {
    const { view, sent } = mount({ value: 'transit:30:Work', addresses: WORK_AND_NURSERY });
    view().minutes.props.onChange(500);
    view().minutes.props.onBlur();
    expect(sent).toEqual(['transit:240:Work']);
  });

  it('preselects the only address, so typing the minutes is enough', () => {
    const { view, sent } = mount({ addresses: [{ label: 'Work', mode: 'car' }] });
    expect(view().select.props.value).toBe('car:Work');

    view().minutes.props.onChange(20);
    view().minutes.props.onBlur();
    expect(sent).toEqual(['car:20:Work']);
  });

  it('gives an old link without an address an option of its own', () => {
    const { view } = mount({ value: 'transit:30', addresses: WORK_AND_NURSERY });
    const { select, options, optionText } = view();
    expect(options).toEqual(['transit:Work', 'bike:Nursery', 'transit:']);
    expect(select.props.value).toBe('transit:');
    expect(optionText('transit:')).toBe('listings.filterCommuteAnyAddress');
  });

  it('keeps an old link without an address addressless when its minutes change', () => {
    const { view, sent } = mount({ value: 'transit:30', addresses: WORK_AND_NURSERY });
    view().minutes.props.onChange(20);
    view().minutes.props.onBlur();
    expect(sent).toEqual(['transit:20']);
  });

  it('names the address select through aria-labelledby, the only label Semi passes on', () => {
    hookState.cursor = 0;
    const tree = TravelTimeFilter({ destinations: [], value: null, onChange: () => {} });
    const [select] = findAll(tree, named('Select'));
    const [label] = findAll(tree, (element) => element.props?.id === select.props['aria-labelledby']);
    expect(label.props.hidden).toBe(true);
    expect(label.props.children).toBe('listings.filterCommuteDestinationAria');
  });

  it('names the mode the minutes are measured in for a screen reader', () => {
    const { view } = mount({ value: 'bike:15:Nursery', addresses: WORK_AND_NURSERY });
    expect(view().minutes.props['aria-label']).toBe(
      'listings.filterCommuteMinutesAria:{"mode":"travelTime.byMode.bike"}',
    );
  });
});
